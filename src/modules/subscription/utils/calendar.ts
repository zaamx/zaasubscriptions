import { DateTime, DurationLikeObject } from "luxon"
import { BillingAnchorMode, IntervalUnit, StartMode } from "../types"

export type IntervalUnitValue = IntervalUnit | `${IntervalUnit}`
export type BillingAnchorModeValue = BillingAnchorMode | `${BillingAnchorMode}`
export type StartModeValue = StartMode | `${StartMode}`

export type PlanScheduleSpec = {
  id?: string
  interval_unit: IntervalUnitValue
  interval_count: number
  duration_cycles?: number | null
  billing_anchor_mode: BillingAnchorModeValue
  anchor_day?: number | null
  anchor_month?: number | null
  anchor_cutoff_days?: number | null
  timezone?: string | null
}

export type CalculateDateInput = {
  baseDate: Date
  plan: PlanScheduleSpec
  customResolver?: (baseDate: Date) => Date
}

export type InitialScheduleInput = {
  now?: Date
  start_mode: StartModeValue
  start_at?: Date | null
  plan: PlanScheduleSpec
  customResolver?: (baseDate: Date) => Date
}

export type InitialScheduleResult = {
  start_at: Date
  next_billing_at: Date
  end_at: Date | null
  generate_immediately: boolean
}

export type GroupingKeyInput = {
  plan_id?: string
  plan: PlanScheduleSpec
  start_mode: StartModeValue
  start_at?: Date | null
}

const INTERVAL_DURATION_KEY: Record<IntervalUnit, keyof DurationLikeObject> = {
  [IntervalUnit.DAY]: "days",
  [IntervalUnit.WEEK]: "weeks",
  [IntervalUnit.MONTH]: "months",
  [IntervalUnit.YEAR]: "years",
}

function resolveZone(timezone?: string | null): string {
  const trimmed = timezone?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : "UTC"
}

function assertValidDate(date: Date, label: string): Date {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label}: expected a valid Date instance`)
  }
  return date
}

function toZonedDateTime(date: Date, timezone?: string | null): DateTime {
  assertValidDate(date, "date")
  const zone = resolveZone(timezone)
  const dt = DateTime.fromJSDate(date, { zone })
  if (!dt.isValid) {
    throw new Error(
      `Invalid timezone "${zone}": ${dt.invalidReason ?? "unknown error"}`
    )
  }
  return dt
}

function assertPositiveInt(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${label}: expected a positive integer, got ${value}`)
  }
  return value
}

function assertIntInRange(
  value: number | null | undefined,
  min: number,
  max: number,
  label: string
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `Invalid ${label}: expected an integer between ${min} and ${max}, got ${value}`
    )
  }
  return value
}

function addInterval(
  dt: DateTime,
  unit: IntervalUnitValue,
  count: number
): DateTime {
  const durationKey = INTERVAL_DURATION_KEY[unit as IntervalUnit]
  if (!durationKey) {
    throw new Error(`Unsupported interval_unit: "${String(unit)}"`)
  }
  return dt.plus({ [durationKey]: count })
}

function setYearMonthDay(
  dt: DateTime,
  year: number,
  month: number,
  anchorDay: number
): DateTime {
  const monthStart = dt.set({ year, month, day: 1 })
  const clampedDay = Math.min(anchorDay, monthStart.daysInMonth!)
  return dt.set({ year, month, day: clampedDay })
}

function resolveFixedMonthDay(
  dt: DateTime,
  plan: PlanScheduleSpec,
  count: number
): DateTime {
  const anchorDay = assertIntInRange(plan.anchor_day, 1, 31, "anchor_day")
  const cutoff = Math.max(0, plan.anchor_cutoff_days ?? 0)
  const targetDayThisMonth = Math.min(anchorDay, dt.daysInMonth!)
  const daysUntil = targetDayThisMonth - dt.day
  const monthsToAdd =
    plan.interval_unit === IntervalUnit.YEAR ? count * 12 : count

  if (daysUntil > cutoff) {
    if (monthsToAdd > 1) {
      const targetMonth = dt.startOf("month").plus({ months: monthsToAdd - 1 })
      return setYearMonthDay(dt, targetMonth.year, targetMonth.month, anchorDay)
    }
    return dt.set({ day: targetDayThisMonth })
  }

  const targetMonth = dt.startOf("month").plus({ months: monthsToAdd })
  return setYearMonthDay(dt, targetMonth.year, targetMonth.month, anchorDay)
}

