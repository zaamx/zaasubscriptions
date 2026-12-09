import { z } from "@medusajs/framework/zod"
import {
  createFindParams,
  createOperatorMap,
  createSelectParams,
} from "@medusajs/medusa/api/utils/validators"
import { DateTime } from "luxon"
import {
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PlanScope,
  PricingMode,
  StartMode,
  SubscriptionStatus,
} from "../modules/subscription/types"

export const MetadataSchema = z.record(z.string(), z.unknown()).nullable()

const booleanQueryParam = z.preprocess((val) => {
  if (val === "true") {
    return true
  }
  if (val === "false") {
    return false
  }
  return val
}, z.boolean())

const coercedOptionalDate = z.preprocess((val) => {
  if (val === undefined || val === null || val instanceof Date) {
    return val
  }
  if (typeof val === "string") {
    return val.trim().length > 0 ? val : new Date(Number.NaN)
  }
  return new Date(Number.NaN)
}, z.coerce.date().nullable().optional())

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .refine((tz) => DateTime.now().setZone(tz).isValid, {
    message: "Invalid IANA timezone",
  })

function optionalStrictObject<T extends z.ZodRawShape>(shape: T) {
  return z.preprocess(
    (val) => (val === undefined ? {} : val),
    z.object(shape).strict()
  )
}

