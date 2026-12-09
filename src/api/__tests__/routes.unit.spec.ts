import { asValue } from "@medusajs/framework/awilix"
import {
  validateAndTransformBody,
  validateAndTransformQuery,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderStatus,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import {
  ActorType,
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PlanScope,
  PricingMode,
  StartMode,
  SubscriptionStatus,
} from "../../modules/subscription/types"

const mockOrderStore: {
  orders: any[]
} = {
  orders: [],
}

jest.mock("@medusajs/medusa/core-flows", () => {
  const actual = jest.requireActual("@medusajs/medusa/core-flows")

  const createOrderWorkflowMock = () => ({
    run: jest.fn(async ({ input }: { input: any }) => {
      const order = {
        id: `order_draft_${mockOrderStore.orders.length + 1}`,
        status: OrderStatus.DRAFT,
        is_draft_order: true,
        region_id: input.region_id,
        customer_id: input.customer_id,
        sales_channel_id: input.sales_channel_id ?? null,
        currency_code: input.currency_code ?? "usd",
        email: input.email ?? null,
        total: 50,
        subtotal: 50,
        tax_total: 0,
        discount_total: 0,
        shipping_total: 0,
        items: input.items ?? [],
        shipping_methods: input.shipping_methods ?? [],
        metadata: input.metadata ?? null,
      }
      mockOrderStore.orders.push(order)
      return {
        result: order,
        transaction: { transactionId: `tx_${order.id}` },
      }
    }),
    cancel: jest.fn(async () => void 0),
  })

  return {
    ...actual,
    createOrderWorkflow: createOrderWorkflowMock,
    createRemoteLinkStep: actual.createRemoteLinkStep,
  }
})

import { GET as adminGetProductConfig } from "../admin/products/[id]/subscription-config/route"
import { GET as adminListPlans } from "../admin/subscription-plans/route"
import { POST as adminMigrateLegacy } from "../admin/subscriptions/migrate-legacy/route"
import { POST as adminProcessDue } from "../admin/subscriptions/process-due/route"
import {
  StoreCreateSubscriptionsSchema,
  StoreGetSubscriptionsQuerySchema,
  StorePauseSubscriptionSchema,
} from "../middlewares"
import { POST as storeGenerateDraft } from "../store/customers/me/subscriptions/[id]/generate-draft/route"
import {
  DELETE as storeDeleteSubscription,
  GET as storeGetSubscription,
} from "../store/customers/me/subscriptions/[id]/route"
import {
  GET as storeListSubscriptions,
  POST as storeCreateSubscriptions,
} from "../store/customers/me/subscriptions/route"
import { GET as storeGetProductConfig } from "../store/products/[id]/subscription-config/route"

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined as any,
    status: jest.fn((code: number) => {
      res.statusCode = code
      return res
    }),
    json: jest.fn((payload: any) => {
      res.body = payload
      return res
    }),
  }
  return res
}

function runMiddleware(mw: any, req: any): Promise<any> {
  return new Promise((resolve) => {
    mw(req, {}, (err?: any) => resolve(err))
  })
}

