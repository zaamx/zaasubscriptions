import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { DateTime } from "luxon"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  BillingAnchorMode,
  BillingMode,
  type BillingModeValue,
  IntervalUnit,
  PlanScope,
  PricingMode,
  type ProductSubscriptionConfigDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import type {
  BillingAnchorModeValue,
  IntervalUnitValue,
} from "../../../modules/subscription/utils/calendar"

export type PlanScopeValue = PlanScope | `${PlanScope}`
export type PricingModeValue = PricingMode | `${PricingMode}`

export type CreateSubscriptionPlanInput = {
  name: string
  code: string
  active?: boolean
  scope?: PlanScopeValue
  interval_unit: IntervalUnitValue
  interval_count?: number
  duration_cycles?: number | null
  billing_anchor_mode?: BillingAnchorModeValue
  anchor_day?: number | null
  anchor_month?: number | null
  anchor_cutoff_days?: number
  timezone?: string
  pricing_mode?: PricingModeValue
  discount_pct?: number | null
  default_billing_mode?: BillingModeValue
  grace_days?: number
  max_skipped_cycles?: number | null
  metadata?: Record<string, unknown> | null
}

export type UpdateSubscriptionPlanInput = {
  name?: string
  code?: string
  active?: boolean
  scope?: PlanScopeValue
  interval_unit?: IntervalUnitValue
  interval_count?: number
  duration_cycles?: number | null
  billing_anchor_mode?: BillingAnchorModeValue
  anchor_day?: number | null
  anchor_month?: number | null
  anchor_cutoff_days?: number
  timezone?: string
  pricing_mode?: PricingModeValue
  discount_pct?: number | null
  default_billing_mode?: BillingModeValue
  grace_days?: number
  max_skipped_cycles?: number | null
  metadata?: Record<string, unknown> | null
}

export type UpdateSubscriptionPlanWorkflowInput = {
  id: string
} & UpdateSubscriptionPlanInput

export type DeleteSubscriptionPlanInput = {
  id: string
}

export type DeleteSubscriptionPlanResult = {
  id: string
  deleted: boolean
}

export type UpsertProductSubscriptionConfigInput = {
  product_id: string
  is_subscribable: boolean
  subscription_only?: boolean
  default_plan_id?: string | null
  plan_ids: string[]
  variant_plans?: Record<string, string[]> | null
  valid_variant_ids?: string[]
  metadata?: Record<string, unknown> | null
}

export type UpsertProductSubscriptionConfigStepOutput = {
  config: ProductSubscriptionConfigDTO
  created: boolean
}

type PlanSnapshot = {
  id: string
  name: string
  code: string
  active: boolean
  scope: PlanScope
  interval_unit: IntervalUnit
  interval_count: number
  duration_cycles: number | null
  billing_anchor_mode: BillingAnchorMode
  anchor_day: number | null
  anchor_month: number | null
  anchor_cutoff_days: number
  timezone: string
  pricing_mode: PricingMode
  discount_pct: number | null
  default_billing_mode: BillingMode
  grace_days: number
  max_skipped_cycles: number | null
  metadata: Record<string, unknown> | null
}

type NormalizedPlanData = Omit<PlanSnapshot, "id">

type UpsertCompensationData =
  | { created: true; id: string }
  | {
      created: false
      previous: {
        id: string
        product_id: string
        is_subscribable: boolean
        subscription_only: boolean
        default_plan_id: string | null
        variant_plans: Record<string, string[]> | null
        metadata: Record<string, unknown> | null
        plans: string[]
      }
    }

const BLOCKING_SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
  SubscriptionStatus.PENDING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PENDING_PAYMENT,
  SubscriptionStatus.ON_HOLD,
  SubscriptionStatus.PENDING_CANCEL,
]

const PLAN_SCOPES = new Set<string>(Object.values(PlanScope))
const INTERVAL_UNITS = new Set<string>(Object.values(IntervalUnit))
const BILLING_ANCHOR_MODES = new Set<string>(Object.values(BillingAnchorMode))
const PRICING_MODES = new Set<string>(Object.values(PricingMode))
const BILLING_MODES = new Set<string>(Object.values(BillingMode))

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected a non-empty string`
    )
  }
  return value.trim()
}

function assertEnumValue<T extends string>(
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

function assertIntMin(value: unknown, min: number, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected an integer >= ${min}, got ${String(value)}`
    )
  }
  return value
}