function validatePlanAnchorAndPricing(
  data: {
    billing_anchor_mode?: BillingAnchorMode
    anchor_day?: number | null
    anchor_month?: number | null
    pricing_mode?: PricingMode
    discount_pct?: number | null
  },
  ctx: z.RefinementCtx,
  requireCompleteForMode: boolean
) {
  if (data.billing_anchor_mode === BillingAnchorMode.FIXED_MONTH_DAY) {
    if (
      requireCompleteForMode &&
      (data.anchor_day === undefined || data.anchor_day === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_day"],
        message: 'anchor_day (1-31) is required for "fixed_month_day"',
      })
    }
  } else if (data.billing_anchor_mode === BillingAnchorMode.FIXED_WEEKDAY) {
    if (
      requireCompleteForMode &&
      (data.anchor_day === undefined || data.anchor_day === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_day"],
        message: 'anchor_day (1-7) is required for "fixed_weekday"',
      })
    } else if (
      typeof data.anchor_day === "number" &&
      (data.anchor_day < 1 || data.anchor_day > 7)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_day"],
        message: 'anchor_day must be between 1 and 7 for "fixed_weekday"',
      })
    }
  } else if (data.billing_anchor_mode === BillingAnchorMode.FIXED_YEAR_DATE) {
    if (
      requireCompleteForMode &&
      (data.anchor_month === undefined || data.anchor_month === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_month"],
        message: 'anchor_month (1-12) is required for "fixed_year_date"',
      })
    }
    if (
      requireCompleteForMode &&
      (data.anchor_day === undefined || data.anchor_day === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["anchor_day"],
        message: 'anchor_day (1-31) is required for "fixed_year_date"',
      })
    }
  }

  if (data.pricing_mode === PricingMode.CATALOG_DISCOUNT) {
    if (requireCompleteForMode && data.discount_pct == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discount_pct"],
        message: 'discount_pct is required when pricing_mode is "catalog_discount"',
      })
    } else if (!requireCompleteForMode && data.discount_pct === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discount_pct"],
        message: 'discount_pct cannot be null when pricing_mode is "catalog_discount"',
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Admin: Subscription Plans
// ---------------------------------------------------------------------------

export const AdminGetSubscriptionPlansQuerySchema = createFindParams({
  limit: 20,
  offset: 0,
}).merge(
  z.object({
    id: z.union([z.string(), z.array(z.string())]).optional(),
    code: z.union([z.string(), z.array(z.string())]).optional(),
    active: booleanQueryParam.optional(),
    scope: z.nativeEnum(PlanScope).optional(),
    interval_unit: z.nativeEnum(IntervalUnit).optional(),
    pricing_mode: z.nativeEnum(PricingMode).optional(),
    q: z.string().optional(),
  })
)
export type AdminGetSubscriptionPlansQueryType = z.infer<
  typeof AdminGetSubscriptionPlansQuerySchema
>

export const AdminGetSubscriptionPlanQuerySchema = createSelectParams()
export type AdminGetSubscriptionPlanQueryType = z.infer<
  typeof AdminGetSubscriptionPlanQuerySchema
>

export const AdminCreateSubscriptionPlanSchema = z
  .object({
    name: z.string().trim().min(1),
    code: z.string().trim().min(1),
    active: z.boolean().optional(),
    scope: z.nativeEnum(PlanScope).optional(),
    interval_unit: z.nativeEnum(IntervalUnit),
    interval_count: z.number().int().min(1).optional(),
    duration_cycles: z.number().int().min(1).nullable().optional(),
    billing_anchor_mode: z.nativeEnum(BillingAnchorMode).optional(),
    anchor_day: z.number().int().min(1).max(31).nullable().optional(),
    anchor_month: z.number().int().min(1).max(12).nullable().optional(),
    anchor_cutoff_days: z.number().int().min(0).optional(),
    timezone: timezoneSchema.optional(),
    pricing_mode: z.nativeEnum(PricingMode).optional(),
    discount_pct: z.number().finite().min(0).max(100).nullable().optional(),
    default_billing_mode: z.nativeEnum(BillingMode).optional(),
    grace_days: z.number().int().min(0).optional(),
    max_skipped_cycles: z.number().int().min(1).nullable().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => validatePlanAnchorAndPricing(data, ctx, true))
export type AdminCreateSubscriptionPlanType = z.infer<
  typeof AdminCreateSubscriptionPlanSchema
>

export const AdminUpdateSubscriptionPlanSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    code: z.string().trim().min(1).optional(),
    active: z.boolean().optional(),
    scope: z.nativeEnum(PlanScope).optional(),
    interval_unit: z.nativeEnum(IntervalUnit).optional(),
    interval_count: z.number().int().min(1).optional(),
    duration_cycles: z.number().int().min(1).nullable().optional(),
    billing_anchor_mode: z.nativeEnum(BillingAnchorMode).optional(),
    anchor_day: z.number().int().min(1).max(31).nullable().optional(),
    anchor_month: z.number().int().min(1).max(12).nullable().optional(),
    anchor_cutoff_days: z.number().int().min(0).optional(),
    timezone: timezoneSchema.optional(),
    pricing_mode: z.nativeEnum(PricingMode).optional(),
    discount_pct: z.number().finite().min(0).max(100).nullable().optional(),
    default_billing_mode: z.nativeEnum(BillingMode).optional(),
    grace_days: z.number().int().min(0).optional(),
    max_skipped_cycles: z.number().int().min(1).nullable().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => validatePlanAnchorAndPricing(data, ctx, false))
export type AdminUpdateSubscriptionPlanType = z.infer<
  typeof AdminUpdateSubscriptionPlanSchema
>

// ---------------------------------------------------------------------------
// Admin: Product Subscription Config
// ---------------------------------------------------------------------------

export const AdminGetProductSubscriptionConfigQuerySchema = createSelectParams()
export type AdminGetProductSubscriptionConfigQueryType = z.infer<
  typeof AdminGetProductSubscriptionConfigQuerySchema
>

export const AdminUpsertProductSubscriptionConfigSchema = z
  .object({
    is_subscribable: z.boolean(),
    subscription_only: z.boolean().optional(),
    default_plan_id: z.string().trim().min(1).nullable().optional(),
    plan_ids: z.array(z.string().trim().min(1)),
    variant_plans: z
      .record(z.string().trim().min(1), z.array(z.string().trim().min(1)))
      .nullable()
      .optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.default_plan_id !== undefined &&
      data.default_plan_id !== null &&
      !data.plan_ids.includes(data.default_plan_id)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["default_plan_id"],
        message: "default_plan_id must be included in plan_ids",
      })
    }

    if (data.variant_plans) {
      const planIdSet = new Set(data.plan_ids)
      for (const [variantId, planIds] of Object.entries(data.variant_plans)) {
        for (const planId of planIds) {
          if (!planIdSet.has(planId)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["variant_plans", variantId],
              message: `Plan "${planId}" in variant_plans["${variantId}"] must be included in plan_ids`,
            })
          }
        }
      }
    }
  })
