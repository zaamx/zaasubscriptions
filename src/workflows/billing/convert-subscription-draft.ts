import type { OrderDTO } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createHook,
  createStep,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import { convertDraftOrderWorkflow } from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import type {
  BeforeSubscriptionDraftConvertHookInput,
  SubscriptionCycleDTO,
  SubscriptionDTO,
} from "../../modules/subscription/types"
import { findNonDeletedCycleByOrderId } from "./steps/cycle-lifecycle-helpers"
import { fetchOrderById } from "./steps/order-fields"

export type ConvertSubscriptionDraftInput = {
  draft_order_id?: string
  order_id?: string
  cycle_id?: string
}

export type ConvertSubscriptionDraftOutput = {
  order: OrderDTO
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
}

type LoadedSubscriptionDraft = {
  subscription: SubscriptionDTO
  cycle: SubscriptionCycleDTO
  draft_order: OrderDTO
}

function normalizeOptionalId(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

/**
 * Loads the `SubscriptionCycle`, `Subscription`, and Draft `Order` before
 * running `beforeSubscriptionDraftConvert` and `convertDraftOrderWorkflow`.
 */
export const loadSubscriptionDraftForConversionStep = createStep(
  "load-subscription-draft-for-conversion",
  async (
    input: ConvertSubscriptionDraftInput,
    { container }
  ): Promise<StepResponse<LoadedSubscriptionDraft>> => {
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const explicitOrderId =
      normalizeOptionalId(input.draft_order_id) ||
      normalizeOptionalId(input.order_id)
    const explicitCycleId = normalizeOptionalId(input.cycle_id)

    if (!explicitOrderId && !explicitCycleId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "convertSubscriptionDraftWorkflow requires draft_order_id, order_id, or cycle_id"
      )
    }

    let cycle: SubscriptionCycleDTO | null = null
    if (explicitCycleId) {
      const retrieved = await subscriptionModuleService
        .retrieveSubscriptionCycle(explicitCycleId)
        .catch(() => null)
      if (retrieved && !retrieved.deleted_at) {
        cycle = retrieved as SubscriptionCycleDTO
      }
      if (!cycle) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `SubscriptionCycle "${explicitCycleId}" was not found`
        )
      }
      if (
        explicitOrderId &&
        cycle.draft_order_id &&
        cycle.draft_order_id !== explicitOrderId
      ) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `SubscriptionCycle "${explicitCycleId}" is linked to draft order "${cycle.draft_order_id}", not "${explicitOrderId}"`
        )
      }
    } else {
      cycle = await findNonDeletedCycleByOrderId(
        subscriptionModuleService,
        explicitOrderId
      )
      if (!cycle) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `No subscription cycle found for draft order "${explicitOrderId}"`
        )
      }
    }

    const targetOrderId = explicitOrderId || cycle.draft_order_id || ""
    if (!targetOrderId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `SubscriptionCycle "${cycle.id}" has no draft_order_id to convert`
      )
    }

    const draftOrder = await fetchOrderById(container, targetOrderId)
    if (!draftOrder) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Draft order "${targetOrderId}" was not found`
      )
    }

    const subscription = (await subscriptionModuleService
      .retrieveSubscription(cycle.subscription_id, {
        relations: ["plan", "items"],
      })
      .catch(() => null)) as SubscriptionDTO | null
    if (!subscription) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Subscription "${cycle.subscription_id}" was not found`
      )
    }

    return new StepResponse({
      subscription,
      cycle,
      draft_order: draftOrder,
    })
  }
)

export const convertSubscriptionDraftWorkflow = createWorkflow(
  "convert-subscription-draft",
  function (input: ConvertSubscriptionDraftInput) {
    const loaded = loadSubscriptionDraftForConversionStep(input)

    const hookInput = transform(
      { loaded },
      ({ loaded }): BeforeSubscriptionDraftConvertHookInput => ({
        subscription: loaded.subscription,
        cycle: loaded.cycle,
        draft_order: loaded.draft_order,
      })
    )

    const beforeSubscriptionDraftConvert = createHook<
      "beforeSubscriptionDraftConvert",
      BeforeSubscriptionDraftConvertHookInput,
      unknown
    >("beforeSubscriptionDraftConvert", hookInput)

    const convertInput = transform(
      {
        loaded,
        beforeConvertResult: beforeSubscriptionDraftConvert.getResult(),
      },
      ({ loaded }) => ({
        id: loaded.draft_order.id,
      })
    )

    const convertedOrder = convertDraftOrderWorkflow.runAsStep({
      input: convertInput,
    })

    const output = transform(
      { loaded, convertedOrder },
      ({ loaded, convertedOrder }): ConvertSubscriptionDraftOutput => ({
        order: convertedOrder,
        cycle: loaded.cycle,
        subscription: loaded.subscription,
      })
    )

    return new WorkflowResponse(output, {
      hooks: [beforeSubscriptionDraftConvert] as const,
    })
  }
)

export default convertSubscriptionDraftWorkflow
