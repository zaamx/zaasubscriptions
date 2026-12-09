import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createHook,
  createStep,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import {
  ActorType,
  BillingAnchorMode,
  type BillingModeValue,
  StartMode,
  type SubscriptionDTO,
  type SubscriptionItemDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
  type ValidateSubscriptionItemsHookInput,
  type ValidatedSubscriptionItemHookPayload,
} from "../../modules/subscription/types"
import {
  buildGroupingKey,
  calculateExpirationDate,
  calculateNextBillingDate,
} from "../../modules/subscription/utils/calendar"
import { getSubscriptionPluginOptions } from "../../modules/subscription/utils/plugin-options"
import {
  ACTOR_TYPES,
  type ItemToValidate,
  assertEnum,
  assertOptionalBillingMode,
  assertPlainObjectOrNull,
  assertRequiredString,
  normalizeOptionalString,
  resolveRegionSummary,
  toPlanScheduleSpec,
  validateItemsWithProductConfigs,
} from "./steps/validate-items-and-plans"
import {
  type ValidateSubscriptionOwnershipOutput,
  validateSubscriptionOwnershipStep,
} from "./steps/validate-ownership"

export type UpdateSubscriptionItemInput = {
  product_id?: string | null
  variant_id: string
  quantity: number
  plan_id?: string | null
  item_type?: string | null
  item_config?: Record<string, unknown> | null
  override_unit_price?: number | null
  metadata?: Record<string, unknown> | null
}

export type UpdateSubscriptionWorkflowInput = {
  id: string
  customer_id?: string | null
  actor_type?: ActorType | `${ActorType}` | null
  plan_id?: string
  items?: UpdateSubscriptionItemInput[]
  region_id?: string
  sales_channel_id?: string
  stock_location_id?: string | null
  shipping_option_id?: string | null
  shipping_address_id?: string | null
  shipping_address_snapshot?: Record<string, unknown> | null
  billing_address_id?: string | null
  billing_mode?: BillingModeValue | null
  payment_provider_id?: string | null
  payment_method_id?: string | null
  next_billing_at?: Date | string | null
  end_at?: Date | string | null
  metadata?: Record<string, unknown> | null
}

export type UpdateSubscriptionInput = UpdateSubscriptionWorkflowInput

type PreparedSubscriptionUpdate = {
  subscription: SubscriptionDTO
  existing_plan: SubscriptionPlanDTO | null
  existing_items: SubscriptionItemDTO[]
  should_validate_items: boolean
  hook_input: ValidateSubscriptionItemsHookInput | null
  plan_changed: boolean
  target_plan: SubscriptionPlanDTO | null
  new_items: ValidatedSubscriptionItemHookPayload[] | null
  field_updates: Record<string, unknown>
}

type UpdateSubscriptionCompensationData = {
  previous_subscription: Record<string, unknown>
  old_item_ids: string[]
  new_item_ids: string[]
}

const TERMINAL_STATUSES = new Set<string>([
  SubscriptionStatus.CANCELED,
  SubscriptionStatus.EXPIRED,
  SubscriptionStatus.FAILED,
])

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

async function revertUpdateMutations(
  subscriptionModuleService: SubscriptionModuleService,
  compData: UpdateSubscriptionCompensationData
): Promise<void> {
  if (
    compData.new_item_ids.length > 0 &&
    typeof subscriptionModuleService.deleteSubscriptionItems === "function"
  ) {
    await subscriptionModuleService
      .deleteSubscriptionItems(compData.new_item_ids)
      .catch(() => void 0)
  }
  if (
    compData.old_item_ids.length > 0 &&
    typeof subscriptionModuleService.restoreSubscriptionItems === "function"
  ) {
    await subscriptionModuleService
      .restoreSubscriptionItems(compData.old_item_ids)
      .catch(() => void 0)
  }
  if (Object.keys(compData.previous_subscription).length > 1) {
    const restorePatch: Record<string, unknown> = {
      ...compData.previous_subscription,
    }
    if ("next_billing_at" in restorePatch) {
      restorePatch.next_billing_at = toDateOrNull(
        restorePatch.next_billing_at as Date | string | null | undefined
      )
    }
    if ("end_at" in restorePatch) {
      restorePatch.end_at = toDateOrNull(
        restorePatch.end_at as Date | string | null | undefined
      )
    }
    await subscriptionModuleService
      .updateSubscriptions(restorePatch)
      .catch(() => void 0)
  }
}

