import type { MedusaContainer, OrderDTO } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { deleteDraftOrdersWorkflow } from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  type SubscriptionDTO,
  type SubscriptionItemDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import { generateSubscriptionDraftWorkflow } from "../../billing/generate-subscription-draft"
import type { ValidateItemsAndPlansOutput } from "./validate-items-and-plans"

export type CreateGroupedSubscriptionsStepInput = {
  validated: ValidateItemsAndPlansOutput
  hook_result?: unknown
}

export type CreateGroupedSubscriptionsOutput = {
  subscriptions: Array<
    SubscriptionDTO & {
      items?: SubscriptionItemDTO[]
    }
  >
}

type CreatedSubscriptionsCompensation = {
  subscription_ids: string[]
  item_ids: string[]
}

export type TriggerImmediateDraftsInput = {
  subscriptions: SubscriptionDTO[]
}

export type TriggerImmediateDraftsOutput = {
  subscriptions: SubscriptionDTO[]
  draft_orders: OrderDTO[]
}

type CompletedDraftRun = {
  subscription_id: string
  transactionId: string
  transaction: unknown
  cycle_id: string
  draft_order_id: string
}

async function deleteCreatedSubscriptionsAndItems(
  service: SubscriptionModuleService,
  subscriptionIds: string[],
  itemIds: string[]
): Promise<void> {
  if (itemIds.length > 0 && typeof service.deleteSubscriptionItems === "function") {
    await service.deleteSubscriptionItems(itemIds).catch(() => void 0)
  }
  if (
    subscriptionIds.length > 0 &&
    typeof service.deleteSubscriptions === "function"
  ) {
    await service.deleteSubscriptions(subscriptionIds).catch(() => void 0)
  }
}

async function rollbackCompletedDraftRuns(
  container: MedusaContainer,
  runs: CompletedDraftRun[],
  stepContext: {
    context?: Record<string, any>
    eventGroupId?: string
  }
): Promise<void> {
  const subscriptionModuleService = container.resolve(
    SUBSCRIPTION_MODULE
  ) as SubscriptionModuleService

  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const completed = runs[i]
    try {
      await generateSubscriptionDraftWorkflow(container).cancel({
        transaction: completed.transaction as any,
        transactionId: completed.transactionId,
        context: {
          ...(stepContext.context ?? {}),
          eventGroupId:
            stepContext.eventGroupId ?? stepContext.context?.eventGroupId,
          transactionId: completed.transactionId,
          preventReleaseEvents: true,
          cancelingFromParentStep: true,
        },
      })
    } catch {
      if (completed.draft_order_id) {
        try {
          await deleteDraftOrdersWorkflow(container).run({
            input: { order_ids: [completed.draft_order_id] },
          })
        } catch {
          const orderModule = container.resolve(Modules.ORDER)
          await orderModule
            .deleteOrders([completed.draft_order_id])
            .catch(() => void 0)
        }
      }
      if (completed.cycle_id) {
        await subscriptionModuleService
          .deleteSubscriptionCycles(completed.cycle_id)
          .catch(() => void 0)
      }
    }
  }
}

/**
 * Creates one `Subscription` (and its `SubscriptionItem`s) per validated `grouping_key`,
 * with full rollback compensation deleting created items and subscriptions.
 */
