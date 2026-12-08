import { Input, Label, Select, Switch, Text } from "@medusajs/ui"
import {
  BILLING_ANCHOR_MODE_OPTIONS,
  BILLING_MODE_OPTIONS,
  BillingAnchorMode,
  BillingMode,
  INTERVAL_UNIT_OPTIONS,
  IntervalUnit,
  MONTH_OPTIONS,
  PLAN_SCOPE_OPTIONS,
  PRICING_MODE_OPTIONS,
  PlanScope,
  PricingMode,
  SubscriptionPlan,
  SubscriptionPlanPayload,
  WEEKDAY_OPTIONS,
} from "../../../../lib/types"

export type PlanFormState = {
  name: string
  code: string
  active: boolean
  scope: PlanScope
  interval_unit: IntervalUnit
  interval_count: string
  duration_cycles: string
  billing_anchor_mode: BillingAnchorMode
  anchor_day: string
  anchor_month: string
  anchor_cutoff_days: string
  timezone: string
  pricing_mode: PricingMode
  discount_pct: string
  default_billing_mode: BillingMode
  grace_days: string
  max_skipped_cycles: string
}

export type PlanFormErrors = Partial<Record<keyof PlanFormState, string>>

export function buildDefaultPlanFormState(): PlanFormState {
  return {
    name: "",
    code: "",
    active: true,
    scope: "global",
    interval_unit: "month",
    interval_count: "1",
    duration_cycles: "",
    billing_anchor_mode: "relative",
    anchor_day: "",
    anchor_month: "",
    anchor_cutoff_days: "0",
    timezone: "UTC",
    pricing_mode: "catalog",
    discount_pct: "",
    default_billing_mode: "draft_manual",
    grace_days: "7",
    max_skipped_cycles: "",
  }
}

export function planToFormState(plan: SubscriptionPlan): PlanFormState {
  return {
    name: plan.name ?? "",
    code: plan.code ?? "",
    active: Boolean(plan.active),
    scope: plan.scope ?? "global",
    interval_unit: plan.interval_unit ?? "month",
    interval_count: String(plan.interval_count ?? 1),
    duration_cycles:
      plan.duration_cycles !== null && plan.duration_cycles !== undefined
        ? String(plan.duration_cycles)
        : "",
    billing_anchor_mode: plan.billing_anchor_mode ?? "relative",
    anchor_day:
      plan.anchor_day !== null && plan.anchor_day !== undefined
        ? String(plan.anchor_day)
        : "",
    anchor_month:
      plan.anchor_month !== null && plan.anchor_month !== undefined
        ? String(plan.anchor_month)
        : "",
    anchor_cutoff_days: String(plan.anchor_cutoff_days ?? 0),
    timezone: plan.timezone || "UTC",
    pricing_mode: plan.pricing_mode ?? "catalog",
    discount_pct:
      plan.discount_pct !== null && plan.discount_pct !== undefined
        ? String(plan.discount_pct)
        : "",
    default_billing_mode: plan.default_billing_mode ?? "draft_manual",
    grace_days: String(plan.grace_days ?? 7),
    max_skipped_cycles:
      plan.max_skipped_cycles !== null && plan.max_skipped_cycles !== undefined
        ? String(plan.max_skipped_cycles)
        : "",
  }
}

function parseIntField(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const num = Number(trimmed)
  return Number.isInteger(num) ? num : Number.NaN
}

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function validatePlanForm(form: PlanFormState): PlanFormErrors {
  const errors: PlanFormErrors = {}

  if (!form.name.trim()) {
    errors.name = "Name is required"
  }
  if (!form.code.trim()) {
    errors.code = "Code is required"
  }

  const intervalCount = parseIntField(form.interval_count)
  if (intervalCount === null || Number.isNaN(intervalCount) || intervalCount < 1) {
    errors.interval_count = "Must be an integer >= 1"
  }

  if (form.duration_cycles.trim()) {
    const duration = parseIntField(form.duration_cycles)
    if (duration === null || Number.isNaN(duration) || duration < 1) {
      errors.duration_cycles = "Must be an integer >= 1 or empty"
    }
  }

  if (form.billing_anchor_mode === "fixed_month_day") {
    const day = parseIntField(form.anchor_day)
    if (day === null || Number.isNaN(day) || day < 1 || day > 31) {
      errors.anchor_day = "Anchor day must be between 1 and 31"
    }
  } else if (form.billing_anchor_mode === "fixed_weekday") {
    const day = parseIntField(form.anchor_day)
    if (day === null || Number.isNaN(day) || day < 1 || day > 7) {
      errors.anchor_day = "Select a weekday (1-7)"
    }
  } else if (form.billing_anchor_mode === "fixed_year_date") {
    const month = parseIntField(form.anchor_month)
    const day = parseIntField(form.anchor_day)
    if (month === null || Number.isNaN(month) || month < 1 || month > 12) {
      errors.anchor_month = "Select a month (1-12)"
    }
    if (day === null || Number.isNaN(day) || day < 1 || day > 31) {
      errors.anchor_day = "Anchor day must be between 1 and 31"
    }
  }

  const cutoff = parseIntField(form.anchor_cutoff_days)
  if (cutoff === null || Number.isNaN(cutoff) || cutoff < 0) {
    errors.anchor_cutoff_days = "Must be an integer >= 0"
  }

  const tz = form.timezone.trim()
  if (!tz) {
    errors.timezone = "Timezone is required"
  } else if (!isValidTimeZone(tz)) {
    errors.timezone = "Must be a valid IANA timezone (e.g. UTC, America/New_York)"
  }

  if (form.pricing_mode === "catalog_discount") {
    const raw = form.discount_pct.trim()
    const pct = raw ? Number(raw) : Number.NaN
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      errors.discount_pct = "Discount percentage must be between 0 and 100"
    }
  }

  const grace = parseIntField(form.grace_days)
  if (grace === null || Number.isNaN(grace) || grace < 0) {
    errors.grace_days = "Must be an integer >= 0"
  }

  if (form.max_skipped_cycles.trim()) {
    const maxSkipped = parseIntField(form.max_skipped_cycles)
    if (maxSkipped === null || Number.isNaN(maxSkipped) || maxSkipped < 1) {
      errors.max_skipped_cycles = "Must be an integer >= 1 or empty"
    }
  }

  return errors
}

