import fs from "fs"
import path from "path"
import {
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PlanScope,
  PricingMode,
  StartMode,
  SubscriptionStatus,
} from "../../modules/subscription/types"
import {
  AdminCancelSubscriptionSchema,
  AdminCreateSubscriptionPlanSchema,
  AdminCreateSubscriptionsSchema,
  AdminGenerateDraftSchema,
  AdminGetSubscriptionsQuerySchema,
  AdminMigrateLegacySubscriptionsSchema,
  AdminProcessDueSubscriptionsSchema,
  AdminResumeSubscriptionSchema,
  AdminUpdateSubscriptionPlanSchema,
  AdminUpdateSubscriptionSchema,
  AdminUpsertProductSubscriptionConfigSchema,
  StoreCancelSubscriptionSchema,
  StoreCreateSubscriptionsSchema,
  StoreGenerateDraftSchema,
  StoreGetSubscriptionsQuerySchema,
  StorePauseSubscriptionSchema,
  StoreResumeSubscriptionSchema,
  StoreSkipCycleSubscriptionSchema,
  StoreSubscriptionItemSchema,
  StoreUpdateSubscriptionSchema,
} from "../middlewares"

const API_ROOT = path.resolve(__dirname, "..")

function collectRouteFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const results: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectRouteFiles(full))
    } else if (entry.isFile() && entry.name === "route.ts") {
      results.push(full)
    }
  }
  return results.sort()
}