function makePlan(overrides: Record<string, any> = {}) {
  return {
    id: "plan_monthly",
    name: "Monthly Plan",
    code: "monthly",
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
    max_skipped_cycles: 3,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

describe("Task 9 API Middleware Execution & Route Handlers", () => {
  beforeEach(() => {
    mockOrderStore.orders = []
  })

  describe("Medusa validateAndTransformBody & validateAndTransformQuery integration", () => {
    it("rejects forbidden price/state fields in StoreCreateSubscriptionsSchema via validateAndTransformBody", async () => {
      const mw = validateAndTransformBody(StoreCreateSubscriptionsSchema)
      const req: any = {
        body: {
          region_id: "reg_1",
          start_mode: "immediate",
          unit_price: 0,
          items: [{ variant_id: "var_1", quantity: 1, plan_id: "plan_1" }],
        },
      }
      const err = await runMiddleware(mw, req)
      expect(err).toBeInstanceOf(MedusaError)
      expect(err.type).toBe(MedusaError.Types.INVALID_DATA)
    })

    it("handles empty or undefined body for StorePauseSubscriptionSchema and rejects extra keys", async () => {
      const mw = validateAndTransformBody(StorePauseSubscriptionSchema)

      const reqUndefined: any = { body: undefined }
      expect(await runMiddleware(mw, reqUndefined)).toBeUndefined()
      expect(reqUndefined.validatedBody).toEqual({})

      const reqExtra: any = { body: { status: "active" } }
      const err = await runMiddleware(mw, reqExtra)
      expect(err).toBeInstanceOf(MedusaError)
      expect(err.type).toBe(MedusaError.Types.INVALID_DATA)
    })

    it("builds req.queryConfig and rejects customer_id / with_deleted on StoreGetSubscriptionsQuerySchema", async () => {
      const mw = validateAndTransformQuery(StoreGetSubscriptionsQuerySchema, {
        defaults: ["id", "status", "plan.*", "items.*"],
        isList: true,
        defaultLimit: 20,
      })

      const validReq: any = {
        query: { limit: "10", offset: "5", status: SubscriptionStatus.ACTIVE },
      }
      expect(await runMiddleware(mw, validReq)).toBeUndefined()
      expect(validReq.queryConfig).toEqual({
        fields: ["id", "status", "plan.*", "items.*"],
        pagination: { skip: 5, take: 10, order: undefined },
        withDeleted: undefined,
      })
      expect(validReq.filterableFields).toEqual({
        status: SubscriptionStatus.ACTIVE,
      })

      const spoofReq: any = { query: { customer_id: "cus_victim" } }
      const spoofErr = await runMiddleware(mw, spoofReq)
      expect(spoofErr).toBeInstanceOf(MedusaError)

      const deletedReq: any = { query: { with_deleted: "true" } }
      const deletedErr = await runMiddleware(mw, deletedReq)
      expect(deletedErr).toBeInstanceOf(MedusaError)
    })
  })

  describe("Store route handlers", () => {
    it("GET /store/products/:id/subscription-config returns active plans only and null default if inactive", async () => {
      const query = {
        graph: jest.fn(async () => ({
          data: [
            {
              id: "cfg_1",
              product_id: "prod_1",
              is_subscribable: true,
              subscription_only: false,
              default_plan_id: "plan_inactive",
              variant_plans: {
                var_1: ["plan_active", "plan_inactive", "plan_deleted"],
                var_2: [],
              },
              metadata: null,
              plans: [
                makePlan({ id: "plan_active", active: true, deleted_at: null }),
                makePlan({ id: "plan_inactive", active: false, deleted_at: null }),
                makePlan({
                  id: "plan_deleted",
                  active: true,
                  deleted_at: new Date().toISOString(),
                }),
              ],
            },
          ],
        })),
      }
      const container = createMedusaContainer()
      container.register(ContainerRegistrationKeys.QUERY, asValue(query))

      const res = createMockRes()
      await storeGetProductConfig(
        { params: { id: "prod_1" }, scope: container } as any,
        res
      )

      expect(query.graph).toHaveBeenCalledWith(
        expect.objectContaining({
          fields: expect.arrayContaining(["variant_plans"]),
        })
      )
      expect(res.statusCode).toBe(200)
      expect(res.body.is_subscribable).toBe(true)
      expect(res.body.plans).toHaveLength(1)
      expect(res.body.plans[0].id).toBe("plan_active")
      expect(res.body.product_subscription_config.default_plan_id).toBeNull()
      expect(res.body.product_subscription_config.variant_plans).toEqual({
        var_1: ["plan_active"],
        var_2: [],
      })

      // Unconfigured product fallback
      query.graph.mockResolvedValueOnce({ data: [] })
      const emptyRes = createMockRes()
      await storeGetProductConfig(
        { params: { id: "prod_unconfigured" }, scope: container } as any,
        emptyRes
      )
      expect(emptyRes.body).toEqual({
        product_subscription_config: null,
        is_subscribable: false,
        subscription_only: false,
        plans: [],
      })
    })

    it("GET /store/customers/me/subscriptions and :id filter by actor_id and mask missing/unowned as NOT_FOUND", async () => {
      const query = {
        graph: jest.fn(async () => ({
          data: [{ id: "sub_1", customer_id: "cus_1" }],
          metadata: { count: 1 },
        })),
      }
      const container = createMedusaContainer()
      container.register(ContainerRegistrationKeys.QUERY, asValue(query))

      const queryConfig = {
        fields: ["id", "status"],
        pagination: { skip: 0, take: 20 },
      }
      const listRes = createMockRes()
      await storeListSubscriptions(
        {
          auth_context: { actor_id: "cus_1" },
          filterableFields: { status: SubscriptionStatus.ACTIVE },
          queryConfig,
          scope: container,
        } as any,
        listRes
      )

      expect(query.graph).toHaveBeenCalledWith({
        entity: "subscription",
        filters: {
          status: SubscriptionStatus.ACTIVE,
          customer_id: "cus_1",
        },
        fields: ["id", "status"],
        pagination: { skip: 0, take: 20 },
      })
      expect(listRes.body).toEqual({
        subscriptions: [{ id: "sub_1", customer_id: "cus_1" }],
        count: 1,
        offset: 0,
        limit: 20,
      })

      query.graph.mockResolvedValueOnce({ data: [] })
      const retrieveRes = createMockRes()
      await expect(
        storeGetSubscription(
          {
            params: { id: "sub_other" },
            auth_context: { actor_id: "cus_1" },
            queryConfig: { fields: ["id"], pagination: {} },
            scope: container,
          } as any,
          retrieveRes
        )
      ).rejects.toMatchObject({ type: MedusaError.Types.NOT_FOUND })
    })

    it("POST /store/customers/me/subscriptions derives customer_id, actor, and sales_channel_id (publishable key & store fallback)", async () => {
      const plan = makePlan()
      const createdSubs: any[] = []
      const createdItems: any[] = []

      const subscriptionModuleService = {
        listProductSubscriptionConfigs: jest.fn(async () => [
          {
            id: "cfg_1",
            product_id: "prod_1",
            is_subscribable: true,
            plans: [plan],
          },
        ]),
        listSubscriptionPlans: jest.fn(async () => [plan]),
        createSubscriptions: jest.fn(async (data: any) => {
          const sub = { id: `sub_${createdSubs.length + 1}`, ...data }
          createdSubs.push(sub)
          return sub
        }),
        createSubscriptionItems: jest.fn(async (items: any[]) => {
          const out = items.map((i, idx) => ({
            id: `subitem_${createdItems.length + idx + 1}`,
            ...i,
          }))
          createdItems.push(...out)
          return out
        }),
        deleteSubscriptions: jest.fn(),
        deleteSubscriptionItems: jest.fn(),
      }

      const query = {
        graph: jest.fn(async (args: any) => {
          if (args.entity === "store") {
            return {
              data: [{ id: "store_1", default_sales_channel_id: "sc_store_default" }],
            }
          }
          if (args.entity === "customer") {
            return { data: [{ id: "cus_1", email: "c1@example.com" }] }
          }
          if (args.entity === "region") {
            return { data: [{ id: "reg_1", currency_code: "usd" }] }
          }
          if (args.entity === "product_variant") {
            return {
              data: [{ id: "var_1", product_id: "prod_1", title: "Shake" }],
            }
          }
          return { data: [] }
        }),
      }

      const container = createMedusaContainer()
      container.register({
        [ContainerRegistrationKeys.QUERY]: asValue(query),
        [ContainerRegistrationKeys.LINK]: asValue({
          create: jest.fn(async () => []),
          dismiss: jest.fn(),
        }),
        [Modules.EVENT_BUS]: asValue({
          emit: jest.fn(async () => void 0),
          clearGroupedEvents: jest.fn(async () => void 0),
          releaseGroupedEvents: jest.fn(async () => void 0),
        }),
        configModule: asValue({ projectConfig: {}, plugins: [] }),
        [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
      })

      // 1) Derive sales_channel_id from publishable_key_context
      const resWithPk = createMockRes()
      await storeCreateSubscriptions(
        {
          auth_context: { actor_id: "cus_1" },
          publishable_key_context: {
            key: "pk_123",
            sales_channel_ids: ["sc_from_pk"],
          },
          validatedBody: {
            region_id: "reg_1",
            start_mode: StartMode.SCHEDULED,
            start_at: new Date("2027-01-10T10:00:00.000Z"),
            items: [{ variant_id: "var_1", quantity: 2, plan_id: "plan_monthly" }],
          },
          scope: container,
        } as any,
        resWithPk
      )

      expect(resWithPk.statusCode).toBe(200)
      expect(resWithPk.body.subscriptions).toHaveLength(1)
      expect(resWithPk.body.subscriptions[0]).toMatchObject({
        customer_id: "cus_1",
        created_by_actor_type: ActorType.CUSTOMER,
        created_by_actor_id: "cus_1",
        sales_channel_id: "sc_from_pk",
      })

      // 2) Fallback to store.default_sales_channel_id when publishable_key_context lacks sales_channel_ids
      const resWithFallback = createMockRes()
      await storeCreateSubscriptions(
        {
          auth_context: { actor_id: "cus_1" },
          publishable_key_context: { key: "pk_123", sales_channel_ids: [] },
          validatedBody: {
            region_id: "reg_1",
            start_mode: StartMode.SCHEDULED,
            start_at: new Date("2027-02-10T10:00:00.000Z"),
            items: [{ variant_id: "var_1", quantity: 1, plan_id: "plan_monthly" }],
          },
          scope: container,
        } as any,
        resWithFallback
      )

      expect(resWithFallback.body.subscriptions[0].sales_channel_id).toBe(
        "sc_store_default"
      )
    })

    it("POST /store/customers/me/subscriptions/:id/generate-draft enforces ownership inside workflow", async () => {
      const plan = makePlan()
      const subscription = {
        id: "sub_owned",
        plan_id: plan.id,
        status: SubscriptionStatus.ACTIVE,
        customer_id: "cus_owner",
        region_id: "reg_1",
        sales_channel_id: "sc_1",
        currency_code: "usd",
        billing_mode: BillingMode.DRAFT_MANUAL,
        next_billing_at: new Date("2026-12-20T00:00:00.000Z"),
        completed_cycles: 0,
        plan,
        items: [
          {
            id: "si_1",
            subscription_id: "sub_owned",
            product_id: "prod_1",
            variant_id: "var_1",
            quantity: 1,
            item_type: "standard",
          },
        ],
      }

      const cycles: any[] = []
      const subscriptionModuleService = {
        retrieveSubscription: jest.fn(async () => ({ ...subscription })),
        retrieveSubscriptionPlan: jest.fn(async () => ({ ...plan })),
        listSubscriptionCycles: jest.fn(async () => [...cycles]),
        createSubscriptionCycles: jest.fn(async (data: any) => {
          const cycle = { id: "cycle_1", ...data }
          cycles.push(cycle)
          return cycle
        }),
        updateSubscriptionCycles: jest.fn(async (patch: any) => {
          const target = cycles.find((c) => c.id === patch.id)
          Object.assign(target, patch)
          return { ...target }
        }),
        deleteSubscriptionCycles: jest.fn(),
        updateSubscriptions: jest.fn(async (patch: any) => ({
          ...subscription,
          ...patch,
        })),
      }

      const query = {
        graph: jest.fn(async (args: any) => {
          if (args.entity === "customer") {
            return {
              data: [{ id: "cus_owner", email: "owner@example.com", addresses: [] }],
            }
          }
          if (args.entity === "region") {
            return { data: [{ id: "reg_1", currency_code: "usd" }] }
          }
          if (args.entity === "product") {
            return {
              data: [
                {
                  id: "prod_1",
                  title: "Protein",
                  variants: [
                    {
                      id: "var_1",
                      title: "Vanilla",
                      calculated_price: { calculated_amount: 50 },
                    },
                  ],
                },
              ],
            }
          }
          if (args.entity === "order") {
            return { data: mockOrderStore.orders }
          }
          return { data: [] }
        }),
      }

      const container = createMedusaContainer()
      container.register({
        [ContainerRegistrationKeys.QUERY]: asValue(query),
        [ContainerRegistrationKeys.LINK]: asValue({
          create: jest.fn(async () => []),
          dismiss: jest.fn(),
        }),
        [Modules.EVENT_BUS]: asValue({
          emit: jest.fn(async () => void 0),
          clearGroupedEvents: jest.fn(async () => void 0),
          releaseGroupedEvents: jest.fn(async () => void 0),
        }),
        configModule: asValue({ projectConfig: {}, plugins: [] }),
        [ContainerRegistrationKeys.LOGGER]: asValue({
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        }),
        [Modules.PAYMENT]: asValue({
          createPaymentCollections: jest.fn(async (input: any) => [
            { id: "paycol_1", ...input[0] },
          ]),
          deletePaymentCollections: jest.fn(),
        }),
        [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
      })

      // Non-owner must be rejected before creating any cycle
      await expect(
        storeGenerateDraft(
          {
            params: { id: "sub_owned" },
            auth_context: { actor_id: "cus_attacker" },
            validatedBody: {},
            scope: container,
          } as any,
          createMockRes()
        )
      ).rejects.toMatchObject({ type: MedusaError.Types.NOT_ALLOWED })
      expect(subscriptionModuleService.createSubscriptionCycles).not.toHaveBeenCalled()

      // Owner succeeds
      const res = createMockRes()
      await storeGenerateDraft(
        {
          params: { id: "sub_owned" },
          auth_context: { actor_id: "cus_owner" },
          validatedBody: {},
          scope: container,
        } as any,
        res
      )
      expect(res.statusCode).toBe(200)
      expect(res.body.already_existed).toBe(false)
      expect(res.body.cycle.id).toBe("cycle_1")
      expect(res.body.draft_order.id).toBe("order_draft_1")
    })

    it("DELETE /store/customers/me/subscriptions/:id cancels with cancel_at_period_end", async () => {
      const plan = makePlan()
      const subscription = {
        id: "sub_1",
        plan_id: plan.id,
        status: SubscriptionStatus.ACTIVE,
        customer_id: "cus_1",
        next_billing_at: new Date("2028-01-01T00:00:00.000Z"),
        end_at: null,
        suspension_count: 0,
        skipped_cycles_count: 0,
        plan,
        items: [],
      }

      const subscriptionModuleService = {
        retrieveSubscription: jest.fn(async () => ({ ...subscription })),
        retrieveSubscriptionPlan: jest.fn(async () => ({ ...plan })),
        updateSubscriptions: jest.fn(async (patch: any) => ({
          ...subscription,
          ...patch,
        })),
        listSubscriptionPaymentRetries: jest.fn(async () => []),
      }

      const container = createMedusaContainer()
      container.register({
        configModule: asValue({ projectConfig: {}, plugins: [] }),
        [Modules.EVENT_BUS]: asValue({
          emit: jest.fn(async () => void 0),
          clearGroupedEvents: jest.fn(async () => void 0),
          releaseGroupedEvents: jest.fn(async () => void 0),
        }),
        [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
      })

      const res = createMockRes()
      await storeDeleteSubscription(
        {
          params: { id: "sub_1" },
          auth_context: { actor_id: "cus_1" },
          validatedBody: { cancel_at_period_end: true, reason: "no longer needed" },
          validatedQuery: {},
          scope: container,
        } as any,
        res
      )

      expect(res.statusCode).toBe(200)
      expect(res.body.subscription.status).toBe(SubscriptionStatus.PENDING_CANCEL)
    })
  })

  describe("Admin route handlers", () => {
    it("GET /admin/products/:id/subscription-config returns null when unconfigured", async () => {
      const query = { graph: jest.fn(async () => ({ data: [] })) }
      const container = createMedusaContainer()
      container.register(ContainerRegistrationKeys.QUERY, asValue(query))

      const res = createMockRes()
      await adminGetProductConfig(
        {
          params: { id: "prod_1" },
          queryConfig: { fields: ["id", "plans.*"], pagination: {} },
          scope: container,
        } as any,
        res
      )

      expect(res.statusCode).toBe(200)
      expect(res.body).toEqual({ product_subscription_config: null })
    })

    it("GET /admin/subscription-plans translates q filter and forwards queryConfig", async () => {
      const query = {
        graph: jest.fn(async () => ({
          data: [makePlan()],
          metadata: { count: 1 },
        })),
      }
      const container = createMedusaContainer()
      container.register(ContainerRegistrationKeys.QUERY, asValue(query))

      const res = createMockRes()
      await adminListPlans(
        {
          filterableFields: { q: "month", active: true },
          queryConfig: {
            fields: ["id", "name"],
            pagination: { skip: 0, take: 20 },
          },
          scope: container,
        } as any,
        res
      )

      expect(query.graph).toHaveBeenCalledWith({
        entity: "subscription_plan",
        filters: {
          active: true,
          $or: [
            { name: { $ilike: "%month%" } },
            { code: { $ilike: "%month%" } },
          ],
        },
        fields: ["id", "name"],
        pagination: { skip: 0, take: 20 },
      })
      expect(res.body).toMatchObject({
        count: 1,
        offset: 0,
        limit: 20,
      })
      expect(res.body.subscription_plans).toHaveLength(1)
    })

    it("POST /admin/subscriptions/process-due and migrate-legacy run cleanly", async () => {
      const subscriptionModuleService = {
        listSubscriptions: jest.fn(async () => []),
      }
      const query = {
        graph: jest.fn(async () => ({ data: [] })),
      }
      const container = createMedusaContainer()
      container.register(ContainerRegistrationKeys.QUERY, asValue(query))
      container.register(
        ContainerRegistrationKeys.LOGGER,
        asValue({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })
      )
      container.register(
        ContainerRegistrationKeys.CONFIG_MODULE,
        asValue({ projectConfig: {}, plugins: [] })
      )
      container.register(
        ContainerRegistrationKeys.LINK,
        asValue({ list: jest.fn(async () => []), create: jest.fn(async () => []) })
      )
      container.register(SUBSCRIPTION_MODULE, asValue(subscriptionModuleService))

      const dueRes = createMockRes()
      await adminProcessDue(
        { validatedBody: { page_size: 10 }, scope: container } as any,
        dueRes
      )
      expect(dueRes.statusCode).toBe(200)
      expect(dueRes.body).toEqual({
        processed: 0,
        succeeded: 0,
        skipped_staging_lock: 0,
        failed_count: 0,
        failed: [],
      })

      const migrateRes = createMockRes()
      await adminMigrateLegacy(
        { validatedBody: { dry_run: true }, scope: container } as any,
        migrateRes
      )
      expect(migrateRes.statusCode).toBe(200)
      expect(migrateRes.body).toMatchObject({
        legacy_table_found: false,
        migrated_ready: 0,
        migrated_on_hold: 0,
      })
    })
  })
})