export type AdminUpsertProductSubscriptionConfigType = z.infer<
  typeof AdminUpsertProductSubscriptionConfigSchema
>

// ---------------------------------------------------------------------------
// Admin: Subscriptions
// ---------------------------------------------------------------------------

export const AdminGetSubscriptionsQuerySchema = createFindParams({
  limit: 20,
  offset: 0,
}).merge(
  z.object({
    id: z.union([z.string(), z.array(z.string())]).optional(),
    customer_id: z.union([z.string(), z.array(z.string())]).optional(),
    plan_id: z.union([z.string(), z.array(z.string())]).optional(),
    status: z
      .union([
        z.nativeEnum(SubscriptionStatus),
        z.array(z.nativeEnum(SubscriptionStatus)),
      ])
      .optional(),
    billing_mode: z.nativeEnum(BillingMode).optional(),
    currency_code: z.union([z.string(), z.array(z.string())]).optional(),
    region_id: z.union([z.string(), z.array(z.string())]).optional(),
    sales_channel_id: z.union([z.string(), z.array(z.string())]).optional(),
    next_billing_at: createOperatorMap().optional(),
    end_at: createOperatorMap().optional(),
    created_at: createOperatorMap().optional(),
  })
)
export type AdminGetSubscriptionsQueryType = z.infer<
  typeof AdminGetSubscriptionsQuerySchema
>

export const AdminGetSubscriptionQuerySchema = createSelectParams()
export type AdminGetSubscriptionQueryType = z.infer<
  typeof AdminGetSubscriptionQuerySchema
>