describe("Task 9 API Middlewares & Strict Zod Schemas", () => {
  describe("Store Subscription Security (Strict Schemas)", () => {
    const validItem = {
      variant_id: "variant_01",
      quantity: 2,
      plan_id: "plan_monthly",
    }

    const validStoreCreatePayload = {
      region_id: "reg_01",
      shipping_option_id: "so_01",
      shipping_address_id: "addr_01",
      billing_address_id: "addr_01",
      billing_mode: BillingMode.DRAFT_MANUAL,
      start_mode: StartMode.IMMEDIATE,
      items: [validItem],
    }

    it("accepts valid Store create payloads for immediate and scheduled start modes and both billing modes", () => {
      const immediateResult = StoreCreateSubscriptionsSchema.safeParse({
        ...validStoreCreatePayload,
        start_mode: "immediate",
        billing_mode: "draft_manual",
      })
      expect(immediateResult.success).toBe(true)
      if (immediateResult.success) {
        expect(immediateResult.data.start_mode).toBe(StartMode.IMMEDIATE)
        expect(immediateResult.data.billing_mode).toBe(BillingMode.DRAFT_MANUAL)
      }

      const scheduledResult = StoreCreateSubscriptionsSchema.safeParse({
        ...validStoreCreatePayload,
        start_mode: "scheduled",
        billing_mode: "auto_charge",
        start_at: "2027-01-15T12:00:00.000Z",
        payment_provider_id: "pp_stripe_stripe",
        payment_method_id: "pm_123",
      })
      expect(scheduledResult.success).toBe(true)
      if (scheduledResult.success) {
        expect(scheduledResult.data.start_mode).toBe(StartMode.SCHEDULED)
        expect(scheduledResult.data.billing_mode).toBe(BillingMode.AUTO_CHARGE)
        expect(scheduledResult.data.start_at).toBeInstanceOf(Date)
        expect(scheduledResult.data.start_at?.toISOString()).toBe(
          "2027-01-15T12:00:00.000Z"
        )
      }
    })

    it("rejects invalid start_at date strings and invalid enum values on Store create", () => {
      expect(
        StoreCreateSubscriptionsSchema.safeParse({
          ...validStoreCreatePayload,
          start_mode: "scheduled",
          start_at: "not-a-valid-date",
        }).success
      ).toBe(false)

      expect(
        StoreCreateSubscriptionsSchema.safeParse({
          ...validStoreCreatePayload,
          start_mode: "whenever",
        }).success
      ).toBe(false)

      expect(
        StoreCreateSubscriptionsSchema.safeParse({
          ...validStoreCreatePayload,
          billing_mode: "free_forever",
        }).success
      ).toBe(false)
    })

    it("rejects privileged and price fields on StoreCreateSubscriptionsSchema", () => {
      const forbiddenTopLevelPayloads: Array<[string, Record<string, unknown>]> = [
        ["unit_price", { unit_price: 0 }],
        ["override_unit_price", { override_unit_price: 0 }],
        ["status", { status: SubscriptionStatus.ACTIVE }],
        ["customer_id", { customer_id: "cus_victim" }],
        ["next_billing_at", { next_billing_at: "2030-01-01T00:00:00.000Z" }],
        ["end_at", { end_at: "2030-01-01T00:00:00.000Z" }],
        ["sales_channel_id", { sales_channel_id: "sc_hacked" }],
        ["created_by_actor_type", { created_by_actor_type: "admin" }],
        ["created_by_actor_id", { created_by_actor_id: "usr_admin" }],
        ["stock_location_id", { stock_location_id: "sloc_01" }],
        ["currency_code", { currency_code: "eur" }],
      ]

      for (const [_label, extra] of forbiddenTopLevelPayloads) {
        const result = StoreCreateSubscriptionsSchema.safeParse({
          ...validStoreCreatePayload,
          ...extra,
        })
        expect(result.success).toBe(false)
      }
    })

    it("rejects unit_price, override_unit_price, and extra keys on StoreSubscriptionItemSchema", () => {
      expect(StoreSubscriptionItemSchema.safeParse(validItem).success).toBe(true)

      for (const extra of [
        { unit_price: 1 },
        { override_unit_price: 0 },
        { price: 10 },
        { title: "Free Item" },
      ]) {
        expect(
          StoreSubscriptionItemSchema.safeParse({
            ...validItem,
            ...extra,
          }).success
        ).toBe(false)
        expect(
          StoreCreateSubscriptionsSchema.safeParse({
            ...validStoreCreatePayload,
            items: [{ ...validItem, ...extra }],
          }).success
        ).toBe(false)
      }
    })

    it("accepts valid Store update payloads and rejects privileged/price fields", () => {
      const validUpdate = StoreUpdateSubscriptionSchema.safeParse({
        plan_id: "plan_quarterly",
        billing_mode: "auto_charge",
        shipping_address_id: "addr_new",
        items: [{ variant_id: "var_2", quantity: 3 }],
      })
      expect(validUpdate.success).toBe(true)

      const forbiddenUpdates: Array<Record<string, unknown>> = [
        { unit_price: 0 },
        { override_unit_price: 0 },
        { status: SubscriptionStatus.ACTIVE },
        { customer_id: "cus_other" },
        { next_billing_at: "2099-01-01T00:00:00.000Z" },
        { end_at: "2099-01-01T00:00:00.000Z" },
        { sales_channel_id: "sc_other" },
        { start_mode: StartMode.SCHEDULED },
        { start_at: "2099-01-01T00:00:00.000Z" },
        { completed_cycles: 99 },
        { suspension_count: 0 },
        { items: [{ variant_id: "var_2", quantity: 1, override_unit_price: 0 }] },
        { items: [{ variant_id: "var_2", quantity: 1, unit_price: 0 }] },
      ]

      for (const payload of forbiddenUpdates) {
        expect(StoreUpdateSubscriptionSchema.safeParse(payload).success).toBe(
          false
        )
      }
    })

    it("rejects extra fields on Store action schemas and query schema", () => {
      expect(StorePauseSubscriptionSchema.safeParse(undefined).success).toBe(true)
      expect(
        StorePauseSubscriptionSchema.safeParse({ reason: "vacation" }).success
      ).toBe(true)
      expect(
        StorePauseSubscriptionSchema.safeParse({ status: "on_hold" }).success
      ).toBe(false)

      expect(StoreResumeSubscriptionSchema.safeParse({}).success).toBe(true)
      expect(
        StoreResumeSubscriptionSchema.safeParse({ next_billing_at: "2030-01-01" })
          .success
      ).toBe(false)

      expect(
        StoreSkipCycleSubscriptionSchema.safeParse({ reason: "too much stock" })
          .success
      ).toBe(true)
      expect(
        StoreSkipCycleSubscriptionSchema.safeParse({ skipped_cycles_count: 0 })
          .success
      ).toBe(false)

      expect(
        StoreCancelSubscriptionSchema.safeParse({
          cancel_at_period_end: true,
          reason: "done",
        }).success
      ).toBe(true)
      expect(
        StoreCancelSubscriptionSchema.safeParse({ customer_id: "cus_x" }).success
      ).toBe(false)

      expect(StoreGenerateDraftSchema.safeParse(undefined).success).toBe(true)
      expect(StoreGenerateDraftSchema.safeParse({}).success).toBe(true)
      expect(
        StoreGenerateDraftSchema.safeParse({ trigger: "retry" }).success
      ).toBe(false)
      expect(
        StoreGenerateDraftSchema.safeParse({ force_cycle_key: "hack" }).success
      ).toBe(false)

      expect(
        StoreGetSubscriptionsQuerySchema.safeParse({
          limit: "10",
          offset: "0",
          status: SubscriptionStatus.ACTIVE,
        }).success
      ).toBe(true)
    })
  })

  describe("Admin Schemas Validation", () => {
    it("accepts valid plan create/update inputs and rejects invalid enums/numbers", () => {
      const validPlan = {
        name: "Monthly Box",
        code: "monthly_box",
        active: true,
        scope: PlanScope.GLOBAL,
        interval_unit: IntervalUnit.MONTH,
        interval_count: 1,
        duration_cycles: 12,
        billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
        anchor_day: 15,
        anchor_cutoff_days: 3,
        timezone: "America/Mexico_City",
        pricing_mode: PricingMode.CATALOG_DISCOUNT,
        discount_pct: 10,
        default_billing_mode: BillingMode.AUTO_CHARGE,
        grace_days: 7,
        max_skipped_cycles: 2,
      }
      expect(AdminCreateSubscriptionPlanSchema.safeParse(validPlan).success).toBe(
        true
      )
      expect(
        AdminUpdateSubscriptionPlanSchema.safeParse({
          active: false,
          discount_pct: 15,
        }).success
      ).toBe(true)

      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          interval_unit: "century",
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          interval_count: 0,
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          discount_pct: 105,
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          pricing_mode: PricingMode.CATALOG_DISCOUNT,
          discount_pct: null,
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
          anchor_day: 32,
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
          anchor_day: 8,
        }).success
      ).toBe(false)
      expect(
        AdminCreateSubscriptionPlanSchema.safeParse({
          ...validPlan,
          grace_days: -1,
        }).success
      ).toBe(false)
    })

    it("validates Admin product subscription config inputs", () => {
      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: true,
          subscription_only: false,
          default_plan_id: "plan_1",
          plan_ids: ["plan_1", "plan_2"],
          variant_plans: {
            var_1: ["plan_1"],
            var_2: [],
          },
        }).success
      ).toBe(true)

      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: true,
          plan_ids: ["plan_1"],
          variant_plans: null,
        }).success
      ).toBe(true)

      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: true,
          plan_ids: ["plan_1"],
          variant_plans: {
            var_1: ["plan_not_assigned"],
          },
        }).success
      ).toBe(false)

      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: true,
          plan_ids: ["plan_1"],
          variant_plans: {
            "": ["plan_1"],
          },
        }).success
      ).toBe(false)

      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: true,
          default_plan_id: "plan_missing",
          plan_ids: ["plan_1"],
        }).success
      ).toBe(false)

      expect(
        AdminUpsertProductSubscriptionConfigSchema.safeParse({
          is_subscribable: "yes",
          plan_ids: ["plan_1"],
        }).success
      ).toBe(false)
    })

    it("validates Admin subscription create, update, action, process-due, and migrate-legacy schemas", () => {
      expect(
        AdminCreateSubscriptionsSchema.safeParse({
          customer_id: "cus_01",
          region_id: "reg_01",
          sales_channel_id: "sc_01",
          start_mode: StartMode.IMMEDIATE,
          items: [
            {
              variant_id: "var_01",
              quantity: 1,
              plan_id: "plan_01",
              override_unit_price: 49.99,
            },
          ],
        }).success
      ).toBe(true)

      expect(
        AdminCreateSubscriptionsSchema.safeParse({
          customer_id: "cus_01",
          region_id: "reg_01",
          sales_channel_id: "sc_01",
          start_mode: StartMode.IMMEDIATE,
          items: [
            {
              variant_id: "var_01",
              quantity: 1,
              plan_id: "plan_01",
              override_unit_price: -1,
            },
          ],
        }).success
      ).toBe(false)

      expect(
        AdminUpdateSubscriptionSchema.safeParse({
          billing_mode: BillingMode.AUTO_CHARGE,
          stock_location_id: null,
          next_billing_at: "2027-01-15T12:00:00.000Z",
          end_at: null,
        }).success
      ).toBe(true)

      expect(
        AdminResumeSubscriptionSchema.safeParse({
          reason: "reactivated after review",
          clear_end_at: true,
          next_billing_at: "2027-02-01T12:00:00.000Z",
        }).success
      ).toBe(true)

      expect(
        AdminGetSubscriptionsQuerySchema.safeParse({
          limit: "20",
          offset: "0",
          order: "-next_billing_at",
          plan_id: "plan_01",
          currency_code: "mxn",
          next_billing_at: { $lte: "2026-12-09T18:00:00.000Z" },
          end_at: { $lte: "2026-12-09T18:00:00.000Z" },
        }).success
      ).toBe(true)

      expect(
        AdminCancelSubscriptionSchema.safeParse({
          cancel_at_period_end: true,
          reason: "admin requested",
        }).success
      ).toBe(true)

      expect(
        AdminGenerateDraftSchema.safeParse({
          trigger: "manual_early",
          force_cycle_key: "sub_1:manual:2026",
        }).success
      ).toBe(true)
      expect(
        AdminGenerateDraftSchema.safeParse({
          trigger: "invalid_trigger",
        }).success
      ).toBe(false)

      const dueParsed = AdminProcessDueSubscriptionsSchema.safeParse({
        now: "2026-12-08T10:00:00.000Z",
        page_size: 50,
      })
      expect(dueParsed.success).toBe(true)
      if (dueParsed.success) {
        expect(dueParsed.data.now).toBeInstanceOf(Date)
      }
      expect(
        AdminProcessDueSubscriptionsSchema.safeParse({ page_size: 0 }).success
      ).toBe(false)

      expect(
        AdminMigrateLegacySubscriptionsSchema.safeParse({
          dry_run: true,
          default_billing_mode: BillingMode.DRAFT_MANUAL,
        }).success
      ).toBe(true)
      expect(
        AdminMigrateLegacySubscriptionsSchema.safeParse({
          default_billing_mode: "invalid",
        }).success
      ).toBe(false)
    })
  })

  describe("Static Route Filesystem & Architecture Checks", () => {
    const expectedRoutes = [
      "admin/subscription-plans/route.ts",
      "admin/subscription-plans/[id]/route.ts",
      "admin/products/[id]/subscription-config/route.ts",
      "admin/subscriptions/route.ts",
      "admin/subscriptions/[id]/route.ts",
      "admin/subscriptions/[id]/pause/route.ts",
      "admin/subscriptions/[id]/resume/route.ts",
      "admin/subscriptions/[id]/cancel/route.ts",
      "admin/subscriptions/[id]/skip-cycle/route.ts",
      "admin/subscriptions/[id]/generate-draft/route.ts",
      "admin/subscriptions/process-due/route.ts",
      "admin/subscriptions/migrate-legacy/route.ts",
      "store/products/[id]/subscription-config/route.ts",
      "store/customers/me/subscriptions/route.ts",
      "store/customers/me/subscriptions/[id]/route.ts",
      "store/customers/me/subscriptions/[id]/pause/route.ts",
      "store/customers/me/subscriptions/[id]/resume/route.ts",
      "store/customers/me/subscriptions/[id]/skip-cycle/route.ts",
      "store/customers/me/subscriptions/[id]/generate-draft/route.ts",
    ]

    it("has all expected v2 Admin and Store route files and zero PUT/PATCH exports", () => {
      const routeFiles = collectRouteFiles(API_ROOT)
      const relativeRouteFiles = routeFiles.map((file) =>
        path.relative(API_ROOT, file).split(path.sep).join("/")
      )

      for (const expected of expectedRoutes) {
        expect(relativeRouteFiles).toContain(expected)
      }

      for (const file of routeFiles) {
        const content = fs.readFileSync(file, "utf8")
        // Verify zero PUT or PATCH handlers
        expect(content).not.toMatch(/\bexport\s+(async\s+)?function\s+(PUT|PATCH)\b/)
        expect(content).not.toMatch(/\bexport\s+const\s+(PUT|PATCH)\b/)
        // Verify zero dynamic imports or direct module service resolution in routes
        expect(content).not.toMatch(/\bawait\s+import\s*\(/)
        expect(content).not.toMatch(/SUBSCRIPTION_MODULE/)
      }
    })
  })
})
