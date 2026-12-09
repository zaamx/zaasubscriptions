import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  ActorType,
  BillingAnchorMode,
  BillingMode,
  type BillingModeValue,
  PricingMode,
  type ProductSubscriptionConfigDTO,
  StartMode,
  type SubscriptionPlanDTO,
  type ValidatedSubscriptionItemHookPayload,
} from "../../../modules/subscription/types"
import {
  type PlanScheduleSpec,
  type StartModeValue,
  buildGroupingKey,
  calculateInitialSchedule,
} from "../../../modules/subscription/utils/calendar"
import {
  type ResolvedSubscriptionPluginOptions,
  getSubscriptionPluginOptions,
} from "../../../modules/subscription/utils/plugin-options"

export type CreateSubscriptionItemInput = {
  product_id?: string | null
  variant_id: string
  quantity: number
  plan_id: string
  item_type?: string | null
  item_config?: Record<string, unknown> | null
  override_unit_price?: number | null
  metadata?: Record<string, unknown> | null
}

export type CreateSubscriptionsWorkflowInput = {
  customer_id: string
  created_by_actor_type: ActorType | `${ActorType}`
  created_by_actor_id: string
  region_id: string
  sales_channel_id: string
  stock_location_id?: string | null
  shipping_option_id?: string | null
  shipping_address_id?: string | null
  shipping_address_snapshot?: Record<string, unknown> | null
  billing_address_id?: string | null
  billing_mode?: BillingModeValue | null
  payment_provider_id?: string | null
  payment_method_id?: string | null
  start_mode: StartModeValue
  start_at?: Date | string | null
  items: CreateSubscriptionItemInput[]
  metadata?: Record<string, unknown> | null
}

export type SubscriptionGroupPlanSpec = {
  grouping_key: string
  plan_id: string
  plan: SubscriptionPlanDTO
  billing_mode: BillingMode
  start_at: Date
  next_billing_at: Date
  end_at: Date | null
  items: ValidatedSubscriptionItemHookPayload[]
}

export type ValidateItemsAndPlansOutput = {
  customer: {
    id: string
    email: string | null
  }
  region: {
    id: string
    currency_code: string
  }
  created_by_actor_type: ActorType
  created_by_actor_id: string
  sales_channel_id: string
  stock_location_id: string | null
  shipping_option_id: string | null
  shipping_address_id: string | null
  shipping_address_snapshot: Record<string, unknown> | null
  billing_address_id: string | null
  payment_provider_id: string | null
  payment_method_id: string | null
  start_mode: StartMode
  metadata: Record<string, unknown> | null
  normalized_items: ValidatedSubscriptionItemHookPayload[]
  plans: SubscriptionPlanDTO[]
  plans_by_id: Record<string, SubscriptionPlanDTO>
  groups: SubscriptionGroupPlanSpec[]
  plugin_options: ResolvedSubscriptionPluginOptions
}

export type ItemToValidate = {
  product_id?: string | null
  variant_id: string
  quantity: number
  plan_id: string
  item_type?: string | null
  item_config?: Record<string, unknown> | null
  override_unit_price?: number | null
  metadata?: Record<string, unknown> | null
}

export const ACTOR_TYPES = new Set<string>(Object.values(ActorType))
const START_MODES = new Set<string>(Object.values(StartMode))
const BILLING_MODES = new Set<string>(Object.values(BillingMode))

export function assertRequiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected a non-empty string`
    )
  }
  return value.trim()
}

export function normalizeOptionalString(
  value: unknown,
  field: string
): string | null {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== "string") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected a string or null`
    )
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function assertEnum<T extends string>(
  value: unknown,
  allowed: Set<string>,
  field: string
): T {
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: "${String(value)}"`
    )
  }
  return value as T
}

export function assertPlainObjectOrNull(
  value: unknown,
  field: string
): Record<string, unknown> | null {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected a plain object or null`
    )
  }
  return value as Record<string, unknown>
}

