import { BillingAnchorMode, IntervalUnit, StartMode } from "../../types"
import {
  PlanScheduleSpec,
  buildCycleKey,
  buildGroupingKey,
  calculateExpirationDate,
  calculateInitialSchedule,
  calculateNextBillingDate,
} from "../calendar"

describe("Pure Calendar, Billing Anchor & Grouping Key Engine", () => {
  describe("calculateNextBillingDate — relative mode", () => {
    it("adds 30 days accurately (2026-05-12 + 30 days -> 2026-06-11)", () => {
      const plan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.DAY,
        interval_count: 30,
        billing_anchor_mode: BillingAnchorMode.RELATIVE,
        timezone: "UTC",
      }

      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-12T10:00:00.000Z"),
        plan,
      })

      expect(next.toISOString()).toBe("2026-06-11T10:00:00.000Z")
    })

    it("clamps month-end dates on non-leap and leap years (Jan 31 -> Feb 28 / Feb 29)", () => {
      const plan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.MONTH,
        interval_count: 1,
        billing_anchor_mode: BillingAnchorMode.RELATIVE,
        timezone: "UTC",
      }

      const nonLeap = calculateNextBillingDate({
        baseDate: new Date("2026-01-31T08:30:00.000Z"),
        plan,
      })
      expect(nonLeap.toISOString()).toBe("2026-02-28T08:30:00.000Z")

      const leap = calculateNextBillingDate({
        baseDate: new Date("2028-01-31T08:30:00.000Z"),
        plan,
      })
      expect(leap.toISOString()).toBe("2028-02-29T08:30:00.000Z")
    })

    it("supports week and year intervals including Feb 29 -> Feb 28", () => {
      const weekPlan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.WEEK,
        interval_count: 2,
        billing_anchor_mode: BillingAnchorMode.RELATIVE,
        timezone: "UTC",
      }
      expect(
        calculateNextBillingDate({
          baseDate: new Date("2026-05-01T00:00:00.000Z"),
          plan: weekPlan,
        }).toISOString()
      ).toBe("2026-05-15T00:00:00.000Z")

      const yearPlan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.YEAR,
        interval_count: 1,
        billing_anchor_mode: BillingAnchorMode.RELATIVE,
        timezone: "UTC",
      }
      expect(
        calculateNextBillingDate({
          baseDate: new Date("2024-02-29T12:00:00.000Z"),
          plan: yearPlan,
        }).toISOString()
      ).toBe("2025-02-28T12:00:00.000Z")
    })
  })

  describe("calculateNextBillingDate — fixed_month_day mode", () => {
    const mexicoDay5Plan: PlanScheduleSpec = {
      interval_unit: IntervalUnit.MONTH,
      interval_count: 1,
      billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
      anchor_day: 5,
      anchor_cutoff_days: 3,
      timezone: "America/Mexico_City",
    }

    it("schedules day 5 of same month when created on day 1 (outside 3-day cutoff)", () => {
      // 2026-05-01 10:00 America/Mexico_City (UTC-6) = 2026-05-01T16:00:00.000Z
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-01T16:00:00.000Z"),
        plan: mexicoDay5Plan,
      })

      expect(next.toISOString()).toBe("2026-05-05T16:00:00.000Z")
    })

    it("jumps to day 5 of next month when created on day 3 (within 3-day cutoff)", () => {
      // 2026-05-03 10:00 America/Mexico_City (UTC-6) = 2026-05-03T16:00:00.000Z
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-03T16:00:00.000Z"),
        plan: mexicoDay5Plan,
      })

      expect(next.toISOString()).toBe("2026-06-05T16:00:00.000Z")
    })

    it("jumps to day 5 of next month when created on day 6", () => {
      // 2026-05-06 10:00 America/Mexico_City (UTC-6) = 2026-05-06T16:00:00.000Z
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-06T16:00:00.000Z"),
        plan: mexicoDay5Plan,
      })

      expect(next.toISOString()).toBe("2026-06-05T16:00:00.000Z")
    })

    it("evaluates cutoff in plan timezone across UTC midnight boundary (America/Mexico_City vs UTC)", () => {
      // 2026-05-02T04:00:00.000Z is 2026-05-01T22:00:00-06:00 in America/Mexico_City (day 1, 4 days before May 5 -> NOT in 3-day cutoff)
      // In UTC it would be day 2 (3 days before May 5 -> would falsely trigger 3-day cutoff!)
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-02T04:00:00.000Z"),
        plan: mexicoDay5Plan,
      })

      // May 5 22:00-06:00 = 2026-05-06T04:00:00.000Z
      expect(next.toISOString()).toBe("2026-05-06T04:00:00.000Z")
    })

    it("clamps anchor_day: 31 in February to Feb 28 (non-leap) and Feb 29 (leap), then recovers Mar 31", () => {
      const day31Plan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.MONTH,
        interval_count: 1,
        billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
        anchor_day: 31,
        anchor_cutoff_days: 0,
        timezone: "UTC",
      }

      const feb2026 = calculateNextBillingDate({
        baseDate: new Date("2026-01-31T12:00:00.000Z"),
        plan: day31Plan,
      })
      expect(feb2026.toISOString()).toBe("2026-02-28T12:00:00.000Z")

      const mar2026 = calculateNextBillingDate({
        baseDate: feb2026,
        plan: day31Plan,
      })
      expect(mar2026.toISOString()).toBe("2026-03-31T12:00:00.000Z")

      const feb2028 = calculateNextBillingDate({
        baseDate: new Date("2028-01-31T12:00:00.000Z"),
        plan: day31Plan,
      })
      expect(feb2028.toISOString()).toBe("2028-02-29T12:00:00.000Z")
    })
  })

  describe("calculateNextBillingDate — fixed_weekday mode", () => {
    const fourWeekMondayPlan: PlanScheduleSpec = {
      interval_unit: IntervalUnit.WEEK,
      interval_count: 4,
      billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
      anchor_day: 1, // Monday
      anchor_cutoff_days: 0,
      timezone: "America/Mexico_City",
    }

    it("advances 4 weeks aligned to Monday in plan timezone and returns UTC Date", () => {
      // 2026-05-05T02:00:00.000Z is Monday 2026-05-04 20:00-06:00 in America/Mexico_City (Tuesday in UTC!)
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-05-05T02:00:00.000Z"),
        plan: fourWeekMondayPlan,
      })

      // 4 weeks later is Monday 2026-06-01 20:00-06:00 = 2026-06-02T02:00:00.000Z
      expect(next.toISOString()).toBe("2026-06-02T02:00:00.000Z")
    })

    it("advances multi-week fixed_weekday plans by (count - 1) weeks beyond upcoming anchor when outside cutoff, and count weeks when within cutoff", () => {
      // 2026-05-06 is Wednesday (5 days before Monday 2026-05-11)
      const wednesday = new Date("2026-05-06T16:00:00.000Z")

      // Every 4 weeks on Monday (cutoff=0): never bills 5 days later; advances 3 weeks beyond May 11 -> Monday 2026-06-01 (26 days)
      const nextFourWeekMonday = calculateNextBillingDate({
        baseDate: wednesday,
        plan: fourWeekMondayPlan,
      })
      expect(nextFourWeekMonday.toISOString()).toBe("2026-06-01T16:00:00.000Z")

      // Within 5-day cutoff: advances full 4 weeks beyond May 11 -> Monday 2026-06-08 (33 days)
      const withCutoff = calculateNextBillingDate({
        baseDate: wednesday,
        plan: { ...fourWeekMondayPlan, anchor_cutoff_days: 5 },
      })
      expect(withCutoff.toISOString()).toBe("2026-06-08T16:00:00.000Z")

      // 1-week plan (count=1) outside cutoff still aligns to upcoming Monday (5 days later)
      const weeklyMonday = calculateNextBillingDate({
        baseDate: wednesday,
        plan: { ...fourWeekMondayPlan, interval_count: 1 },
      })
      expect(weeklyMonday.toISOString()).toBe("2026-05-11T16:00:00.000Z")
    })

    it("never bills multi-month fixed_month_day plans a few days later when outside cutoff", () => {
      const semiannualDay15: PlanScheduleSpec = {
        interval_unit: IntervalUnit.MONTH,
        interval_count: 6,
        billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
        anchor_day: 15,
        anchor_cutoff_days: 0,
        timezone: "America/Mexico_City",
      }

      // Dec 9 (6 days before Dec 15) -> advances 5 months to May 15 instead of Dec 15
      const fromDec9 = calculateNextBillingDate({
        baseDate: new Date("2026-12-09T18:00:00.000Z"),
        plan: semiannualDay15,
      })
      expect(fromDec9.toISOString()).toBe("2027-05-15T18:00:00.000Z")

      // Renewal on anchor day Dec 15 -> advances full 6 months to June 15
      const fromDec15 = calculateNextBillingDate({
        baseDate: new Date("2026-12-15T18:00:00.000Z"),
        plan: semiannualDay15,
      })
      expect(fromDec15.toISOString()).toBe("2027-06-15T18:00:00.000Z")
    })
  })

  describe("calculateNextBillingDate — fixed_year_date mode", () => {
    const feb29AnnualPlan: PlanScheduleSpec = {
      interval_unit: IntervalUnit.YEAR,
      interval_count: 1,
      billing_anchor_mode: BillingAnchorMode.FIXED_YEAR_DATE,
      anchor_month: 2,
      anchor_day: 29,
      anchor_cutoff_days: 0,
      timezone: "UTC",
    }

    it("clamps Feb 29 to Feb 28 on non-leap years and restores Feb 29 on leap years", () => {
      const in2026 = calculateNextBillingDate({
        baseDate: new Date("2026-01-15T09:00:00.000Z"),
        plan: feb29AnnualPlan,
      })
      expect(in2026.toISOString()).toBe("2026-02-28T09:00:00.000Z")

      const in2027 = calculateNextBillingDate({
        baseDate: in2026,
        plan: feb29AnnualPlan,
      })
      expect(in2027.toISOString()).toBe("2027-02-28T09:00:00.000Z")

      const in2028 = calculateNextBillingDate({
        baseDate: in2027,
        plan: feb29AnnualPlan,
      })
      expect(in2028.toISOString()).toBe("2028-02-29T09:00:00.000Z")
    })

    it("computes integer calendar-day cutoff accurately across fall-back and spring-forward DST transitions", () => {
      // 2026-11-01 in America/New_York is fall-back (EDT -04:00 -> EST -05:00, 25-hour day)
      const fallBackAnnualPlan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.YEAR,
        interval_count: 1,
        billing_anchor_mode: BillingAnchorMode.FIXED_YEAR_DATE,
        anchor_month: 11,
        anchor_day: 3,
        anchor_cutoff_days: 3,
        timezone: "America/New_York",
      }

      // 2026-10-31 10:00 EDT = 3 calendar days before Nov 3 -> within 3-day cutoff -> jumps to 2027-11-03 10:00 EDT (2027 fall-back is Nov 7)
      const withinFallBackCutoff = calculateNextBillingDate({
        baseDate: new Date("2026-10-31T14:00:00.000Z"),
        plan: fallBackAnnualPlan,
      })
      expect(withinFallBackCutoff.toISOString()).toBe("2027-11-03T14:00:00.000Z")

      // 2026-10-30 10:00 EDT = 4 calendar days before Nov 3 -> outside 3-day cutoff -> 2026-11-03 10:00 EST
      const outsideFallBackCutoff = calculateNextBillingDate({
        baseDate: new Date("2026-10-30T14:00:00.000Z"),
        plan: fallBackAnnualPlan,
      })
      expect(outsideFallBackCutoff.toISOString()).toBe("2026-11-03T15:00:00.000Z")

      // 2026-03-08 in America/New_York is spring-forward (EST -05:00 -> EDT -04:00, 23-hour day)
      const springForwardAnnualPlan: PlanScheduleSpec = {
        interval_unit: IntervalUnit.YEAR,
        interval_count: 1,
        billing_anchor_mode: BillingAnchorMode.FIXED_YEAR_DATE,
        anchor_month: 3,
        anchor_day: 9,
        anchor_cutoff_days: 3,
        timezone: "America/New_York",
      }

      // 2026-03-06 10:00 EST = 3 calendar days before Mar 9 -> within 3-day cutoff -> jumps to 2027-03-09 10:00 EST (2027 spring-forward is Mar 14)
      const withinSpringCutoff = calculateNextBillingDate({
        baseDate: new Date("2026-03-06T15:00:00.000Z"),
        plan: springForwardAnnualPlan,
      })
      expect(withinSpringCutoff.toISOString()).toBe("2027-03-09T15:00:00.000Z")

      // 2026-03-05 10:00 EST = 4 calendar days before Mar 9 -> outside 3-day cutoff -> 2026-03-09 10:00 EDT
      const outsideSpringCutoff = calculateNextBillingDate({
        baseDate: new Date("2026-03-05T15:00:00.000Z"),
        plan: springForwardAnnualPlan,
      })
      expect(outsideSpringCutoff.toISOString()).toBe("2026-03-09T14:00:00.000Z")
    })
  })

  describe("calculateNextBillingDate — custom_hook mode", () => {
    const customPlan: PlanScheduleSpec = {
      interval_unit: IntervalUnit.MONTH,
      interval_count: 1,
      billing_anchor_mode: BillingAnchorMode.CUSTOM_HOOK,
      timezone: "UTC",
    }

    it("uses customResolver when provided", () => {
      const expected = new Date("2026-07-15T12:00:00.000Z")
      const next = calculateNextBillingDate({
        baseDate: new Date("2026-06-01T12:00:00.000Z"),
        plan: customPlan,
        customResolver: () => expected,
      })

      expect(next.toISOString()).toBe(expected.toISOString())
    })

    it("throws a descriptive error when custom_hook is invoked without customResolver", () => {
      expect(() =>
        calculateNextBillingDate({
          baseDate: new Date("2026-06-01T12:00:00.000Z"),
          plan: customPlan,
        })
      ).toThrow(/custom_hook.*customResolver/i)
    })
  })

  describe("calculateInitialSchedule & calculateExpirationDate", () => {
    const monthlyFixed5Plan: PlanScheduleSpec = {
      id: "plan_monthly_5",
      interval_unit: IntervalUnit.MONTH,
      interval_count: 1,
      duration_cycles: 3,
      billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
      anchor_day: 5,
      anchor_cutoff_days: 3,
      timezone: "America/Mexico_City",
    }

    it("handles start_mode: immediate by starting now, flagging immediate draft, and computing cycle 2 + end_at", () => {
      const now = new Date("2026-05-01T16:00:00.000Z")
      const schedule = calculateInitialSchedule({
        now,
        start_mode: StartMode.IMMEDIATE,
        plan: monthlyFixed5Plan,
      })

      expect(schedule.generate_immediately).toBe(true)
      expect(schedule.start_at.toISOString()).toBe("2026-05-01T16:00:00.000Z")
      expect(schedule.next_billing_at.toISOString()).toBe(
        "2026-05-05T16:00:00.000Z"
      )
      expect(schedule.end_at?.toISOString()).toBe("2026-07-05T16:00:00.000Z")
    })

    it("handles start_mode: scheduled with explicit start_at", () => {
      const now = new Date("2026-05-01T16:00:00.000Z")
      const explicitStart = new Date("2026-06-10T16:00:00.000Z")
      const schedule = calculateInitialSchedule({
        now,
        start_mode: StartMode.SCHEDULED,
        start_at: explicitStart,
        plan: {
          ...monthlyFixed5Plan,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          duration_cycles: 2,
        },
      })

      expect(schedule.generate_immediately).toBe(false)
      expect(schedule.start_at.toISOString()).toBe("2026-06-10T16:00:00.000Z")
      expect(schedule.next_billing_at.toISOString()).toBe(
        "2026-06-10T16:00:00.000Z"
      )
      expect(schedule.end_at?.toISOString()).toBe("2026-08-10T16:00:00.000Z")
    })

    it("handles start_mode: scheduled without explicit start_at by resolving next anchor", () => {
      // Day 3 is within 3-day cutoff -> next anchor jumps to June 5
      const now = new Date("2026-05-03T16:00:00.000Z")
      const schedule = calculateInitialSchedule({
        now,
        start_mode: StartMode.SCHEDULED,
        plan: { ...monthlyFixed5Plan, duration_cycles: null },
      })

      expect(schedule.generate_immediately).toBe(false)
      expect(schedule.start_at.toISOString()).toBe("2026-06-05T16:00:00.000Z")
      expect(schedule.next_billing_at.toISOString()).toBe(
        "2026-06-05T16:00:00.000Z"
      )
      expect(schedule.end_at).toBeNull()
    })

    it("calculateExpirationDate returns null when duration_cycles is null and avoids month-end drift", () => {
      const indefinite = calculateExpirationDate(
        new Date("2026-01-31T00:00:00.000Z"),
        {
          interval_unit: IntervalUnit.MONTH,
          interval_count: 1,
          duration_cycles: null,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          timezone: "UTC",
        }
      )
      expect(indefinite).toBeNull()

      const threeMonthsFromJan31 = calculateExpirationDate(
        new Date("2026-01-31T00:00:00.000Z"),
        {
          interval_unit: IntervalUnit.MONTH,
          interval_count: 1,
          duration_cycles: 3,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          timezone: "UTC",
        }
      )
      expect(threeMonthsFromJan31?.toISOString()).toBe(
        "2026-04-30T00:00:00.000Z"
      )
    })
  })

  describe("buildGroupingKey & buildCycleKey", () => {
    const monthlyDay5: PlanScheduleSpec = {
      id: "plan_monthly_5",
      interval_unit: IntervalUnit.MONTH,
      interval_count: 1,
      billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
      anchor_day: 5,
      anchor_cutoff_days: 3,
      timezone: "America/Mexico_City",
    }

    it("produces identical grouping keys for items with the same plan and start_mode", () => {
      const keyA = buildGroupingKey({
        plan: monthlyDay5,
        start_mode: StartMode.IMMEDIATE,
      })
      const keyB = buildGroupingKey({
        plan: { ...monthlyDay5 },
        start_mode: StartMode.IMMEDIATE,
      })

      expect(keyA).toBe(keyB)
    })

    it("produces distinct grouping keys for monthly vs annual, anchor_day 5 vs 15, and different start_mode/start_at", () => {
      const baseKey = buildGroupingKey({
        plan: monthlyDay5,
        start_mode: StartMode.SCHEDULED,
        start_at: new Date("2026-06-05T16:00:00.000Z"),
      })

      const day15Key = buildGroupingKey({
        plan: { ...monthlyDay5, id: "plan_monthly_15", anchor_day: 15 },
        start_mode: StartMode.SCHEDULED,
        start_at: new Date("2026-06-05T16:00:00.000Z"),
      })

      const annualKey = buildGroupingKey({
        plan: {
          id: "plan_annual",
          interval_unit: IntervalUnit.YEAR,
          interval_count: 1,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          timezone: "America/Mexico_City",
        },
        start_mode: StartMode.SCHEDULED,
        start_at: new Date("2026-06-05T16:00:00.000Z"),
      })

      const immediateKey = buildGroupingKey({
        plan: monthlyDay5,
        start_mode: StartMode.IMMEDIATE,
      })

      const differentStartDateKey = buildGroupingKey({
        plan: monthlyDay5,
        start_mode: StartMode.SCHEDULED,
        start_at: new Date("2026-07-05T16:00:00.000Z"),
      })

      expect(
        new Set([
          baseKey,
          day15Key,
          annualKey,
          immediateKey,
          differentStartDateKey,
        ]).size
      ).toBe(5)
    })

    it("builds deterministic cycle keys unique per subscription, cycle number, and scheduled date", () => {
      const scheduled = new Date("2026-05-05T16:00:00.000Z")
      const k1 = buildCycleKey("sub_01", 1, scheduled)
      const k1SameDay = buildCycleKey(
        "sub_01",
        1,
        new Date("2026-05-05T23:59:59.000Z")
      )
      const k2 = buildCycleKey("sub_01", 2, new Date("2026-06-05T16:00:00.000Z"))
      const otherSub = buildCycleKey("sub_02", 1, scheduled)

      expect(k1).toBe(k1SameDay)
      expect(k1).not.toBe(k2)
      expect(k1).not.toBe(otherSub)
    })
  })
})
