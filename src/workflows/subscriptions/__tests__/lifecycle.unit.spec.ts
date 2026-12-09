import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderStatus,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import {
  ActorType,
  BillingAnchorMode,
  BillingMode,
  CycleStatus,
  IntervalUnit,
  PLUGIN_NAME,
  PlanScope,
  PricingMode,
  RetryStatus,
  StartMode,
  SubscriptionStatus,
  SubscriptionWorkflowEvents,
} from "../../../modules/subscription/types"

type MockOrder = {
  id: string
  status: string
  is_draft_order: boolean
  region_id: string
  customer_id: string
  sales_channel_id: string | null
  currency_code: string
  email?: string | null
  total: number
  subtotal: number
  tax_total: number
  discount_total: number
  shipping_total: number
  items: any[]
  shipping_methods: any[]
  shipping_address?: Record<string, any> | null
  billing_address?: Record<string, any> | null
  metadata: Record<string, unknown> | null
  payment_collections?: any[]
}

const mockOrderStore: {
  orders: MockOrder[]
  failCreateOrderOnCall: number | null
  createOrderCalls: any[]
  deleteDraftOrderCalls: string[][]
} = {
  orders: [],
  failCreateOrderOnCall: null,
  createOrderCalls: [],
  deleteDraftOrderCalls: [],
}

let mockOrderSeq = 1