export function buildPlanPayload(form: PlanFormState): SubscriptionPlanPayload {
  const needsMonthDay =
    form.billing_anchor_mode === "fixed_month_day" ||
    form.billing_anchor_mode === "fixed_weekday" ||
    form.billing_anchor_mode === "fixed_year_date"

  const needsYearMonth = form.billing_anchor_mode === "fixed_year_date"

  return {
    name: form.name.trim(),
    code: form.code.trim(),
    active: form.active,
    scope: form.scope,
    interval_unit: form.interval_unit,
    interval_count: Number(form.interval_count.trim()),
    duration_cycles: form.duration_cycles.trim()
      ? Number(form.duration_cycles.trim())
      : null,
    billing_anchor_mode: form.billing_anchor_mode,
    anchor_day: needsMonthDay ? Number(form.anchor_day.trim()) : null,
    anchor_month: needsYearMonth ? Number(form.anchor_month.trim()) : null,
    anchor_cutoff_days: Number(form.anchor_cutoff_days.trim()),
    timezone: form.timezone.trim(),
    pricing_mode: form.pricing_mode,
    discount_pct:
      form.pricing_mode === "catalog_discount"
        ? Number(form.discount_pct.trim())
        : null,
    default_billing_mode: form.default_billing_mode,
    grace_days: Number(form.grace_days.trim()),
    max_skipped_cycles: form.max_skipped_cycles.trim()
      ? Number(form.max_skipped_cycles.trim())
      : null,
  }
}

type PlanFormFieldsProps = {
  form: PlanFormState
  errors: PlanFormErrors
  disabled?: boolean
  onChange: (patch: Partial<PlanFormState>, clearFields?: (keyof PlanFormState)[]) => void
}