export const AdminCreateSubscriptionItemSchema = z
  .object({
    product_id: z.string().trim().min(1).nullable().optional(),
    variant_id: z.string().trim().min(1),
    quantity: z.number().int().min(1),
    plan_id: z.string().trim().min(1),
    item_type: z.string().trim().min(1).nullable().optional(),
    item_config: MetadataSchema.optional(),
    override_unit_price: z.number().finite().min(0).nullable().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type AdminCreateSubscriptionItemType = z.infer<
  typeof AdminCreateSubscriptionItemSchema
>

export const AdminCreateSubscriptionsSchema = z
  .object({
    customer_id: z.string().trim().min(1),
    region_id: z.string().trim().min(1),
    sales_channel_id: z.string().trim().min(1),
    stock_location_id: z.string().trim().min(1).nullable().optional(),
    shipping_option_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_snapshot: MetadataSchema.optional(),
    billing_address_id: z.string().trim().min(1).nullable().optional(),
    billing_mode: z.nativeEnum(BillingMode).nullable().optional(),
    payment_provider_id: z.string().trim().min(1).nullable().optional(),
    payment_method_id: z.string().trim().min(1).nullable().optional(),
    start_mode: z.nativeEnum(StartMode).default(StartMode.IMMEDIATE),
    start_at: coercedOptionalDate,
    items: z.array(AdminCreateSubscriptionItemSchema).min(1),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type AdminCreateSubscriptionsType = z.infer<
  typeof AdminCreateSubscriptionsSchema
>

export const AdminUpdateSubscriptionItemSchema = z
  .object({
    product_id: z.string().trim().min(1).nullable().optional(),
    variant_id: z.string().trim().min(1),
    quantity: z.number().int().min(1),
    plan_id: z.string().trim().min(1).nullable().optional(),
    item_type: z.string().trim().min(1).nullable().optional(),
    item_config: MetadataSchema.optional(),
    override_unit_price: z.number().finite().min(0).nullable().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type AdminUpdateSubscriptionItemType = z.infer<
  typeof AdminUpdateSubscriptionItemSchema
>

export const AdminUpdateSubscriptionSchema = z
  .object({
    plan_id: z.string().trim().min(1).optional(),
    items: z.array(AdminUpdateSubscriptionItemSchema).min(1).optional(),
    region_id: z.string().trim().min(1).optional(),
    sales_channel_id: z.string().trim().min(1).optional(),
    stock_location_id: z.string().trim().min(1).nullable().optional(),
    shipping_option_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_snapshot: MetadataSchema.optional(),
    billing_address_id: z.string().trim().min(1).nullable().optional(),
    billing_mode: z.nativeEnum(BillingMode).optional(),
    payment_provider_id: z.string().trim().min(1).nullable().optional(),
    payment_method_id: z.string().trim().min(1).nullable().optional(),
    next_billing_at: coercedOptionalDate,
    end_at: coercedOptionalDate,
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type AdminUpdateSubscriptionType = z.infer<
  typeof AdminUpdateSubscriptionSchema
>

export const SubscriptionActionReasonSchema = optionalStrictObject({
  reason: z.string().trim().min(1).nullable().optional(),
})
export type SubscriptionActionReasonType = z.infer<
  typeof SubscriptionActionReasonSchema
>

export const AdminResumeSubscriptionSchema = optionalStrictObject({
  reason: z.string().trim().min(1).nullable().optional(),
  next_billing_at: coercedOptionalDate,
  clear_end_at: z.boolean().optional(),
  end_at: coercedOptionalDate,
})
export type AdminResumeSubscriptionType = z.infer<
  typeof AdminResumeSubscriptionSchema
>

export const AdminCancelSubscriptionSchema = optionalStrictObject({
  cancel_at_period_end: z.boolean().optional(),
  reason: z.string().trim().min(1).nullable().optional(),
})
export type AdminCancelSubscriptionType = z.infer<
  typeof AdminCancelSubscriptionSchema
>

export const AdminGenerateDraftSchema = optionalStrictObject({
  trigger: z
    .enum(["scheduled", "immediate", "manual_early", "retry"])
    .optional(),
  force_cycle_key: z.string().trim().min(1).optional(),
})
export type AdminGenerateDraftType = z.infer<typeof AdminGenerateDraftSchema>

export const AdminProcessDueSubscriptionsSchema = optionalStrictObject({
  now: coercedOptionalDate,
  page_size: z.number().int().min(1).max(200).optional(),
})
export type AdminProcessDueSubscriptionsType = z.infer<
  typeof AdminProcessDueSubscriptionsSchema
>

export const AdminMigrateLegacySubscriptionsSchema = optionalStrictObject({
  dry_run: z.boolean().optional(),
  default_billing_mode: z.nativeEnum(BillingMode).optional(),
})
export type AdminMigrateLegacySubscriptionsType = z.infer<
  typeof AdminMigrateLegacySubscriptionsSchema
>

// ---------------------------------------------------------------------------
// Store: Customer Subscriptions (Strict Security - Review Focus #3)
// ---------------------------------------------------------------------------

export const StoreGetSubscriptionsQuerySchema = createFindParams({
  limit: 20,
  offset: 0,
})
  .omit({ with_deleted: true })
  .merge(
    z.object({
      id: z.union([z.string(), z.array(z.string())]).optional(),
      plan_id: z.union([z.string(), z.array(z.string())]).optional(),
      status: z
        .union([
          z.nativeEnum(SubscriptionStatus),
          z.array(z.nativeEnum(SubscriptionStatus)),
        ])
        .optional(),
      billing_mode: z.nativeEnum(BillingMode).optional(),
    })
  )
export type StoreGetSubscriptionsQueryType = z.infer<
  typeof StoreGetSubscriptionsQuerySchema
>

export const StoreGetSubscriptionQuerySchema = createSelectParams()
export type StoreGetSubscriptionQueryType = z.infer<
  typeof StoreGetSubscriptionQuerySchema
>

export const StoreSubscriptionItemSchema = z
  .object({
    product_id: z.string().trim().min(1).nullable().optional(),
    variant_id: z.string().trim().min(1),
    quantity: z.number().int().min(1),
    plan_id: z.string().trim().min(1),
    item_type: z.string().trim().min(1).nullable().optional(),
    item_config: MetadataSchema.optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type StoreSubscriptionItemType = z.infer<
  typeof StoreSubscriptionItemSchema
>

export const StoreUpdateSubscriptionItemSchema = z
  .object({
    product_id: z.string().trim().min(1).nullable().optional(),
    variant_id: z.string().trim().min(1),
    quantity: z.number().int().min(1),
    plan_id: z.string().trim().min(1).nullable().optional(),
    item_type: z.string().trim().min(1).nullable().optional(),
    item_config: MetadataSchema.optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type StoreUpdateSubscriptionItemType = z.infer<
  typeof StoreUpdateSubscriptionItemSchema
>

export const StoreCreateSubscriptionsSchema = z
  .object({
    region_id: z.string().trim().min(1),
    shipping_option_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_snapshot: MetadataSchema.optional(),
    billing_address_id: z.string().trim().min(1).nullable().optional(),
    billing_mode: z.nativeEnum(BillingMode).nullable().optional(),
    payment_provider_id: z.string().trim().min(1).nullable().optional(),
    payment_method_id: z.string().trim().min(1).nullable().optional(),
    start_mode: z.nativeEnum(StartMode).default(StartMode.IMMEDIATE),
    start_at: coercedOptionalDate,
    items: z.array(StoreSubscriptionItemSchema).min(1),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type StoreCreateSubscriptionsType = z.infer<
  typeof StoreCreateSubscriptionsSchema
>

export const StoreUpdateSubscriptionSchema = z
  .object({
    plan_id: z.string().trim().min(1).optional(),
    items: z.array(StoreUpdateSubscriptionItemSchema).min(1).optional(),
    region_id: z.string().trim().min(1).optional(),
    shipping_option_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_id: z.string().trim().min(1).nullable().optional(),
    shipping_address_snapshot: MetadataSchema.optional(),
    billing_address_id: z.string().trim().min(1).nullable().optional(),
    billing_mode: z.nativeEnum(BillingMode).optional(),
    payment_provider_id: z.string().trim().min(1).nullable().optional(),
    payment_method_id: z.string().trim().min(1).nullable().optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict()
export type StoreUpdateSubscriptionType = z.infer<
  typeof StoreUpdateSubscriptionSchema
>

export const StorePauseSubscriptionSchema = optionalStrictObject({
  reason: z.string().trim().min(1).nullable().optional(),
})
export type StorePauseSubscriptionType = z.infer<
  typeof StorePauseSubscriptionSchema
>

export const StoreResumeSubscriptionSchema = optionalStrictObject({
  reason: z.string().trim().min(1).nullable().optional(),
})
export type StoreResumeSubscriptionType = z.infer<
  typeof StoreResumeSubscriptionSchema
>

export const StoreSkipCycleSubscriptionSchema = optionalStrictObject({
  reason: z.string().trim().min(1).nullable().optional(),
})
export type StoreSkipCycleSubscriptionType = z.infer<
  typeof StoreSkipCycleSubscriptionSchema
>

export const StoreCancelSubscriptionSchema = optionalStrictObject({
  cancel_at_period_end: z.boolean().optional(),
  reason: z.string().trim().min(1).nullable().optional(),
})
export type StoreCancelSubscriptionType = z.infer<
  typeof StoreCancelSubscriptionSchema
>

export const StoreCancelSubscriptionQuerySchema = z
  .object({
    cancel_at_period_end: booleanQueryParam.optional(),
    reason: z.string().trim().min(1).optional(),
  })
  .strict()
export type StoreCancelSubscriptionQueryType = z.infer<
  typeof StoreCancelSubscriptionQuerySchema
>

export const StoreGenerateDraftSchema = optionalStrictObject({})
export type StoreGenerateDraftType = z.infer<typeof StoreGenerateDraftSchema>