jest.mock("@medusajs/medusa/core-flows", () => {
  const actual = jest.requireActual("@medusajs/medusa/core-flows")

  const createOrderWorkflowMock = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: any }) => {
      mockOrderStore.createOrderCalls.push(input)
      if (
        mockOrderStore.failCreateOrderOnCall !== null &&
        mockOrderStore.createOrderCalls.length ===
          mockOrderStore.failCreateOrderOnCall
      ) {
        throw new Error("Simulated createOrderWorkflow failure")
      }
      const itemsSubtotal = (input.items ?? []).reduce(
        (sum: number, item: any) =>
          sum + Number(item.unit_price ?? 50) * Number(item.quantity ?? 1),
        0
      )
      const shippingTotal = (input.shipping_methods ?? []).reduce(
        (sum: number, sm: any) => sum + Number(sm.amount ?? 0),
        0
      )
      const order: MockOrder = {
        id: `order_draft_${mockOrderSeq++}`,
        status: input.status ?? OrderStatus.DRAFT,
        is_draft_order: input.is_draft_order ?? true,
        region_id: input.region_id,
        customer_id: input.customer_id,
        sales_channel_id: input.sales_channel_id ?? null,
        currency_code: input.currency_code ?? "usd",
        email: input.email ?? null,
        total: itemsSubtotal + shippingTotal,
        subtotal: itemsSubtotal,
        tax_total: 0,
        discount_total: 0,
        shipping_total: shippingTotal,
        items: (input.items ?? []).map((item: any, idx: number) => ({
          id: `oli_${idx + 1}`,
          ...item,
        })),
        shipping_methods: (input.shipping_methods ?? []).map(
          (sm: any, idx: number) => ({
            id: `osm_${idx + 1}`,
            ...sm,
          })
        ),
        shipping_address: input.shipping_address ?? null,
        billing_address: input.billing_address ?? null,
        metadata: input.metadata ?? null,
        payment_collections: [],
      }
      mockOrderStore.orders.push(order)
      return {
        result: order,
        transaction: { transactionId: `tx_create_${order.id}` },
      }
    }),
    cancel: jest.fn(async () => void 0),
  })

  const deleteDraftOrdersWorkflowMock = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: { order_ids: string[] } }) => {
      mockOrderStore.deleteDraftOrderCalls.push(input.order_ids)
      mockOrderStore.orders = mockOrderStore.orders.filter(
        (o) => !input.order_ids.includes(o.id)
      )
      return { result: undefined }
    }),
  })

  const convertDraftOrderWorkflowMock: any = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: { id: string } }) => {
      const order = mockOrderStore.orders.find((o) => o.id === input.id)
      if (!order) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Order ${input.id} not found`
        )
      }
      order.status = OrderStatus.PENDING
      order.is_draft_order = false
      return {
        result: { ...order },
        transaction: { transactionId: `tx_convert_${order.id}`, orderId: order.id },
      }
    }),
    cancel: jest.fn(async ({ transaction }: { transaction?: any }) => {
      if (transaction?.orderId) {
        const order = mockOrderStore.orders.find(
          (o) => o.id === transaction.orderId
        )
        if (order) {
          order.status = OrderStatus.DRAFT
          order.is_draft_order = true
        }
      }
      return void 0
    }),
  })
  convertDraftOrderWorkflowMock.runAsStep = ({ input }: { input: any }) => {
    const {
      createStep: realCreateStep,
      StepResponse: RealStepResponse,
    } = jest.requireActual("@medusajs/framework/workflows-sdk")
    const step = realCreateStep(
      "convert-draft-order-as-step",
      async (stepInput: { id: string }) => {
        const res = await convertDraftOrderWorkflowMock().run({
          input: stepInput,
        })
        return new RealStepResponse(res.result, res.transaction)
      },
      async (transaction: any) => {
        await convertDraftOrderWorkflowMock().cancel({ transaction })
      }
    )
    return step(input)
  }

  return {
    ...actual,
    createOrderWorkflow: createOrderWorkflowMock,
    deleteDraftOrdersWorkflow: deleteDraftOrdersWorkflowMock,
    convertDraftOrderWorkflow: convertDraftOrderWorkflowMock,
  }
})

import * as workflowsBarrel from "../../index"
import {
  createSubscriptionsWorkflow,
  transitionSubscriptionStatusWorkflow,
  updateSubscriptionWorkflow,
} from "../../index"

let createValidateHookImpl: ((payload: any) => Promise<any>) | null = null
let updateValidateHookImpl: ((payload: any) => Promise<any>) | null = null

createSubscriptionsWorkflow.hooks.validateSubscriptionItems(
  async (payload) => {
    if (createValidateHookImpl) {
      return await createValidateHookImpl(payload)
    }
    return new StepResponse(undefined)
  }
)

updateSubscriptionWorkflow.hooks.validateSubscriptionItems(
  async (payload) => {
    if (updateValidateHookImpl) {
      return await updateValidateHookImpl(payload)
    }
    return new StepResponse(undefined)
  }
)

type HarnessOptions = {
  pluginOptions?: Record<string, unknown>
  plans?: any[]
  productConfigs?: any[]
  subscriptions?: any[]
  items?: any[]
  cycles?: any[]
  retries?: any[]
  regions?: any[]
  customers?: any[]
  products?: any[]
  variants?: any[]
  shippingOptions?: any[]
  subscriptionCustomerLinks?: Array<{
    subscription_id: string
    customer_id: string
  }>
}

function makePlan(overrides: Record<string, any> = {}) {
  return {
    id: "plan_monthly",
    name: "Monthly Plan",
    code: "monthly_1",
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

function makeProductConfig(overrides: Record<string, any> = {}) {
  return {
    id: "psc_1",
    product_id: "prod_1",
    is_subscribable: true,
    subscription_only: false,
    default_plan_id: "plan_monthly",
    variant_plans: null,
    metadata: null,
    plans: ["plan_monthly"],
    ...overrides,
  }
}

function makeSubscription(overrides: Record<string, any> = {}) {
  return {
    id: "sub_1",
    plan_id: "plan_monthly",
    grouping_key: "plan_monthly|month|1|inf|relative|none|none|0|UTC|scheduled|auto",
    status: SubscriptionStatus.ACTIVE,
    customer_id: "cust_1",
    created_by_actor_type: ActorType.CUSTOMER,
    created_by_actor_id: "cust_1",
    region_id: "reg_1",
    sales_channel_id: "sc_1",
    stock_location_id: null,
    currency_code: "usd",
    shipping_option_id: "so_std",
    shipping_address_id: "caddr_ship_1",
    shipping_address_snapshot: null,
    billing_address_id: "caddr_bill_1",
    billing_mode: BillingMode.DRAFT_MANUAL,
    payment_provider_id: null,
    payment_method_id: null,
    start_mode: StartMode.SCHEDULED,
    start_at: new Date("2026-01-01T10:00:00.000Z"),
    trial_end_at: null,
    last_cycle_at: null,
    next_billing_at: new Date(Date.now() + 15 * 86_400_000),
    payment_retry_at: null,
    end_at: null,
    canceled_at: null,
    completed_cycles: 0,
    suspension_count: 0,
    skipped_cycles_count: 0,
    metadata: null,
    ...overrides,
  }
}

function makeSubItem(overrides: Record<string, any> = {}) {
  return {
    id: "subitem_1",
    subscription_id: "sub_1",
    product_id: "prod_1",
    variant_id: "var_1",
    quantity: 1,
    item_type: "standard",
    item_config: null,
    override_unit_price: null,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

function createLifecycleHarness(opts: HarnessOptions = {}) {
  mockOrderStore.orders = []
  mockOrderStore.failCreateOrderOnCall = null
  mockOrderStore.createOrderCalls = []
  mockOrderStore.deleteDraftOrderCalls = []
  mockOrderSeq = 1

  const defaultPlans = opts.plans ?? [
    makePlan({ id: "plan_monthly", code: "monthly_1" }),
    makePlan({
      id: "plan_annual",
      name: "Annual Plan",
      code: "annual_1",
      interval_unit: IntervalUnit.YEAR,
      interval_count: 1,
    }),
  ]

  const state = {
    plans: defaultPlans.map((p) => ({ ...p })),
    productConfigs: (
      opts.productConfigs ?? [
        makeProductConfig({
          id: "psc_1",
          product_id: "prod_1",
          plans: ["plan_monthly", "plan_annual"],
        }),
        makeProductConfig({
          id: "psc_2",
          product_id: "prod_2",
          plans: ["plan_monthly", "plan_annual"],
        }),
      ]
    ).map((c) => ({ ...c, plans: [...(c.plans ?? [])] })),
    subscriptions: (opts.subscriptions ?? []).map((s) => ({ ...s })),
    items: (opts.items ?? []).map((i) => ({ ...i })),
    cycles: (opts.cycles ?? []).map((c) => ({ ...c })),
    retries: (opts.retries ?? []).map((r) => ({ ...r })),
    regions: opts.regions ?? [{ id: "reg_1", currency_code: "usd" }],
    customers: opts.customers ?? [
      {
        id: "cust_1",
        email: "alice@example.com",
        first_name: "Alice",
        last_name: "Smith",
        groups: [{ id: "cg_1" }],
        addresses: [
          {
            id: "caddr_ship_1",
            address_1: "123 Main St",
            city: "Austin",
            country_code: "us",
            postal_code: "78701",
          },
          {
            id: "caddr_bill_1",
            address_1: "999 Billing Ave",
            city: "Austin",
            country_code: "us",
            postal_code: "78702",
          },
        ],
        account_holders: [],
      },
      {
        id: "cust_other",
        email: "bob@example.com",
        first_name: "Bob",
        last_name: "Jones",
        groups: [],
        addresses: [],
        account_holders: [],
      },
    ],
    products: opts.products ?? [
      {
        id: "prod_1",
        title: "Protein Shake",
        variants: [
          {
            id: "var_1",
            product_id: "prod_1",
            title: "Vanilla",
            sku: "PROT-VAN",
            calculated_price: {
              calculated_amount: 50,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
          {
            id: "var_2",
            product_id: "prod_1",
            title: "Chocolate",
            sku: "PROT-CHOC",
            calculated_price: {
              calculated_amount: 55,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
        ],
      },
      {
        id: "prod_2",
        title: "Omega 3",
        variants: [
          {
            id: "var_3",
            product_id: "prod_2",
            title: "60 Softgels",
            sku: "OMG-60",
            calculated_price: {
              calculated_amount: 120,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
        ],
      },
    ],
    variants: opts.variants ?? [
      { id: "var_1", product_id: "prod_1", title: "Vanilla" },
      { id: "var_2", product_id: "prod_1", title: "Chocolate" },
      { id: "var_3", product_id: "prod_2", title: "60 Softgels" },
    ],
    shippingOptions: opts.shippingOptions ?? [
      {
        id: "so_std",
        name: "Standard Ground",
        price_type: "flat",
        data: {},
        calculated_price: {
          calculated_amount: 10,
          is_calculated_price_tax_inclusive: false,
        },
      },
    ],
    subscriptionCustomerLinks: [...(opts.subscriptionCustomerLinks ?? [])],
    paymentCollections: [] as any[],
    links: [] as any[],
    emittedEvents: [] as Array<{ name: string; data: any }>,
  }

  let subSeq = state.subscriptions.length + 1
  let itemSeq = state.items.length + 1
  let cycleSeq = state.cycles.length + 1
  let payColSeq = 1

  const hydrateConfig = (config: any) => ({
    ...config,
    plans: (config.plans ?? [])
      .map((entry: any) => {
        const id = typeof entry === "string" ? entry : entry?.id
        return state.plans.find((p) => p.id === id && !p.deleted_at)
      })
      .filter(Boolean)
      .map((p: any) => ({ ...p })),
  })

  const hydrateSubscription = (sub: any, config: any = {}) => {
    const out: any = { ...sub }
    if (config.relations?.includes("plan")) {
      out.plan = state.plans.find((p) => p.id === sub.plan_id) ?? null
    }
    if (config.relations?.includes("items")) {
      out.items = state.items
        .filter((i) => i.subscription_id === sub.id && !i.deleted_at)
        .map((i) => ({ ...i }))
    }
    return out
  }

  const subscriptionModuleService = {
    listProductSubscriptionConfigs: jest.fn(
      async (filters: Record<string, any> = {}) => {
        return state.productConfigs
          .filter((c) => {
            if (filters.product_id !== undefined) {
              const ids = Array.isArray(filters.product_id)
                ? filters.product_id
                : [filters.product_id]
              if (!ids.includes(c.product_id)) return false
            }
            return true
          })
          .map(hydrateConfig)
      }
    ),
    listSubscriptionPlans: jest.fn(
      async (filters: Record<string, any> = {}) => {
        return state.plans
          .filter((p) => {
            if (p.deleted_at) return false
            if (filters.id !== undefined) {
              const ids = Array.isArray(filters.id) ? filters.id : [filters.id]
              if (!ids.includes(p.id)) return false
            }
            return true
          })
          .map((p) => ({ ...p }))
      }
    ),
    retrieveSubscriptionPlan: jest.fn(async (id: string) => {
      const plan = state.plans.find((p) => p.id === id && !p.deleted_at)
      if (!plan) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `SubscriptionPlan "${id}" not found`
        )
      }
      return { ...plan }
    }),
    retrieveSubscription: jest.fn(async (id: string, config: any = {}) => {
      const sub = state.subscriptions.find((s) => s.id === id)
      if (!sub) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Subscription "${id}" not found`
        )
      }
      return hydrateSubscription(sub, config)
    }),
    createSubscriptions: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        const sub = {
          id: input.id ?? `sub_${subSeq++}`,
          status: SubscriptionStatus.ACTIVE,
          completed_cycles: 0,
          suspension_count: 0,
          skipped_cycles_count: 0,
          metadata: null,
          ...input,
        }
        state.subscriptions.push(sub)
        return { ...sub }
      })
      return Array.isArray(data) ? created : created[0]
    }),
    updateSubscriptions: jest.fn(async (data: any) => {
      const patches = Array.isArray(data) ? data : [data]
      const updated = patches.map((patch) => {
        const target = state.subscriptions.find((s) => s.id === patch.id)
        if (!target) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `Subscription "${patch.id}" not found`
          )
        }
        Object.assign(target, patch)
        return { ...target }
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
    deleteSubscriptions: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.subscriptions = state.subscriptions.filter(
        (s) => !idList.includes(s.id)
      )
      state.items = state.items.filter(
        (i) => !idList.includes(i.subscription_id)
      )
    }),
    listSubscriptionItems: jest.fn(
      async (filters: Record<string, any> = {}) => {
        return state.items
          .filter((i) => {
            if (i.deleted_at) return false
            if (
              filters.subscription_id !== undefined &&
              i.subscription_id !== filters.subscription_id
            ) {
              return false
            }
            return true
          })
          .map((i) => ({ ...i }))
      }
    ),
    createSubscriptionItems: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        const item = {
          id: input.id ?? `subitem_${itemSeq++}`,
          item_type: "standard",
          item_config: null,
          override_unit_price: null,
          metadata: null,
          deleted_at: null,
          ...input,
        }
        state.items.push(item)
        return { ...item }
      })
      return Array.isArray(data) ? created : created[0]
    }),
    softDeleteSubscriptionItems: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      const now = new Date()
      for (const item of state.items) {
        if (idList.includes(item.id)) {
          item.deleted_at = now
        }
      }
    }),
    restoreSubscriptionItems: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      for (const item of state.items) {
        if (idList.includes(item.id)) {
          item.deleted_at = null
        }
      }
    }),
    deleteSubscriptionItems: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.items = state.items.filter((i) => !idList.includes(i.id))
    }),
    listSubscriptionCycles: jest.fn(
      async (filters: Record<string, any> = {}) => {
        return state.cycles
          .filter((c) => {
            if (c.deleted_at) return false
            if (
              filters.subscription_id !== undefined &&
              c.subscription_id !== filters.subscription_id
            ) {
              return false
            }
            if (
              filters.cycle_key !== undefined &&
              c.cycle_key !== filters.cycle_key
            ) {
              return false
            }
            return true
          })
          .map((c) => ({ ...c }))
      }
    ),
    createSubscriptionCycles: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        const cycle = {
          id: `cycle_${cycleSeq++}`,
          status: CycleStatus.CREATING,
          draft_order_id: null,
          grace_expires_at: null,
          converted_at: null,
          paid_at: null,
          metadata: null,
          deleted_at: null,
          ...input,
        }
        state.cycles.push(cycle)
        return { ...cycle }
      })
      return Array.isArray(data) ? created : created[0]
    }),
    updateSubscriptionCycles: jest.fn(async (data: any) => {
      const patches = Array.isArray(data) ? data : [data]
      const updated = patches.map((patch) => {
        const target = state.cycles.find((c) => c.id === patch.id)
        if (!target) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `SubscriptionCycle "${patch.id}" not found`
          )
        }
        Object.assign(target, patch)
        return { ...target }
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
    deleteSubscriptionCycles: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.cycles = state.cycles.filter((c) => !idList.includes(c.id))
    }),
    listSubscriptionPaymentRetries: jest.fn(
      async (filters: Record<string, any> = {}) => {
        return state.retries
          .filter((r) => {
            if (
              filters.subscription_id !== undefined &&
              r.subscription_id !== filters.subscription_id
            ) {
              return false
            }
            if (filters.status !== undefined) {
              const statuses = Array.isArray(filters.status)
                ? filters.status
                : [filters.status]
              if (!statuses.includes(r.status)) return false
            }
            return true
          })
          .map((r) => ({ ...r }))
      }
    ),
    updateSubscriptionPaymentRetries: jest.fn(async (data: any) => {
      const patches = Array.isArray(data) ? data : [data]
      const updated = patches.map((patch) => {
        const target = state.retries.find((r) => r.id === patch.id)
        if (!target) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `SubscriptionPaymentRetry "${patch.id}" not found`
          )
        }
        Object.assign(target, patch)
        return { ...target }
      })
      return Array.isArray(data) ? updated : updated[0]
    }),
  }

  const query = {
    graph: jest.fn(async (args: any) => {
      if (args.entity === "customer") {
        const id = args.filters?.id
        return {
          data: state.customers.filter((c) => !id || c.id === id),
        }
      }
      if (args.entity === "region") {
        const id = args.filters?.id
        return {
          data: state.regions.filter((r) => !id || r.id === id),
        }
      }
      if (args.entity === "product_variant") {
        const idFilter = args.filters?.id
        const ids = Array.isArray(idFilter)
          ? idFilter
          : idFilter
            ? [idFilter]
            : null
        return {
          data: ids
            ? state.variants.filter((v) => ids.includes(v.id))
            : state.variants,
        }
      }
      if (args.entity === "product") {
        const variantFilter = args.filters?.variants?.id
        const wantedIds = Array.isArray(variantFilter)
          ? variantFilter
          : variantFilter
            ? [variantFilter]
            : null
        const data = state.products.map((p) => ({
          ...p,
          variants: wantedIds
            ? (p.variants ?? []).filter((v: any) => wantedIds.includes(v.id))
            : p.variants,
        }))
        return { data }
      }
      if (args.entity === "shipping_option") {
        const id = args.filters?.id
        return {
          data: state.shippingOptions.filter((so) => !id || so.id === id),
        }
      }
      if (args.entity === "order" || args.entity === "orders") {
        const id = args.filters?.id
        return {
          data: mockOrderStore.orders
            .filter((o) => !id || o.id === id)
            .map((o) => ({ ...o })),
        }
      }
      if (args.entity === "subscription") {
        if (
          Array.isArray(args.fields) &&
          args.fields.some((f: string) => f.startsWith("customers"))
        ) {
          throw new Error('Invalid relation "customers" on entity "subscription"')
        }
        const id = args.filters?.id
        return {
          data: state.subscriptions
            .filter((s) => !id || s.id === id)
            .map((s) => {
              const link = state.subscriptionCustomerLinks.find(
                (l) => l.subscription_id === s.id
              )
              return {
                ...s,
                customer: link ? { id: link.customer_id } : null,
              }
            }),
        }
      }
      throw new Error(`Unexpected query.graph entity: ${args.entity}`)
    }),
  }

  const paymentModuleService = {
    createPaymentCollections: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((item) => {
        const pc = {
          id: `paycol_${payColSeq++}`,
          status: "not_paid",
          ...item,
        }
        state.paymentCollections.push(pc)
        return { ...pc }
      })
      return Array.isArray(data) ? created : created[0]
    }),
    deletePaymentCollections: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.paymentCollections = state.paymentCollections.filter(
        (pc) => !idList.includes(pc.id)
      )
    }),
  }

  const orderModuleService = {
    deleteOrders: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      mockOrderStore.orders = mockOrderStore.orders.filter(
        (o) => !idList.includes(o.id)
      )
    }),
  }

  const link = {
    create: jest.fn(async (defs: any) => {
      const list = Array.isArray(defs) ? defs : [defs]
      for (const def of list) {
        if (def[SUBSCRIPTION_MODULE]?.subscription_id && def[Modules.CUSTOMER]?.customer_id) {
          const keys = Object.keys(def)
          if (keys[0] !== SUBSCRIPTION_MODULE || keys[1] !== Modules.CUSTOMER) {
            throw new Error(
              `Link direction mismatch: expected [${SUBSCRIPTION_MODULE}, ${Modules.CUSTOMER}], got [${keys.join(", ")}]`
            )
          }
          state.subscriptionCustomerLinks.push({
            subscription_id: def[SUBSCRIPTION_MODULE].subscription_id,
            customer_id: def[Modules.CUSTOMER].customer_id,
          })
        }
        state.links.push(def)
      }
      return list
    }),
    dismiss: jest.fn(async (defs: any) => {
      const list = Array.isArray(defs) ? defs : [defs]
      for (const def of list) {
        if (def[SUBSCRIPTION_MODULE]?.subscription_id && def[Modules.CUSTOMER]?.customer_id) {
          state.subscriptionCustomerLinks =
            state.subscriptionCustomerLinks.filter(
              (l) =>
                !(
                  l.subscription_id ===
                    def[SUBSCRIPTION_MODULE].subscription_id &&
                  l.customer_id === def[Modules.CUSTOMER].customer_id
                )
            )
        }
        const keyStr = JSON.stringify(def)
        state.links = state.links.filter((l) => JSON.stringify(l) !== keyStr)
      }
    }),
  }

  const eventBus = {
    emit: jest.fn(async (messages: any) => {
      const list = Array.isArray(messages) ? messages : [messages]
      for (const msg of list) {
        state.emittedEvents.push({ name: msg.name, data: msg.data })
      }
    }),
    clearGroupedEvents: jest.fn(async () => void 0),
    releaseGroupedEvents: jest.fn(async () => void 0),
  }

  const configModule = {
    plugins: [
      {
        resolve: PLUGIN_NAME,
        options: {
          auto_billing_enabled: false,
          default_grace_days: 7,
          max_customer_suspensions: 3,
          ...(opts.pluginOptions ?? {}),
        },
      },
    ],
  }

  const container = createMedusaContainer()
  container.register({
    [SUBSCRIPTION_MODULE]: asValue(subscriptionModuleService),
    [ContainerRegistrationKeys.QUERY]: asValue(query),
    [ContainerRegistrationKeys.LINK]: asValue(link),
    [Modules.PAYMENT]: asValue(paymentModuleService),
    [Modules.ORDER]: asValue(orderModuleService),
    [Modules.EVENT_BUS]: asValue(eventBus),
    configModule: asValue(configModule),
  })

  return {
    state,
    container,
    subscriptionModuleService,
    query,
    link,
    eventBus,
    orderModuleService,
    paymentModuleService,
  }
}

