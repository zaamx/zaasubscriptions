import {
  ActorType,
  BillingAnchorMode,
  BillingMode,
  CycleStatus,
  IntervalUnit,
  PricingMode,
  StartMode,
  SubscriptionStatus,
} from "../../types"
import {
  PLUGIN_NAME,
  assertAutoBillingAllowed,
  getSubscriptionPluginOptions,
} from "../plugin-options"

describe("Subscription plugin options & staging lock", () => {
  it("exports PLUGIN_NAME and all core agnostic enums", () => {
    expect(PLUGIN_NAME).toBe("@zaamx/medusa-subscriptions")

    expect(Object.values(SubscriptionStatus)).toEqual([
      "pending",
      "active",
      "pending_payment",
      "on_hold",
      "pending_cancel",
      "canceled",
      "expired",
      "failed",
    ])
    expect(Object.values(BillingAnchorMode)).toEqual([
      "relative",
      "fixed_month_day",
      "fixed_weekday",
      "fixed_year_date",
      "custom_hook",
    ])
    expect(Object.values(IntervalUnit)).toEqual([
      "day",
      "week",
      "month",
      "year",
    ])
    expect(Object.values(PricingMode)).toEqual([
      "catalog",
      "catalog_discount",
      "fixed_override",
    ])
    expect(Object.values(BillingMode)).toEqual([
      "draft_manual",
      "auto_charge",
    ])
    expect(Object.values(StartMode)).toEqual(["immediate", "scheduled"])
    expect(Object.values(CycleStatus)).toEqual([
      "creating",
      "draft_open",
      "payment_authorized",
      "paid",
      "failed",
      "skipped",
      "canceled",
    ])
    expect(Object.values(ActorType)).toEqual(["customer", "agent", "admin"])
  })

  describe("getSubscriptionPluginOptions", () => {
    it("returns safe defaults when plugin is not configured or configModule cannot be resolved", () => {
      const emptyContainer = {
        resolve: () => ({ plugins: [] }),
      }

      expect(getSubscriptionPluginOptions(emptyContainer)).toEqual({
        auto_billing_enabled: false,
        allowed_environment: undefined,
        default_timezone: "UTC",
        default_billing_mode: "draft_manual",
        default_grace_days: 7,
        max_customer_suspensions: 3,
        billing_cron: "0 1 * * *",
        expiration_cron: "30 1 * * *",
        retry_intervals_hours: [12, 12, 24, 48, 72],
      })

      const throwingContainer = {
        resolve: () => {
          throw new Error("configModule missing")
        },
      }

      expect(getSubscriptionPluginOptions(throwingContainer)).toEqual({
        auto_billing_enabled: false,
        allowed_environment: undefined,
        default_timezone: "UTC",
        default_billing_mode: "draft_manual",
        default_grace_days: 7,
        max_customer_suspensions: 3,
        billing_cron: "0 1 * * *",
        expiration_cron: "30 1 * * *",
        retry_intervals_hours: [12, 12, 24, 48, 72],
      })
    })

    it("handles string plugin registration and merges configured overrides while preserving zero values", () => {
      const stringEntryContainer = {
        resolve: () => ({
          plugins: ["@example/other-plugin", PLUGIN_NAME],
        }),
      }

      expect(getSubscriptionPluginOptions(stringEntryContainer).auto_billing_enabled).toBe(false)

      const configuredContainer = {
        resolve: () => ({
          plugins: [
            { resolve: "@example/custom-plugin", options: { some_flag: true } },
            {
              resolve: PLUGIN_NAME,
              options: {
                auto_billing_enabled: true,
                allowed_environment: "production",
                default_timezone: "America/Mexico_City",
                default_billing_mode: "auto_charge",
                default_grace_days: 0,
                max_customer_suspensions: 0,
                retry_intervals_hours: [6, 24],
              },
            },
          ],
        }),
      }

      const resolved = getSubscriptionPluginOptions(configuredContainer)
      expect(resolved).toEqual({
        auto_billing_enabled: true,
        allowed_environment: "production",
        default_timezone: "America/Mexico_City",
        default_billing_mode: "auto_charge",
        default_grace_days: 0,
        max_customer_suspensions: 0,
        billing_cron: "0 1 * * *",
        expiration_cron: "30 1 * * *",
        retry_intervals_hours: [6, 24],
      })

      resolved.retry_intervals_hours.push(99)
      expect(
        getSubscriptionPluginOptions(configuredContainer).retry_intervals_hours
      ).toEqual([6, 24])
    })
  })

  describe("assertAutoBillingAllowed (Staging Lock)", () => {
    it("returns auto_billing_disabled when auto_billing_enabled is false", () => {
      expect(
        assertAutoBillingAllowed(
          { auto_billing_enabled: false, allowed_environment: "production" },
          "production"
        )
      ).toEqual({ allowed: false, reason: "auto_billing_disabled" })

      expect(assertAutoBillingAllowed({})).toEqual({
        allowed: false,
        reason: "auto_billing_disabled",
      })
    })

    it("returns environment_mismatch when allowed_environment does not match currentEnv", () => {
      expect(
        assertAutoBillingAllowed(
          { auto_billing_enabled: true, allowed_environment: "production" },
          "staging"
        )
      ).toEqual({ allowed: false, reason: "environment_mismatch" })
    })

    it("falls back to APP_ENV or NODE_ENV when currentEnv is omitted", () => {
      const prevAppEnv = process.env.APP_ENV
      const prevNodeEnv = process.env.NODE_ENV
      try {
        process.env.APP_ENV = "staging"
        process.env.NODE_ENV = "production"
        expect(
          assertAutoBillingAllowed({
            auto_billing_enabled: true,
            allowed_environment: "production",
          })
        ).toEqual({ allowed: false, reason: "environment_mismatch" })

        process.env.APP_ENV = "production"
        expect(
          assertAutoBillingAllowed({
            auto_billing_enabled: true,
            allowed_environment: "production",
          })
        ).toEqual({ allowed: true })
      } finally {
        if (prevAppEnv === undefined) delete process.env.APP_ENV
        else process.env.APP_ENV = prevAppEnv
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = prevNodeEnv
      }
    })

    it("returns allowed: true when enabled and environment matches (or allowed_environment is unset)", () => {
      expect(
        assertAutoBillingAllowed(
          { auto_billing_enabled: true, allowed_environment: "production" },
          "production"
        )
      ).toEqual({ allowed: true })

      expect(
        assertAutoBillingAllowed({ auto_billing_enabled: true }, "staging")
      ).toEqual({ allowed: true })
    })
  })
})