function resolveFixedWeekday(
  dt: DateTime,
  plan: PlanScheduleSpec,
  count: number
): DateTime {
  const anchorWeekday = assertIntInRange(plan.anchor_day, 1, 7, "anchor_day")
  const cutoff = Math.max(0, plan.anchor_cutoff_days ?? 0)
  const daysUntil = (anchorWeekday - dt.weekday + 7) % 7
  const anchored = dt.plus({ days: daysUntil })

  if (plan.interval_unit === IntervalUnit.WEEK) {
    if (daysUntil > cutoff) {
      return count > 1 ? anchored.plus({ weeks: count - 1 }) : anchored
    }
    return anchored.plus({ weeks: count })
  }

  if (daysUntil > cutoff && plan.interval_unit === IntervalUnit.DAY && count <= 7) {
    return anchored
  }

  const shifted = addInterval(anchored, plan.interval_unit, count)
  const alignDelta = (anchorWeekday - shifted.weekday + 7) % 7
  return shifted.plus({ days: alignDelta })
}

function resolveFixedYearDate(
  dt: DateTime,
  plan: PlanScheduleSpec,
  count: number
): DateTime {
  const anchorMonth = assertIntInRange(plan.anchor_month, 1, 12, "anchor_month")
  const anchorDay = assertIntInRange(plan.anchor_day, 1, 31, "anchor_day")
  const cutoff = Math.max(0, plan.anchor_cutoff_days ?? 0)

  const candidateThisYear = setYearMonthDay(
    dt,
    dt.year,
    anchorMonth,
    anchorDay
  )
  const daysUntil =
    (Date.UTC(
      candidateThisYear.year,
      candidateThisYear.month - 1,
      candidateThisYear.day
    ) -
      Date.UTC(dt.year, dt.month - 1, dt.day)) /
    86_400_000

  const yearsToAdd =
    plan.interval_unit === IntervalUnit.YEAR
      ? count
      : Math.max(1, Math.ceil(count / 12))

  if (daysUntil > cutoff) {
    if (yearsToAdd > 1) {
      return setYearMonthDay(
        dt,
        dt.year + yearsToAdd - 1,
        anchorMonth,
        anchorDay
      )
    }
    return candidateThisYear
  }

  return setYearMonthDay(dt, dt.year + yearsToAdd, anchorMonth, anchorDay)
}

/**
 * Computes the next billing date in UTC after performing calendar arithmetic
 * inside `plan.timezone || "UTC"`.
 */
export function calculateNextBillingDate(input: CalculateDateInput): Date {
  const { baseDate, plan, customResolver } = input
  const count = assertPositiveInt(plan.interval_count, "interval_count")
  const dt = toZonedDateTime(baseDate, plan.timezone)

  switch (plan.billing_anchor_mode) {
    case BillingAnchorMode.RELATIVE:
      return addInterval(dt, plan.interval_unit, count).toUTC().toJSDate()

    case BillingAnchorMode.FIXED_MONTH_DAY:
      return resolveFixedMonthDay(dt, plan, count).toUTC().toJSDate()

    case BillingAnchorMode.FIXED_WEEKDAY:
      return resolveFixedWeekday(dt, plan, count).toUTC().toJSDate()

    case BillingAnchorMode.FIXED_YEAR_DATE:
      return resolveFixedYearDate(dt, plan, count).toUTC().toJSDate()

    case BillingAnchorMode.CUSTOM_HOOK: {
      if (typeof customResolver !== "function") {
        throw new Error(
          'Cannot calculate next billing date for billing_anchor_mode "custom_hook" without a customResolver'
        )
      }
      const resolved = assertValidDate(
        customResolver(baseDate),
        "customResolver result"
      )
      return DateTime.fromJSDate(resolved, { zone: resolveZone(plan.timezone) })
        .toUTC()
        .toJSDate()
    }

    default:
      throw new Error(
        `Unsupported billing_anchor_mode: "${String(plan.billing_anchor_mode)}"`
      )
  }
}

