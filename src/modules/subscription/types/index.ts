import type {
  InferTypeOf,
  OrderDTO,
  PaymentAccountHolderDTO,
  PaymentCustomerDTO,
} from "@medusajs/framework/types"
import type ProductSubscriptionConfig from "../models/product-subscription-config"
import type Subscription from "../models/subscription"
import type SubscriptionCycle from "../models/subscription-cycle"
import type SubscriptionItem from "../models/subscription-item"
import type SubscriptionPaymentRetry from "../models/subscription-payment-retry"
import type SubscriptionPlan from "../models/subscription-plan"

export const PLUGIN_NAME = "@zaamx/medusa-subscriptions"

export enum SubscriptionStatus {
  PENDING = "pending",
  ACTIVE = "active",
  PENDING_PAYMENT = "pending_payment",
  ON_HOLD = "on_hold",
  PENDING_CANCEL = "pending_cancel",
  CANCELED = "canceled",
  EXPIRED = "expired",
  FAILED = "failed",
}

export enum BillingAnchorMode {
  RELATIVE = "relative",
  FIXED_MONTH_DAY = "fixed_month_day",
  FIXED_WEEKDAY = "fixed_weekday",
  FIXED_YEAR_DATE = "fixed_year_date",
  CUSTOM_HOOK = "custom_hook",
}

export enum IntervalUnit {
  DAY = "day",
  WEEK = "week",
  MONTH = "month",
  YEAR = "year",
}

export enum PricingMode {
  CATALOG = "catalog",
  CATALOG_DISCOUNT = "catalog_discount",
  FIXED_OVERRIDE = "fixed_override",
}

export enum BillingMode {
  DRAFT_MANUAL = "draft_manual",
  AUTO_CHARGE = "auto_charge",
}

export enum StartMode {
  IMMEDIATE = "immediate",
  SCHEDULED = "scheduled",
}

export enum CycleStatus {
  CREATING = "creating",
  DRAFT_OPEN = "draft_open",
  PAYMENT_AUTHORIZED = "payment_authorized",
  PAID = "paid",
  FAILED = "failed",
  SKIPPED = "skipped",
  CANCELED = "canceled",
}

export enum ActorType {
  CUSTOMER = "customer",
  AGENT = "agent",
  ADMIN = "admin",
}

export enum PlanScope {
  GLOBAL = "global",
  PRODUCT = "product",
}

export enum RetryStatus {
  PENDING = "pending",
  SUCCEEDED = "succeeded",
  FAILED = "failed",
  CANCELED = "canceled",
}

export type VariantPlansMap = Record<string, string[]>

export type ProductSubscriptionConfigDTO = Omit<
  InferTypeOf<typeof ProductSubscriptionConfig>,
  "variant_plans"
> & {
  variant_plans: VariantPlansMap | null
}
export type SubscriptionPlanDTO = InferTypeOf<typeof SubscriptionPlan>
export type SubscriptionDTO = InferTypeOf<typeof Subscription>
export type SubscriptionItemDTO = InferTypeOf<typeof SubscriptionItem>
export type SubscriptionCycleDTO = InferTypeOf<typeof SubscriptionCycle>
export type SubscriptionPaymentRetryDTO = InferTypeOf<
  typeof SubscriptionPaymentRetry
>

export type BillingModeValue = BillingMode | `${BillingMode}`

export type SubscriptionPluginOptions = {
  auto_billing_enabled?: boolean
  allowed_environment?: string
  default_timezone?: string
  default_billing_mode?: BillingModeValue
  default_grace_days?: number
  max_customer_suspensions?: number
  billing_cron?: string
  expiration_cron?: string
  retry_intervals_hours?: number[]
}

export type ResolvedSubscriptionPluginOptions = {
  auto_billing_enabled: boolean
  allowed_environment?: string
  default_timezone: string
  default_billing_mode: BillingModeValue
  default_grace_days: number
  max_customer_suspensions: number
  billing_cron: string
  expiration_cron: string
  retry_intervals_hours: number[]
}

export type AutoBillingCheckResult = {
  allowed: boolean
  reason?: string
}

export const SubscriptionWorkflowEvents = {
  CREATED: "subscription.created",
  DRAFT_CREATED: "subscription.draft_created",
  CYCLE_PAID: "subscription.cycle_paid",
  CYCLE_AUTHORIZED: "subscription.cycle_authorized",
  CYCLE_SKIPPED: "subscription.cycle_skipped",
  CYCLE_CANCELED: "subscription.cycle_canceled",
  STATUS_CHANGED: "subscription.status_changed",
  EXPIRED: "subscription.expired",
  PAYMENT_FAILED_PERMANENTLY: "subscription.payment_failed_permanently",
} as const

export type SubscriptionPricingContext = {
  region_id: string
  currency_code: string
  customer_id?: string
  customer?: {
    id?: string
    groups: Array<{ id: string }>
  }
}

export type ExpandedDraftOrderItem = {
  variant_id: string
  quantity: number
  unit_price?: number
  is_tax_inclusive?: boolean
  allow_backorder?: boolean
  subscription_item_id?: string
  title?: string
  subtitle?: string
  thumbnail?: string
  metadata?: Record<string, unknown>
}

export type ExpandSubscriptionDraftItemsHookInput = {
  items: SubscriptionItemDTO[]
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  currency_code: string
  pricing_context: SubscriptionPricingContext
}

export type AfterSubscriptionDraftCreatedHookInput = {
  subscription: SubscriptionDTO
  cycle: SubscriptionCycleDTO
  draft_order: Record<string, any>
}

export type BeforeSubscriptionDraftConvertHookInput = {
  subscription: SubscriptionDTO
  cycle: SubscriptionCycleDTO
  draft_order: Record<string, any>
}

export type ResolveNextBillingDateHookInput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  base_date: Date
}

export type ResolveOffSessionPaymentDataHookInput = {
  subscription: SubscriptionDTO
  cycle: SubscriptionCycleDTO
  draft_order: OrderDTO
  provider_id: string
  payment_method_id: string
  amount: number
  currency_code: string
  attempt_number: number
  idempotency_key: string
  customer: PaymentCustomerDTO
  account_holder: PaymentAccountHolderDTO
  adapter_id: string
  default_data: Record<string, unknown>
}

export type ValidatedSubscriptionItemHookPayload = {
  product_id: string
  variant_id: string
  quantity: number
  plan_id: string
  item_type: string
  item_config?: Record<string, unknown> | null
  override_unit_price?: number | null
  metadata?: Record<string, unknown> | null
}

export type ValidateSubscriptionItemsHookInput = {
  items: ValidatedSubscriptionItemHookPayload[]
  plan: SubscriptionPlanDTO | null
  plans: SubscriptionPlanDTO[]
  plans_by_id: Record<string, SubscriptionPlanDTO>
  customer_id: string
  region_id: string
  metadata?: Record<string, unknown> | null
}