function assertIntInRange(
  value: unknown,
  min: number,
  max: number,
  field: string
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid ${field}: expected an integer between ${min} and ${max}, got ${String(value)}`
    )
  }
  return value
}

function assertValidTimezone(value: unknown): string {
  const tz = assertNonEmptyString(value, "timezone")
  const zoned = DateTime.now().setZone(tz)
  if (!zoned.isValid) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid timezone "${tz}": ${zoned.invalidReason ?? "unsupported zone"}`
    )
  }
  return tz
}

function assertValidDiscountPct(
  value: unknown,
  required: boolean
): number | null {
  if (value === null || value === undefined) {
    if (required) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        'discount_pct is required when pricing_mode is "catalog_discount"'
      )
    }
    return null
  }
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 100
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid discount_pct: expected a number between 0 and 100, got ${String(value)}`
    )
  }
  return value
}

function assertValidMetadata(
  value: unknown
): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid metadata: expected a plain object or null"
    )
  }
  return value as Record<string, unknown>
}

function validateAndNormalizePlan(data: {
  name: unknown
  code: unknown
  active: unknown
  scope: unknown
  interval_unit: unknown
  interval_count: unknown
  duration_cycles: unknown
  billing_anchor_mode: unknown
  anchor_day: unknown
  anchor_month: unknown
  anchor_cutoff_days: unknown
  timezone: unknown
  pricing_mode: unknown
  discount_pct: unknown
  default_billing_mode: unknown
  grace_days: unknown
  max_skipped_cycles: unknown
  metadata: unknown
}): NormalizedPlanData {
  const name = assertNonEmptyString(data.name, "name")
  const code = assertNonEmptyString(data.code, "code")

  if (typeof data.active !== "boolean") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid active: expected a boolean"
    )
  }

  const scope = assertEnumValue<PlanScope>(data.scope, PLAN_SCOPES, "scope")
  const interval_unit = assertEnumValue<IntervalUnit>(
    data.interval_unit,
    INTERVAL_UNITS,
    "interval_unit"
  )
  const interval_count = assertIntMin(data.interval_count, 1, "interval_count")

  const duration_cycles =
    data.duration_cycles === null || data.duration_cycles === undefined
      ? null
      : assertIntMin(data.duration_cycles, 1, "duration_cycles")

  const billing_anchor_mode = assertEnumValue<BillingAnchorMode>(
    data.billing_anchor_mode,
    BILLING_ANCHOR_MODES,
    "billing_anchor_mode"
  )

  let anchor_day: number | null =
    data.anchor_day === undefined ? null : (data.anchor_day as number | null)
  let anchor_month: number | null =
    data.anchor_month === undefined
      ? null
      : (data.anchor_month as number | null)

  if (billing_anchor_mode === BillingAnchorMode.FIXED_MONTH_DAY) {
    anchor_day = assertIntInRange(data.anchor_day, 1, 31, "anchor_day")
  } else if (billing_anchor_mode === BillingAnchorMode.FIXED_WEEKDAY) {
    anchor_day = assertIntInRange(data.anchor_day, 1, 7, "anchor_day")
  } else if (billing_anchor_mode === BillingAnchorMode.FIXED_YEAR_DATE) {
    anchor_month = assertIntInRange(data.anchor_month, 1, 12, "anchor_month")
    anchor_day = assertIntInRange(data.anchor_day, 1, 31, "anchor_day")
  } else {
    if (anchor_day !== null) {
      assertIntInRange(anchor_day, 1, 31, "anchor_day")
    }
    if (anchor_month !== null) {
      assertIntInRange(anchor_month, 1, 12, "anchor_month")
    }
  }

  const anchor_cutoff_days = assertIntMin(
    data.anchor_cutoff_days,
    0,
    "anchor_cutoff_days"
  )
  const timezone = assertValidTimezone(data.timezone)

  const pricing_mode = assertEnumValue<PricingMode>(
    data.pricing_mode,
    PRICING_MODES,
    "pricing_mode"
  )
  const discount_pct = assertValidDiscountPct(
    data.discount_pct,
    pricing_mode === PricingMode.CATALOG_DISCOUNT
  )

  const default_billing_mode = assertEnumValue<BillingMode>(
    data.default_billing_mode,
    BILLING_MODES,
    "default_billing_mode"
  )
  const grace_days = assertIntMin(data.grace_days, 0, "grace_days")

  const max_skipped_cycles =
    data.max_skipped_cycles === null || data.max_skipped_cycles === undefined
      ? null
      : assertIntMin(data.max_skipped_cycles, 1, "max_skipped_cycles")

  const metadata = assertValidMetadata(data.metadata)

  return {
    name,
    code,
    active: data.active,
    scope,
    interval_unit,
    interval_count,
    duration_cycles,
    billing_anchor_mode,
    anchor_day,
    anchor_month,
    anchor_cutoff_days,
    timezone,
    pricing_mode,
    discount_pct,
    default_billing_mode,
    grace_days,
    max_skipped_cycles,
    metadata,
  }
}

function toPlanSnapshot(plan: SubscriptionPlanDTO): PlanSnapshot {
  return {
    id: plan.id,
    name: plan.name,
    code: plan.code,
    active: plan.active,
    scope: plan.scope as PlanScope,
    interval_unit: plan.interval_unit as IntervalUnit,
    interval_count: plan.interval_count,
    duration_cycles: plan.duration_cycles ?? null,
    billing_anchor_mode: plan.billing_anchor_mode as BillingAnchorMode,
    anchor_day: plan.anchor_day ?? null,
    anchor_month: plan.anchor_month ?? null,
    anchor_cutoff_days: plan.anchor_cutoff_days,
    timezone: plan.timezone,
    pricing_mode: plan.pricing_mode as PricingMode,
    discount_pct: plan.discount_pct ?? null,
    default_billing_mode: plan.default_billing_mode as BillingMode,
    grace_days: plan.grace_days,
    max_skipped_cycles: plan.max_skipped_cycles ?? null,
    metadata: plan.metadata ?? null,
  }
}

async function assertPlanCodeAvailable(
  service: SubscriptionModuleService,
  code: string,
  excludePlanId?: string
): Promise<void> {
  const existing = await service.listSubscriptionPlans({ code })
  const conflict = existing.find((plan) => plan.id !== excludePlanId)
  if (conflict) {
    throw new MedusaError(
      MedusaError.Types.DUPLICATE_ERROR,
      `Subscription plan with code "${code}" already exists`
    )
  }
}

function extractAssignedPlanIds(
  config: Pick<ProductSubscriptionConfigDTO, "plans"> | { plans?: unknown }
): string[] {
  if (!Array.isArray(config.plans)) {
    return []
  }
  return config.plans
    .map((entry) => (typeof entry === "string" ? entry : entry?.id))
    .filter((id): id is string => typeof id === "string" && id.length > 0)
}

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"])

function cloneVariantPlans(value: unknown): Record<string, string[]> | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value instanceof Date
  ) {
    return null
  }
  const cloned: Record<string, string[]> = {}
  for (const [variantId, planIds] of Object.entries(
    value as Record<string, unknown>
  )) {
    if (FORBIDDEN_OBJECT_KEYS.has(variantId)) {
      continue
    }
    if (Array.isArray(planIds)) {
      cloned[variantId] = planIds.filter(
        (id): id is string => typeof id === "string"
      )
    }
  }
  return cloned
}

function normalizeVariantPlans(
  value: unknown,
  assignedPlanIds: string[],
  validVariantIds: string[] | undefined,
  productId: string
): Record<string, string[]> | null {
  if (value === null) {
    return null
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value instanceof Date
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid variant_plans: expected a plain object mapping variant_id to plan ID arrays, or null"
    )
  }

  const assignedPlanSet = new Set(assignedPlanIds)
  const validVariantSet =
    validVariantIds !== undefined ? new Set(validVariantIds) : null
  const normalized: Record<string, string[]> = {}

  for (const [rawVariantId, rawPlanIds] of Object.entries(
    value as Record<string, unknown>
  )) {
    const variantId = assertNonEmptyString(rawVariantId, "variant_plans key")
    if (FORBIDDEN_OBJECT_KEYS.has(variantId)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid variant_plans key "${variantId}"`
      )
    }
    if (validVariantSet !== null && !validVariantSet.has(variantId)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Variant "${variantId}" in variant_plans does not belong to product "${productId}"`
      )
    }
    if (!Array.isArray(rawPlanIds)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid variant_plans["${variantId}"]: expected an array of plan IDs`
      )
    }

    const seen = new Set<string>()
    const deduped: string[] = []
    for (const rawPlanId of rawPlanIds) {
      const planId = assertNonEmptyString(
        rawPlanId,
        `variant_plans["${variantId}"][]`
      )
      if (!assignedPlanSet.has(planId)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Plan "${planId}" in variant_plans["${variantId}"] must be included in plan_ids`
        )
      }
      if (!seen.has(planId)) {
        seen.add(planId)
        deduped.push(planId)
      }
    }

    normalized[variantId] = deduped
  }

  return normalized
}

function pruneVariantPlans(
  existingVariantPlans: unknown,
  assignedPlanIds: string[]
): Record<string, string[]> | null {
  if (
    !existingVariantPlans ||
    typeof existingVariantPlans !== "object" ||
    Array.isArray(existingVariantPlans) ||
    existingVariantPlans instanceof Date
  ) {
    return null
  }

  const assignedSet = new Set(assignedPlanIds)
  const pruned: Record<string, string[]> = {}

  for (const [variantId, planIds] of Object.entries(
    existingVariantPlans as Record<string, unknown>
  )) {
    if (FORBIDDEN_OBJECT_KEYS.has(variantId) || !Array.isArray(planIds)) {
      continue
    }
    const seen = new Set<string>()
    const kept: string[] = []
    for (const planId of planIds) {
      if (
        typeof planId === "string" &&
        assignedSet.has(planId) &&
        !seen.has(planId)
      ) {
        seen.add(planId)
        kept.push(planId)
      }
    }
    pruned[variantId] = kept
  }

  return pruned
}

function normalizePlanIdList(planIds: unknown): string[] {
  if (!Array.isArray(planIds)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Invalid plan_ids: expected an array of plan IDs"
    )
  }
  const seen = new Set<string>()
  const unique: string[] = []
  for (const id of planIds) {
    const normalized = assertNonEmptyString(id, "plan_ids[]")
    if (!seen.has(normalized)) {
      seen.add(normalized)
      unique.push(normalized)
    }
  }
  return unique
}

async function validateAssignedPlansExist(
  service: SubscriptionModuleService,
  planIds: string[]
): Promise<void> {
  if (planIds.length === 0) {
    return
  }
  const found = await service.listSubscriptionPlans({ id: planIds })
  const foundIds = new Set(found.map((plan) => plan.id))
  const missing = planIds.filter((id) => !foundIds.has(id))
  if (missing.length > 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Referenced subscription plan(s) do not exist: ${missing.join(", ")}`
    )
  }
}

