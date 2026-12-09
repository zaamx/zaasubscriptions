export type SubscriptionStatus =
  | "pending"
  | "active"
  | "pending_payment"
  | "on_hold"
  | "pending_cancel"
  | "canceled"
  | "expired"
  | "failed"

export type BillingAnchorMode =
  | "relative"
  | "fixed_month_day"
  | "fixed_weekday"
  | "fixed_year_date"
  | "custom_hook"

export type IntervalUnit = "day" | "week" | "month" | "year"

export type PricingMode = "catalog" | "catalog_discount" | "fixed_override"

export type BillingMode = "draft_manual" | "auto_charge"

export type StartMode = "immediate" | "scheduled"

export type CycleStatus =
  | "creating"
  | "draft_open"
  | "payment_authorized"
  | "paid"
  | "failed"
  | "skipped"
  | "canceled"

export type PlanScope = "global" | "product"

export type RetryStatus = "pending" | "succeeded" | "failed" | "canceled"

export type SubscriptionPlan = {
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
  created_at?: string
  updated_at?: string
}

export type ProductSubscriptionConfig = {
  id: string
  product_id: string
  is_subscribable: boolean
  subscription_only: boolean
  default_plan_id: string | null
  variant_plans?: Record<string, string[]> | null
  metadata: Record<string, unknown> | null
  plans?: SubscriptionPlan[]
  created_at?: string
  updated_at?: string
}

export type SubscriptionItem = {
  id: string
  product_id: string | null
  variant_id: string
  quantity: number
  item_type: string
  item_config: Record<string, unknown> | null
  override_unit_price: number | string | { numeric?: number } | null
  title: string | null
  unit_price: number | null
  metadata: Record<string, unknown> | null
}

export type SubscriptionCycle = {
  id: string
  cycle_number: number
  cycle_key: string
  status: CycleStatus
  draft_order_id: string | null
  scheduled_for: string
  grace_expires_at: string | null
  converted_at: string | null
  paid_at: string | null
  metadata: Record<string, unknown> | null
  created_at?: string
  updated_at?: string
}

export type SubscriptionPaymentRetry = {
  id: string
  attempt_number: number
  status: RetryStatus
  scheduled_for: string
  attempted_at: string | null
  error_code: string | null
  error_message: string | null
  metadata: Record<string, unknown> | null
  cycle_id?: string | null
}

export type Subscription = {
  id: string
  plan_id?: string | null
  grouping_key: string | null
  status: SubscriptionStatus
  customer_id: string | null
  created_by_actor_type: string | null
  created_by_actor_id: string | null
  region_id: string | null
  sales_channel_id: string | null
  stock_location_id: string | null
  currency_code: string | null
  shipping_option_id: string | null
  shipping_address_id: string | null
  shipping_address_snapshot: Record<string, unknown> | null
  billing_address_id: string | null
  billing_mode: BillingMode
  payment_provider_id: string | null
  payment_method_id: string | null
  start_mode: StartMode
  start_at: string | null
  trial_end_at: string | null
  last_cycle_at: string | null
  next_billing_at: string | null
  payment_retry_at: string | null
  end_at: string | null
  canceled_at: string | null
  completed_cycles: number
  suspension_count: number
  skipped_cycles_count: number
  metadata: Record<string, unknown> | null
  created_at?: string
  updated_at?: string
  plan?: SubscriptionPlan | null
  items?: SubscriptionItem[]
  cycles?: SubscriptionCycle[]
  payment_retries?: SubscriptionPaymentRetry[]
}

export type SubscriptionPlanListResponse = {
  subscription_plans: SubscriptionPlan[]
  count: number
  offset: number
  limit: number
}

export type SubscriptionPlanResponse = {
  subscription_plan: SubscriptionPlan
}

export type DeleteSubscriptionPlanResponse = {
  id: string
  object: "subscription_plan"
  deleted: boolean
}

export type ProductSubscriptionConfigResponse = {
  product_subscription_config: ProductSubscriptionConfig | null
}