export const prepareSubscriptionUpdateStep = createStep(
  "prepare-subscription-update",
  async (
    params: {
      input: UpdateSubscriptionWorkflowInput
      ownership: ValidateSubscriptionOwnershipOutput
    },
    { container }
  ): Promise<StepResponse<PreparedSubscriptionUpdate>> => {
    const { input, ownership } = params
    const { subscription, plan: existingPlan, items: existingItems } = ownership

    if (TERMINAL_STATUSES.has(subscription.status)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot update subscription "${subscription.id}" in status "${subscription.status}"`
      )
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const fieldUpdates: Record<string, unknown> = {}

    if (input.region_id !== undefined) {
      const regionId = assertRequiredString(input.region_id, "region_id")
      const region = await resolveRegionSummary(query, regionId)
      fieldUpdates.region_id = region.id
      fieldUpdates.currency_code = region.currency_code
    }

    if (input.sales_channel_id !== undefined) {
      fieldUpdates.sales_channel_id = assertRequiredString(
        input.sales_channel_id,
        "sales_channel_id"
      )
    }
    if (input.stock_location_id !== undefined) {
      fieldUpdates.stock_location_id = normalizeOptionalString(
        input.stock_location_id,
        "stock_location_id"
      )
    }
    if (input.shipping_option_id !== undefined) {
      fieldUpdates.shipping_option_id = normalizeOptionalString(
        input.shipping_option_id,
        "shipping_option_id"
      )
    }
    if (input.shipping_address_id !== undefined) {
      fieldUpdates.shipping_address_id = normalizeOptionalString(
        input.shipping_address_id,
        "shipping_address_id"
      )
    }
    if (input.shipping_address_snapshot !== undefined) {
      fieldUpdates.shipping_address_snapshot = assertPlainObjectOrNull(
        input.shipping_address_snapshot,
        "shipping_address_snapshot"
      )
    }
    if (input.billing_address_id !== undefined) {
      fieldUpdates.billing_address_id = normalizeOptionalString(
        input.billing_address_id,
        "billing_address_id"
      )
    }
    if (input.billing_mode !== undefined) {
      const validatedBillingMode = assertOptionalBillingMode(input.billing_mode)
      if (!validatedBillingMode) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Invalid billing_mode: cannot be null"
        )
      }
      fieldUpdates.billing_mode = validatedBillingMode
    }
    if (input.payment_provider_id !== undefined) {
      fieldUpdates.payment_provider_id = normalizeOptionalString(
        input.payment_provider_id,
        "payment_provider_id"
      )
    }
    if (input.payment_method_id !== undefined) {
      fieldUpdates.payment_method_id = normalizeOptionalString(
        input.payment_method_id,
        "payment_method_id"
      )
    }
    if (input.metadata !== undefined) {
      fieldUpdates.metadata = assertPlainObjectOrNull(
        input.metadata,
        "metadata"
      )
    }

    const effectiveActorType = input.actor_type
      ? assertEnum<ActorType>(input.actor_type, ACTOR_TYPES, "actor_type")
      : input.customer_id !== undefined && input.customer_id !== null
        ? ActorType.CUSTOMER
        : ActorType.ADMIN

    const hasPlanInput = input.plan_id !== undefined
    const hasItemsInput = input.items !== undefined
    const shouldValidateItems = hasPlanInput || hasItemsInput

    let hookInput: ValidateSubscriptionItemsHookInput | null = null
    let targetPlan: SubscriptionPlanDTO | null = existingPlan
    let planChanged = false
    let newItems: ValidatedSubscriptionItemHookPayload[] | null = null

    if (shouldValidateItems) {
      const targetPlanId = hasPlanInput
        ? assertRequiredString(input.plan_id, "plan_id")
        : normalizeOptionalString(subscription.plan_id, "subscription.plan_id")

      if (!targetPlanId) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Subscription "${subscription.id}" has no plan_id`
        )
      }

      planChanged = targetPlanId !== subscription.plan_id

      let itemsToValidate: ItemToValidate[] = []
      if (hasItemsInput) {
        if (!Array.isArray(input.items) || input.items.length === 0) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Subscription items cannot be empty when updating items"
          )
        }
        itemsToValidate = input.items.map((item, idx) => {
          if (item.plan_id !== undefined && item.plan_id !== null) {
            const itemPlanId = assertRequiredString(
              item.plan_id,
              `items[${idx}].plan_id`
            )
            if (itemPlanId !== targetPlanId) {
              throw new MedusaError(
                MedusaError.Types.INVALID_DATA,
                `items[${idx}].plan_id "${itemPlanId}" does not match subscription plan "${targetPlanId}"`
              )
            }
          }
          return {
            product_id: item.product_id,
            variant_id: item.variant_id,
            quantity: item.quantity,
            plan_id: targetPlanId,
            item_type: item.item_type,
            item_config: item.item_config,
            override_unit_price: item.override_unit_price,
            metadata: item.metadata,
          }
        })
      } else {
        itemsToValidate = existingItems.map((item) => ({
          product_id: item.product_id,
          variant_id: item.variant_id,
          quantity: item.quantity,
          plan_id: targetPlanId,
          item_type: item.item_type,
          item_config: item.item_config,
          override_unit_price:
            item.override_unit_price !== undefined &&
            item.override_unit_price !== null
              ? Number(item.override_unit_price)
              : null,
          metadata: item.metadata,
        }))
      }

      if (itemsToValidate.length > 0) {
        const validated = await validateItemsWithProductConfigs({
          subscriptionModuleService,
          query,
          items: itemsToValidate,
          actorType: effectiveActorType,
          enforceOverridePricePolicy: hasItemsInput,
        })
        targetPlan = validated.plansById[targetPlanId]
        if (hasItemsInput) {
          newItems = validated.normalizedItems
        }

        const effectiveRegionId = String(
          fieldUpdates.region_id ?? subscription.region_id ?? ""
        )
        const effectiveCustomerId = String(
          ownership.customer_id ?? subscription.customer_id ?? ""
        )

        hookInput = {
          items: validated.normalizedItems,
          plan: targetPlan,
          plans: [targetPlan],
          plans_by_id: validated.plansById,
          customer_id: effectiveCustomerId,
          region_id: effectiveRegionId,
          metadata:
            (fieldUpdates.metadata as Record<string, unknown> | null | undefined) ??
            subscription.metadata ??
            null,
        }
      } else {
        const plan = await subscriptionModuleService
          .retrieveSubscriptionPlan(targetPlanId)
          .catch(() => null)
        if (!plan || plan.deleted_at || plan.active !== true) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            `Subscription plan "${targetPlanId}" is missing or inactive`
          )
        }
        targetPlan = plan
      }

      if (planChanged && targetPlan) {
        const planSpec = toPlanScheduleSpec(
          targetPlan,
          pluginOptions.default_timezone
        )
        const startMode =
          (subscription.start_mode as StartMode | undefined) ??
          StartMode.SCHEDULED
        const startAt = toDateOrNull(subscription.start_at)
        const lastCycleAt = toDateOrNull(subscription.last_cycle_at)
        const now = new Date()

        fieldUpdates.plan_id = targetPlan.id
        fieldUpdates.grouping_key = buildGroupingKey({
          plan_id: targetPlan.id,
          plan: planSpec,
          start_mode: startMode,
          start_at: startMode === StartMode.SCHEDULED ? startAt : null,
        })

        if (
          subscription.status !== SubscriptionStatus.ON_HOLD &&
          subscription.status !== SubscriptionStatus.PENDING_CANCEL &&
          targetPlan.billing_anchor_mode !== BillingAnchorMode.CUSTOM_HOOK
        ) {
          const baseDate = lastCycleAt ?? startAt ?? now
          fieldUpdates.next_billing_at = calculateNextBillingDate({
            baseDate,
            plan: planSpec,
          })
        }

        if (subscription.status !== SubscriptionStatus.PENDING_CANCEL) {
          if (
            typeof targetPlan.duration_cycles === "number" &&
            targetPlan.billing_anchor_mode !== BillingAnchorMode.CUSTOM_HOOK
          ) {
            fieldUpdates.end_at = calculateExpirationDate(
              startAt ?? lastCycleAt ?? now,
              planSpec
            )
          } else if (
            targetPlan.duration_cycles === null ||
            targetPlan.duration_cycles === undefined
          ) {
            fieldUpdates.end_at = null
          }
        }
      }
    }

    if (input.next_billing_at !== undefined) {
      if (effectiveActorType !== ActorType.ADMIN) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Only admin actors can directly override next_billing_at"
        )
      }
      if (input.next_billing_at === null) {
        fieldUpdates.next_billing_at = null
      } else {
        const parsedNext = toDateOrNull(input.next_billing_at)
        if (!parsedNext) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Invalid next_billing_at date"
          )
        }
        fieldUpdates.next_billing_at = parsedNext
      }
    }

    if (input.end_at !== undefined) {
      if (effectiveActorType !== ActorType.ADMIN) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Only admin actors can directly override end_at"
        )
      }
      if (input.end_at === null) {
        fieldUpdates.end_at = null
      } else {
        const parsedEnd = toDateOrNull(input.end_at)
        if (!parsedEnd) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Invalid end_at date"
          )
        }
        fieldUpdates.end_at = parsedEnd
      }
    }

    return new StepResponse({
      subscription,
      existing_plan: existingPlan,
      existing_items: existingItems,
      should_validate_items: shouldValidateItems && hookInput !== null,
      hook_input: hookInput,
      plan_changed: planChanged,
      target_plan: targetPlan,
      new_items: newItems,
      field_updates: fieldUpdates,
    })
  }
)