/**
 * Validates and creates a `SubscriptionPlan` with delete rollback compensation.
 */
export const createSubscriptionPlanStep = createStep(
  "create-subscription-plan",
  async (
    input: CreateSubscriptionPlanInput,
    { container }
  ): Promise<StepResponse<SubscriptionPlanDTO, string>> => {
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const normalized = validateAndNormalizePlan({
      name: input.name,
      code: input.code,
      active: input.active ?? true,
      scope: input.scope ?? PlanScope.GLOBAL,
      interval_unit: input.interval_unit,
      interval_count: input.interval_count ?? 1,
      duration_cycles: input.duration_cycles ?? null,
      billing_anchor_mode:
        input.billing_anchor_mode ?? BillingAnchorMode.RELATIVE,
      anchor_day: input.anchor_day ?? null,
      anchor_month: input.anchor_month ?? null,
      anchor_cutoff_days: input.anchor_cutoff_days ?? 0,
      timezone: input.timezone === undefined ? "UTC" : input.timezone,
      pricing_mode: input.pricing_mode ?? PricingMode.CATALOG,
      discount_pct: input.discount_pct ?? null,
      default_billing_mode:
        input.default_billing_mode ?? BillingMode.DRAFT_MANUAL,
      grace_days: input.grace_days ?? 7,
      max_skipped_cycles: input.max_skipped_cycles ?? null,
      metadata: input.metadata ?? null,
    })

    await assertPlanCodeAvailable(subscriptionModuleService, normalized.code)

    const created =
      await subscriptionModuleService.createSubscriptionPlans(normalized)
    const plan = (Array.isArray(created) ? created[0] : created) as SubscriptionPlanDTO

    return new StepResponse(plan, plan.id)
  },
  async (createdId, { container }) => {
    if (!createdId) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    await subscriptionModuleService.deleteSubscriptionPlans(createdId)
  }
)