/**
 * Computes the expiration date (`end_at`) after `plan.duration_cycles` cycles,
 * or returns `null` for indefinite plans.
 */
export function calculateExpirationDate(
  startAt: Date,
  plan: PlanScheduleSpec,
  customResolver?: (baseDate: Date) => Date
): Date | null {
  assertValidDate(startAt, "startAt")

  if (plan.duration_cycles === null || plan.duration_cycles === undefined) {
    return null
  }

  const cycles = assertPositiveInt(plan.duration_cycles, "duration_cycles")
  const count = assertPositiveInt(plan.interval_count, "interval_count")

  if (plan.billing_anchor_mode === BillingAnchorMode.RELATIVE) {
    const dt = toZonedDateTime(startAt, plan.timezone)
    return addInterval(dt, plan.interval_unit, count * cycles)
      .toUTC()
      .toJSDate()
  }

  let cursor = new Date(startAt.getTime())
  for (let i = 0; i < cycles; i += 1) {
    cursor = calculateNextBillingDate({
      baseDate: cursor,
      plan,
      customResolver,
    })
  }
  return cursor
}

/**
 * Computes initial `start_at`, `next_billing_at`, `end_at`, and `generate_immediately`
 * for `immediate` vs `scheduled` start modes.
 */
export function calculateInitialSchedule(
  input: InitialScheduleInput
): InitialScheduleResult {
  const now = input.now ? assertValidDate(input.now, "now") : new Date()
  const { plan, start_mode, customResolver } = input

  if (start_mode === StartMode.IMMEDIATE) {
    const start_at = new Date(now.getTime())
    const next_billing_at = calculateNextBillingDate({
      baseDate: start_at,
      plan,
      customResolver,
    })
    const end_at = calculateExpirationDate(start_at, plan, customResolver)

    return {
      start_at,
      next_billing_at,
      end_at,
      generate_immediately: true,
    }
  }

  if (start_mode === StartMode.SCHEDULED) {
    const start_at = input.start_at
      ? new Date(assertValidDate(input.start_at, "start_at").getTime())
      : calculateNextBillingDate({
          baseDate: now,
          plan,
          customResolver,
        })

    const next_billing_at = new Date(start_at.getTime())
    const end_at = calculateExpirationDate(start_at, plan, customResolver)

    return {
      start_at,
      next_billing_at,
      end_at,
      generate_immediately: false,
    }
  }

  throw new Error(`Unsupported start_mode: "${String(start_mode)}"`)
}

/**
 * Builds a deterministic grouping key so items sharing the same plan cadence,
 * anchor configuration, start mode, and start date are grouped into one subscription.
 */
export function buildGroupingKey(input: GroupingKeyInput): string {
  const { plan, start_mode, start_at } = input
  const planId = input.plan_id ?? plan.id ?? "no_plan"
  const zone = resolveZone(plan.timezone)
  const startDatePart = start_at
    ? toZonedDateTime(start_at, zone).toISODate()
    : "auto"

  return [
    planId,
    plan.interval_unit,
    plan.interval_count,
    plan.duration_cycles ?? "inf",
    plan.billing_anchor_mode,
    plan.anchor_day ?? "none",
    plan.anchor_month ?? "none",
    plan.anchor_cutoff_days ?? 0,
    zone,
    start_mode,
    startDatePart,
  ].join("|")
}

/**
 * Builds a deterministic idempotency key for a subscription billing cycle.
 */
export function buildCycleKey(
  subscriptionId: string,
  cycleNumber: number,
  scheduledFor: Date
): string {
  if (!subscriptionId || subscriptionId.trim().length === 0) {
    throw new Error("Invalid subscriptionId: expected a non-empty string")
  }
  const normalizedCycle = assertPositiveInt(cycleNumber, "cycleNumber")
  const utcDate = toZonedDateTime(scheduledFor, "UTC").toISODate()

  return `${subscriptionId.trim()}:c${normalizedCycle}:${utcDate}`
}
