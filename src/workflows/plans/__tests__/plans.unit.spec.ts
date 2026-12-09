import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import {
  WorkflowResponse,
  createStep,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import {
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PlanScope,
  PricingMode,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import { createSubscriptionPlanWorkflow } from "../create-subscription-plan"
import { deleteSubscriptionPlanWorkflow } from "../delete-subscription-plan"
import {
  createSubscriptionPlanStep,
  deleteSubscriptionPlanStep,
  updateSubscriptionPlanStep,
  upsertProductSubscriptionConfigStep,
} from "../steps/plan-steps"
import { updateSubscriptionPlanWorkflow } from "../update-subscription-plan"
import { upsertProductSubscriptionConfigWorkflow } from "../upsert-product-subscription-config"

type MockPlan = {
  id: string
  name: string
  code: string
  active: boolean
  scope: string
  interval_unit: string
  interval_count: number
  duration_cycles: number | null
  billing_anchor_mode: string
  anchor_day: number | null
  anchor_month: number | null
  anchor_cutoff_days: number
  timezone: string
  pricing_mode: string
  discount_pct: number | null
  default_billing_mode: string
  grace_days: number
  max_skipped_cycles: number | null
  metadata: Record<string, unknown> | null
  deleted_at?: Date | null
}

type MockProductConfig = {
  id: string
  product_id: string
  is_subscribable: boolean
  subscription_only: boolean
  default_plan_id: string | null
  variant_plans?: Record<string, string[]> | null
  metadata: Record<string, unknown> | null
  plans: string[]
}

type MockSubscription = {
  id: string
  plan_id: string | null
  status: string
}

type MockState = {
  products: Array<{
    id: string
    title?: string
    variants?: Array<{ id: string }>
  }>
  plans: MockPlan[]
  productConfigs: MockProductConfig[]
  subscriptions: MockSubscription[]
  productConfigLinks: Array<{
    product_id: string
    product_subscription_config_id: string
  }>
  failLinkCreate?: boolean
}

function createHarness(initial: Partial<MockState> = {}) {
  const state: MockState = {
    products: [...(initial.products ?? [])],
    plans: (initial.plans ?? []).map((p) => ({ ...p })),
    productConfigs: (initial.productConfigs ?? []).map((c) => ({
      ...c,
      plans: [...c.plans],
    })),
    subscriptions: (initial.subscriptions ?? []).map((s) => ({ ...s })),
    productConfigLinks: [...(initial.productConfigLinks ?? [])],
    failLinkCreate: initial.failLinkCreate ?? false,
  }

  let planSeq = state.plans.length + 1
  let configSeq = state.productConfigs.length + 1

  const hydrateConfig = (config: MockProductConfig) => ({
    ...config,
    plans: config.plans
      .map((planId) =>
        state.plans.find((p) => p.id === planId && !p.deleted_at)
      )
      .filter((p): p is MockPlan => Boolean(p))
      .map((p) => ({ ...p })),
  })

  const subscriptionModuleService = {
    retrieveSubscriptionPlan: jest.fn(async (id: string) => {
      const plan = state.plans.find((p) => p.id === id && !p.deleted_at)
      if (!plan) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `SubscriptionPlan with id: ${id} was not found`
        )
      }
      return { ...plan }
    }),
    listSubscriptionPlans: jest.fn(
      async (filters: Record<string, unknown> = {}) => {
        return state.plans
          .filter((plan) => {
            if (plan.deleted_at) {
              return false
            }
            if (filters.id !== undefined) {
              const ids = Array.isArray(filters.id) ? filters.id : [filters.id]
              if (!ids.includes(plan.id)) {
                return false
              }
            }
            if (filters.code !== undefined && plan.code !== filters.code) {
              return false
            }
            return true
          })
          .map((plan) => ({ ...plan }))
      }
    ),
    createSubscriptionPlans: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        if (state.plans.some((p) => !p.deleted_at && p.code === input.code)) {
          throw new MedusaError(
            MedusaError.Types.DUPLICATE_ERROR,
            `Plan with code "${input.code}" already exists`
          )
        }
        const plan: MockPlan = {
          id: `plan_0${planSeq++}`,
          active: true,
          scope: PlanScope.GLOBAL,
          interval_count: 1,
          duration_cycles: null,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          anchor_day: null,
          anchor_month: null,
          anchor_cutoff_days: 0,
          timezone: "UTC",
          pricing_mode: PricingMode.CATALOG,
          discount_pct: null,
          default_billing_mode: BillingMode.DRAFT_MANUAL,
          grace_days: 7,
          max_skipped_cycles: null,
          metadata: null,
          deleted_at: null,
          ...input,
        }
        state.plans.push(plan)
        return { ...plan }
      })
      return Array.isArray(data) ? created : created[0]
    }),
    updateSubscriptionPlans: jest.fn(async (data: any) => {
      const updates = Array.isArray(data) ? data : [data]
      const updated = updates.map((patch) => {
        const target = state.plans.find(
          (p) => p.id === patch.id && !p.deleted_at
        )
        if (!target) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `SubscriptionPlan with id "${patch.id}" not found`
          )
        }
        Object.assign(target, patch)
        return { ...target }
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
    deleteSubscriptionPlans: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.plans = state.plans.filter((p) => !idList.includes(p.id))
    }),
    softDeleteSubscriptionPlans: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      const now = new Date()
      for (const plan of state.plans) {
        if (idList.includes(plan.id)) {
          plan.deleted_at = now
        }
      }
      return { subscription_plan_id: idList }
    }),
    restoreSubscriptionPlans: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      for (const plan of state.plans) {
        if (idList.includes(plan.id)) {
          plan.deleted_at = null
        }
      }
      return { subscription_plan_id: idList }
    }),
    listSubscriptions: jest.fn(
      async (filters: Record<string, unknown> = {}) => {
        return state.subscriptions
          .filter((sub) => {
            if (
              filters.plan_id !== undefined &&
              sub.plan_id !== filters.plan_id
            ) {
              return false
            }
            if (filters.status !== undefined) {
              const statuses = Array.isArray(filters.status)
                ? filters.status
                : [filters.status]
              if (!statuses.includes(sub.status)) {
                return false
              }
            }
            return true
          })
          .map((sub) => ({ ...sub }))
      }
    ),
    retrieveProductSubscriptionConfig: jest.fn(
      async (id: string, _config: Record<string, unknown> = {}) => {
        const found = state.productConfigs.find((c) => c.id === id)
        if (!found) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `ProductSubscriptionConfig with id: ${id} was not found`
          )
        }
        return hydrateConfig(found)
      }
    ),
    listProductSubscriptionConfigs: jest.fn(
      async (filters: Record<string, unknown> = {}) => {
        return state.productConfigs
          .filter((config) => {
            if (
              filters.product_id !== undefined &&
              config.product_id !== filters.product_id
            ) {
              return false
            }
            if (filters.id !== undefined && config.id !== filters.id) {
              return false
            }
            return true
          })
          .map((config) => hydrateConfig(config))
      }
    ),
    createProductSubscriptionConfigs: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        if (
          state.productConfigs.some((c) => c.product_id === input.product_id)
        ) {
          throw new Error(
            `Duplicate ProductSubscriptionConfig for ${input.product_id}`
          )
        }
        const config: MockProductConfig = {
          id: `psc_0${configSeq++}`,
          product_id: input.product_id,
          is_subscribable: Boolean(input.is_subscribable),
          subscription_only: Boolean(input.subscription_only),
          default_plan_id: input.default_plan_id ?? null,
          variant_plans: input.variant_plans ?? null,
          metadata: input.metadata ?? null,
          plans: Array.isArray(input.plans) ? [...input.plans] : [],
        }
        state.productConfigs.push(config)
        return hydrateConfig(config)
      })
      return Array.isArray(data) ? created : created[0]
    }),
    updateProductSubscriptionConfigs: jest.fn(async (data: any) => {
      const updates = Array.isArray(data) ? data : [data]
      const updated = updates.map((patch) => {
        const target = state.productConfigs.find((c) => c.id === patch.id)
        if (!target) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `ProductSubscriptionConfig with id "${patch.id}" not found`
          )
        }
        if (patch.is_subscribable !== undefined) {
          target.is_subscribable = patch.is_subscribable
        }
        if (patch.subscription_only !== undefined) {
          target.subscription_only = patch.subscription_only
        }
        if (patch.default_plan_id !== undefined) {
          target.default_plan_id = patch.default_plan_id
        }
        if (patch.variant_plans !== undefined) {
          target.variant_plans = patch.variant_plans
        }
        if (patch.metadata !== undefined) {
          target.metadata = patch.metadata
        }
        if (patch.plans !== undefined) {
          target.plans = [...patch.plans]
        }
        return hydrateConfig(target)
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
    deleteProductSubscriptionConfigs: jest.fn(
      async (ids: string | string[]) => {
        const idList = Array.isArray(ids) ? ids : [ids]
        state.productConfigs = state.productConfigs.filter(
          (c) => !idList.includes(c.id)
        )
      }
    ),
  }

  const query = {
    graph: jest.fn(
      async (
        args: {
          entity: string
          fields: string[]
          filters?: Record<string, any>
        },
        options?: { throwIfKeyNotFound?: boolean }
      ) => {
        if (args.entity === "product") {
          const idFilter = args.filters?.id
          const idList = Array.isArray(idFilter)
            ? idFilter
            : idFilter !== undefined
              ? [idFilter]
              : null
          const results = idList
            ? state.products.filter((p) => idList.includes(p.id))
            : state.products
          if (options?.throwIfKeyNotFound && results.length === 0) {
            throw new MedusaError(
              MedusaError.Types.NOT_FOUND,
              `Product with id: ${String(idFilter)} was not found`
            )
          }
          return { data: results }
        }
        throw new Error(`Unexpected query.graph entity: ${args.entity}`)
      }
    ),
  }

  const link = {
    create: jest.fn(
      async (
        defs:
          | Record<string, Record<string, string>>
          | Array<Record<string, Record<string, string>>>
      ) => {
        if (state.failLinkCreate) {
          throw new Error("Simulated link creation failure")
        }
        const list = Array.isArray(defs) ? defs : [defs]
        const created: Array<{
          product_id: string
          product_subscription_config_id: string
        }> = []
        for (const def of list) {
          const keys = Object.keys(def)
          if (
            keys[0] !== Modules.PRODUCT ||
            keys[1] !== SUBSCRIPTION_MODULE
          ) {
            throw new Error(
              `Link direction mismatch: expected [${Modules.PRODUCT}, ${SUBSCRIPTION_MODULE}], got [${keys.join(", ")}]`
            )
          }
          const product_id = def[Modules.PRODUCT]?.product_id
          const product_subscription_config_id =
            def[SUBSCRIPTION_MODULE]?.product_subscription_config_id
          const duplicate = state.productConfigLinks.find(
            (l) => l.product_id === product_id
          )
          if (duplicate) {
            throw new Error(
              `Cannot create multiple links between product (${product_id}) and product_subscription_config`
            )
          }
          const entry = { product_id, product_subscription_config_id }
          state.productConfigLinks.push(entry)
          created.push(entry)
        }
        return created
      }
    ),
    dismiss: jest.fn(
      async (
        defs:
          | Record<string, Record<string, string>>
          | Array<Record<string, Record<string, string>>>
      ) => {
        const list = Array.isArray(defs) ? defs : [defs]
        for (const def of list) {
          const product_id = def[Modules.PRODUCT]?.product_id
          const config_id =
            def[SUBSCRIPTION_MODULE]?.product_subscription_config_id
          state.productConfigLinks = state.productConfigLinks.filter(
            (l) =>
              !(
                l.product_id === product_id &&
                l.product_subscription_config_id === config_id
              )
          )
        }
      }
    ),
  }

  const container = createMedusaContainer()
  container.register({
    [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
    [ContainerRegistrationKeys.QUERY]: asValue(query),
    [ContainerRegistrationKeys.LINK]: asValue(link),
  })

  return {
    state,
    container,
    subscriptionModuleService,
    query,
    link,
  }
}

function makePlanRecord(overrides: Partial<MockPlan> = {}): MockPlan {
  return {
    id: "plan_existing",
    name: "Monthly Catalog",
    code: "monthly_catalog",
    active: true,
    scope: PlanScope.GLOBAL,
    interval_unit: IntervalUnit.MONTH,
    interval_count: 1,
    duration_cycles: null,
    billing_anchor_mode: BillingAnchorMode.RELATIVE,
    anchor_day: null,
    anchor_month: null,
    anchor_cutoff_days: 0,
    timezone: "UTC",
    pricing_mode: PricingMode.CATALOG,
    discount_pct: null,
    default_billing_mode: BillingMode.DRAFT_MANUAL,
    grace_days: 7,
    max_skipped_cycles: null,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

describe("Task 5: Plan & Product Subscription Config Workflows", () => {
  describe("createSubscriptionPlanWorkflow", () => {
    it("creates a relative plan with safe defaults", async () => {
      const { container, state } = createHarness()

      const { result } = await createSubscriptionPlanWorkflow(container).run({
        input: {
          name: "Monthly (+30 days)",
          code: "monthly_30d",
          interval_unit: IntervalUnit.DAY,
          interval_count: 30,
        },
      })

      expect(result).toMatchObject({
        name: "Monthly (+30 days)",
        code: "monthly_30d",
        active: true,
        scope: PlanScope.GLOBAL,
        interval_unit: IntervalUnit.DAY,
        interval_count: 30,
        duration_cycles: null,
        billing_anchor_mode: BillingAnchorMode.RELATIVE,
        anchor_day: null,
        anchor_month: null,
        anchor_cutoff_days: 0,
        timezone: "UTC",
        pricing_mode: PricingMode.CATALOG,
        discount_pct: null,
        default_billing_mode: BillingMode.DRAFT_MANUAL,
        grace_days: 7,
        max_skipped_cycles: null,
      })
      expect(state.plans).toHaveLength(1)
    })

    it("creates valid fixed_month_day, fixed_weekday, fixed_year_date, and catalog_discount plans", async () => {
      const { container, state } = createHarness()

      await createSubscriptionPlanWorkflow(container).run({
        input: {
          name: "Monthly Day 5",
          code: "monthly_day_5",
          interval_unit: IntervalUnit.MONTH,
          interval_count: 1,
          billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
          anchor_day: 5,
          anchor_cutoff_days: 3,
          timezone: "America/Mexico_City",
          pricing_mode: PricingMode.CATALOG_DISCOUNT,
          discount_pct: 10,
          duration_cycles: 12,
        },
      })

      await createSubscriptionPlanWorkflow(container).run({
        input: {
          name: "Every 4 Mondays",
          code: "4w_monday",
          interval_unit: IntervalUnit.WEEK,
          interval_count: 4,
          billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
          anchor_day: 1,
          pricing_mode: PricingMode.CATALOG_DISCOUNT,
          discount_pct: 0,
        },
      })

      await createSubscriptionPlanWorkflow(container).run({
        input: {
          name: "Annual Feb 29",
          code: "annual_feb_29",
          interval_unit: IntervalUnit.YEAR,
          interval_count: 1,
          billing_anchor_mode: BillingAnchorMode.FIXED_YEAR_DATE,
          anchor_month: 2,
          anchor_day: 29,
          pricing_mode: PricingMode.CATALOG_DISCOUNT,
          discount_pct: 100,
        },
      })

      expect(state.plans).toHaveLength(3)
    })

    it("rejects interval_count < 1 or non-integer and duration_cycles < 1 or non-integer", async () => {
      const { container } = createHarness()

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Bad Interval 0",
            code: "bad_0",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 0,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("interval_count"),
      })

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Bad Interval Float",
            code: "bad_float",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1.5,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("interval_count"),
      })

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Bad Duration 0",
            code: "bad_dur_0",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
            duration_cycles: 0,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("duration_cycles"),
      })

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Bad Duration Float",
            code: "bad_dur_float",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
            duration_cycles: 2.5,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("duration_cycles"),
      })
    })

    it("rejects fixed_month_day without anchor_day in 1..31", async () => {
      const { container } = createHarness()

      for (const anchor_day of [undefined, null, 0, 32, 1.5]) {
        await expect(
          createSubscriptionPlanWorkflow(container).run({
            input: {
              name: "Bad Month Day",
              code: `bad_md_${String(anchor_day)}`,
              interval_unit: IntervalUnit.MONTH,
              interval_count: 1,
              billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
              anchor_day,
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
          message: expect.stringContaining("anchor_day"),
        })
      }
    })

    it("rejects fixed_weekday without anchor_day in 1..7", async () => {
      const { container } = createHarness()

      for (const anchor_day of [undefined, null, 0, 8, 2.5]) {
        await expect(
          createSubscriptionPlanWorkflow(container).run({
            input: {
              name: "Bad Weekday",
              code: `bad_wd_${String(anchor_day)}`,
              interval_unit: IntervalUnit.WEEK,
              interval_count: 1,
              billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
              anchor_day,
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
          message: expect.stringContaining("anchor_day"),
        })
      }
    })

    it("rejects fixed_year_date without anchor_month in 1..12 and anchor_day in 1..31", async () => {
      const { container } = createHarness()

      const badCases = [
        { anchor_month: undefined, anchor_day: 15 },
        { anchor_month: null, anchor_day: 15 },
        { anchor_month: 0, anchor_day: 15 },
        { anchor_month: 13, anchor_day: 15 },
        { anchor_month: 6, anchor_day: undefined },
        { anchor_month: 6, anchor_day: 0 },
        { anchor_month: 6, anchor_day: 32 },
      ]

      for (let i = 0; i < badCases.length; i++) {
        await expect(
          createSubscriptionPlanWorkflow(container).run({
            input: {
              name: "Bad Year Date",
              code: `bad_yd_${i}`,
              interval_unit: IntervalUnit.YEAR,
              interval_count: 1,
              billing_anchor_mode: BillingAnchorMode.FIXED_YEAR_DATE,
              ...badCases[i],
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
        })
      }
    })

    it("rejects catalog_discount without discount_pct in 0..100", async () => {
      const { container } = createHarness()

      for (const discount_pct of [undefined, null, -0.1, 100.1, Number.NaN]) {
        await expect(
          createSubscriptionPlanWorkflow(container).run({
            input: {
              name: "Bad Discount",
              code: `bad_disc_${String(discount_pct)}`,
              interval_unit: IntervalUnit.MONTH,
              interval_count: 1,
              pricing_mode: PricingMode.CATALOG_DISCOUNT,
              discount_pct,
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
          message: expect.stringContaining("discount_pct"),
        })
      }
    })

    it("rejects invalid timezone and duplicate plan code", async () => {
      const { container } = createHarness({
        plans: [makePlanRecord({ id: "plan_1", code: "taken_code" })],
      })

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Bad Zone",
            code: "bad_zone",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
            timezone: "Mars/Olympus_Mons",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("timezone"),
      })

      await expect(
        createSubscriptionPlanWorkflow(container).run({
          input: {
            name: "Duplicate",
            code: "taken_code",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.DUPLICATE_ERROR,
      })
    })

    it("compensates created plan if a downstream step fails", async () => {
      const { container, state, subscriptionModuleService } = createHarness()
      const failStep = createStep("fail-after-create-plan", async () => {
        throw new Error("Boom")
      })
      const testWorkflow = createWorkflow(
        "test-create-plan-rollback",
        function (input: any) {
          const plan = createSubscriptionPlanStep(input)
          failStep()
          return new WorkflowResponse(plan)
        }
      )

      await expect(
        testWorkflow(container).run({
          input: {
            name: "Rollback Plan",
            code: "rollback_plan",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Boom"),
      })

      expect(state.plans).toHaveLength(0)
      expect(subscriptionModuleService.deleteSubscriptionPlans).toHaveBeenCalledTimes(
        1
      )
    })
  })

  describe("updateSubscriptionPlanWorkflow", () => {
    it("updates a plan and validates merged fields", async () => {
      const { container, state } = createHarness({
        plans: [
          makePlanRecord({
            id: "plan_upd_1",
            code: "upd_1",
            billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
            anchor_day: 15,
          }),
        ],
      })

      const { result } = await updateSubscriptionPlanWorkflow(container).run({
        input: {
          id: "plan_upd_1",
          name: "Updated Monthly",
          pricing_mode: PricingMode.CATALOG_DISCOUNT,
          discount_pct: 15,
        },
      })

      expect(result.name).toBe("Updated Monthly")
      expect(result.pricing_mode).toBe(PricingMode.CATALOG_DISCOUNT)
      expect(result.discount_pct).toBe(15)
      expect(state.plans[0].anchor_day).toBe(15)

      // Switching from fixed_month_day (anchor_day=15) to fixed_weekday without changing anchor_day fails (15 > 7)
      await expect(
        updateSubscriptionPlanWorkflow(container).run({
          input: {
            id: "plan_upd_1",
            billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("anchor_day"),
      })

      // Switching pricing_mode to catalog_discount without discount_pct when existing was null fails
      const { container: c2 } = createHarness({
        plans: [
          makePlanRecord({
            id: "plan_upd_2",
            code: "upd_2",
            discount_pct: null,
          }),
          makePlanRecord({
            id: "plan_upd_3",
            code: "taken_other_code",
          }),
        ],
      })
      await expect(
        updateSubscriptionPlanWorkflow(c2).run({
          input: {
            id: "plan_upd_2",
            pricing_mode: PricingMode.CATALOG_DISCOUNT,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("discount_pct"),
      })

      await expect(
        updateSubscriptionPlanWorkflow(c2).run({
          input: {
            id: "plan_upd_2",
            code: "taken_other_code",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.DUPLICATE_ERROR,
      })

      await expect(
        updateSubscriptionPlanWorkflow(c2).run({
          input: {
            id: "plan_missing",
            name: "Nope",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_FOUND,
      })
    })

    it("compensates updated plan back to previous state when downstream step fails", async () => {
      const { container, state } = createHarness({
        plans: [
          makePlanRecord({
            id: "plan_comp_1",
            name: "Original Name",
            code: "orig_code",
            grace_days: 7,
          }),
        ],
      })

      const failStep = createStep("fail-after-update-plan", async () => {
        throw new Error("Update downstream failure")
      })
      const testWorkflow = createWorkflow(
        "test-update-plan-rollback",
        function (input: any) {
          const plan = updateSubscriptionPlanStep(input)
          failStep()
          return new WorkflowResponse(plan)
        }
      )

      await expect(
        testWorkflow(container).run({
          input: {
            id: "plan_comp_1",
            name: "Mutated Name",
            grace_days: 14,
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Update downstream failure"),
      })

      expect(state.plans[0].name).toBe("Original Name")
      expect(state.plans[0].grace_days).toBe(7)
    })
  })

  describe("deleteSubscriptionPlanWorkflow", () => {
    it("blocks soft-delete with NOT_ALLOWED if any non-terminal subscription references the plan", async () => {
      const blockingStatuses = [
        SubscriptionStatus.ACTIVE,
        SubscriptionStatus.PENDING,
        SubscriptionStatus.PENDING_PAYMENT,
        SubscriptionStatus.ON_HOLD,
        SubscriptionStatus.PENDING_CANCEL,
      ]

      for (const status of blockingStatuses) {
        const { container, state, subscriptionModuleService } = createHarness({
          plans: [makePlanRecord({ id: "plan_del_blocked", code: "blocked" })],
          subscriptions: [
            { id: `sub_${status}`, plan_id: "plan_del_blocked", status },
          ],
        })

        await expect(
          deleteSubscriptionPlanWorkflow(container).run({
            input: { id: "plan_del_blocked" },
          })
        ).rejects.toMatchObject({ type: MedusaError.Types.NOT_ALLOWED })

        expect(
          subscriptionModuleService.softDeleteSubscriptionPlans
        ).not.toHaveBeenCalled()
        expect(state.plans[0].deleted_at).toBeNull()
      }
    })

    it("soft-deletes plan when only terminal subscriptions (canceled/expired/failed) reference it, and supports restore compensation", async () => {
      const { container, state, subscriptionModuleService } = createHarness({
        plans: [makePlanRecord({ id: "plan_del_ok", code: "ok_del" })],
        subscriptions: [
          {
            id: "sub_canceled",
            plan_id: "plan_del_ok",
            status: SubscriptionStatus.CANCELED,
          },
          {
            id: "sub_expired",
            plan_id: "plan_del_ok",
            status: SubscriptionStatus.EXPIRED,
          },
          {
            id: "sub_failed",
            plan_id: "plan_del_ok",
            status: SubscriptionStatus.FAILED,
          },
        ],
      })

      const { result } = await deleteSubscriptionPlanWorkflow(container).run({
        input: { id: "plan_del_ok" },
      })

      expect(result).toEqual({ id: "plan_del_ok", deleted: true })
      expect(
        subscriptionModuleService.softDeleteSubscriptionPlans
      ).toHaveBeenCalledWith("plan_del_ok")
      expect(state.plans[0].deleted_at).toBeInstanceOf(Date)

      // Now verify restore compensation on downstream failure
      const { container: c2, state: s2, subscriptionModuleService: svc2 } =
        createHarness({
          plans: [makePlanRecord({ id: "plan_del_comp", code: "comp_del" })],
        })
      const failStep = createStep("fail-after-delete-plan", async () => {
        throw new Error("Delete downstream failure")
      })
      const testWorkflow = createWorkflow(
        "test-delete-plan-rollback",
        function (input: any) {
          const res = deleteSubscriptionPlanStep(input)
          failStep()
          return new WorkflowResponse(res)
        }
      )

      await expect(
        testWorkflow(c2).run({ input: { id: "plan_del_comp" } })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Delete downstream failure"),
      })

      expect(svc2.restoreSubscriptionPlans).toHaveBeenCalledWith("plan_del_comp")
      expect(s2.plans[0].deleted_at).toBeNull()

      await expect(
        deleteSubscriptionPlanWorkflow(c2).run({ input: { id: "plan_missing" } })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_FOUND,
      })
    })
  })

  describe("upsertProductSubscriptionConfigWorkflow", () => {
    it("throws NOT_FOUND via useQueryGraphStep when product does not exist", async () => {
      const { container, state, subscriptionModuleService, link } =
        createHarness({
          products: [],
          plans: [makePlanRecord({ id: "plan_1", code: "p1" })],
        })

      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_missing",
            is_subscribable: true,
            plan_ids: ["plan_1"],
            default_plan_id: "plan_1",
          },
        })
      ).rejects.toMatchObject({ type: MedusaError.Types.NOT_FOUND })

      expect(state.productConfigs).toHaveLength(0)
      expect(
        subscriptionModuleService.createProductSubscriptionConfigs
      ).not.toHaveBeenCalled()
      expect(link.create).not.toHaveBeenCalled()
    })

    it("rejects missing plan_ids and default_plan_id not present in plan_ids", async () => {
      const { container, state, link } = createHarness({
        products: [{ id: "prod_1" }],
        plans: [
          makePlanRecord({ id: "plan_1", code: "p1" }),
          makePlanRecord({ id: "plan_2", code: "p2" }),
        ],
      })

      // Unknown plan_id
      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_1",
            is_subscribable: true,
            plan_ids: ["plan_1", "plan_does_not_exist"],
          },
        })
      ).rejects.toMatchObject({ type: MedusaError.Types.INVALID_DATA })

      // default_plan_id not in plan_ids (even though plan_2 exists globally)
      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_1",
            is_subscribable: true,
            plan_ids: ["plan_1"],
            default_plan_id: "plan_2",
          },
        })
      ).rejects.toMatchObject({ type: MedusaError.Types.INVALID_DATA })

      expect(state.productConfigs).toHaveLength(0)
      expect(link.create).not.toHaveBeenCalled()
    })

    it("creates config & links product <-> product_subscription_config once, then toggles is_subscribable and reassigns plan_ids without duplicate link", async () => {
      const { container, state, link } = createHarness({
        products: [{ id: "prod_1" }],
        plans: [
          makePlanRecord({ id: "plan_1", code: "p1" }),
          makePlanRecord({ id: "plan_2", code: "p2" }),
        ],
      })

      // First upsert -> creates config and creates remote link once
      const { result: first } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_1",
          is_subscribable: true,
          subscription_only: false,
          default_plan_id: "plan_1",
          plan_ids: ["plan_1", "plan_1"],
          metadata: { source: "admin" },
        },
      })

      expect(first).toMatchObject({
        product_id: "prod_1",
        is_subscribable: true,
        subscription_only: false,
        default_plan_id: "plan_1",
        metadata: { source: "admin" },
      })
      expect(first.plans.map((p: any) => p.id)).toEqual(["plan_1"])
      expect(link.create).toHaveBeenCalledTimes(1)
      expect(link.create).toHaveBeenCalledWith([
        {
          [Modules.PRODUCT]: { product_id: "prod_1" },
          [SUBSCRIPTION_MODULE]: {
            product_subscription_config_id: first.id,
          },
        },
      ])
      expect(state.productConfigLinks).toEqual([
        {
          product_id: "prod_1",
          product_subscription_config_id: first.id,
        },
      ])

      // Second upsert -> toggles is_subscribable & reassigns plan_ids, does NOT recreate link
      const { result: second } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_1",
          is_subscribable: false,
          subscription_only: true,
          default_plan_id: "plan_2",
          plan_ids: ["plan_2"],
        },
      })

      expect(second).toMatchObject({
        id: first.id,
        product_id: "prod_1",
        is_subscribable: false,
        subscription_only: true,
        default_plan_id: "plan_2",
      })
      expect(second.plans.map((p: any) => p.id)).toEqual(["plan_2"])
      expect(link.create).toHaveBeenCalledTimes(1)
      expect(state.productConfigs).toHaveLength(1)
    })

    it("rolls back created config if remote link creation fails, and rolls back updated config on downstream failure", async () => {
      // 1. Rollback created config when link.create fails
      const { container, state, subscriptionModuleService } = createHarness({
        products: [{ id: "prod_rollback" }],
        plans: [makePlanRecord({ id: "plan_1", code: "p1" })],
        failLinkCreate: true,
      })

      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_rollback",
            is_subscribable: true,
            plan_ids: ["plan_1"],
            default_plan_id: "plan_1",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Simulated link creation failure"),
      })

      expect(state.productConfigs).toHaveLength(0)
      expect(
        subscriptionModuleService.deleteProductSubscriptionConfigs
      ).toHaveBeenCalledTimes(1)

      // 2. Rollback updated config on downstream step failure
      const { container: c2, state: s2 } = createHarness({
        products: [{ id: "prod_upd_rb" }],
        plans: [
          makePlanRecord({ id: "plan_1", code: "p1" }),
          makePlanRecord({ id: "plan_2", code: "p2" }),
        ],
        productConfigs: [
          {
            id: "psc_existing",
            product_id: "prod_upd_rb",
            is_subscribable: true,
            subscription_only: false,
            default_plan_id: "plan_1",
            metadata: { tier: "gold" },
            plans: ["plan_1"],
          },
        ],
      })
      const failStep = createStep("fail-after-upsert-update", async () => {
        throw new Error("Upsert update downstream failure")
      })
      const testWorkflow = createWorkflow(
        "test-upsert-update-rollback",
        function (input: any) {
          const res = upsertProductSubscriptionConfigStep(input)
          failStep()
          return new WorkflowResponse(res)
        }
      )

      await expect(
        testWorkflow(c2).run({
          input: {
            product_id: "prod_upd_rb",
            is_subscribable: false,
            subscription_only: true,
            default_plan_id: "plan_2",
            plan_ids: ["plan_2"],
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Upsert update downstream failure"),
      })

      expect(s2.productConfigs[0]).toEqual({
        id: "psc_existing",
        product_id: "prod_upd_rb",
        is_subscribable: true,
        subscription_only: false,
        default_plan_id: "plan_1",
        variant_plans: null,
        metadata: { tier: "gold" },
        plans: ["plan_1"],
      })
    })

    it("preserves default_plan_id when omitted and still in plan_ids, and clears it when removed or plan_ids emptied", async () => {
      const { container } = createHarness({
        products: [{ id: "prod_clear" }],
        plans: [
          makePlanRecord({ id: "plan_1", code: "p1" }),
          makePlanRecord({ id: "plan_2", code: "p2" }),
        ],
      })

      const { result: created } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_clear",
          is_subscribable: true,
          default_plan_id: "plan_1",
          plan_ids: ["plan_1", "plan_2"],
        },
      })
      expect(created.default_plan_id).toBe("plan_1")

      // Omitting default_plan_id while keeping plan_1 in plan_ids preserves plan_1
      const { result: kept } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_clear",
          is_subscribable: false,
          plan_ids: ["plan_1", "plan_2"],
        },
      })
      expect(kept.default_plan_id).toBe("plan_1")
      expect(kept.is_subscribable).toBe(false)

      // Omitting default_plan_id when plan_1 is removed clears default_plan_id to null
      const { result: clearedDefault } =
        await upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_clear",
            is_subscribable: true,
            plan_ids: ["plan_2"],
          },
        })
      expect(clearedDefault.default_plan_id).toBeNull()
      expect(clearedDefault.plans.map((p: any) => p.id)).toEqual(["plan_2"])

      // Emptying plan_ids clears all assigned plans
      const { result: emptied } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_clear",
          is_subscribable: false,
          plan_ids: [],
        },
      })
      expect(emptied.plans).toEqual([])
      expect(emptied.default_plan_id).toBeNull()
    })

    it("validates, deduplicates, prunes, clears, and compensates variant_plans cleanly", async () => {
      const { container, state } = createHarness({
        products: [
          {
            id: "prod_hcw",
            variants: [
              { id: "var_mensual" },
              { id: "var_semestre" },
              { id: "var_anual" },
              { id: "var_onetime" },
            ],
          },
        ],
        plans: [
          makePlanRecord({ id: "plan_m", code: "monthly" }),
          makePlanRecord({ id: "plan_s", code: "semiannual" }),
          makePlanRecord({ id: "plan_a", code: "annual" }),
          makePlanRecord({ id: "plan_other", code: "other" }),
        ],
      })

      // Rejects variant_id not belonging to the product
      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_hcw",
            is_subscribable: true,
            plan_ids: ["plan_m", "plan_s", "plan_a"],
            variant_plans: {
              var_foreign: ["plan_m"],
            },
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("var_foreign"),
      })

      // Rejects plan_id in variant_plans not included in plan_ids
      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_hcw",
            is_subscribable: true,
            plan_ids: ["plan_m", "plan_s"],
            variant_plans: {
              var_mensual: ["plan_other"],
            },
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("plan_other"),
      })

      // Rejects non-plain-object variant_plans and non-array variant entries
      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_hcw",
            is_subscribable: true,
            plan_ids: ["plan_m"],
            variant_plans: ["plan_m"] as any,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      await expect(
        upsertProductSubscriptionConfigWorkflow(container).run({
          input: {
            product_id: "prod_hcw",
            is_subscribable: true,
            plan_ids: ["plan_m"],
            variant_plans: { var_mensual: "plan_m" } as any,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      // Creates with deduplicated plan arrays + explicit empty [] for non-subscribable variant
      const { result: created } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_hcw",
          is_subscribable: true,
          plan_ids: ["plan_m", "plan_s", "plan_a"],
          variant_plans: {
            var_mensual: ["plan_m", "plan_m"],
            var_semestre: ["plan_s", "plan_m"],
            var_anual: ["plan_a"],
            var_onetime: [],
          },
        },
      })

      expect(created.variant_plans).toEqual({
        var_mensual: ["plan_m"],
        var_semestre: ["plan_s", "plan_m"],
        var_anual: ["plan_a"],
        var_onetime: [],
      })

      // Omitting variant_plans during update while removing plan_m prunes dangling plan_m
      const { result: pruned } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_hcw",
          is_subscribable: true,
          plan_ids: ["plan_s", "plan_a"],
        },
      })

      expect(pruned.variant_plans).toEqual({
        var_mensual: [],
        var_semestre: ["plan_s"],
        var_anual: ["plan_a"],
        var_onetime: [],
      })

      // Explicitly passing variant_plans: null clears it to null
      const { result: cleared } = await upsertProductSubscriptionConfigWorkflow(
        container
      ).run({
        input: {
          product_id: "prod_hcw",
          is_subscribable: true,
          plan_ids: ["plan_s", "plan_a"],
          variant_plans: null,
        },
      })

      expect(cleared.variant_plans).toBeNull()

      // Step compensation restores previous.variant_plans cleanly on downstream failure
      await upsertProductSubscriptionConfigWorkflow(container).run({
        input: {
          product_id: "prod_hcw",
          is_subscribable: true,
          plan_ids: ["plan_m", "plan_a"],
          variant_plans: {
            var_mensual: ["plan_m"],
            var_anual: ["plan_a"],
          },
        },
      })

      const failStep = createStep("fail-after-variant-plans-update", async () => {
        throw new Error("Variant plans rollback trigger")
      })
      const rollbackWorkflow = createWorkflow(
        "test-variant-plans-rollback",
        function (input: any) {
          const res = upsertProductSubscriptionConfigStep(input)
          failStep()
          return new WorkflowResponse(res)
        }
      )

      await expect(
        rollbackWorkflow(container).run({
          input: {
            product_id: "prod_hcw",
            is_subscribable: true,
            plan_ids: ["plan_m", "plan_a"],
            variant_plans: null,
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Variant plans rollback trigger"),
      })

      expect(state.productConfigs[0].variant_plans).toEqual({
        var_mensual: ["plan_m"],
        var_anual: ["plan_a"],
      })
    })
  })
})
