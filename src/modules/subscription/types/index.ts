import type { InferTypeOf } from "@medusajs/framework/types"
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

export type ProductSubscriptionConfigDTO = InferTypeOf<
  typeof ProductSubscriptionConfig
>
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
