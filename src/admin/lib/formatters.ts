import {
  BillingMode,
  CycleStatus,
  MONTH_OPTIONS,
  RetryStatus,
  SubscriptionPlan,
  SubscriptionStatus,
  WEEKDAY_OPTIONS,
} from "./types"

export type BadgeColor = "green" | "red" | "orange" | "blue" | "purple" | "grey"

export function getErrorMessage(error: unknown, fallback: string): string {
  if (!error) {
    return fallback
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error
  }
  if (typeof error === "object") {
    const err = error as {
      message?: unknown
      body?: { message?: unknown }
      statusText?: unknown
    }
    if (typeof err.body?.message === "string" && err.body.message.trim().length > 0) {
      return err.body.message
    }
    if (typeof err.message === "string" && err.message.trim().length > 0) {
      return err.message
    }
    if (typeof err.statusText === "string" && err.statusText.trim().length > 0) {
      return err.statusText
    }
  }
  return fallback
}

export function formatDate(
  value: string | Date | null | undefined,
  includeTime = false
): string {
  if (!value) {
    return "-"
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    return "-"
  }
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(includeTime
      ? {
          hour: "2-digit",
          minute: "2-digit",
        }
      : {}),
  }).format(date)
}

export function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value === "object") {
    const obj = value as { numeric?: unknown; valueOf?: () => unknown }
    if (obj.numeric !== undefined && obj.numeric !== null) {
      const parsed = Number(obj.numeric)
      if (Number.isFinite(parsed)) {
        return parsed
      }
    }
    if (typeof obj.valueOf === "function") {
      const prim = obj.valueOf()
      if (prim !== value) {
        const parsed = Number(prim)
        if (Number.isFinite(parsed)) {
          return parsed
        }
      }
    }
  }
  return null
}

/**
 * Displays Medusa prices directly as stored (never divided by 100).
 */
export function formatAmount(
  amount: unknown,
  currencyCode?: string | null
): string {
  const num = toFiniteNumber(amount)
  if (num === null) {
    return "-"
  }
  const code = currencyCode?.trim().toUpperCase()
  if (code && code.length === 3) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: code,
      }).format(num)
    } catch {
      return `${num.toFixed(2)} ${code}`
    }
  }
  return num.toFixed(2)
}

export function formatPlanInterval(
  plan: Pick<SubscriptionPlan, "interval_count" | "interval_unit">
): string {
  const count = plan.interval_count || 1
  const unit = plan.interval_unit
  const suffix = count === 1 ? unit : `${unit}s`
  return `Every ${count} ${suffix}`
}

export function formatPlanAnchor(plan: SubscriptionPlan): string {
  switch (plan.billing_anchor_mode) {
    case "relative":
      return "Relative to start"
    case "fixed_month_day":
      return plan.anchor_day
        ? `Month day ${plan.anchor_day}`
        : "Fixed month day"
    case "fixed_weekday": {
      const match = WEEKDAY_OPTIONS.find(
        (opt) => opt.value === String(plan.anchor_day ?? "")
      )
      return match ? `Weekly (${match.label.split(" ")[0]})` : "Fixed weekday"
    }
    case "fixed_year_date": {
      const monthMatch = MONTH_OPTIONS.find(
        (opt) => opt.value === String(plan.anchor_month ?? "")
      )
      const monthLabel = monthMatch ? monthMatch.label.split(" ")[0] : `Month ${plan.anchor_month ?? "-"}`
      return `Yearly (${monthLabel} ${plan.anchor_day ?? "-"})`
    }
    case "custom_hook":
      return "Custom hook"
    default:
      return String(plan.billing_anchor_mode)
  }
}

export function formatPlanPricing(plan: SubscriptionPlan): string {
  switch (plan.pricing_mode) {
    case "catalog":
      return "Catalog price"
    case "catalog_discount":
      return `Catalog (-${plan.discount_pct ?? 0}%)`
    case "fixed_override":
      return "Fixed override"
    default:
      return String(plan.pricing_mode)
  }
}

export function formatBillingMode(
  mode: BillingMode | string | null | undefined
): string {
  switch (mode) {
    case "draft_manual":
      return "Draft (Manual)"
    case "auto_charge":
      return "Auto Charge"
    default:
      return mode ? String(mode) : "-"
  }
}

export function getSubscriptionStatusMeta(
  status: SubscriptionStatus | string
): { label: string; color: BadgeColor } {
  switch (status) {
    case "active":
      return { label: "Active", color: "green" }
    case "pending":
      return { label: "Pending", color: "blue" }
    case "pending_payment":
      return { label: "Pending Payment", color: "orange" }
    case "on_hold":
      return { label: "On Hold", color: "orange" }
    case "pending_cancel":
      return { label: "Pending Cancel", color: "purple" }
    case "canceled":
      return { label: "Canceled", color: "red" }
    case "expired":
      return { label: "Expired", color: "grey" }
    case "failed":
      return { label: "Failed", color: "red" }
    default:
      return { label: String(status), color: "grey" }
  }
}

export function getCycleStatusMeta(
  status: CycleStatus | string
): { label: string; color: BadgeColor } {
  switch (status) {
    case "creating":
      return { label: "Creating", color: "blue" }
    case "draft_open":
      return { label: "Draft Open", color: "orange" }
    case "payment_authorized":
      return { label: "Payment Authorized", color: "blue" }
    case "paid":
      return { label: "Paid", color: "green" }
    case "failed":
      return { label: "Failed", color: "red" }
    case "skipped":
      return { label: "Skipped", color: "grey" }
    case "canceled":
      return { label: "Canceled", color: "grey" }
    default:
      return { label: String(status), color: "grey" }
  }
}

export function getRetryStatusMeta(
  status: RetryStatus | string
): { label: string; color: BadgeColor } {
  switch (status) {
    case "pending":
      return { label: "Pending", color: "orange" }
    case "succeeded":
      return { label: "Succeeded", color: "green" }
    case "failed":
      return { label: "Failed", color: "red" }
    case "canceled":
      return { label: "Canceled", color: "grey" }
    default:
      return { label: String(status), color: "grey" }
  }
}

export function formatItemConfigSummary(
  config: Record<string, unknown> | null | undefined
): string | null {
  if (!config || typeof config !== "object") {
    return null
  }
  const entries = Object.entries(config)
  if (entries.length === 0) {
    return null
  }

  return entries
    .map(([key, value]) => {
      if (Array.isArray(value)) {
        return `${key}: ${value.length} item${value.length === 1 ? "" : "s"}`
      }
      if (value !== null && typeof value === "object") {
        const subKeys = Object.keys(value)
        return `${key}: {${subKeys.length} keys}`
      }
      return `${key}: ${String(value)}`
    })
    .join(" · ")
}