export type ProductSubscriptionConfigPayload = {
  is_subscribable: boolean
  subscription_only?: boolean
  default_plan_id?: string | null
  plan_ids: string[]
  variant_plans?: Record<string, string[]> | null
  metadata?: Record<string, unknown> | null
}

export type SubscriptionPlanPayload = {
  name: string
  code: string
  active?: boolean
  scope?: PlanScope
  interval_unit: IntervalUnit
  interval_count?: number
  duration_cycles?: number | null
  billing_anchor_mode?: BillingAnchorMode
  anchor_day?: number | null
  anchor_month?: number | null
  anchor_cutoff_days?: number
  timezone?: string
  pricing_mode?: PricingMode
  discount_pct?: number | null
  default_billing_mode?: BillingMode
  grace_days?: number
  max_skipped_cycles?: number | null
  metadata?: Record<string, unknown> | null
}

export type SubscriptionListResponse = {
  subscriptions: Subscription[]
  count: number
  offset: number
  limit: number
}

export type SubscriptionResponse = {
  subscription: Subscription
}

export type GenerateDraftResponse = {
  cycle: SubscriptionCycle
  draft_order: Record<string, unknown>
  already_existed: boolean
}

export type SelectOption<T extends string = string> = {
  value: T
  label: string
}

export const INTERVAL_UNIT_OPTIONS: SelectOption<IntervalUnit>[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
]

export const BILLING_ANCHOR_MODE_OPTIONS: SelectOption<BillingAnchorMode>[] = [
  { value: "relative", label: "Relative to start date" },
  { value: "fixed_month_day", label: "Fixed day of month" },
  { value: "fixed_weekday", label: "Fixed day of week" },
  { value: "fixed_year_date", label: "Fixed date of year" },
  { value: "custom_hook", label: "Custom hook" },
]

export const PRICING_MODE_OPTIONS: SelectOption<PricingMode>[] = [
  { value: "catalog", label: "Catalog price" },
  { value: "catalog_discount", label: "Catalog discount (%)" },
  { value: "fixed_override", label: "Fixed override" },
]

export const BILLING_MODE_OPTIONS: SelectOption<BillingMode>[] = [
  { value: "draft_manual", label: "Draft (Manual)" },
  { value: "auto_charge", label: "Auto Charge" },
]

export const PLAN_SCOPE_OPTIONS: SelectOption<PlanScope>[] = [
  { value: "global", label: "Global" },
  { value: "product", label: "Product" },
]

export const SUBSCRIPTION_STATUS_OPTIONS: SelectOption<SubscriptionStatus>[] = [
  { value: "active", label: "Active" },
  { value: "pending", label: "Pending" },
  { value: "pending_payment", label: "Pending Payment" },
  { value: "on_hold", label: "On Hold" },
  { value: "pending_cancel", label: "Pending Cancel" },
  { value: "canceled", label: "Canceled" },
  { value: "expired", label: "Expired" },
  { value: "failed", label: "Failed" },
]

export const WEEKDAY_OPTIONS: SelectOption[] = [
  { value: "1", label: "Monday (1)" },
  { value: "2", label: "Tuesday (2)" },
  { value: "3", label: "Wednesday (3)" },
  { value: "4", label: "Thursday (4)" },
  { value: "5", label: "Friday (5)" },
  { value: "6", label: "Saturday (6)" },
  { value: "7", label: "Sunday (7)" },
]

export const MONTH_OPTIONS: SelectOption[] = [
  { value: "1", label: "January (1)" },
  { value: "2", label: "February (2)" },
  { value: "3", label: "March (3)" },
  { value: "4", label: "April (4)" },
  { value: "5", label: "May (5)" },
  { value: "6", label: "June (6)" },
  { value: "7", label: "July (7)" },
  { value: "8", label: "August (8)" },
  { value: "9", label: "September (9)" },
  { value: "10", label: "October (10)" },
  { value: "11", label: "November (11)" },
  { value: "12", label: "December (12)" },
]