export const applySubscriptionUpdateStep = createStep(
  "apply-subscription-update",
  async (
    params: {
      prepared: PreparedSubscriptionUpdate
      hook_result?: unknown
    },
    { container }
  ): Promise<StepResponse<SubscriptionDTO, UpdateSubscriptionCompensationData>> => {
    const { prepared } = params
    const { subscription, existing_items: existingItems, new_items: newItems } =
      prepared
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const previousSnapshot: Record<string, unknown> = {
      id: subscription.id,
    }
    for (const key of Object.keys(prepared.field_updates)) {
      previousSnapshot[key] = (subscription as Record<string, unknown>)[key] ?? null
    }

    let subscriptionUpdated = false
    const oldItemIds: string[] = []
    const newItemIds: string[] = []

    try {
      if (Object.keys(prepared.field_updates).length > 0) {
        await subscriptionModuleService.updateSubscriptions({
          id: subscription.id,
          ...prepared.field_updates,
        })
        subscriptionUpdated = true
      }

      if (newItems && newItems.length > 0) {
        const candidateOldIds = existingItems
          .map((oldItem) => oldItem?.id)
          .filter((id): id is string => Boolean(id))

        if (candidateOldIds.length > 0) {
          await subscriptionModuleService.softDeleteSubscriptionItems(
            candidateOldIds
          )
          oldItemIds.push(...candidateOldIds)
        }

        const createdRaw =
          await subscriptionModuleService.createSubscriptionItems(
            newItems.map((item) => ({
              subscription_id: subscription.id,
              product_id: item.product_id,
              variant_id: item.variant_id,
              quantity: item.quantity,
              item_type: item.item_type,
              item_config: item.item_config ?? null,
              override_unit_price: item.override_unit_price ?? null,
              metadata: item.metadata ?? null,
            }))
          )
        const createdList = (
          Array.isArray(createdRaw) ? createdRaw : [createdRaw]
        ) as SubscriptionItemDTO[]
        for (const createdItem of createdList) {
          if (createdItem?.id) {
            newItemIds.push(createdItem.id)
          }
        }
      }
    } catch (err) {
      await revertUpdateMutations(subscriptionModuleService, {
        previous_subscription: subscriptionUpdated
          ? previousSnapshot
          : { id: subscription.id },
        old_item_ids: oldItemIds,
        new_item_ids: newItemIds,
      })
      throw err
    }

    const hydrated = (await subscriptionModuleService.retrieveSubscription(
      subscription.id,
      { relations: ["plan", "items"] }
    )) as SubscriptionDTO & { items?: SubscriptionItemDTO[] }
    if (Array.isArray(hydrated.items)) {
      hydrated.items = hydrated.items.filter((i) => !i.deleted_at)
    }

    return new StepResponse(hydrated, {
      previous_subscription: previousSnapshot,
      old_item_ids: oldItemIds,
      new_item_ids: newItemIds,
    })
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    await revertUpdateMutations(subscriptionModuleService, compData)
  }
)