/**
 * Validates merged fields and updates a `SubscriptionPlan` with previous-state rollback compensation.
 */
export const updateSubscriptionPlanStep = createStep(
  "update-subscription-plan",
  async (
    input: UpdateSubscriptionPlanWorkflowInput,
    { container }
  ): Promise<StepResponse<SubscriptionPlanDTO, PlanSnapshot>> => {
    const planId = assertNonEmptyString(input.id, "id")
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const existing =
      await subscriptionModuleService.retrieveSubscriptionPlan(planId)
    const previousSnapshot = toPlanSnapshot(existing)

    const merged = validateAndNormalizePlan({
      name: input.name !== undefined ? input.name : existing.name,
      code: input.code !== undefined ? input.code : existing.code,
      active: input.active !== undefined ? input.active : existing.active,
      scope: input.scope !== undefined ? input.scope : existing.scope,
      interval_unit:
        input.interval_unit !== undefined
          ? input.interval_unit
          : existing.interval_unit,
      interval_count:
        input.interval_count !== undefined
          ? input.interval_count
          : existing.interval_count,
      duration_cycles:
        input.duration_cycles !== undefined
          ? input.duration_cycles
          : existing.duration_cycles,
      billing_anchor_mode:
        input.billing_anchor_mode !== undefined
          ? input.billing_anchor_mode
          : existing.billing_anchor_mode,
      anchor_day:
        input.anchor_day !== undefined ? input.anchor_day : existing.anchor_day,
      anchor_month:
        input.anchor_month !== undefined
          ? input.anchor_month
          : existing.anchor_month,
      anchor_cutoff_days:
        input.anchor_cutoff_days !== undefined
          ? input.anchor_cutoff_days
          : existing.anchor_cutoff_days,
      timezone:
        input.timezone !== undefined ? input.timezone : existing.timezone,
      pricing_mode:
        input.pricing_mode !== undefined
          ? input.pricing_mode
          : existing.pricing_mode,
      discount_pct:
        input.discount_pct !== undefined
          ? input.discount_pct
          : existing.discount_pct,
      default_billing_mode:
        input.default_billing_mode !== undefined
          ? input.default_billing_mode
          : existing.default_billing_mode,
      grace_days:
        input.grace_days !== undefined ? input.grace_days : existing.grace_days,
      max_skipped_cycles:
        input.max_skipped_cycles !== undefined
          ? input.max_skipped_cycles
          : existing.max_skipped_cycles,
      metadata:
        input.metadata !== undefined ? input.metadata : existing.metadata,
    })

    if (merged.code !== existing.code) {
      await assertPlanCodeAvailable(
        subscriptionModuleService,
        merged.code,
        planId
      )
    }

    const updated = await subscriptionModuleService.updateSubscriptionPlans({
      id: planId,
      ...merged,
    })
    const plan = (Array.isArray(updated) ? updated[0] : updated) as SubscriptionPlanDTO

    return new StepResponse(plan, previousSnapshot)
  },
  async (previousSnapshot, { container }) => {
    if (!previousSnapshot) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    await subscriptionModuleService.updateSubscriptionPlans(previousSnapshot)
  }
)