export function parseOptionalValidDate(
  value: unknown,
  field: string
): Date | null {
  if (value === undefined || value === null) {
    return null
  }
  const date =
    value instanceof Date ? new Date(value.getTime()) : new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected a valid Date`
    )
  }
  return date
}

export function assertOptionalBillingMode(
  value: unknown
): BillingMode | null {
  if (value === undefined || value === null) {
    return null
  }
  return assertEnum<BillingMode>(value, BILLING_MODES, "billing_mode")
}

export function toPlanScheduleSpec(
  plan: SubscriptionPlanDTO,
  defaultTimezone: string
): PlanScheduleSpec {
  return {
    id: plan.id,
    interval_unit: plan.interval_unit,
    interval_count: plan.interval_count,
    duration_cycles: plan.duration_cycles,
    billing_anchor_mode: plan.billing_anchor_mode,
    anchor_day: plan.anchor_day,
    anchor_month: plan.anchor_month,
    anchor_cutoff_days: plan.anchor_cutoff_days,
    timezone: plan.timezone || defaultTimezone || "UTC",
  }
}

function extractAssignedPlanMap(
  config: ProductSubscriptionConfigDTO
): Map<string, SubscriptionPlanDTO | null> {
  const map = new Map<string, SubscriptionPlanDTO | null>()
  if (!Array.isArray(config.plans)) {
    return map
  }
  for (const entry of config.plans as Array<string | SubscriptionPlanDTO>) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      map.set(entry.trim(), null)
    } else if (entry && typeof entry === "object" && typeof entry.id === "string") {
      map.set(entry.id, entry)
    }
  }
  return map
}

export async function validateItemsWithProductConfigs(params: {
  subscriptionModuleService: SubscriptionModuleService
  query: {
    graph: (args: {
      entity: string
      fields: string[]
      filters?: Record<string, unknown>
    }) => Promise<{ data?: any[] }>
  }
  items: ItemToValidate[]
  actorType?: ActorType | null
  enforceOverridePricePolicy?: boolean
}): Promise<{
  normalizedItems: ValidatedSubscriptionItemHookPayload[]
  plans: SubscriptionPlanDTO[]
  plansById: Record<string, SubscriptionPlanDTO>
}> {
  const {
    subscriptionModuleService,
    query,
    items,
    actorType,
    enforceOverridePricePolicy = true,
  } = params

  if (!Array.isArray(items) || items.length === 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "At least one subscription item is required"
    )
  }

  const parsedItems = items.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid items[${index}]: expected an object`
      )
    }

    const variantId = assertRequiredString(
      raw.variant_id,
      `items[${index}].variant_id`
    )
    const planId = assertRequiredString(raw.plan_id, `items[${index}].plan_id`)
    const suppliedProductId = normalizeOptionalString(
      raw.product_id,
      `items[${index}].product_id`
    )

    if (
      typeof raw.quantity !== "number" ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity < 1
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid items[${index}].quantity: expected an integer >= 1`
      )
    }

    let itemType = "standard"
    if (raw.item_type !== undefined && raw.item_type !== null) {
      itemType = assertRequiredString(
        raw.item_type,
        `items[${index}].item_type`
      )
    }

    let overrideUnitPrice: number | null = null
    if (
      raw.override_unit_price !== undefined &&
      raw.override_unit_price !== null
    ) {
      if (enforceOverridePricePolicy && actorType === ActorType.CUSTOMER) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Customers are not allowed to specify override_unit_price"
        )
      }
      if (
        typeof raw.override_unit_price !== "number" ||
        !Number.isFinite(raw.override_unit_price) ||
        raw.override_unit_price < 0
      ) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Invalid items[${index}].override_unit_price: expected a finite number >= 0`
        )
      }
      overrideUnitPrice = raw.override_unit_price
    }

    const itemConfig = assertPlainObjectOrNull(
      raw.item_config,
      `items[${index}].item_config`
    )
    const metadata = assertPlainObjectOrNull(
      raw.metadata,
      `items[${index}].metadata`
    )

    return {
      supplied_product_id: suppliedProductId,
      variant_id: variantId,
      quantity: raw.quantity,
      plan_id: planId,
      item_type: itemType,
      item_config: itemConfig,
      override_unit_price: overrideUnitPrice,
      metadata,
    }
  })

  const uniqueVariantIds = Array.from(
    new Set(parsedItems.map((i) => i.variant_id))
  )
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: ["id", "product_id", "title"],
    filters: { id: uniqueVariantIds },
  })

  const variantById = new Map<
    string,
    { id: string; product_id?: string | null; title?: string | null }
  >()
  for (const variant of variants ?? []) {
    if (variant?.id) {
      variantById.set(variant.id, variant)
    }
  }

  const normalizedItems: ValidatedSubscriptionItemHookPayload[] = []
  const productIdsSet = new Set<string>()
  const planIdsSet = new Set<string>()

  for (let i = 0; i < parsedItems.length; i += 1) {
    const item = parsedItems[i]
    const variant = variantById.get(item.variant_id)
    if (!variant) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Product variant "${item.variant_id}" was not found`
      )
    }
    const resolvedProductId = normalizeOptionalString(
      variant.product_id,
      `variant[${variant.id}].product_id`
    )
    if (!resolvedProductId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Product variant "${item.variant_id}" has no associated product_id`
      )
    }
    if (
      item.supplied_product_id &&
      item.supplied_product_id !== resolvedProductId
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `items[${i}].product_id "${item.supplied_product_id}" does not match variant "${item.variant_id}" product "${resolvedProductId}"`
      )
    }

    productIdsSet.add(resolvedProductId)
    planIdsSet.add(item.plan_id)

    normalizedItems.push({
      product_id: resolvedProductId,
      variant_id: item.variant_id,
      quantity: item.quantity,
      plan_id: item.plan_id,
      item_type: item.item_type,
      item_config: item.item_config,
      override_unit_price: item.override_unit_price,
      metadata: item.metadata,
    })
  }

  const productIds = Array.from(productIdsSet)
  const planIds = Array.from(planIdsSet)

  const configs =
    await subscriptionModuleService.listProductSubscriptionConfigs(
      { product_id: productIds },
      { relations: ["plans"] }
    )
  const configByProductId = new Map<string, ProductSubscriptionConfigDTO>()
  for (const cfg of configs ?? []) {
    if (cfg?.product_id) {
      configByProductId.set(
        cfg.product_id,
        cfg as unknown as ProductSubscriptionConfigDTO
      )
    }
  }

  const planRows = await subscriptionModuleService.listSubscriptionPlans({
    id: planIds,
  })
  const plansMap = new Map<string, SubscriptionPlanDTO>()
  for (const plan of planRows ?? []) {
    if (plan?.id && !plan.deleted_at) {
      plansMap.set(plan.id, plan)
    }
  }

  for (const item of normalizedItems) {
    const config = configByProductId.get(item.product_id)
    if (!config || config.is_subscribable !== true) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Product "${item.product_id}" is not subscribable`
      )
    }

    const assignedPlans = extractAssignedPlanMap(config)
    if (!assignedPlans.has(item.plan_id)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription plan "${item.plan_id}" is not assigned to product "${item.product_id}"`
      )
    }

    if (
      config.variant_plans &&
      typeof config.variant_plans === "object" &&
      !Array.isArray(config.variant_plans) &&
      Object.prototype.hasOwnProperty.call(
        config.variant_plans,
        item.variant_id
      )
    ) {
      const allowed = config.variant_plans[item.variant_id]
      if (!Array.isArray(allowed) || allowed.length === 0) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Product variant "${item.variant_id}" is not eligible for subscriptions`
        )
      }
      if (!allowed.includes(item.plan_id)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Subscription plan "${item.plan_id}" is not allowed for product variant "${item.variant_id}"`
        )
      }
    }

    const resolvedPlan =
      plansMap.get(item.plan_id) ?? assignedPlans.get(item.plan_id) ?? null
    if (!resolvedPlan || resolvedPlan.deleted_at || resolvedPlan.active !== true) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription plan "${item.plan_id}" is missing or inactive`
      )
    }
    if (
      enforceOverridePricePolicy &&
      item.override_unit_price !== undefined &&
      item.override_unit_price !== null &&
      resolvedPlan.pricing_mode !== PricingMode.FIXED_OVERRIDE
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `override_unit_price is only allowed when plan "${resolvedPlan.id}" uses pricing_mode "fixed_override"`
      )
    }
    plansMap.set(item.plan_id, resolvedPlan)
  }

  const plans = planIds.map((id) => plansMap.get(id)!)
  const plansById: Record<string, SubscriptionPlanDTO> = {}
  for (const plan of plans) {
    plansById[plan.id] = plan
  }

  return {
    normalizedItems,
    plans,
    plansById,
  }
}

export async function resolveRegionSummary(
  query: {
    graph: (args: {
      entity: string
      fields: string[]
      filters?: Record<string, unknown>
    }) => Promise<{ data?: any[] }>
  },
  regionId: string
): Promise<{ id: string; currency_code: string }> {
  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
    filters: { id: regionId },
  })
  const region = regions?.[0]
  if (!region) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Region "${regionId}" was not found`
    )
  }
  const currencyCode = normalizeOptionalString(
    region.currency_code,
    "region.currency_code"
  )
  if (!currencyCode) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Region "${regionId}" has no currency_code`
    )
  }
  return {
    id: region.id,
    currency_code: currencyCode.toLowerCase(),
  }
}

/**
 * Validates customer, region, product variants, `ProductSubscriptionConfig.is_subscribable`,
 * assigned active plans, and groups items by `grouping_key` (with initial schedule math).
 */
export const validateItemsAndPlansStep = createStep(
  "validate-subscription-items-and-plans",
  async (
    input: CreateSubscriptionsWorkflowInput,
    { container }
  ): Promise<StepResponse<ValidateItemsAndPlansOutput>> => {
    const customerId = assertRequiredString(input.customer_id, "customer_id")
    const actorType = assertEnum<ActorType>(
      input.created_by_actor_type,
      ACTOR_TYPES,
      "created_by_actor_type"
    )
    const actorId = assertRequiredString(
      input.created_by_actor_id,
      "created_by_actor_id"
    )
    const regionId = assertRequiredString(input.region_id, "region_id")
    const salesChannelId = assertRequiredString(
      input.sales_channel_id,
      "sales_channel_id"
    )
    const startMode = assertEnum<StartMode>(
      input.start_mode,
      START_MODES,
      "start_mode"
    )
    const parsedStartAt = parseOptionalValidDate(input.start_at, "start_at")
    const requestedBillingMode = assertOptionalBillingMode(input.billing_mode)

    const stockLocationId = normalizeOptionalString(
      input.stock_location_id,
      "stock_location_id"
    )
    const shippingOptionId = normalizeOptionalString(
      input.shipping_option_id,
      "shipping_option_id"
    )
    const shippingAddressId = normalizeOptionalString(
      input.shipping_address_id,
      "shipping_address_id"
    )
    const shippingAddressSnapshot = assertPlainObjectOrNull(
      input.shipping_address_snapshot,
      "shipping_address_snapshot"
    )
    const billingAddressId = normalizeOptionalString(
      input.billing_address_id,
      "billing_address_id"
    )
    const paymentProviderId = normalizeOptionalString(
      input.payment_provider_id,
      "payment_provider_id"
    )
    const paymentMethodId = normalizeOptionalString(
      input.payment_method_id,
      "payment_method_id"
    )
    const metadata = assertPlainObjectOrNull(input.metadata, "metadata")

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const { data: customers } = await query.graph({
      entity: "customer",
      fields: ["id", "email"],
      filters: { id: customerId },
    })
    const customer = customers?.[0]
    if (!customer) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Customer "${customerId}" was not found`
      )
    }

    const region = await resolveRegionSummary(query, regionId)

    const { normalizedItems, plans, plansById } =
      await validateItemsWithProductConfigs({
        subscriptionModuleService,
        query,
        items: input.items,
        actorType,
      })

    const now = new Date()
    const groupingStartAt =
      startMode === StartMode.SCHEDULED ? parsedStartAt : null
    const groupsByKey = new Map<string, SubscriptionGroupPlanSpec>()

    for (const item of normalizedItems) {
      const plan = plansById[item.plan_id]
      const planSpec = toPlanScheduleSpec(plan, pluginOptions.default_timezone)
      const groupingKey = buildGroupingKey({
        plan_id: plan.id,
        plan: planSpec,
        start_mode: startMode,
        start_at: groupingStartAt,
      })

      let group = groupsByKey.get(groupingKey)
      if (!group) {
        let schedule: ReturnType<typeof calculateInitialSchedule>
        try {
          if (planSpec.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK) {
            if (startMode === StartMode.IMMEDIATE) {
              schedule = {
                start_at: new Date(now.getTime()),
                next_billing_at: new Date(now.getTime()),
                end_at: null,
                generate_immediately: true,
              }
            } else {
              if (!groupingStartAt) {
                throw new Error(
                  `Plan "${plan.id}" uses billing_anchor_mode "custom_hook" and requires an explicit start_at when start_mode is "scheduled"`
                )
              }
              schedule = {
                start_at: new Date(groupingStartAt.getTime()),
                next_billing_at: new Date(groupingStartAt.getTime()),
                end_at: null,
                generate_immediately: false,
              }
            }
          } else {
            schedule = calculateInitialSchedule({
              now,
              start_mode: startMode,
              start_at: groupingStartAt,
              plan: planSpec,
            })
          }
        } catch (err) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            err instanceof Error
              ? err.message
              : `Invalid schedule configuration for plan "${plan.id}"`
          )
        }

        const effectiveBillingMode: BillingMode =
          requestedBillingMode ??
          ((plan.default_billing_mode as BillingMode | undefined) ||
            (pluginOptions.default_billing_mode as BillingMode))

        group = {
          grouping_key: groupingKey,
          plan_id: plan.id,
          plan,
          billing_mode: effectiveBillingMode,
          start_at: schedule.start_at,
          next_billing_at: schedule.next_billing_at,
          end_at: schedule.end_at,
          items: [],
        }
        groupsByKey.set(groupingKey, group)
      }

      group.items.push(item)
    }

    return new StepResponse({
      customer: {
        id: customer.id,
        email: customer.email ?? null,
      },
      region,
      created_by_actor_type: actorType,
      created_by_actor_id: actorId,
      sales_channel_id: salesChannelId,
      stock_location_id: stockLocationId,
      shipping_option_id: shippingOptionId,
      shipping_address_id: shippingAddressId,
      shipping_address_snapshot: shippingAddressSnapshot,
      billing_address_id: billingAddressId,
      payment_provider_id: paymentProviderId,
      payment_method_id: paymentMethodId,
      start_mode: startMode,
      metadata,
      normalized_items: normalizedItems,
      plans,
      plans_by_id: plansById,
      groups: Array.from(groupsByKey.values()),
      plugin_options: pluginOptions,
    })
  }
)