export const updateSubscriptionWorkflow = createWorkflow(
  "update-subscription",
  function (input: UpdateSubscriptionWorkflowInput) {
    const ownershipInput = transform({ input }, function (data) {
      return {
        subscription_id: data.input.id,
        customer_id: data.input.customer_id,
        actor_type: data.input.actor_type,
      }
    })

    const ownership = validateSubscriptionOwnershipStep(ownershipInput)

    const prepareInput = transform(
      { input, ownership },
      function (data) {
        return {
          input: data.input,
          ownership: data.ownership,
        }
      }
    )

    const prepared = prepareSubscriptionUpdateStep(prepareInput)

    const validateHookBox = when(
      "update-subscription-validate-items-hook",
      { prepared },
      function (data) {
        return data.prepared.should_validate_items === true
      }
    ).then(function () {
      const hookInput = transform(
        { prepared },
        function (data): ValidateSubscriptionItemsHookInput {
          return data.prepared.hook_input!
        }
      )
      const validateSubscriptionItems = createHook(
        "validateSubscriptionItems",
        hookInput
      )
      return {
        result: validateSubscriptionItems.getResult(),
        hooks: [validateSubscriptionItems] as const,
      }
    })

    const applyInput = transform(
      { prepared, validateHookBox },
      function (data) {
        return {
          prepared: data.prepared,
          hook_result: data.validateHookBox
            ? data.validateHookBox.result
            : undefined,
        }
      }
    )

    const updatedSubscription = applySubscriptionUpdateStep(applyInput)

    return new WorkflowResponse(updatedSubscription, {
      hooks: [validateHookBox.hooks[0]] as const,
    })
  }
)

export default updateSubscriptionWorkflow