export const createGroupedSubscriptionsStep = createStep(
  "create-grouped-subscriptions",
  async (
    input: CreateGroupedSubscriptionsStepInput,
    { container }
  ): Promise<
    StepResponse<CreateGroupedSubscriptionsOutput, CreatedSubscriptionsCompensation>
  > => {
    const { validated } = input
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const createdSubscriptionIds: string[] = []
    const createdItemIds: string[] = []
    const createdSubscriptions: Array<
      SubscriptionDTO & { items?: SubscriptionItemDTO[] }
    > = []

    try {
      for (const group of validated.groups) {
        const subRaw = await subscriptionModuleService.createSubscriptions({
          plan_id: group.plan_id,
          grouping_key: group.grouping_key,
          status: SubscriptionStatus.ACTIVE,
          customer_id: validated.customer.id,
          created_by_actor_type: validated.created_by_actor_type,
          created_by_actor_id: validated.created_by_actor_id,
          region_id: validated.region.id,
          sales_channel_id: validated.sales_channel_id,
          stock_location_id: validated.stock_location_id,
          currency_code: validated.region.currency_code,
          shipping_option_id: validated.shipping_option_id,
          shipping_address_id: validated.shipping_address_id,
          shipping_address_snapshot: validated.shipping_address_snapshot,
          billing_address_id: validated.billing_address_id,
          billing_mode: group.billing_mode,
          payment_provider_id: validated.payment_provider_id,
          payment_method_id: validated.payment_method_id,
          start_mode: validated.start_mode,
          start_at: group.start_at,
          next_billing_at: group.next_billing_at,
          end_at: group.end_at,
          completed_cycles: 0,
          suspension_count: 0,
          skipped_cycles_count: 0,
          metadata: validated.metadata,
        })

        const createdSub = (
          Array.isArray(subRaw) ? subRaw[0] : subRaw
        ) as SubscriptionDTO
        createdSubscriptionIds.push(createdSub.id)

        const itemsPayload = group.items.map((item) => ({
          subscription_id: createdSub.id,
          product_id: item.product_id,
          variant_id: item.variant_id,
          quantity: item.quantity,
          item_type: item.item_type,
          item_config: item.item_config ?? null,
          override_unit_price: item.override_unit_price ?? null,
          metadata: item.metadata ?? null,
        }))

        const itemsRaw =
          await subscriptionModuleService.createSubscriptionItems(itemsPayload)
        const createdItems = (
          Array.isArray(itemsRaw) ? itemsRaw : [itemsRaw]
        ) as SubscriptionItemDTO[]
        for (const item of createdItems) {
          if (item?.id) {
            createdItemIds.push(item.id)
          }
        }

        createdSubscriptions.push({
          ...createdSub,
          items: createdItems,
        })
      }
    } catch (err) {
      await deleteCreatedSubscriptionsAndItems(
        subscriptionModuleService,
        createdSubscriptionIds,
        createdItemIds
      )
      throw err
    }

    return new StepResponse(
      { subscriptions: createdSubscriptions },
      {
        subscription_ids: createdSubscriptionIds,
        item_ids: createdItemIds,
      }
    )
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    await deleteCreatedSubscriptionsAndItems(
      subscriptionModuleService,
      compData.subscription_ids,
      compData.item_ids
    )
  }
)

/**
 * Triggers cycle 1 clean draft order creation for each grouped subscription when
 * `start_mode === "immediate"`, canceling/compensating all earlier drafts/cycles
 * if a subsequent subscription fails or if the parent workflow rolls back.
 */
export const triggerImmediateDraftsStep = createStep(
  "trigger-immediate-drafts",
  async (
    input: TriggerImmediateDraftsInput,
    stepContext
  ): Promise<StepResponse<TriggerImmediateDraftsOutput, CompletedDraftRun[]>> => {
    const { container } = stepContext
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const completedRuns: CompletedDraftRun[] = []
    const draftOrders: OrderDTO[] = []

    try {
      for (const sub of input.subscriptions) {
        const subTxId = `${stepContext.transactionId ?? "tx"}:immediate:${sub.id}`
        const run = await generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: sub.id,
            trigger: "immediate",
          },
          context: {
            ...(stepContext.context ?? {}),
            eventGroupId:
              stepContext.eventGroupId ?? stepContext.context?.eventGroupId,
            parentStepIdempotencyKey: stepContext.idempotencyKey,
            transactionId: subTxId,
            preventReleaseEvents: true,
            runId: stepContext.runId,
          },
        })

        completedRuns.push({
          subscription_id: sub.id,
          transactionId: subTxId,
          transaction: run.transaction,
          cycle_id: run.result.cycle.id,
          draft_order_id: run.result.draft_order.id,
        })
        draftOrders.push(run.result.draft_order)
      }
    } catch (err) {
      await rollbackCompletedDraftRuns(container, completedRuns, stepContext)
      throw err
    }

    const refreshedSubscriptions: SubscriptionDTO[] = []
    for (const sub of input.subscriptions) {
      const hydrated = (await subscriptionModuleService
        .retrieveSubscription(sub.id, { relations: ["plan", "items"] })
        .catch(() => sub)) as SubscriptionDTO & { items?: SubscriptionItemDTO[] }
      if (Array.isArray(hydrated.items)) {
        hydrated.items = hydrated.items.filter((i) => !i.deleted_at)
      }
      refreshedSubscriptions.push(hydrated)
    }

    return new StepResponse(
      {
        subscriptions: refreshedSubscriptions,
        draft_orders: draftOrders,
      },
      completedRuns
    )
  },
  async (compData, stepContext) => {
    if (!Array.isArray(compData) || compData.length === 0) {
      return
    }
    await rollbackCompletedDraftRuns(
      stepContext.container,
      compData,
      stepContext
    )
  }
)