/**
 * Soft-deletes a `SubscriptionPlan` after verifying no non-terminal subscriptions reference it,
 * with `restoreSubscriptionPlans` compensation.
 */
export const deleteSubscriptionPlanStep = createStep(
  "delete-subscription-plan",
  async (
    input: DeleteSubscriptionPlanInput,
    { container }
  ): Promise<StepResponse<DeleteSubscriptionPlanResult, string>> => {
    const planId = assertNonEmptyString(input.id, "id")
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    await subscriptionModuleService.retrieveSubscriptionPlan(planId)

    const blockingSubscriptions =
      await subscriptionModuleService.listSubscriptions(
        {
          plan_id: planId,
          status: BLOCKING_SUBSCRIPTION_STATUSES,
        },
        {
          take: 1,
          select: ["id", "status"],
        }
      )

    if (blockingSubscriptions.length > 0) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot delete subscription plan "${planId}" while non-terminal subscriptions reference it`
      )
    }

    await subscriptionModuleService.softDeleteSubscriptionPlans(planId)

    return new StepResponse({ id: planId, deleted: true }, planId)
  },
  async (deletedPlanId, { container }) => {
    if (!deletedPlanId) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    await subscriptionModuleService.restoreSubscriptionPlans(deletedPlanId)
  }
)

/**
 * Validates assigned plan IDs and `default_plan_id`, then creates or updates `ProductSubscriptionConfig`
 * with atomic rollback compensation.
 */
export const upsertProductSubscriptionConfigStep = createStep(
  "upsert-product-subscription-config",
  async (
    input: UpsertProductSubscriptionConfigInput,
    { container }
  ): Promise<
    StepResponse<
      UpsertProductSubscriptionConfigStepOutput,
      UpsertCompensationData
    >
  > => {
    const productId = assertNonEmptyString(input.product_id, "product_id")
    if (typeof input.is_subscribable !== "boolean") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid is_subscribable: expected a boolean"
      )
    }

    const uniquePlanIds = normalizePlanIdList(input.plan_ids)
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    await validateAssignedPlansExist(subscriptionModuleService, uniquePlanIds)

    if (
      input.default_plan_id !== undefined &&
      input.default_plan_id !== null
    ) {
      const defaultPlanId = assertNonEmptyString(
        input.default_plan_id,
        "default_plan_id"
      )
      if (!uniquePlanIds.includes(defaultPlanId)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `default_plan_id "${defaultPlanId}" must be included in plan_ids`
        )
      }
    }

    const normalizedInputVariantPlans =
      input.variant_plans !== undefined
        ? normalizeVariantPlans(
            input.variant_plans,
            uniquePlanIds,
            input.valid_variant_ids,
            productId
          )
        : undefined

    const existingList =
      await subscriptionModuleService.listProductSubscriptionConfigs(
        { product_id: productId },
        { relations: ["plans"] }
      )
    const existing = existingList[0]

    if (!existing) {
      const createdRaw =
        await subscriptionModuleService.createProductSubscriptionConfigs({
          product_id: productId,
          is_subscribable: input.is_subscribable,
          subscription_only: input.subscription_only ?? false,
          default_plan_id: input.default_plan_id ?? null,
          variant_plans: normalizedInputVariantPlans ?? null,
          metadata: assertValidMetadata(input.metadata),
          plans: uniquePlanIds,
        })
      const createdRecord = (
        Array.isArray(createdRaw) ? createdRaw[0] : createdRaw
      ) as unknown as ProductSubscriptionConfigDTO

      const hydrated = (await subscriptionModuleService.retrieveProductSubscriptionConfig(
        createdRecord.id,
        { relations: ["plans"] }
      )) as unknown as ProductSubscriptionConfigDTO

      return new StepResponse(
        { config: hydrated, created: true },
        { created: true, id: createdRecord.id }
      )
    }

    const previousSnapshot: Extract<
      UpsertCompensationData,
      { created: false }
    >["previous"] = {
      id: existing.id,
      product_id: existing.product_id,
      is_subscribable: existing.is_subscribable,
      subscription_only: existing.subscription_only,
      default_plan_id: existing.default_plan_id ?? null,
      variant_plans: cloneVariantPlans(existing.variant_plans),
      metadata: existing.metadata ?? null,
      plans: extractAssignedPlanIds(existing),
    }

    let nextDefaultPlanId: string | null = null
    if (input.default_plan_id !== undefined) {
      nextDefaultPlanId = input.default_plan_id
    } else if (
      existing.default_plan_id &&
      uniquePlanIds.includes(existing.default_plan_id)
    ) {
      nextDefaultPlanId = existing.default_plan_id
    }

    const nextVariantPlans =
      normalizedInputVariantPlans !== undefined
        ? normalizedInputVariantPlans
        : pruneVariantPlans(existing.variant_plans, uniquePlanIds)

    await subscriptionModuleService.updateProductSubscriptionConfigs({
      id: existing.id,
      is_subscribable: input.is_subscribable,
      subscription_only:
        input.subscription_only !== undefined
          ? input.subscription_only
          : existing.subscription_only,
      default_plan_id: nextDefaultPlanId,
      variant_plans: nextVariantPlans,
      metadata:
        input.metadata !== undefined
          ? assertValidMetadata(input.metadata)
          : existing.metadata ?? null,
      plans: uniquePlanIds,
    })

    const hydrated = (await subscriptionModuleService.retrieveProductSubscriptionConfig(
      existing.id,
      { relations: ["plans"] }
    )) as unknown as ProductSubscriptionConfigDTO

    return new StepResponse(
      { config: hydrated, created: false },
      { created: false, previous: previousSnapshot }
    )
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    if (compData.created) {
      await subscriptionModuleService.deleteProductSubscriptionConfigs(
        compData.id
      )
      return
    }

    await subscriptionModuleService.updateProductSubscriptionConfigs(
      compData.previous
    )
  }
)