export const PlanFormFields = ({
  form,
  errors,
  disabled = false,
  onChange,
}: PlanFormFieldsProps) => {
  const handleAnchorModeChange = (mode: BillingAnchorMode) => {
    const patch: Partial<PlanFormState> = { billing_anchor_mode: mode }
    if (mode === "relative" || mode === "custom_hook") {
      patch.anchor_day = ""
      patch.anchor_month = ""
    } else if (mode === "fixed_weekday") {
      patch.anchor_month = ""
      if (!["1", "2", "3", "4", "5", "6", "7"].includes(form.anchor_day)) {
        patch.anchor_day = "1"
      }
    } else if (mode === "fixed_month_day") {
      patch.anchor_month = ""
      if (!form.anchor_day) {
        patch.anchor_day = "1"
      }
    } else if (mode === "fixed_year_date") {
      if (!form.anchor_month) {
        patch.anchor_month = "1"
      }
      if (!form.anchor_day) {
        patch.anchor_day = "1"
      }
    }
    onChange(patch, ["anchor_day", "anchor_month", "billing_anchor_mode"])
  }

  return (
    <div className="flex flex-col gap-y-6">
      <div className="flex flex-col gap-y-4">
        <Text size="small" leading="compact" weight="plus">
          General
        </Text>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Name *</Label>
            <Input
              placeholder="Monthly Plan"
              value={form.name}
              disabled={disabled}
              onChange={(e) => onChange({ name: e.target.value }, ["name"])}
            />
            {errors.name && (
              <Text size="small" className="text-ui-fg-error">
                {errors.name}
              </Text>
            )}
          </div>

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Code *</Label>
            <Input
              placeholder="monthly-standard"
              value={form.code}
              disabled={disabled}
              onChange={(e) => onChange({ code: e.target.value }, ["code"])}
            />
            {errors.code && (
              <Text size="small" className="text-ui-fg-error">
                {errors.code}
              </Text>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Scope</Label>
            <Select
              value={form.scope}
              disabled={disabled}
              onValueChange={(value) =>
                onChange({ scope: value as PlanScope }, ["scope"])
              }
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {PLAN_SCOPE_OPTIONS.map((opt) => (
                  <Select.Item key={opt.value} value={opt.value}>
                    {opt.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>

          <div className="bg-ui-bg-subtle flex items-center justify-between gap-4 rounded-md border border-ui-border-base px-4 py-3">
            <div className="flex flex-col gap-y-0.5">
              <Label htmlFor="plan-active-switch" weight="plus">
                Active
              </Label>
              <Text
                size="small"
                leading="compact"
                className="text-ui-fg-subtle"
              >
                Inactive plans cannot be used for new subscriptions.
              </Text>
            </div>
            <Switch
              id="plan-active-switch"
              checked={form.active}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ active: checked })}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-y-4 border-t border-ui-border-base pt-4">
        <Text size="small" leading="compact" weight="plus">
          Cadence & Billing Anchor
        </Text>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Interval Unit *</Label>
            <Select
              value={form.interval_unit}
              disabled={disabled}
              onValueChange={(value) =>
                onChange({ interval_unit: value as IntervalUnit }, [
                  "interval_unit",
                ])
              }
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {INTERVAL_UNIT_OPTIONS.map((opt) => (
                  <Select.Item key={opt.value} value={opt.value}>
                    {opt.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Interval Count *</Label>
            <Input
              type="number"
              min={1}
              step={1}
              value={form.interval_count}
              disabled={disabled}
              onChange={(e) =>
                onChange({ interval_count: e.target.value }, ["interval_count"])
              }
            />
            {errors.interval_count && (
              <Text size="small" className="text-ui-fg-error">
                {errors.interval_count}
              </Text>
            )}
          </div>

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Duration Cycles</Label>
            <Input
              type="number"
              min={1}
              step={1}
              placeholder="Unlimited"
              value={form.duration_cycles}
              disabled={disabled}
              onChange={(e) =>
                onChange({ duration_cycles: e.target.value }, [
                  "duration_cycles",
                ])
              }
            />
            {errors.duration_cycles && (
              <Text size="small" className="text-ui-fg-error">
                {errors.duration_cycles}
              </Text>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Billing Anchor Mode</Label>
            <Select
              value={form.billing_anchor_mode}
              disabled={disabled}
              onValueChange={(value) =>
                handleAnchorModeChange(value as BillingAnchorMode)
              }
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {BILLING_ANCHOR_MODE_OPTIONS.map((opt) => (
                  <Select.Item key={opt.value} value={opt.value}>
                    {opt.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Timezone *</Label>
            <Input
              placeholder="UTC"
              value={form.timezone}
              disabled={disabled}
              onChange={(e) =>
                onChange({ timezone: e.target.value }, ["timezone"])
              }
            />
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              IANA timezone (e.g. UTC, America/Mexico_City, America/New_York).
            </Text>
            {errors.timezone && (
              <Text size="small" className="text-ui-fg-error">
                {errors.timezone}
              </Text>
            )}
          </div>
        </div>

        {(form.billing_anchor_mode === "fixed_month_day" ||
          form.billing_anchor_mode === "fixed_weekday" ||
          form.billing_anchor_mode === "fixed_year_date") && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {form.billing_anchor_mode === "fixed_year_date" && (
              <div className="flex flex-col gap-y-2">
                <Label weight="plus">Anchor Month *</Label>
                <Select
                  value={form.anchor_month || "1"}
                  disabled={disabled}
                  onValueChange={(value) =>
                    onChange({ anchor_month: value }, ["anchor_month"])
                  }
                >
                  <Select.Trigger>
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    {MONTH_OPTIONS.map((opt) => (
                      <Select.Item key={opt.value} value={opt.value}>
                        {opt.label}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
                {errors.anchor_month && (
                  <Text size="small" className="text-ui-fg-error">
                    {errors.anchor_month}
                  </Text>
                )}
              </div>
            )}

            {form.billing_anchor_mode === "fixed_weekday" ? (
              <div className="flex flex-col gap-y-2">
                <Label weight="plus">Anchor Weekday *</Label>
                <Select
                  value={form.anchor_day || "1"}
                  disabled={disabled}
                  onValueChange={(value) =>
                    onChange({ anchor_day: value }, ["anchor_day"])
                  }
                >
                  <Select.Trigger>
                    <Select.Value />
                  </Select.Trigger>
                  <Select.Content>
                    {WEEKDAY_OPTIONS.map((opt) => (
                      <Select.Item key={opt.value} value={opt.value}>
                        {opt.label}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
                {errors.anchor_day && (
                  <Text size="small" className="text-ui-fg-error">
                    {errors.anchor_day}
                  </Text>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-y-2">
                <Label weight="plus">Anchor Day (1-31) *</Label>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  step={1}
                  value={form.anchor_day}
                  disabled={disabled}
                  onChange={(e) =>
                    onChange({ anchor_day: e.target.value }, ["anchor_day"])
                  }
                />
                {errors.anchor_day && (
                  <Text size="small" className="text-ui-fg-error">
                    {errors.anchor_day}
                  </Text>
                )}
              </div>
            )}

            <div className="flex flex-col gap-y-2">
              <Label weight="plus">Anchor Cutoff Days</Label>
              <Input
                type="number"
                min={0}
                step={1}
                value={form.anchor_cutoff_days}
                disabled={disabled}
                onChange={(e) =>
                  onChange({ anchor_cutoff_days: e.target.value }, [
                    "anchor_cutoff_days",
                  ])
                }
              />
              {errors.anchor_cutoff_days && (
                <Text size="small" className="text-ui-fg-error">
                  {errors.anchor_cutoff_days}
                </Text>
              )}
            </div>
          </div>
        )}

        {form.billing_anchor_mode !== "fixed_month_day" &&
          form.billing_anchor_mode !== "fixed_weekday" &&
          form.billing_anchor_mode !== "fixed_year_date" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-y-2">
                <Label weight="plus">Anchor Cutoff Days</Label>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={form.anchor_cutoff_days}
                  disabled={disabled}
                  onChange={(e) =>
                    onChange({ anchor_cutoff_days: e.target.value }, [
                      "anchor_cutoff_days",
                    ])
                  }
                />
                {errors.anchor_cutoff_days && (
                  <Text size="small" className="text-ui-fg-error">
                    {errors.anchor_cutoff_days}
                  </Text>
                )}
              </div>
            </div>
          )}
      </div>

      <div className="flex flex-col gap-y-4 border-t border-ui-border-base pt-4">
        <Text size="small" leading="compact" weight="plus">
          Pricing, Billing & Grace Policy
        </Text>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Pricing Mode</Label>
            <Select
              value={form.pricing_mode}
              disabled={disabled}
              onValueChange={(value) => {
                const nextMode = value as PricingMode
                onChange(
                  {
                    pricing_mode: nextMode,
                    discount_pct:
                      nextMode === "catalog_discount" ? form.discount_pct : "",
                  },
                  ["pricing_mode", "discount_pct"]
                )
              }}
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {PRICING_MODE_OPTIONS.map((opt) => (
                  <Select.Item key={opt.value} value={opt.value}>
                    {opt.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>

          {form.pricing_mode === "catalog_discount" && (
            <div className="flex flex-col gap-y-2">
              <Label weight="plus">Discount (%) *</Label>
              <Input
                type="number"
                min={0}
                max={100}
                step="0.01"
                placeholder="10"
                value={form.discount_pct}
                disabled={disabled}
                onChange={(e) =>
                  onChange({ discount_pct: e.target.value }, ["discount_pct"])
                }
              />
              {errors.discount_pct && (
                <Text size="small" className="text-ui-fg-error">
                  {errors.discount_pct}
                </Text>
              )}
            </div>
          )}

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Default Billing Mode</Label>
            <Select
              value={form.default_billing_mode}
              disabled={disabled}
              onValueChange={(value) =>
                onChange({ default_billing_mode: value as BillingMode }, [
                  "default_billing_mode",
                ])
              }
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {BILLING_MODE_OPTIONS.map((opt) => (
                  <Select.Item key={opt.value} value={opt.value}>
                    {opt.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Grace Days</Label>
            <Input
              type="number"
              min={0}
              step={1}
              value={form.grace_days}
              disabled={disabled}
              onChange={(e) =>
                onChange({ grace_days: e.target.value }, ["grace_days"])
              }
            />
            {errors.grace_days && (
              <Text size="small" className="text-ui-fg-error">
                {errors.grace_days}
              </Text>
            )}
          </div>

          <div className="flex flex-col gap-y-2">
            <Label weight="plus">Max Skipped Cycles</Label>
            <Input
              type="number"
              min={1}
              step={1}
              placeholder="Unlimited"
              value={form.max_skipped_cycles}
              disabled={disabled}
              onChange={(e) =>
                onChange({ max_skipped_cycles: e.target.value }, [
                  "max_skipped_cycles",
                ])
              }
            />
            {errors.max_skipped_cycles && (
              <Text size="small" className="text-ui-fg-error">
                {errors.max_skipped_cycles}
              </Text>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