describe("Task 6: Grouped Subscription Creation & Lifecycle State Machine Workflows", () => {
  describe("createSubscriptionsWorkflow — validation & Review Focus #3", () => {
    it("rejects a product with is_subscribable: false (MedusaError.Types.INVALID_DATA)", async () => {
      const { container, state } = createLifecycleHarness({
        productConfigs: [
          makeProductConfig({
            id: "psc_disabled",
            product_id: "prod_1",
            is_subscribable: false,
            plans: ["plan_monthly"],
          }),
        ],
      })

      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_monthly",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      expect(state.subscriptions).toHaveLength(0)
      expect(state.items).toHaveLength(0)
    })

    it("rejects a product without a ProductSubscriptionConfig (MedusaError.Types.INVALID_DATA)", async () => {
      const { container } = createLifecycleHarness({
        productConfigs: [],
      })

      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_monthly",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })
    })

    it("rejects a plan not assigned to the product (MedusaError.Types.INVALID_DATA)", async () => {
      const { container } = createLifecycleHarness({
        productConfigs: [
          makeProductConfig({
            id: "psc_1",
            product_id: "prod_1",
            is_subscribable: true,
            plans: ["plan_monthly"],
          }),
        ],
      })

      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_annual",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })
    })

    it("enforces per-variant variant_plans restrictions while inheriting all product plans for unmapped variants", async () => {
      const { container, state } = createLifecycleHarness({
        variants: [
          { id: "var_monthly", product_id: "prod_1", title: "Mensualidad" },
          { id: "var_annual", product_id: "prod_1", title: "Anualidad" },
          { id: "var_onetime", product_id: "prod_1", title: "Pago Único" },
          { id: "var_unmapped", product_id: "prod_1", title: "Flexible" },
        ],
        productConfigs: [
          makeProductConfig({
            id: "psc_hcw",
            product_id: "prod_1",
            is_subscribable: true,
            plans: ["plan_monthly", "plan_annual"],
            variant_plans: {
              var_monthly: ["plan_monthly"],
              var_annual: ["plan_annual"],
              var_onetime: [],
            },
          }),
        ],
      })

      // Disallowed pairing: Monthly variant with Annual plan -> INVALID_DATA
      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_monthly",
                quantity: 1,
                plan_id: "plan_annual",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("not allowed"),
      })

      // Empty array [] variant -> explicitly not eligible for subscriptions
      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_onetime",
                quantity: 1,
                plan_id: "plan_monthly",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("not eligible"),
      })

      expect(state.subscriptions).toHaveLength(0)

      // Allowed restricted pairings + unmapped variant inheriting product plans succeed
      const { result } = await createSubscriptionsWorkflow(container).run({
        input: {
          customer_id: "cust_1",
          created_by_actor_type: ActorType.CUSTOMER,
          created_by_actor_id: "cust_1",
          region_id: "reg_1",
          sales_channel_id: "sc_1",
          start_mode: StartMode.SCHEDULED,
          items: [
            { variant_id: "var_monthly", quantity: 1, plan_id: "plan_monthly" },
            { variant_id: "var_annual", quantity: 1, plan_id: "plan_annual" },
            { variant_id: "var_unmapped", quantity: 1, plan_id: "plan_annual" },
          ],
        },
      })

      expect(result.subscriptions).toHaveLength(2)
      expect(state.items).toHaveLength(3)
    })

    it("rejects an inactive plan (active: false) and mismatched item.product_id", async () => {
      const { container } = createLifecycleHarness({
        plans: [
          makePlan({ id: "plan_monthly", active: false }),
        ],
      })

      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_monthly",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      const { container: c2 } = createLifecycleHarness()
      await expect(
        createSubscriptionsWorkflow(c2).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                product_id: "prod_2",
                variant_id: "var_1", // belongs to prod_1
                quantity: 1,
                plan_id: "plan_monthly",
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })
    })

    it("invokes validateSubscriptionItems hook with resolved product_id and aborts creation if hook throws", async () => {
      const hookSpy = jest.fn()

      createValidateHookImpl = async (payload) => {
        hookSpy(payload)
        if (payload.items.some((i) => i.item_type === "bundle")) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Invalid bundle selection"
          )
        }
        return new StepResponse(undefined)
      }

      try {
        const { container, state } = createLifecycleHarness()

        await expect(
          createSubscriptionsWorkflow(container).run({
            input: {
              customer_id: "cust_1",
              created_by_actor_type: ActorType.AGENT,
              created_by_actor_id: "agent_1",
              region_id: "reg_1",
              sales_channel_id: "sc_1",
              start_mode: StartMode.SCHEDULED,
              items: [
                {
                  variant_id: "var_1",
                  quantity: 1,
                  plan_id: "plan_monthly",
                  item_type: "bundle",
                  item_config: { bundle_children: [] },
                },
              ],
              metadata: { source: "pos" },
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
          message: expect.stringContaining("Invalid bundle selection"),
        })

        expect(hookSpy).toHaveBeenCalledTimes(1)
        expect(hookSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            customer_id: "cust_1",
            region_id: "reg_1",
            metadata: { source: "pos" },
            items: [
              expect.objectContaining({
                product_id: "prod_1",
                variant_id: "var_1",
                plan_id: "plan_monthly",
                item_type: "bundle",
              }),
            ],
          })
        )
        expect(state.subscriptions).toHaveLength(0)
        expect(state.items).toHaveLength(0)
      } finally {
        createValidateHookImpl = null
      }
    })
  })

  describe("createSubscriptionsWorkflow — grouping by cycle & start modes", () => {
    it("groups 2 monthly items + 1 annual item into 2 distinct subscriptions (grouping_key split) with scheduled start_mode", async () => {
      const { container, state } = createLifecycleHarness()
      const scheduledStart = new Date(Date.now() + 10 * 86_400_000)

      const { result } = await createSubscriptionsWorkflow(container).run({
        input: {
          customer_id: "cust_1",
          created_by_actor_type: ActorType.CUSTOMER,
          created_by_actor_id: "cust_1",
          region_id: "reg_1",
          sales_channel_id: "sc_1",
          shipping_option_id: "so_std",
          shipping_address_id: "caddr_ship_1",
          billing_address_id: "caddr_bill_1",
          start_mode: StartMode.SCHEDULED,
          start_at: scheduledStart,
          items: [
            {
              variant_id: "var_1",
              quantity: 2,
              plan_id: "plan_monthly",
            },
            {
              variant_id: "var_2",
              quantity: 1,
              plan_id: "plan_monthly",
            },
            {
              variant_id: "var_3",
              quantity: 1,
              plan_id: "plan_annual",
            },
          ],
        },
      })

      expect(result.subscriptions).toHaveLength(2)
      expect(result.draft_orders).toEqual([])
      expect(state.subscriptions).toHaveLength(2)
      expect(state.items).toHaveLength(3)
      expect(state.cycles).toHaveLength(0)
      expect(mockOrderStore.orders).toHaveLength(0)

      const monthlySub = result.subscriptions.find(
        (s: any) => s.plan_id === "plan_monthly"
      )!
      const annualSub = result.subscriptions.find(
        (s: any) => s.plan_id === "plan_annual"
      )!
      expect(monthlySub).toBeDefined()
      expect(annualSub).toBeDefined()
      expect(monthlySub.grouping_key).not.toBe(annualSub.grouping_key)
      expect(monthlySub.status).toBe(SubscriptionStatus.ACTIVE)
      expect(annualSub.status).toBe(SubscriptionStatus.ACTIVE)
      expect(
        new Date(monthlySub.next_billing_at!).toISOString()
      ).toBe(scheduledStart.toISOString())
      expect(
        new Date(annualSub.next_billing_at!).toISOString()
      ).toBe(scheduledStart.toISOString())

      const monthlyItems = state.items.filter(
        (i) => i.subscription_id === monthlySub.id
      )
      const annualItems = state.items.filter(
        (i) => i.subscription_id === annualSub.id
      )
      expect(monthlyItems).toHaveLength(2)
      expect(annualItems).toHaveLength(1)
      expect(monthlyItems.every((i) => i.product_id === "prod_1")).toBe(true)
      expect(annualItems[0].product_id).toBe("prod_2")

      // Subscription <-> Customer links created with exact link direction
      expect(state.subscriptionCustomerLinks).toEqual(
        expect.arrayContaining([
          { subscription_id: monthlySub.id, customer_id: "cust_1" },
          { subscription_id: annualSub.id, customer_id: "cust_1" },
        ])
      )

      // subscription.created emitted for both subscriptions
      const createdEvents = state.emittedEvents.filter(
        (e) => e.name === SubscriptionWorkflowEvents.CREATED
      )
      expect(createdEvents).toHaveLength(2)
    })

    it("creates subscriptions and immediately triggers cycle 1 clean draft orders when start_mode === 'immediate'", async () => {
      const { container, state } = createLifecycleHarness()

      const { result } = await createSubscriptionsWorkflow(container).run({
        input: {
          customer_id: "cust_1",
          created_by_actor_type: ActorType.ADMIN,
          created_by_actor_id: "user_admin_1",
          region_id: "reg_1",
          sales_channel_id: "sc_1",
          shipping_option_id: "so_std",
          shipping_address_id: "caddr_ship_1",
          billing_address_id: "caddr_bill_1",
          billing_mode: BillingMode.DRAFT_MANUAL,
          start_mode: StartMode.IMMEDIATE,
          items: [
            { variant_id: "var_1", quantity: 1, plan_id: "plan_monthly" },
            { variant_id: "var_3", quantity: 2, plan_id: "plan_annual" },
          ],
        },
      })

      expect(result.subscriptions).toHaveLength(2)
      expect(result.draft_orders).toHaveLength(2)
      expect(state.cycles).toHaveLength(2)
      expect(mockOrderStore.orders).toHaveLength(2)

      for (const sub of result.subscriptions) {
        expect(sub.status).toBe(SubscriptionStatus.PENDING_PAYMENT)
        expect(sub.next_billing_at).not.toBeNull()
        const matchingDraft = result.draft_orders.find(
          (d: any) => d.metadata?.subscription_id === sub.id
        )
        expect(matchingDraft).toBeDefined()
        expect(matchingDraft!.is_draft_order).toBe(true)
        expect(matchingDraft!.status).toBe(OrderStatus.DRAFT)
      }
    })

    it("compensates earlier immediate drafts, cycles, subscriptions, items, and links if the 2nd subscription draft creation fails", async () => {
      const { container, state } = createLifecycleHarness()
      // Fail on the 2nd createOrderWorkflow call (i.e. 2nd grouped subscription's draft)
      mockOrderStore.failCreateOrderOnCall = 2

      let caught: any = null
      try {
        await createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            shipping_option_id: "so_std",
            start_mode: StartMode.IMMEDIATE,
            items: [
              { variant_id: "var_1", quantity: 1, plan_id: "plan_monthly" },
              { variant_id: "var_3", quantity: 1, plan_id: "plan_annual" },
            ],
          },
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeTruthy()
      expect(String(caught?.message ?? caught)).toContain(
        "Simulated createOrderWorkflow failure"
      )

      expect(mockOrderStore.orders).toHaveLength(0)
      expect(state.cycles).toHaveLength(0)
      expect(state.paymentCollections).toHaveLength(0)
      expect(state.subscriptions).toHaveLength(0)
      expect(state.items).toHaveLength(0)
      expect(state.subscriptionCustomerLinks).toHaveLength(0)
    })
  })

  describe("updateSubscriptionWorkflow", () => {
    it("rejects foreign customer_id with MedusaError.Types.NOT_ALLOWED (including link fallback when subscription.customer_id is null)", async () => {
      const { container } = createLifecycleHarness({
        subscriptions: [makeSubscription({ id: "sub_1", customer_id: "cust_1" })],
        items: [makeSubItem({ subscription_id: "sub_1" })],
      })

      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_1",
            customer_id: "cust_other",
            shipping_address_id: "caddr_ship_2",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Also verify fallback via subscription_customer link when subscription.customer_id is null
      const { container: cLink } = createLifecycleHarness({
        subscriptions: [makeSubscription({ id: "sub_link", customer_id: null })],
        items: [makeSubItem({ subscription_id: "sub_link" })],
        subscriptionCustomerLinks: [
          { subscription_id: "sub_link", customer_id: "cust_1" },
        ],
      })

      await expect(
        updateSubscriptionWorkflow(cLink).run({
          input: {
            id: "sub_link",
            customer_id: "cust_other",
            shipping_address_id: "caddr_ship_2",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })
    })

    it("updates items, validates via validateSubscriptionItems hook, recalculates schedule on plan change, and never mutates past orders", async () => {
      const updateHookSpy = jest.fn()
      updateValidateHookImpl = async (payload) => {
        updateHookSpy(payload)
        return new StepResponse(undefined)
      }

      try {
        const startAt = new Date("2026-06-01T10:00:00.000Z")
        const lastCycleAt = new Date("2026-06-01T10:00:00.000Z")
        const { container, state } = createLifecycleHarness({
          plans: [
            makePlan({
              id: "plan_monthly",
              interval_unit: IntervalUnit.MONTH,
              interval_count: 1,
            }),
            makePlan({
              id: "plan_annual",
              interval_unit: IntervalUnit.YEAR,
              interval_count: 1,
              duration_cycles: 2,
            }),
          ],
          subscriptions: [
            makeSubscription({
              id: "sub_1",
              plan_id: "plan_monthly",
              start_at: startAt,
              last_cycle_at: lastCycleAt,
              next_billing_at: new Date("2026-07-01T10:00:00.000Z"),
              end_at: null,
            }),
          ],
          items: [
            makeSubItem({
              id: "subitem_old",
              subscription_id: "sub_1",
              variant_id: "var_1",
              product_id: "prod_1",
              quantity: 1,
            }),
          ],
        })

        // Seed a past order that must remain completely untouched
        const pastOrderSnapshot: MockOrder = {
          id: "order_past_1",
          status: OrderStatus.COMPLETED,
          is_draft_order: false,
          region_id: "reg_1",
          customer_id: "cust_1",
          sales_channel_id: "sc_1",
          currency_code: "usd",
          total: 50,
          subtotal: 50,
          tax_total: 0,
          discount_total: 0,
          shipping_total: 0,
          items: [{ id: "oli_past", variant_id: "var_1", quantity: 1 }],
          shipping_methods: [],
          metadata: { subscription_id: "sub_1" },
        }
        mockOrderStore.orders.push({ ...pastOrderSnapshot })

        const { result } = await updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_1",
            customer_id: "cust_1",
            plan_id: "plan_annual",
            shipping_address_id: "caddr_ship_new",
            items: [
              {
                variant_id: "var_3",
                quantity: 2,
              },
            ],
          },
        })

        expect(updateHookSpy).toHaveBeenCalledTimes(1)
        expect(result.plan_id).toBe("plan_annual")
        expect(result.shipping_address_id).toBe("caddr_ship_new")
        // Schedule recalculated from lastCycleAt (2026-06-01 + 1 year = 2027-06-01)
        expect(new Date(result.next_billing_at!).toISOString()).toBe(
          "2027-06-01T10:00:00.000Z"
        )
        // end_at recalculated for duration_cycles: 2 from startAt (2026-06-01 + 2 years = 2028-06-01)
        expect(new Date(result.end_at!).toISOString()).toBe(
          "2028-06-01T10:00:00.000Z"
        )

        const activeItems = state.items.filter((i) => !i.deleted_at)
        expect(activeItems).toHaveLength(1)
        expect(activeItems[0]).toMatchObject({
          subscription_id: "sub_1",
          product_id: "prod_2",
          variant_id: "var_3",
          quantity: 2,
        })

        // Past order untouched
        expect(mockOrderStore.orders).toHaveLength(1)
        expect(mockOrderStore.orders[0]).toEqual(pastOrderSnapshot)
      } finally {
        updateValidateHookImpl = null
      }
    })

    it("rejects non-subscribable product or unassigned plan on updateSubscriptionWorkflow", async () => {
      const { container } = createLifecycleHarness({
        productConfigs: [
          makeProductConfig({
            id: "psc_1",
            product_id: "prod_1",
            is_subscribable: true,
            plans: ["plan_monthly"],
          }),
          makeProductConfig({
            id: "psc_2",
            product_id: "prod_2",
            is_subscribable: false,
            plans: ["plan_monthly"],
          }),
        ],
        subscriptions: [makeSubscription({ id: "sub_1", plan_id: "plan_monthly" })],
        items: [makeSubItem({ subscription_id: "sub_1" })],
      })

      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_1",
            items: [{ variant_id: "var_3", quantity: 1 }],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_1",
            plan_id: "plan_annual",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })
    })

    it("enforces variant_plans on updateSubscriptionWorkflow when changing plan_id or items", async () => {
      const { container } = createLifecycleHarness({
        variants: [
          { id: "var_monthly", product_id: "prod_1", title: "Mensualidad" },
          { id: "var_annual", product_id: "prod_1", title: "Anualidad" },
          { id: "var_onetime", product_id: "prod_1", title: "Pago Único" },
        ],
        productConfigs: [
          makeProductConfig({
            id: "psc_hcw",
            product_id: "prod_1",
            is_subscribable: true,
            plans: ["plan_monthly", "plan_annual"],
            variant_plans: {
              var_monthly: ["plan_monthly"],
              var_annual: ["plan_annual"],
              var_onetime: [],
            },
          }),
        ],
        subscriptions: [
          makeSubscription({ id: "sub_hcw", plan_id: "plan_monthly" }),
        ],
        items: [
          makeSubItem({
            id: "subitem_hcw",
            subscription_id: "sub_hcw",
            product_id: "prod_1",
            variant_id: "var_monthly",
          }),
        ],
      })

      // Changing plan_id to plan_annual while item is still var_monthly -> rejected
      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_hcw",
            plan_id: "plan_annual",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("not allowed"),
      })

      // Swapping item to var_annual while keeping plan_monthly -> rejected
      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_hcw",
            items: [{ variant_id: "var_annual", quantity: 1 }],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("not allowed"),
      })

      // Swapping item to var_onetime ([]) -> rejected
      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_hcw",
            items: [{ variant_id: "var_onetime", quantity: 1 }],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("not eligible"),
      })

      // Updating both plan_id and item together to a valid pairing succeeds
      const { result } = await updateSubscriptionWorkflow(container).run({
        input: {
          id: "sub_hcw",
          plan_id: "plan_annual",
          items: [{ variant_id: "var_annual", quantity: 1 }],
        },
      })
      expect(result.plan_id).toBe("plan_annual")
      expect((result as any).items[0].variant_id).toBe("var_annual")
    })
  })

  describe("transitionSubscriptionStatusWorkflow — state machine & ownership", () => {
    it("rejects foreign customer_id with MedusaError.Types.NOT_ALLOWED", async () => {
      const { container } = createLifecycleHarness({
        subscriptions: [makeSubscription({ id: "sub_1", customer_id: "cust_1" })],
      })

      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            action: "pause",
            customer_id: "cust_other",
            actor_type: ActorType.CUSTOMER,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })
    })

    it("transitions active -> pending_cancel (clears next_billing_at, sets end_at) and allows pending_cancel -> active before end_at", async () => {
      const futureBilling = new Date(Date.now() + 20 * 86_400_000)
      const { container, state } = createLifecycleHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_1",
            status: SubscriptionStatus.ACTIVE,
            next_billing_at: futureBilling,
            end_at: null,
          }),
        ],
      })

      const cancelRes = await transitionSubscriptionStatusWorkflow(
        container
      ).run({
        input: {
          subscription_id: "sub_1",
          action: "cancel",
          cancel_at_period_end: true,
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })

      expect(cancelRes.result.status).toBe(SubscriptionStatus.PENDING_CANCEL)
      expect(cancelRes.result.next_billing_at).toBeNull()
      expect(new Date(cancelRes.result.end_at!).toISOString()).toBe(
        futureBilling.toISOString()
      )
      expect(cancelRes.result.canceled_at).not.toBeNull()

      const resumeRes = await transitionSubscriptionStatusWorkflow(
        container
      ).run({
        input: {
          subscription_id: "sub_1",
          action: "resume",
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })

      expect(resumeRes.result.status).toBe(SubscriptionStatus.ACTIVE)
      expect(new Date(resumeRes.result.next_billing_at!).toISOString()).toBe(
        futureBilling.toISOString()
      )
      expect(resumeRes.result.canceled_at).toBeNull()
      expect(resumeRes.result.end_at).toBeNull()

      const statusEvents = state.emittedEvents.filter(
        (e) => e.name === SubscriptionWorkflowEvents.STATUS_CHANGED
      )
      expect(statusEvents).toHaveLength(2)
      expect(statusEvents[0].data).toMatchObject({
        subscription_id: "sub_1",
        previous_status: SubscriptionStatus.ACTIVE,
        new_status: SubscriptionStatus.PENDING_CANCEL,
      })
      expect(statusEvents[1].data).toMatchObject({
        subscription_id: "sub_1",
        previous_status: SubscriptionStatus.PENDING_CANCEL,
        new_status: SubscriptionStatus.ACTIVE,
      })
    })

    it("rejects resume from pending_cancel after end_at has passed, and rejects resume from canceled / expired / failed", async () => {
      const pastEndAt = new Date(Date.now() - 86_400_000)
      const { container } = createLifecycleHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_past_pc",
            status: SubscriptionStatus.PENDING_CANCEL,
            next_billing_at: null,
            end_at: pastEndAt,
            canceled_at: new Date(Date.now() - 10 * 86_400_000),
          }),
          makeSubscription({
            id: "sub_canceled",
            status: SubscriptionStatus.CANCELED,
            next_billing_at: null,
          }),
          makeSubscription({
            id: "sub_expired",
            status: SubscriptionStatus.EXPIRED,
            next_billing_at: null,
          }),
          makeSubscription({
            id: "sub_failed",
            status: SubscriptionStatus.FAILED,
            next_billing_at: null,
          }),
        ],
      })

      for (const subId of [
        "sub_past_pc",
        "sub_canceled",
        "sub_expired",
        "sub_failed",
      ]) {
        await expect(
          transitionSubscriptionStatusWorkflow(container).run({
            input: {
              subscription_id: subId,
              action: "resume",
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.NOT_ALLOWED,
        })
      }
    })

    it("cancels immediately when cancel_at_period_end is false, clears dates, and rejects cancel when already canceled or expired", async () => {
      const { container } = createLifecycleHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_on_hold",
            status: SubscriptionStatus.ON_HOLD,
            next_billing_at: null,
            payment_retry_at: new Date(Date.now() + 3_600_000),
          }),
          makeSubscription({
            id: "sub_expired",
            status: SubscriptionStatus.EXPIRED,
            next_billing_at: null,
          }),
        ],
      })

      const canceled = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_on_hold",
          action: "cancel",
          cancel_at_period_end: false,
        },
      })
      expect(canceled.result.status).toBe(SubscriptionStatus.CANCELED)
      expect(canceled.result.next_billing_at).toBeNull()
      expect(canceled.result.payment_retry_at).toBeNull()
      expect(canceled.result.canceled_at).not.toBeNull()

      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: { subscription_id: "sub_on_hold", action: "cancel" },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: { subscription_id: "sub_expired", action: "cancel" },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })
    })

    it("pause increments suspension_count, clears next_billing_at, rejects customer above max_customer_suspensions, and allows admin override", async () => {
      const { container, state } = createLifecycleHarness({
        pluginOptions: { max_customer_suspensions: 2 },
        subscriptions: [
          makeSubscription({
            id: "sub_1",
            status: SubscriptionStatus.ACTIVE,
            suspension_count: 1,
            next_billing_at: new Date(Date.now() + 10 * 86_400_000),
          }),
        ],
      })

      // Customer pause #2 (1 -> 2): allowed
      const pause1 = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          action: "pause",
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })
      expect(pause1.result.status).toBe(SubscriptionStatus.ON_HOLD)
      expect(pause1.result.suspension_count).toBe(2)
      expect(pause1.result.next_billing_at).toBeNull()

      // Resume -> active (recalculates next_billing_at since it was cleared)
      const resumed = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          action: "resume",
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })
      expect(resumed.result.status).toBe(SubscriptionStatus.ACTIVE)
      expect(resumed.result.next_billing_at).not.toBeNull()

      // Customer pause #3 (suspension_count is 2 >= max_customer_suspensions 2): rejected
      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            action: "pause",
            customer_id: "cust_1",
            actor_type: ActorType.CUSTOMER,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Admin override succeeds even above max_customer_suspensions
      const adminPause = await transitionSubscriptionStatusWorkflow(
        container
      ).run({
        input: {
          subscription_id: "sub_1",
          action: "pause",
          actor_type: ActorType.ADMIN,
          actor_id: "admin_1",
        },
      })
      expect(adminPause.result.status).toBe(SubscriptionStatus.ON_HOLD)
      expect(adminPause.result.suspension_count).toBe(3)
      expect(
        state.emittedEvents.filter(
          (e) => e.name === SubscriptionWorkflowEvents.STATUS_CHANGED
        )
      ).toHaveLength(3)
    })

    it("skip_cycle advances next_billing_at by one plan interval and pauses to on_hold when max_skipped_cycles is reached", async () => {
      const { container, state } = createLifecycleHarness({
        plans: [
          makePlan({
            id: "plan_skip",
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
            max_skipped_cycles: 2,
          }),
        ],
        subscriptions: [
          makeSubscription({
            id: "sub_skip",
            plan_id: "plan_skip",
            status: SubscriptionStatus.ACTIVE,
            skipped_cycles_count: 0,
            next_billing_at: new Date("2027-01-15T10:00:00.000Z"),
          }),
        ],
      })

      // Skip #1: count 0 -> 1 (< 2), advances next_billing_at to 2027-02-15, stays active
      const skip1 = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_skip",
          action: "skip_cycle",
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })
      expect(skip1.result.status).toBe(SubscriptionStatus.ACTIVE)
      expect(skip1.result.skipped_cycles_count).toBe(1)
      expect(new Date(skip1.result.next_billing_at!).toISOString()).toBe(
        "2027-02-15T10:00:00.000Z"
      )
      expect(
        state.emittedEvents.filter(
          (e) => e.name === SubscriptionWorkflowEvents.STATUS_CHANGED
        )
      ).toHaveLength(0)

      // Skip #2: count 1 -> 2 (>= max_skipped_cycles 2), pauses to on_hold, clears next_billing_at, emits status_changed
      const skip2 = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_skip",
          action: "skip_cycle",
          customer_id: "cust_1",
          actor_type: ActorType.CUSTOMER,
        },
      })
      expect(skip2.result.status).toBe(SubscriptionStatus.ON_HOLD)
      expect(skip2.result.skipped_cycles_count).toBe(2)
      expect(skip2.result.next_billing_at).toBeNull()
      expect(
        state.emittedEvents.filter(
          (e) => e.name === SubscriptionWorkflowEvents.STATUS_CHANGED
        )
      ).toHaveLength(1)
    })

    it("calculates next_billing_at automatically for scheduled start_mode without explicit start_at", async () => {
      const { container } = createLifecycleHarness({
        plans: [
          makePlan({
            id: "plan_day_5",
            billing_anchor_mode: BillingAnchorMode.FIXED_MONTH_DAY,
            anchor_day: 5,
            anchor_cutoff_days: 0,
            timezone: "UTC",
          }),
        ],
        productConfigs: [
          makeProductConfig({
            id: "psc_1",
            product_id: "prod_1",
            is_subscribable: true,
            plans: ["plan_day_5"],
          }),
        ],
      })

      const { result } = await createSubscriptionsWorkflow(container).run({
        input: {
          customer_id: "cust_1",
          created_by_actor_type: ActorType.CUSTOMER,
          created_by_actor_id: "cust_1",
          region_id: "reg_1",
          sales_channel_id: "sc_1",
          start_mode: StartMode.SCHEDULED,
          items: [{ variant_id: "var_1", quantity: 1, plan_id: "plan_day_5" }],
        },
      })

      expect(result.draft_orders).toEqual([])
      expect(result.subscriptions).toHaveLength(1)
      expect(result.subscriptions[0].status).toBe(SubscriptionStatus.ACTIVE)
      const nextBilling = new Date(result.subscriptions[0].next_billing_at!)
      expect(nextBilling.getUTCDate()).toBe(5)
      expect(nextBilling.getTime()).toBeGreaterThan(Date.now() - 86_400_000)
    })

    it("aborts updateSubscriptionWorkflow cleanly if validateSubscriptionItems hook throws", async () => {
      updateValidateHookImpl = async () => {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Rejected by update hook"
        )
      }

      try {
        const { container, state } = createLifecycleHarness({
          subscriptions: [makeSubscription({ id: "sub_1", plan_id: "plan_monthly" })],
          items: [makeSubItem({ id: "subitem_keep", subscription_id: "sub_1" })],
        })

        await expect(
          updateSubscriptionWorkflow(container).run({
            input: {
              id: "sub_1",
              shipping_address_id: "caddr_changed",
              items: [{ variant_id: "var_2", quantity: 3 }],
            },
          })
        ).rejects.toMatchObject({
          __isMedusaError: true,
          type: MedusaError.Types.INVALID_DATA,
          message: expect.stringContaining("Rejected by update hook"),
        })

        expect(state.subscriptions[0].shipping_address_id).toBe("caddr_ship_1")
        const activeItems = state.items.filter((i) => !i.deleted_at)
        expect(activeItems).toHaveLength(1)
        expect(activeItems[0].id).toBe("subitem_keep")
      } finally {
        updateValidateHookImpl = null
      }
    })

    it("exports all subscription, plan, billing, and migration workflows from src/workflows/index.ts", () => {
      expect(workflowsBarrel.createSubscriptionsWorkflow).toBe(
        createSubscriptionsWorkflow
      )
      expect(workflowsBarrel.updateSubscriptionWorkflow).toBe(
        updateSubscriptionWorkflow
      )
      expect(workflowsBarrel.transitionSubscriptionStatusWorkflow).toBe(
        transitionSubscriptionStatusWorkflow
      )
      expect(workflowsBarrel.createSubscriptionPlanWorkflow).toBeDefined()
      expect(workflowsBarrel.updateSubscriptionPlanWorkflow).toBeDefined()
      expect(workflowsBarrel.deleteSubscriptionPlanWorkflow).toBeDefined()
      expect(
        workflowsBarrel.upsertProductSubscriptionConfigWorkflow
      ).toBeDefined()
      expect(workflowsBarrel.generateSubscriptionDraftWorkflow).toBeDefined()
      expect(workflowsBarrel.handleBillingFailureWorkflow).toBeDefined()
      expect(workflowsBarrel.migrateLegacySubscriptionsWorkflow).toBeDefined()
      expect(
        createSubscriptionsWorkflow.hooks.validateSubscriptionItems
      ).toBeDefined()
      expect(
        updateSubscriptionWorkflow.hooks.validateSubscriptionItems
      ).toBeDefined()
    })

    it("resolves ownership via subscription_customer link with fields ['id', 'customer.id'] and passes resolved customer_id to validateSubscriptionItems", async () => {
      const hookSpy = jest.fn()
      updateValidateHookImpl = async (payload) => {
        hookSpy(payload)
        return new StepResponse(undefined)
      }

      try {
        const { container, query } = createLifecycleHarness({
          subscriptions: [
            makeSubscription({
              id: "sub_link_owner",
              customer_id: null,
              plan_id: "plan_monthly",
            }),
          ],
          items: [
            makeSubItem({
              id: "subitem_link_1",
              subscription_id: "sub_link_owner",
              variant_id: "var_1",
              product_id: "prod_1",
            }),
          ],
          subscriptionCustomerLinks: [
            { subscription_id: "sub_link_owner", customer_id: "cust_1" },
          ],
        })

        const { result } = await updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_link_owner",
            customer_id: "cust_1",
            items: [{ variant_id: "var_2", quantity: 3 }],
          },
        })

        expect(result.id).toBe("sub_link_owner")
        expect(query.graph).toHaveBeenCalledWith({
          entity: "subscription",
          fields: ["id", "customer.id"],
          filters: { id: "sub_link_owner" },
        })
        expect(hookSpy).toHaveBeenCalledTimes(1)
        expect(hookSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            customer_id: "cust_1",
          })
        )
      } finally {
        updateValidateHookImpl = null
      }
    })

    it("updates scalar-only fields cleanly without invoking validateSubscriptionItems hook", async () => {
      const hookSpy = jest.fn()
      updateValidateHookImpl = async (payload) => {
        hookSpy(payload)
        throw new Error("Should not invoke validateSubscriptionItems on scalar update")
      }

      try {
        const { container, state } = createLifecycleHarness({
          subscriptions: [
            makeSubscription({
              id: "sub_scalar",
              customer_id: "cust_1",
              shipping_address_id: "caddr_old",
              billing_mode: BillingMode.DRAFT_MANUAL,
              metadata: { a: 1 },
            }),
          ],
          items: [makeSubItem({ id: "subitem_1", subscription_id: "sub_scalar" })],
        })

        const { result } = await updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_scalar",
            customer_id: "cust_1",
            shipping_address_id: "caddr_new",
            billing_mode: BillingMode.AUTO_CHARGE,
            metadata: { a: 2, note: "updated" },
          },
        })

        expect(hookSpy).not.toHaveBeenCalled()
        expect(result.shipping_address_id).toBe("caddr_new")
        expect(result.billing_mode).toBe(BillingMode.AUTO_CHARGE)
        expect(result.metadata).toEqual({ a: 2, note: "updated" })
        expect(state.items.filter((i) => !i.deleted_at)).toHaveLength(1)
      } finally {
        updateValidateHookImpl = null
      }
    })

    it("rolls back subscription fields and restores soft-deleted items when createSubscriptionItems fails inside applySubscriptionUpdateStep", async () => {
      const { container, state, subscriptionModuleService } =
        createLifecycleHarness({
          subscriptions: [
            makeSubscription({
              id: "sub_atomic",
              customer_id: "cust_1",
              shipping_address_id: "caddr_orig",
            }),
          ],
          items: [
            makeSubItem({
              id: "subitem_orig",
              subscription_id: "sub_atomic",
              variant_id: "var_1",
              quantity: 1,
            }),
          ],
        })

      subscriptionModuleService.createSubscriptionItems = jest
        .fn()
        .mockRejectedValueOnce(new Error("Simulated item insert failure"))

      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_atomic",
            shipping_address_id: "caddr_failed_update",
            items: [{ variant_id: "var_2", quantity: 4 }],
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Simulated item insert failure"),
      })

      expect(state.subscriptions[0].shipping_address_id).toBe("caddr_orig")
      const activeItems = state.items.filter((i) => !i.deleted_at)
      expect(activeItems).toHaveLength(1)
      expect(activeItems[0].id).toBe("subitem_orig")
      expect(activeItems[0].variant_id).toBe("var_1")
    })

    it("rejects override_unit_price for customer actors on create and update, and rejects override_unit_price on non-fixed_override plans", async () => {
      const { container } = createLifecycleHarness({
        plans: [
          makePlan({
            id: "plan_catalog",
            code: "catalog_plan",
            pricing_mode: PricingMode.CATALOG,
          }),
          makePlan({
            id: "plan_fixed",
            code: "fixed_plan",
            pricing_mode: PricingMode.FIXED_OVERRIDE,
          }),
        ],
        productConfigs: [
          makeProductConfig({
            id: "psc_1",
            product_id: "prod_1",
            plans: ["plan_catalog", "plan_fixed"],
          }),
        ],
        subscriptions: [
          makeSubscription({
            id: "sub_fixed",
            customer_id: "cust_1",
            plan_id: "plan_fixed",
          }),
        ],
        items: [
          makeSubItem({
            id: "subitem_fixed",
            subscription_id: "sub_fixed",
            variant_id: "var_1",
          }),
        ],
      })

      // Customer actor passing override_unit_price on create -> NOT_ALLOWED
      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.CUSTOMER,
            created_by_actor_id: "cust_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_fixed",
                override_unit_price: 0,
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Customer actor passing override_unit_price on update -> NOT_ALLOWED
      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_fixed",
            customer_id: "cust_1",
            actor_type: ActorType.CUSTOMER,
            items: [
              {
                variant_id: "var_2",
                quantity: 1,
                override_unit_price: 0,
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Admin passing override_unit_price on non-fixed_override plan -> INVALID_DATA
      await expect(
        createSubscriptionsWorkflow(container).run({
          input: {
            customer_id: "cust_1",
            created_by_actor_type: ActorType.ADMIN,
            created_by_actor_id: "admin_1",
            region_id: "reg_1",
            sales_channel_id: "sc_1",
            start_mode: StartMode.SCHEDULED,
            items: [
              {
                variant_id: "var_1",
                quantity: 1,
                plan_id: "plan_catalog",
                override_unit_price: 10,
              },
            ],
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
      })

      // Admin passing override_unit_price on fixed_override plan -> succeeds
      const adminCreate = await createSubscriptionsWorkflow(container).run({
        input: {
          customer_id: "cust_1",
          created_by_actor_type: ActorType.ADMIN,
          created_by_actor_id: "admin_1",
          region_id: "reg_1",
          sales_channel_id: "sc_1",
          start_mode: StartMode.SCHEDULED,
          items: [
            {
              variant_id: "var_1",
              quantity: 1,
              plan_id: "plan_fixed",
              override_unit_price: 25,
            },
          ],
        },
      })
      expect(adminCreate.result.subscriptions).toHaveLength(1)
    })

    it("cancels pending retries after subscription update in transitionStatusStep and reverts subscription if retry update fails", async () => {
      const { container, state, subscriptionModuleService } =
        createLifecycleHarness({
          subscriptions: [
            makeSubscription({
              id: "sub_retry_revert",
              status: SubscriptionStatus.ON_HOLD,
              next_billing_at: null,
              payment_retry_at: new Date(Date.now() + 3_600_000),
            }),
          ],
          retries: [
            {
              id: "retry_pending_1",
              subscription_id: "sub_retry_revert",
              status: RetryStatus.PENDING,
            },
          ],
        })

      subscriptionModuleService.updateSubscriptionPaymentRetries = jest
        .fn()
        .mockRejectedValueOnce(new Error("Simulated retry update failure"))

      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: {
            subscription_id: "sub_retry_revert",
            action: "cancel",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("Simulated retry update failure"),
      })

      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.ON_HOLD)
      expect(state.subscriptions[0].payment_retry_at).not.toBeNull()
      expect(state.retries[0].status).toBe(RetryStatus.PENDING)
    })

    it("allows admin to reschedule next_billing_at / clear end_at and blocks customer tampering", async () => {
      const { container, state } = createLifecycleHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_reschedule",
            status: SubscriptionStatus.ACTIVE,
            customer_id: "cust_1",
            next_billing_at: new Date("2025-07-24T22:11:00.000Z"),
            end_at: new Date("2025-07-24T22:11:00.000Z"),
          }),
        ],
      })

      const nextTarget = new Date("2027-03-15T16:00:00.000Z")
      const adminRes = await updateSubscriptionWorkflow(container).run({
        input: {
          id: "sub_reschedule",
          actor_type: ActorType.ADMIN,
          next_billing_at: nextTarget,
          end_at: null,
        },
      })

      expect(new Date(adminRes.result.next_billing_at as any).toISOString()).toBe(
        nextTarget.toISOString()
      )
      expect(adminRes.result.end_at).toBeNull()
      expect(state.subscriptions[0].end_at).toBeNull()

      await expect(
        updateSubscriptionWorkflow(container).run({
          input: {
            id: "sub_reschedule",
            customer_id: "cust_1",
            actor_type: ActorType.CUSTOMER,
            next_billing_at: new Date("2099-01-01T00:00:00.000Z"),
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })
    })

    it("allows admin to resume an on_hold subscription with expired end_at via clear_end_at and optional custom next_billing_at", async () => {
      const { container, state } = createLifecycleHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_expired_end_hold",
            status: SubscriptionStatus.ON_HOLD,
            customer_id: "cust_1",
            next_billing_at: null,
            end_at: new Date("2025-05-25T06:00:00.000Z"),
          }),
        ],
      })

      // Without clear_end_at -> rejected with NOT_ALLOWED
      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: {
            subscription_id: "sub_expired_end_hold",
            action: "resume",
            actor_type: ActorType.ADMIN,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Customer trying clear_end_at -> still rejected
      await expect(
        transitionSubscriptionStatusWorkflow(container).run({
          input: {
            subscription_id: "sub_expired_end_hold",
            action: "resume",
            customer_id: "cust_1",
            actor_type: ActorType.CUSTOMER,
            clear_end_at: true,
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      // Admin with clear_end_at + custom next_billing_at -> succeeds
      const customNext = new Date("2027-04-01T15:00:00.000Z")
      const resumed = await transitionSubscriptionStatusWorkflow(container).run({
        input: {
          subscription_id: "sub_expired_end_hold",
          action: "resume",
          actor_type: ActorType.ADMIN,
          clear_end_at: true,
          next_billing_at: customNext,
        },
      })

      expect(resumed.result.status).toBe(SubscriptionStatus.ACTIVE)
      expect(resumed.result.end_at).toBeNull()
      expect(new Date(resumed.result.next_billing_at as any).toISOString()).toBe(
        customNext.toISOString()
      )
      expect(state.subscriptions[0].end_at).toBeNull()
    })
  })
})
