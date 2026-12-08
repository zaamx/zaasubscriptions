import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  Modules,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import {
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PricingMode,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import { migrateLegacySubscriptionsWorkflow } from "../migrate-legacy-subscriptions"

type MockPlan = {
  id: string
  name: string
  code: string
  active: boolean
  scope: string
  interval_unit: string
  interval_count: number
  duration_cycles?: number | null
  billing_anchor_mode: string
  anchor_day?: number | null
  anchor_month?: number | null
  anchor_cutoff_days: number
  timezone: string
  pricing_mode: string
  default_billing_mode: string
  metadata?: Record<string, unknown> | null
}

type MockSubscriptionItem = {
  id: string
  subscription_id: string
  product_id: string | null
  variant_id: string
  quantity: number
  item_type: string
  item_config: Record<string, unknown> | null
  title?: string | null
  unit_price?: number | null
  metadata: Record<string, unknown> | string | null
}

type MockSubscription = {
  id: string
  plan_id: string | null
  status: string
  customer_id: string | null
  region_id: string | null
  sales_channel_id: string | null
  currency_code: string | null
  shipping_option_id: string | null
  shipping_address_snapshot: Record<string, unknown> | null
  billing_mode: string
  start_mode: string
  start_at: Date | null
  last_cycle_at: Date | null
  next_billing_at: Date | null
  end_at: Date | null
  interval?: string | null
  period?: number | null
  subscription_date?: Date | null
  last_order_date?: Date | null
  next_order_date?: Date | null
  expiration_date?: Date | null
  metadata: Record<string, unknown> | null
  items?: MockSubscriptionItem[]
}

type MockOrder = {
  id: string
  status: string
  customer_id: string
  region_id: string | null
  sales_channel_id: string | null
  currency_code: string | null
  created_at: Date
  shipping_address?: Record<string, unknown> | null
  shipping_methods?: Array<{ shipping_option_id?: string | null }>
}

type MockState = {
  hasLegacyLinkTable: boolean
  legacyLinks: Array<{
    subscription_id: string
    customer_id: string
    deleted_at?: Date | null
  }>
  plans: MockPlan[]
  subscriptions: MockSubscription[]
  subscriptionCustomerLinks: Array<{
    subscription_id: string
    customer_id: string
  }>
  orders: MockOrder[]
  productVariants: Array<{ id: string; product_id: string }>
}

function createHarness(initial: Partial<MockState> = {}) {
  const state: MockState = {
    hasLegacyLinkTable: initial.hasLegacyLinkTable ?? true,
    legacyLinks: [...(initial.legacyLinks ?? [])],
    plans: [...(initial.plans ?? [])],
    subscriptions: (initial.subscriptions ?? []).map((sub) => ({
      ...sub,
      items: (sub.items ?? []).map((item) => ({ ...item })),
    })),
    subscriptionCustomerLinks: [...(initial.subscriptionCustomerLinks ?? [])],
    orders: [...(initial.orders ?? [])],
    productVariants: [...(initial.productVariants ?? [])],
  }

  let planSeq = 1

  const pgConnection = {
    raw: jest.fn(async (sql: string) => {
      if (sql.includes("to_regclass")) {
        return {
          rows: [
            {
              tbl: state.hasLegacyLinkTable
                ? "subscriptionmodule_subscription_customer_customer"
                : null,
            },
          ],
        }
      }
      if (sql.includes("subscriptionmodule_subscription_customer_customer")) {
        if (!state.hasLegacyLinkTable) {
          throw new Error(
            'relation "public.subscriptionmodule_subscription_customer_customer" does not exist'
          )
        }
        return {
          rows: state.legacyLinks.filter((row) => row.deleted_at == null),
        }
      }
      throw new Error(`Unexpected raw SQL query: ${sql}`)
    }),
  }

  const subscriptionModuleService = {
    listSubscriptionPlans: jest.fn(
      async (filters: Record<string, unknown> = {}) => {
        return state.plans.filter((plan) => {
          if (filters.code && plan.code !== filters.code) {
            return false
          }
          if (filters.id && plan.id !== filters.id) {
            return false
          }
          return true
        })
      }
    ),
    createSubscriptionPlans: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        if (state.plans.some((p) => p.code === input.code)) {
          throw new Error(`Duplicate plan code: ${input.code}`)
        }
        const plan: MockPlan = {
          id: `plan_0${planSeq++}`,
          active: true,
          scope: "global",
          anchor_cutoff_days: 0,
          timezone: "UTC",
          pricing_mode: PricingMode.CATALOG,
          default_billing_mode: BillingMode.DRAFT_MANUAL,
          ...input,
        }
        state.plans.push(plan)
        return plan
      })
      return Array.isArray(data) ? created : created[0]
    }),
    listSubscriptions: jest.fn(
      async (
        _filters: Record<string, unknown> = {},
        config: { skip?: number; take?: number } = {}
      ) => {
        const skip = config.skip ?? 0
        const take = config.take ?? state.subscriptions.length
        return state.subscriptions
          .slice(skip, skip + take)
          .map((sub) => ({
            ...sub,
            items: (sub.items ?? []).map((item) => ({ ...item })),
          }))
      }
    ),
    updateSubscriptions: jest.fn(async (data: any) => {
      const updates = Array.isArray(data) ? data : [data]
      const updated = updates.map((patch) => {
        const target = state.subscriptions.find((s) => s.id === patch.id)
        if (!target) {
          throw new Error(`Subscription not found: ${patch.id}`)
        }
        Object.assign(target, patch)
        return target
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
    updateSubscriptionItems: jest.fn(async (data: any) => {
      const updates = Array.isArray(data) ? data : [data]
      const updated = updates.map((patch) => {
        for (const sub of state.subscriptions) {
          const item = (sub.items ?? []).find((i) => i.id === patch.id)
          if (item) {
            Object.assign(item, patch)
            return item
          }
        }
        throw new Error(`SubscriptionItem not found: ${patch.id}`)
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
  }

  const query = {
    graph: jest.fn(
      async (args: {
        entity: string
        fields: string[]
        filters?: Record<string, any>
        pagination?: {
          take?: number
          skip?: number
          order?: Record<string, "ASC" | "DESC">
        }
      }) => {
        if (args.entity === "order") {
          let results = [...state.orders]
          const filters = args.filters ?? {}
          if (filters.id !== undefined) {
            const ids = Array.isArray(filters.id) ? filters.id : [filters.id]
            results = results.filter((o) => ids.includes(o.id))
          }
          if (filters.customer_id !== undefined) {
            results = results.filter(
              (o) => o.customer_id === filters.customer_id
            )
          }
          if (filters.status && typeof filters.status === "object" && "$ne" in filters.status) {
            results = results.filter((o) => o.status !== filters.status.$ne)
          }
          if (args.pagination?.order?.created_at === "DESC") {
            results.sort(
              (a, b) => b.created_at.getTime() - a.created_at.getTime()
            )
          }
          if (args.pagination?.take !== undefined) {
            const skip = args.pagination.skip ?? 0
            results = results.slice(skip, skip + args.pagination.take)
          }
          return { data: results }
        }

        if (args.entity === "product_variant") {
          const ids = args.filters?.id
          const idList = Array.isArray(ids) ? ids : ids ? [ids] : []
          const results = idList.length
            ? state.productVariants.filter((v) => idList.includes(v.id))
            : state.productVariants
          return { data: results }
        }

        throw new Error(`Unexpected query.graph entity: ${args.entity}`)
      }
    ),
  }

  const link = {
    list: jest.fn(async (linkDef: Record<string, Record<string, string>>) => {
      const subId = linkDef[SUBSCRIPTION_MODULE]?.subscription_id
      const custId = linkDef[Modules.CUSTOMER]?.customer_id
      return state.subscriptionCustomerLinks.filter((entry) => {
        if (subId && entry.subscription_id !== subId) {
          return false
        }
        if (custId && entry.customer_id !== custId) {
          return false
        }
        return true
      })
    }),
    create: jest.fn(
      async (
        defs:
          | Record<string, Record<string, string>>
          | Array<Record<string, Record<string, string>>>
      ) => {
        const list = Array.isArray(defs) ? defs : [defs]
        const created: Array<{ subscription_id: string; customer_id: string }> =
          []
        for (const def of list) {
          const keys = Object.keys(def)
          if (keys[0] !== SUBSCRIPTION_MODULE || keys[1] !== Modules.CUSTOMER) {
            throw new Error(
              `Link direction mismatch: expected [${SUBSCRIPTION_MODULE}, ${Modules.CUSTOMER}], got [${keys.join(", ")}]`
            )
          }
          const subscription_id = def[SUBSCRIPTION_MODULE]?.subscription_id
          const customer_id = def[Modules.CUSTOMER]?.customer_id
          const duplicate = state.subscriptionCustomerLinks.find(
            (l) => l.subscription_id === subscription_id
          )
          if (duplicate) {
            throw new Error(
              `Duplicate subscription_customer link for ${subscription_id}`
            )
          }
          const entry = { subscription_id, customer_id }
          state.subscriptionCustomerLinks.push(entry)
          created.push(entry)
        }
        return created
      }
    ),
  }

  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }

  const container = createMedusaContainer()
  container.register({
    [ContainerRegistrationKeys.PG_CONNECTION]: asValue(pgConnection),
    [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
    [ContainerRegistrationKeys.QUERY]: asValue(query),
    [ContainerRegistrationKeys.LINK]: asValue(link),
    [ContainerRegistrationKeys.LOGGER]: asValue(logger),
    [ContainerRegistrationKeys.CONFIG_MODULE]: asValue({ plugins: [] }),
  })

  return {
    state,
    container,
    pgConnection,
    subscriptionModuleService,
    query,
    link,
    logger,
  }
}

describe("migrateLegacySubscriptionsWorkflow (Task 4)", () => {
  it("returns legacy_table_found: false and performs zero mutations on a fresh DB", async () => {
    const { container, subscriptionModuleService, link, pgConnection } =
      createHarness({
        hasLegacyLinkTable: false,
        subscriptions: [],
      })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })

    expect(result).toEqual({
      legacy_table_found: false,
      migrated_ready: 0,
      migrated_on_hold: 0,
      skipped_already_migrated: 0,
      bundles_converted: 0,
      details: [],
    })
    expect(pgConnection.raw).toHaveBeenCalledTimes(1)
    expect(pgConnection.raw).toHaveBeenCalledWith(
      "SELECT to_regclass('public.subscriptionmodule_subscription_customer_customer') AS tbl"
    )
    expect(subscriptionModuleService.createSubscriptionPlans).not.toHaveBeenCalled()
    expect(subscriptionModuleService.updateSubscriptions).not.toHaveBeenCalled()
    expect(link.create).not.toHaveBeenCalled()
  })

  it("migrates legacy active subscription with metadata.order_id, standard + bundle items, dates, and customer link", async () => {
    const subscriptionDate = new Date("2026-01-05T10:00:00.000Z")
    const lastOrderDate = new Date("2026-02-02T10:00:00.000Z")
    const nextOrderDate = new Date("2026-03-02T10:00:00.000Z")
    const expirationDate = new Date("2027-01-05T10:00:00.000Z")

    const { container, state, link, subscriptionModuleService } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [{ subscription_id: "sub_legacy_1", customer_id: "cus_1" }],
      orders: [
        {
          id: "ord_orig_1",
          status: "completed",
          customer_id: "cus_1",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-05T09:00:00.000Z"),
          shipping_address: {
            id: "addr_old_1",
            first_name: "Ana",
            last_name: "Lopez",
            address_1: "Av. Reforma 100",
            city: "CDMX",
            country_code: "mx",
            postal_code: "06600",
          },
          shipping_methods: [{ shipping_option_id: "so_standard" }],
        },
      ],
      productVariants: [{ id: "var_std_1", product_id: "prod_std_1" }],
      subscriptions: [
        {
          id: "sub_legacy_1",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          interval: "monthly",
          period: 1,
          subscription_date: subscriptionDate,
          last_order_date: lastOrderDate,
          next_order_date: nextOrderDate,
          expiration_date: expirationDate,
          metadata: { order_id: "ord_orig_1" },
          items: [
            {
              id: "item_std_1",
              subscription_id: "sub_legacy_1",
              product_id: null,
              variant_id: "var_std_1",
              quantity: 2,
              item_type: "standard",
              item_config: null,
              title: "Vitamin C",
              unit_price: 250,
              metadata: null,
            },
            {
              id: "item_bnd_1",
              subscription_id: "sub_legacy_1",
              product_id: null,
              variant_id: "var_bnd_1",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              title: "Starter Pack",
              unit_price: 900,
              metadata: {
                is_bundle: true,
                bundle_id: "bnd_42",
                product_id: "prod_bnd_1",
                bundle_items: [
                  {
                    variant_id: "var_child_1",
                    quantity: 1,
                    title: "Child A",
                    unit_price: 400,
                  },
                  {
                    variant_id: "var_child_2",
                    quantity: 2,
                    title: "Child B",
                    unit_price: 250,
                  },
                ],
              },
            },
          ],
        },
      ],
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })

    expect(result).toMatchObject({
      legacy_table_found: true,
      migrated_ready: 1,
      migrated_on_hold: 0,
      skipped_already_migrated: 0,
      bundles_converted: 1,
    })
    expect(result.details).toEqual([
      { subscription_id: "sub_legacy_1", outcome: "migrated_ready" },
    ])

    // Created legacy_4w_monday plan neutrally
    expect(state.plans).toHaveLength(1)
    expect(state.plans[0]).toMatchObject({
      code: "legacy_4w_monday",
      name: "Legacy 4-Week Monday",
      interval_unit: IntervalUnit.WEEK,
      interval_count: 4,
      billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
      anchor_day: 1,
      pricing_mode: PricingMode.CATALOG,
      default_billing_mode: BillingMode.DRAFT_MANUAL,
    })

    // Populated subscription fields and preserved status=active + draft_manual
    const migratedSub = state.subscriptions[0]
    expect(migratedSub.plan_id).toBe(state.plans[0].id)
    expect(migratedSub.status).toBe(SubscriptionStatus.ACTIVE)
    expect(migratedSub.billing_mode).toBe(BillingMode.DRAFT_MANUAL)
    expect(migratedSub.customer_id).toBe("cus_1")
    expect(migratedSub.region_id).toBe("reg_mx")
    expect(migratedSub.sales_channel_id).toBe("sc_web")
    expect(migratedSub.currency_code).toBe("mxn")
    expect(migratedSub.shipping_option_id).toBe("so_standard")
    expect(migratedSub.shipping_address_snapshot).toEqual({
      first_name: "Ana",
      last_name: "Lopez",
      address_1: "Av. Reforma 100",
      city: "CDMX",
      country_code: "mx",
      postal_code: "06600",
    })
    expect(migratedSub.start_at).toEqual(subscriptionDate)
    expect(migratedSub.last_cycle_at).toEqual(lastOrderDate)
    expect(migratedSub.next_billing_at).toEqual(nextOrderDate)
    expect(migratedSub.end_at).toEqual(expirationDate)
    expect(migratedSub.metadata?.legacy_migrated_at).toEqual(expect.any(String))
    expect(migratedSub.metadata?.legacy_migration_status).toBe("ready")

    // Copied link to subscription_customer with exact link direction
    expect(link.create).toHaveBeenCalledTimes(1)
    expect(state.subscriptionCustomerLinks).toEqual([
      { subscription_id: "sub_legacy_1", customer_id: "cus_1" },
    ])

    // Populated product_id & converted bundle item
    const stdItem = migratedSub.items!.find((i) => i.id === "item_std_1")!
    expect(stdItem.product_id).toBe("prod_std_1")
    expect(stdItem.item_type).toBe("standard")

    const bundleItem = migratedSub.items!.find((i) => i.id === "item_bnd_1")!
    expect(bundleItem.product_id).toBe("prod_bnd_1")
    expect(bundleItem.item_type).toBe("bundle")
    expect(bundleItem.item_config).toEqual({
      bundle_children: [
        { variant_id: "var_child_1", quantity: 1 },
        { variant_id: "var_child_2", quantity: 2 },
      ],
    })
    expect(subscriptionModuleService.updateSubscriptionItems).toHaveBeenCalled()
  })

  it("falls back to legacy link customer_id and customer's latest non-canceled order when metadata.order_id is absent", async () => {
    const { container, state } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [
        { subscription_id: "sub_no_order_id", customer_id: "cus_2" },
      ],
      orders: [
        {
          id: "ord_canceled_newest",
          status: "canceled",
          customer_id: "cus_2",
          region_id: "reg_wrong",
          sales_channel_id: "sc_wrong",
          currency_code: "usd",
          created_at: new Date("2026-03-01T10:00:00.000Z"),
          shipping_methods: [{ shipping_option_id: "so_wrong" }],
        },
        {
          id: "ord_valid_older",
          status: "completed",
          customer_id: "cus_2",
          region_id: "reg_us",
          sales_channel_id: "sc_mobile",
          currency_code: "usd",
          created_at: new Date("2026-02-15T10:00:00.000Z"),
          shipping_address: {
            first_name: "Luis",
            address_1: "123 Main St",
            city: "Austin",
            country_code: "us",
          },
          shipping_methods: [{ shipping_option_id: "so_express" }],
        },
        {
          id: "ord_valid_oldest",
          status: "completed",
          customer_id: "cus_2",
          region_id: "reg_old",
          sales_channel_id: "sc_old",
          currency_code: "eur",
          created_at: new Date("2026-01-01T10:00:00.000Z"),
        },
      ],
      productVariants: [{ id: "var_2", product_id: "prod_2" }],
      subscriptions: [
        {
          id: "sub_no_order_id",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          subscription_date: new Date("2026-02-15T10:00:00.000Z"),
          last_order_date: new Date("2026-02-15T10:00:00.000Z"),
          next_order_date: null,
          expiration_date: null,
          metadata: null,
          items: [
            {
              id: "item_2",
              subscription_id: "sub_no_order_id",
              product_id: null,
              variant_id: "var_2",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: null,
            },
          ],
        },
      ],
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: { default_billing_mode: BillingMode.AUTO_CHARGE },
    })

    expect(result.migrated_ready).toBe(1)
    expect(result.migrated_on_hold).toBe(0)

    const migrated = state.subscriptions[0]
    expect(migrated.customer_id).toBe("cus_2")
    expect(migrated.region_id).toBe("reg_us")
    expect(migrated.sales_channel_id).toBe("sc_mobile")
    expect(migrated.currency_code).toBe("usd")
    expect(migrated.shipping_option_id).toBe("so_express")
    expect(migrated.billing_mode).toBe(BillingMode.AUTO_CHARGE)
    // next_order_date was null so calculateNextBillingDate computes next Monday 4 weeks out
    expect(migrated.next_billing_at).toBeInstanceOf(Date)
    expect(migrated.next_billing_at!.getTime()).toBeGreaterThan(
      new Date("2026-02-15T10:00:00.000Z").getTime()
    )
    expect(state.subscriptionCustomerLinks).toEqual([
      { subscription_id: "sub_no_order_id", customer_id: "cus_2" },
    ])
    expect(migrated.items![0].product_id).toBe("prod_2")
  })

  it("places legacy active subscriptions with 0 items into on_hold with incomplete_data metadata and null next_billing_at", async () => {
    const { container, state } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [{ subscription_id: "sub_empty_1", customer_id: "cus_3" }],
      orders: [
        {
          id: "ord_3",
          status: "completed",
          customer_id: "cus_3",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-10T10:00:00.000Z"),
        },
      ],
      subscriptions: [
        {
          id: "sub_empty_1",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          subscription_date: new Date("2026-01-10T10:00:00.000Z"),
          last_order_date: new Date("2026-01-10T10:00:00.000Z"),
          next_order_date: new Date("2026-02-09T10:00:00.000Z"),
          expiration_date: null,
          metadata: { order_id: "ord_3" },
          items: [],
        },
      ],
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })

    expect(result).toMatchObject({
      legacy_table_found: true,
      migrated_ready: 0,
      migrated_on_hold: 1,
      skipped_already_migrated: 0,
      bundles_converted: 0,
    })
    expect(result.details).toEqual([
      {
        subscription_id: "sub_empty_1",
        outcome: "migrated_on_hold",
        reason: "no_items",
      },
    ])

    const sub = state.subscriptions[0]
    expect(sub.status).toBe(SubscriptionStatus.ON_HOLD)
    expect(sub.next_billing_at).toBeNull()
    expect(sub.plan_id).toBe(state.plans[0].id)
    expect(sub.customer_id).toBe("cus_3")
    expect(sub.metadata).toMatchObject({
      order_id: "ord_3",
      legacy_migration_status: "incomplete_data",
      legacy_migration_reason: "no_items",
    })
    expect(sub.metadata?.legacy_migrated_at).toEqual(expect.any(String))
  })

  it("is 100% idempotent when run twice, creating zero duplicate plans or links", async () => {
    const { container, state, subscriptionModuleService, link } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [
        { subscription_id: "sub_ready", customer_id: "cus_10" },
        { subscription_id: "sub_empty", customer_id: "cus_11" },
      ],
      orders: [
        {
          id: "ord_10",
          status: "completed",
          customer_id: "cus_10",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-01T10:00:00.000Z"),
        },
      ],
      productVariants: [{ id: "var_10", product_id: "prod_10" }],
      subscriptions: [
        {
          id: "sub_ready",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          next_order_date: new Date("2026-03-02T10:00:00.000Z"),
          metadata: { order_id: "ord_10" },
          items: [
            {
              id: "item_10",
              subscription_id: "sub_ready",
              product_id: null,
              variant_id: "var_10",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: null,
            },
          ],
        },
        {
          id: "sub_empty",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          metadata: null,
          items: [],
        },
      ],
    })

    const first = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })
    expect(first.result).toMatchObject({
      legacy_table_found: true,
      migrated_ready: 1,
      migrated_on_hold: 1,
      skipped_already_migrated: 0,
    })

    jest.clearAllMocks()

    const second = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })
    expect(second.result).toEqual({
      legacy_table_found: true,
      migrated_ready: 0,
      migrated_on_hold: 0,
      skipped_already_migrated: 2,
      bundles_converted: 0,
      details: [
        {
          subscription_id: "sub_ready",
          outcome: "skipped_already_migrated",
          reason: "already_migrated",
        },
        {
          subscription_id: "sub_empty",
          outcome: "skipped_already_migrated",
          reason: "already_migrated",
        },
      ],
    })

    expect(state.plans).toHaveLength(1)
    expect(state.subscriptionCustomerLinks).toHaveLength(2)
    expect(subscriptionModuleService.createSubscriptionPlans).not.toHaveBeenCalled()
    expect(subscriptionModuleService.updateSubscriptions).not.toHaveBeenCalled()
    expect(subscriptionModuleService.updateSubscriptionItems).not.toHaveBeenCalled()
    expect(link.create).not.toHaveBeenCalled()
  })

  it("computes the full summary report during dry_run without mutating any plans, rows, or links", async () => {
    const { container, state, subscriptionModuleService, link } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [
        { subscription_id: "sub_dry_ready", customer_id: "cus_dry_1" },
        { subscription_id: "sub_dry_hold", customer_id: "cus_dry_2" },
      ],
      orders: [
        {
          id: "ord_dry_1",
          status: "completed",
          customer_id: "cus_dry_1",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-12T10:00:00.000Z"),
        },
      ],
      subscriptions: [
        {
          id: "sub_dry_ready",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          next_order_date: new Date("2026-03-09T10:00:00.000Z"),
          metadata: { order_id: "ord_dry_1" },
          items: [
            {
              id: "item_dry_bnd",
              subscription_id: "sub_dry_ready",
              product_id: null,
              variant_id: "var_dry_bnd",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: {
                is_bundle: true,
                bundle_id: "bnd_dry",
                product_id: "prod_dry_bnd",
                bundle_items: [{ variant_id: "var_dry_c1", quantity: 3 }],
              },
            },
          ],
        },
        {
          id: "sub_dry_hold",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          metadata: null,
          items: [],
        },
      ],
    })

    const snapshotBefore = JSON.stringify(state)

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: { dry_run: true },
    })

    expect(result).toEqual({
      legacy_table_found: true,
      migrated_ready: 1,
      migrated_on_hold: 1,
      skipped_already_migrated: 0,
      bundles_converted: 1,
      details: [
        { subscription_id: "sub_dry_ready", outcome: "migrated_ready" },
        {
          subscription_id: "sub_dry_hold",
          outcome: "migrated_on_hold",
          reason: "no_items",
        },
      ],
    })

    expect(subscriptionModuleService.createSubscriptionPlans).not.toHaveBeenCalled()
    expect(subscriptionModuleService.updateSubscriptions).not.toHaveBeenCalled()
    expect(subscriptionModuleService.updateSubscriptionItems).not.toHaveBeenCalled()
    expect(link.create).not.toHaveBeenCalled()
    expect(JSON.stringify(state)).toBe(snapshotBefore)
  })

  it("moves active subscriptions missing customer_id or order context (region/currency) to on_hold", async () => {
    const { container, state } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [
        { subscription_id: "sub_no_order_ctx", customer_id: "cus_no_orders" },
      ],
      orders: [
        {
          id: "ord_canceled_only",
          status: "canceled",
          customer_id: "cus_no_orders",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-10T10:00:00.000Z"),
        },
      ],
      productVariants: [
        { id: "var_a", product_id: "prod_a" },
        { id: "var_b", product_id: "prod_b" },
      ],
      subscriptions: [
        {
          id: "sub_no_customer",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          metadata: null,
          items: [
            {
              id: "item_a",
              subscription_id: "sub_no_customer",
              product_id: null,
              variant_id: "var_a",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: null,
            },
          ],
        },
        {
          id: "sub_no_order_ctx",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          metadata: null,
          items: [
            {
              id: "item_b",
              subscription_id: "sub_no_order_ctx",
              product_id: null,
              variant_id: "var_b",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: null,
            },
          ],
        },
      ],
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })

    expect(result).toMatchObject({
      legacy_table_found: true,
      migrated_ready: 0,
      migrated_on_hold: 2,
      skipped_already_migrated: 0,
    })
    expect(result.details).toEqual([
      {
        subscription_id: "sub_no_customer",
        outcome: "migrated_on_hold",
        reason: "missing_customer_id",
      },
      {
        subscription_id: "sub_no_order_ctx",
        outcome: "migrated_on_hold",
        reason: "missing_order_context",
      },
    ])

    const subNoCust = state.subscriptions.find(
      (s) => s.id === "sub_no_customer"
    )!
    expect(subNoCust.status).toBe(SubscriptionStatus.ON_HOLD)
    expect(subNoCust.next_billing_at).toBeNull()
    expect(subNoCust.metadata?.legacy_migration_status).toBe("incomplete_data")
    expect(subNoCust.metadata?.legacy_migration_reason).toBe(
      "missing_customer_id"
    )

    const subNoOrder = state.subscriptions.find(
      (s) => s.id === "sub_no_order_ctx"
    )!
    expect(subNoOrder.status).toBe(SubscriptionStatus.ON_HOLD)
    expect(subNoOrder.customer_id).toBe("cus_no_orders")
    expect(subNoOrder.next_billing_at).toBeNull()
    expect(subNoOrder.items![0].product_id).toBe("prod_b")
    expect(state.subscriptionCustomerLinks).toEqual([
      { subscription_id: "sub_no_order_ctx", customer_id: "cus_no_orders" },
    ])
  })

  it("preserves legacy canceled status, skips native v2 subscriptions, parses stringified bundle metadata, and skips existing customer links", async () => {
    const { container, state, link } = createHarness({
      hasLegacyLinkTable: true,
      legacyLinks: [
        { subscription_id: "sub_canceled", customer_id: "cus_c" },
        { subscription_id: "sub_str_bundle", customer_id: "cus_b" },
      ],
      subscriptionCustomerLinks: [
        { subscription_id: "sub_str_bundle", customer_id: "cus_b" },
      ],
      plans: [
        {
          id: "plan_v2_custom",
          name: "Custom Plan",
          code: "custom_monthly",
          active: true,
          scope: "global",
          interval_unit: IntervalUnit.MONTH,
          interval_count: 1,
          billing_anchor_mode: BillingAnchorMode.RELATIVE,
          anchor_cutoff_days: 0,
          timezone: "UTC",
          pricing_mode: PricingMode.CATALOG,
          default_billing_mode: BillingMode.DRAFT_MANUAL,
        },
      ],
      orders: [
        {
          id: "ord_b",
          status: "completed",
          customer_id: "cus_b",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          created_at: new Date("2026-01-15T10:00:00.000Z"),
        },
      ],
      subscriptions: [
        {
          id: "sub_native_v2",
          plan_id: "plan_v2_custom",
          status: SubscriptionStatus.ACTIVE,
          customer_id: "cus_v2",
          region_id: "reg_mx",
          sales_channel_id: "sc_web",
          currency_code: "mxn",
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: new Date("2026-02-01T00:00:00.000Z"),
          last_cycle_at: null,
          next_billing_at: new Date("2026-03-01T00:00:00.000Z"),
          end_at: null,
          metadata: null,
          items: [],
        },
        {
          id: "sub_canceled",
          plan_id: null,
          status: SubscriptionStatus.CANCELED,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          metadata: null,
          items: [],
        },
        {
          id: "sub_str_bundle",
          plan_id: null,
          status: SubscriptionStatus.ACTIVE,
          customer_id: null,
          region_id: null,
          sales_channel_id: null,
          currency_code: null,
          shipping_option_id: null,
          shipping_address_snapshot: null,
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: "immediate",
          start_at: null,
          last_cycle_at: null,
          next_billing_at: null,
          end_at: null,
          next_order_date: new Date("2026-03-16T10:00:00.000Z"),
          metadata: { order_id: "ord_b" },
          items: [
            {
              id: "item_str_bnd",
              subscription_id: "sub_str_bundle",
              product_id: null,
              variant_id: "var_bnd_str",
              quantity: 1,
              item_type: "standard",
              item_config: null,
              metadata: JSON.stringify({
                is_bundle: true,
                bundle_id: "bnd_str",
                product_id: "prod_bnd_str",
                bundle_items: [{ variant_id: "var_c_str", quantity: 2 }],
              }),
            },
          ],
        },
      ],
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: {},
    })

    expect(result).toMatchObject({
      legacy_table_found: true,
      migrated_ready: 1,
      migrated_on_hold: 0,
      skipped_already_migrated: 1,
      bundles_converted: 1,
    })

    const canceled = state.subscriptions.find((s) => s.id === "sub_canceled")!
    expect(canceled.status).toBe(SubscriptionStatus.CANCELED)
    expect(canceled.next_billing_at).toBeNull()
    expect(canceled.plan_id).toBeTruthy()
    expect(canceled.metadata?.legacy_migration_status).toBe("migrated_inactive")

    const strBundle = state.subscriptions.find(
      (s) => s.id === "sub_str_bundle"
    )!
    expect(strBundle.items![0].item_type).toBe("bundle")
    expect(strBundle.items![0].product_id).toBe("prod_bnd_str")
    expect(strBundle.items![0].item_config).toEqual({
      bundle_children: [{ variant_id: "var_c_str", quantity: 2 }],
    })

    // sub_canceled created 1 link; sub_str_bundle already had its link so only 1 link.create call
    expect(link.create).toHaveBeenCalledTimes(1)
    expect(state.subscriptionCustomerLinks).toEqual([
      { subscription_id: "sub_str_bundle", customer_id: "cus_b" },
      { subscription_id: "sub_canceled", customer_id: "cus_c" },
    ])
  })

  it("paginates cleanly across more than 500 subscriptions without truncating rows", async () => {
    const subscriptions: MockSubscription[] = Array.from(
      { length: 505 },
      (_, idx) => ({
        id: `sub_page_${String(idx).padStart(4, "0")}`,
        plan_id: null,
        status: SubscriptionStatus.ACTIVE,
        customer_id: "cus_bulk",
        region_id: "reg_mx",
        sales_channel_id: "sc_web",
        currency_code: "mxn",
        shipping_option_id: null,
        shipping_address_snapshot: null,
        billing_mode: BillingMode.DRAFT_MANUAL,
        start_mode: "immediate",
        start_at: null,
        last_cycle_at: null,
        next_billing_at: null,
        end_at: null,
        next_order_date: new Date("2026-03-09T10:00:00.000Z"),
        metadata: null,
        items: [],
      })
    )

    const { container, subscriptionModuleService } = createHarness({
      hasLegacyLinkTable: true,
      subscriptions,
    })

    const { result } = await migrateLegacySubscriptionsWorkflow(container).run({
      input: { dry_run: true },
    })

    expect(result.migrated_on_hold).toBe(505)
    expect(result.details).toHaveLength(505)
    expect(subscriptionModuleService.listSubscriptions).toHaveBeenCalledTimes(2)
  })
})
