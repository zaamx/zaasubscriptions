import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderStatus,
  OrderWorkflowEvents,
  PaymentCollectionStatus,
  PaymentEvents,
  createMedusaContainer,
} from "@medusajs/framework/utils"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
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
} from "../../modules/subscription/types"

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
  deleted_at?: Date | null
}

const mockOrderStore: {
  orders: MockOrder[]
  deleteDraftOrderCalls: string[][]
  convertDraftOrderCalls: string[]
} = {
  orders: [],
  deleteDraftOrderCalls: [],
  convertDraftOrderCalls: [],
}

let mockOrderSeq = 1

jest.mock("@medusajs/medusa/core-flows", () => {
  const actual = jest.requireActual("@medusajs/medusa/core-flows")

  const createOrderWorkflowMock = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: any }) => {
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
        id: `order_draft_${String(mockOrderSeq++).padStart(4, "0")}`,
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
      for (const orderId of input.order_ids) {
        const found = mockOrderStore.orders.find((o) => o.id === orderId)
        if (!found) {
          throw new Error(`Order ${orderId} not found`)
        }
        if (found.status !== OrderStatus.DRAFT || !found.is_draft_order) {
          throw new Error("One or more orders are not draft")
        }
      }
      mockOrderStore.deleteDraftOrderCalls.push([...input.order_ids])
      mockOrderStore.orders = mockOrderStore.orders.filter(
        (o) => !input.order_ids.includes(o.id)
      )
      return { result: undefined }
    }),
  })

  const convertDraftOrderWorkflowMock: any = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: { id: string } }) => {
      mockOrderStore.convertDraftOrderCalls.push(input.id)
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

import * as workflowsBarrel from "../../workflows"
import { inspectOrderPaymentState } from "../../workflows/billing/steps/cycle-lifecycle-helpers"
import processDueSubscriptionsJob, {
  config as dueJobConfig,
  runProcessDueSubscriptions,
} from "../process-due-subscriptions"
import processPaymentRetriesJob, {
  config as retryJobConfig,
  runProcessPaymentRetries,
} from "../process-payment-retries"
import processExpirationsAndGraceJob, {
  config as expirationJobConfig,
  runProcessExpirationsAndGrace,
} from "../process-expirations-and-grace"
import draftOrderConvertedHandler, {
  config as draftConvertedConfig,
} from "../../subscribers/draft-order-converted"
import paymentCapturedHandler, {
  config as paymentCapturedConfig,
} from "../../subscribers/payment-captured"
import orderCanceledHandler, {
  config as orderCanceledConfig,
} from "../../subscribers/order-canceled"

type HarnessOptions = {
  pluginOptions?: Record<string, unknown>
  plans?: any[]
  subscriptions?: any[]
  items?: any[]
  cycles?: any[]
  retries?: any[]
  orders?: MockOrder[]
  paymentCollections?: any[]
  payments?: any[]
  orderPaymentLinks?: Array<{ order_id: string; payment_collection_id: string }>
  failAuthorizeForCustomerIds?: string[]
  failListSubscriptions?: boolean
  autoCaptureOnAuthorize?: boolean
}

function matchesDateFilter(value: unknown, filter: any): boolean {
  if (filter && typeof filter === "object" && "$lte" in filter) {
    if (value === null || value === undefined) return false
    const ts = new Date(value as Date | string).getTime()
    const target = new Date(filter.$lte).getTime()
    return Number.isFinite(ts) && ts <= target
  }
  return value === filter
}

function matchesIdFilter(id: string, filter: any): boolean {
  if (filter && typeof filter === "object" && "$gt" in filter) {
    return id > String(filter.$gt)
  }
  if (Array.isArray(filter)) {
    return filter.includes(id)
  }
  return id === filter
}

function matchesStatusFilter(status: string, filter: any): boolean {
  if (Array.isArray(filter)) {
    return filter.includes(status)
  }
  return status === filter
}

function makePlan(overrides: Record<string, any> = {}) {
  return {
    id: "plan_1",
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
    max_skipped_cycles: 3,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

function makeSubscription(overrides: Record<string, any> = {}) {
  return {
    id: "sub_001",
    plan_id: "plan_1",
    grouping_key: "gk_1",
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
    payment_provider_id: "pp_stripe_stripe",
    payment_method_id: "pm_card_1",
    start_mode: StartMode.IMMEDIATE,
    start_at: new Date("2026-04-01T10:00:00.000Z"),
    trial_end_at: null,
    last_cycle_at: null,
    next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
    payment_retry_at: null,
    end_at: null,
    canceled_at: null,
    completed_cycles: 0,
    suspension_count: 0,
    skipped_cycles_count: 0,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

function makeSubItem(overrides: Record<string, any> = {}) {
  return {
    id: `subitem_${Math.random().toString(36).slice(2, 8)}`,
    subscription_id: "sub_001",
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

function makeCycle(overrides: Record<string, any> = {}) {
  return {
    id: "cycle_1",
    subscription_id: "sub_001",
    cycle_number: 1,
    cycle_key: "sub_001:c1:2026-05-01",
    status: CycleStatus.DRAFT_OPEN,
    draft_order_id: "order_1",
    scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
    grace_expires_at: new Date("2026-05-08T10:00:00.000Z"),
    converted_at: null,
    paid_at: null,
    metadata: null,
    deleted_at: null,
    ...overrides,
  }
}

function makeOrder(overrides: Record<string, any> = {}): MockOrder {
  return {
    id: "order_1",
    status: OrderStatus.DRAFT,
    is_draft_order: true,
    region_id: "reg_1",
    customer_id: "cust_1",
    sales_channel_id: "sc_1",
    currency_code: "usd",
    email: "alice@example.com",
    total: 100,
    subtotal: 100,
    tax_total: 0,
    discount_total: 0,
    shipping_total: 0,
    items: [{ id: "oli_1", variant_id: "var_1", quantity: 1, unit_price: 100 }],
    shipping_methods: [],
    metadata: { is_subscription: "true" },
    payment_collections: [],
    deleted_at: null,
    ...overrides,
  }
}

function createJobHarness(opts: HarnessOptions = {}) {
  mockOrderStore.orders = (opts.orders ?? []).map((o) => ({ ...o }))
  mockOrderStore.deleteDraftOrderCalls = []
  mockOrderStore.convertDraftOrderCalls = []
  mockOrderSeq = 1

  const state = {
    plans: (opts.plans ?? [makePlan()]).map((p) => ({ ...p })),
    subscriptions: (opts.subscriptions ?? []).map((s) => ({ ...s })),
    items: (opts.items ?? []).map((i) => ({ ...i })),
    cycles: (opts.cycles ?? []).map((c) => ({ ...c })),
    retries: (opts.retries ?? []).map((r) => ({ ...r })),
    paymentCollections: (opts.paymentCollections ?? []).map((pc) => ({ ...pc })),
    payments: (opts.payments ?? []).map((p) => ({ ...p })),
    orderPaymentLinks: [...(opts.orderPaymentLinks ?? [])],
    paymentSessions: [] as any[],
    links: [] as any[],
    emittedEvents: [] as Array<{ name: string; data: any }>,
    subscriptionListCalls: [] as Array<{ filters: any; config: any }>,
    cycleListCalls: [] as Array<{ filters: any; config: any }>,
  }

  const failAuthorizeSet = new Set(opts.failAuthorizeForCustomerIds ?? [])
  let cycleSeq = state.cycles.length + 1
  let retrySeq = state.retries.length + 1
  let payColSeq = state.paymentCollections.length + 1
  let paySesSeq = 1
  let paySeq = state.payments.length + 1

  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }

  const subscriptionModuleService = {
    retrieveSubscription: jest.fn(async (id: string, config: any = {}) => {
      const sub = state.subscriptions.find((s) => s.id === id && !s.deleted_at)
      if (!sub) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Subscription "${id}" not found`
        )
      }
      const hydrated: any = { ...sub }
      if (config.relations?.includes("plan")) {
        hydrated.plan = state.plans.find((p) => p.id === sub.plan_id) ?? null
      }
      if (config.relations?.includes("items")) {
        hydrated.items = state.items
          .filter((i) => i.subscription_id === sub.id && !i.deleted_at)
          .map((i) => ({ ...i }))
      }
      return hydrated
    }),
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
    listSubscriptions: jest.fn(
      async (filters: Record<string, any> = {}, config: Record<string, any> = {}) => {
        if (opts.failListSubscriptions) {
          throw new Error("Simulated DB failure during listSubscriptions")
        }
        if (config?.skip !== undefined) {
          throw new Error(
            "Offset skip pagination is forbidden! Use cursor pagination (id: { $gt: lastId })"
          )
        }
        state.subscriptionListCalls.push({
          filters: { ...filters },
          config: { ...config },
        })

        let rows = state.subscriptions.filter((s) => {
          if (s.deleted_at) return false
          if (filters.id !== undefined && !matchesIdFilter(s.id, filters.id)) {
            return false
          }
          if (
            filters.status !== undefined &&
            !matchesStatusFilter(s.status, filters.status)
          ) {
            return false
          }
          if (
            filters.next_billing_at !== undefined &&
            !matchesDateFilter(s.next_billing_at, filters.next_billing_at)
          ) {
            return false
          }
          if (
            filters.payment_retry_at !== undefined &&
            !matchesDateFilter(s.payment_retry_at, filters.payment_retry_at)
          ) {
            return false
          }
          if (
            filters.end_at !== undefined &&
            !matchesDateFilter(s.end_at, filters.end_at)
          ) {
            return false
          }
          return true
        })

        if (config?.order?.id === "ASC") {
          rows = [...rows].sort((a, b) => a.id.localeCompare(b.id))
        }
        if (typeof config?.take === "number") {
          rows = rows.slice(0, config.take)
        }

        return rows.map((s) => {
          const copy: any = { ...s }
          if (config?.relations?.includes("plan")) {
            copy.plan = state.plans.find((p) => p.id === s.plan_id) ?? null
          }
          return copy
        })
      }
    ),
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
    listSubscriptionCycles: jest.fn(
      async (filters: Record<string, any> = {}, config: Record<string, any> = {}) => {
        if (config?.skip !== undefined) {
          throw new Error(
            "Offset skip pagination is forbidden! Use cursor pagination (id: { $gt: lastId })"
          )
        }
        state.cycleListCalls.push({
          filters: { ...filters },
          config: { ...config },
        })

        let rows = state.cycles.filter((c) => {
          if (c.deleted_at) return false
          if (filters.id !== undefined && !matchesIdFilter(c.id, filters.id)) {
            return false
          }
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
          if (
            filters.draft_order_id !== undefined &&
            c.draft_order_id !== filters.draft_order_id
          ) {
            return false
          }
          if (
            filters.status !== undefined &&
            !matchesStatusFilter(c.status, filters.status)
          ) {
            return false
          }
          if (
            filters.grace_expires_at !== undefined &&
            !matchesDateFilter(c.grace_expires_at, filters.grace_expires_at)
          ) {
            return false
          }
          return true
        })

        if (config?.order?.id === "ASC") {
          rows = [...rows].sort((a, b) => a.id.localeCompare(b.id))
        }
        if (typeof config?.take === "number") {
          rows = rows.slice(0, config.take)
        }

        return rows.map((c) => ({ ...c }))
      }
    ),
    retrieveSubscriptionCycle: jest.fn(async (id: string) => {
      const cycle = state.cycles.find((c) => c.id === id && !c.deleted_at)
      if (!cycle) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `SubscriptionCycle "${id}" not found`
        )
      }
      return { ...cycle }
    }),
    createSubscriptionCycles: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        const conflict = state.cycles.find(
          (c) =>
            !c.deleted_at &&
            c.subscription_id === input.subscription_id &&
            c.cycle_key === input.cycle_key
        )
        if (conflict) {
          const pgErr: any = new Error(
            'duplicate key value violates unique constraint "UQ_subscription_cycle_key"'
          )
          pgErr.code = "23505"
          throw pgErr
        }
        const cycle = {
          id: `cycle_${String(cycleSeq++).padStart(4, "0")}`,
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
            if (
              filters.cycle_id !== undefined &&
              r.cycle_id !== filters.cycle_id
            ) {
              return false
            }
            if (filters.status !== undefined) {
              if (!matchesStatusFilter(r.status, filters.status)) return false
            }
            return true
          })
          .map((r) => ({ ...r }))
      }
    ),
    createSubscriptionPaymentRetries: jest.fn(async (data: any) => {
      const inputs = Array.isArray(data) ? data : [data]
      const created = inputs.map((input) => {
        const retry = {
          id: `retry_${retrySeq++}`,
          attempt_number: 1,
          status: RetryStatus.PENDING,
          attempted_at: null,
          error_code: null,
          error_message: null,
          metadata: null,
          cycle_id: null,
          ...input,
        }
        state.retries.push(retry)
        return { ...retry }
      })
      return Array.isArray(data) ? created : created[0]
    }),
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
    deleteSubscriptionPaymentRetries: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      state.retries = state.retries.filter((r) => !idList.includes(r.id))
    }),
  }

  const query = {
    graph: jest.fn(async (args: any) => {
      if (args.entity === "region") {
        const id = args.filters?.id
        return {
          data: [{ id: id ?? "reg_1", currency_code: "usd" }],
        }
      }
      if (args.entity === "customer") {
        const id = args.filters?.id
        if (id === "cust_missing") {
          return { data: [] }
        }
        return {
          data: [
            {
              id,
              email: `${id}@example.com`,
              first_name: "Test",
              last_name: "Customer",
              phone: "555-0100",
              company_name: null,
              addresses: [
                {
                  id: "caddr_ship_1",
                  is_default_shipping: true,
                  first_name: "Test",
                  last_name: "Customer",
                  address_1: "123 Main St",
                  city: "Austin",
                  country_code: "us",
                  province: "tx",
                  postal_code: "78701",
                },
              ],
              account_holders: [
                {
                  id: `ah_${id}`,
                  provider_id: "pp_stripe_stripe",
                  data: { id: `cus_${id}` },
                  deleted_at: null,
                },
              ],
            },
          ],
        }
      }
      if (args.entity === "customer_group") {
        return { data: [] }
      }
      if (args.entity === "product") {
        return {
          data: [
            {
              id: "prod_1",
              title: "Protein Shake",
              variants: [
                {
                  id: "var_1",
                  title: "Vanilla",
                  sku: "PROT-VAN",
                  calculated_price: {
                    calculated_amount: 100,
                    is_calculated_price_price_list: false,
                    is_calculated_price_tax_inclusive: false,
                  },
                },
              ],
            },
          ],
        }
      }
      if (args.entity === "shipping_option") {
        return {
          data: [
            {
              id: "so_std",
              name: "Standard Ground",
              price_type: "flat",
              data: null,
              calculated_price: {
                calculated_amount: 10,
                is_calculated_price_tax_inclusive: false,
              },
            },
          ],
        }
      }
      if (args.entity === "order" || args.entity === "orders") {
        const id = args.filters?.id
        const ids = Array.isArray(id) ? id : id ? [id] : null
        return {
          data: mockOrderStore.orders
            .filter((o) => (!ids || ids.includes(o.id)) && !o.deleted_at)
            .map((o) => ({ ...o })),
        }
      }
      if (args.entity === "payment") {
        const id = args.filters?.id
        const found = state.payments
          .filter((p) => !id || p.id === id)
          .map((p) => {
            const pc = state.paymentCollections.find(
              (c) => c.id === p.payment_collection_id
            )
            const link = state.orderPaymentLinks.find(
              (l) => l.payment_collection_id === p.payment_collection_id
            )
            return {
              ...p,
              payment_collection: pc
                ? {
                    ...pc,
                    order: link ? { id: link.order_id } : undefined,
                  }
                : undefined,
            }
          })
        return { data: found }
      }
      if (args.entity === "order_payment_collection") {
        const pcId = args.filters?.payment_collection_id
        const links = state.orderPaymentLinks
          .filter((l) => !pcId || l.payment_collection_id === pcId)
          .map((l) => ({
            ...l,
            order: { id: l.order_id },
          }))
        return { data: links }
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
          status: PaymentCollectionStatus.NOT_PAID,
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
    createPaymentSession: jest.fn(
      async (paymentCollectionId: string, data: any) => {
        const session = {
          id: `payses_${paySesSeq++}`,
          payment_collection_id: paymentCollectionId,
          status: "pending",
          ...data,
        }
        state.paymentSessions.push(session)
        return { ...session }
      }
    ),
    deletePaymentSession: jest.fn(async (id: string) => {
      state.paymentSessions = state.paymentSessions.filter((s) => s.id !== id)
    }),
    authorizePaymentSession: jest.fn(async (sessionId: string, context: any) => {
      const session = state.paymentSessions.find((s) => s.id === sessionId)
      if (!session) {
        throw new Error(`Session ${sessionId} not found`)
      }
      const customerId = context?.customer?.id
      if (customerId && failAuthorizeSet.has(customerId)) {
        throw new Error(`Payment declined for customer ${customerId}`)
      }
      const capturedAt = opts.autoCaptureOnAuthorize ? new Date() : null
      const payment = {
        id: `pay_${paySeq++}`,
        payment_session_id: sessionId,
        payment_collection_id: session.payment_collection_id,
        provider_id: session.provider_id,
        amount: session.amount,
        currency_code: session.currency_code,
        captured_at: capturedAt,
        canceled_at: null,
        captures: capturedAt ? [{ id: `cap_${paySeq}`, amount: session.amount }] : [],
        refunds: [],
      }
      state.payments.push(payment)
      return { ...payment }
    }),
    retrievePayment: jest.fn(async (paymentId: string) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (!payment) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Payment ${paymentId} not found`
        )
      }
      return { ...payment }
    }),
    capturePayment: jest.fn(async ({ payment_id, amount }: any) => {
      const payment = state.payments.find((p) => p.id === payment_id)
      if (!payment) {
        throw new Error(`Payment ${payment_id} not found`)
      }
      payment.captured_at = new Date()
      payment.captures = [{ id: `cap_${payment_id}`, amount: amount ?? payment.amount }]
      return { ...payment }
    }),
    cancelPayment: jest.fn(async (paymentId: string) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (payment) payment.canceled_at = new Date()
      return payment ? { ...payment } : null
    }),
    refundPayment: jest.fn(async ({ payment_id, amount }: any) => {
      const payment = state.payments.find((p) => p.id === payment_id)
      if (payment) {
        payment.refunds = [
          ...(payment.refunds ?? []),
          { id: `ref_${payment_id}`, amount: amount ?? payment.amount },
        ]
      }
      return payment ? { ...payment } : null
    }),
    listPaymentMethods: jest.fn(async () => []),
  }

  const orderModuleService = {
    deleteOrders: jest.fn(async (ids: string | string[]) => {
      const idList = Array.isArray(ids) ? ids : [ids]
      mockOrderStore.orders = mockOrderStore.orders.filter(
        (o) => !idList.includes(o.id)
      )
    }),
    updateOrders: jest.fn(async (updates: any[]) => {
      for (const patch of updates) {
        const order = mockOrderStore.orders.find((o) => o.id === patch.id)
        if (order) Object.assign(order, patch)
      }
      return updates
    }),
  }

  const link = {
    create: jest.fn(async (defs: any) => {
      const list = Array.isArray(defs) ? defs : [defs]
      for (const def of list) {
        state.links.push(def)
      }
      return list
    }),
    dismiss: jest.fn(async (defs: any) => {
      const list = Array.isArray(defs) ? defs : [defs]
      for (const def of list) {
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
          retry_intervals_hours: [12, 24],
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
    [ContainerRegistrationKeys.LOGGER]: asValue(logger),
    [Modules.PAYMENT]: asValue(paymentModuleService),
    [Modules.ORDER]: asValue(orderModuleService),
    [Modules.EVENT_BUS]: asValue(eventBus),
    configModule: asValue(configModule),
  })

  return {
    state,
    container,
    logger,
    subscriptionModuleService,
    query,
    paymentModuleService,
    orderModuleService,
    link,
    eventBus,
  }
}

describe("Scheduled jobs & event subscribers (Task 8)", () => {
  it("exports all Task 8 workflows from src/workflows/index.ts and static job/subscriber configs", () => {
    expect(typeof workflowsBarrel.expireSubscriptionWorkflow).toBe("function")
    expect(typeof workflowsBarrel.expireGraceCycleWorkflow).toBe("function")
    expect(typeof workflowsBarrel.handleDraftOrderConvertedWorkflow).toBe(
      "function"
    )
    expect(typeof workflowsBarrel.handlePaymentCapturedWorkflow).toBe("function")
    expect(typeof workflowsBarrel.handleCycleOrderCanceledWorkflow).toBe(
      "function"
    )

    expect(dueJobConfig).toEqual({
      name: "process-due-subscriptions",
      schedule: "0 1 * * *",
    })
    expect(retryJobConfig.name).toBe("process-payment-retries")
    expect(expirationJobConfig).toEqual({
      name: "process-expirations-and-grace",
      schedule: "30 1 * * *",
    })

    expect(draftConvertedConfig.event).toBe(OrderWorkflowEvents.PLACED)
    expect(paymentCapturedConfig.event).toBe(PaymentEvents.CAPTURED)
    expect(orderCanceledConfig.event).toBe(OrderWorkflowEvents.CANCELED)
  })

  describe("process-due-subscriptions (Review Focus #4: cursor pagination + open-ended overdue recovery + Staging Lock)", () => {
    it("processes ALL 45 due subscriptions across 3 pages of 20 including 5 overdue by 3 days without skipping any when mutated out of filter", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const dueToday = new Date("2026-05-10T09:00:00.000Z")
      const threeDaysOverdue = new Date("2026-05-07T10:00:00.000Z")
      const futureDate = new Date("2026-05-12T10:00:00.000Z")

      const subscriptions: any[] = []
      const items: any[] = []

      for (let i = 1; i <= 45; i += 1) {
        const subId = `sub_${String(i).padStart(3, "0")}`
        const isOverdue3Days = i <= 5
        subscriptions.push(
          makeSubscription({
            id: subId,
            customer_id: `cust_${i}`,
            billing_mode: BillingMode.DRAFT_MANUAL,
            status: SubscriptionStatus.ACTIVE,
            next_billing_at: isOverdue3Days ? threeDaysOverdue : dueToday,
          })
        )
        items.push(
          makeSubItem({
            id: `item_${i}`,
            subscription_id: subId,
          })
        )
      }

      // Non-due and non-active controls that must remain untouched
      subscriptions.push(
        makeSubscription({
          id: "sub_090_future",
          customer_id: "cust_90",
          status: SubscriptionStatus.ACTIVE,
          next_billing_at: futureDate,
        }),
        makeSubscription({
          id: "sub_091_on_hold",
          customer_id: "cust_91",
          status: SubscriptionStatus.ON_HOLD,
          next_billing_at: threeDaysOverdue,
        }),
        makeSubscription({
          id: "sub_092_canceled",
          customer_id: "cust_92",
          status: SubscriptionStatus.CANCELED,
          next_billing_at: threeDaysOverdue,
        })
      )

      const harness = createJobHarness({
        subscriptions,
        items,
      })

      const result = await runProcessDueSubscriptions(harness.container, {
        now,
        page_size: 20,
      })

      expect(result).toEqual({
        processed: 45,
        succeeded: 45,
        skipped_staging_lock: 0,
        failed_count: 0,
        failed: [],
      })

      // 45 due subscriptions => 45 draft_open cycles + 45 draft orders
      expect(harness.state.cycles).toHaveLength(45)
      expect(mockOrderStore.orders).toHaveLength(45)

      for (let i = 1; i <= 45; i += 1) {
        const subId = `sub_${String(i).padStart(3, "0")}`
        const sub = harness.state.subscriptions.find((s) => s.id === subId)
        expect(sub?.status).toBe(SubscriptionStatus.PENDING_PAYMENT)
        const subCycles = harness.state.cycles.filter(
          (c) => c.subscription_id === subId
        )
        expect(subCycles).toHaveLength(1)
        expect(subCycles[0].status).toBe(CycleStatus.DRAFT_OPEN)
      }

      // Verify exact cursor pagination calls: page 1 (no id filter), page 2 (id > sub_020), page 3 (id > sub_040)
      expect(harness.state.subscriptionListCalls).toHaveLength(3)
      expect(harness.state.subscriptionListCalls[0].filters.id).toBeUndefined()
      expect(harness.state.subscriptionListCalls[0].config).toMatchObject({
        take: 20,
        order: { id: "ASC" },
      })
      expect(harness.state.subscriptionListCalls[1].filters.id).toEqual({
        $gt: "sub_020",
      })
      expect(harness.state.subscriptionListCalls[2].filters.id).toEqual({
        $gt: "sub_040",
      })

      // Controls untouched
      expect(
        harness.state.subscriptions.find((s) => s.id === "sub_090_future")?.status
      ).toBe(SubscriptionStatus.ACTIVE)
      expect(
        harness.state.subscriptions.find((s) => s.id === "sub_091_on_hold")?.status
      ).toBe(SubscriptionStatus.ON_HOLD)
      expect(
        harness.state.subscriptions.find((s) => s.id === "sub_092_canceled")?.status
      ).toBe(SubscriptionStatus.CANCELED)
    })

    it("processes ALL 45 due auto_charge subscriptions across 3 pages when next_billing_at advances out of <= now", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const dueAt = new Date("2026-05-10T08:00:00.000Z")
      const subscriptions: any[] = []
      const items: any[] = []

      for (let i = 1; i <= 45; i += 1) {
        const subId = `sub_auto_${String(i).padStart(3, "0")}`
        subscriptions.push(
          makeSubscription({
            id: subId,
            customer_id: `cust_${i}`,
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ACTIVE,
            next_billing_at: dueAt,
          })
        )
        items.push(
          makeSubItem({
            id: `item_auto_${i}`,
            subscription_id: subId,
          })
        )
      }

      const harness = createJobHarness({
        pluginOptions: { auto_billing_enabled: true },
        subscriptions,
        items,
      })

      const result = await runProcessDueSubscriptions(harness.container, {
        now,
        page_size: 20,
      })

      expect(result).toEqual({
        processed: 45,
        succeeded: 45,
        skipped_staging_lock: 0,
        failed_count: 0,
        failed: [],
      })
      expect(harness.state.cycles).toHaveLength(45)
      expect(
        harness.state.cycles.every((c) => c.status === CycleStatus.PAID)
      ).toBe(true)
      for (let i = 1; i <= 45; i += 1) {
        const sub = harness.state.subscriptions.find(
          (s) => s.id === `sub_auto_${String(i).padStart(3, "0")}`
        )
        expect(sub?.completed_cycles).toBe(1)
        expect(new Date(sub.next_billing_at).getTime()).toBeGreaterThan(
          now.getTime()
        )
      }
    })

    it("blocks auto_charge subscriptions under Staging Lock without charging while still processing draft_manual", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const dueAt = new Date("2026-05-10T08:00:00.000Z")

      const harness = createJobHarness({
        pluginOptions: {
          auto_billing_enabled: false,
        },
        subscriptions: [
          makeSubscription({
            id: "sub_auto_1",
            customer_id: "cust_1",
            billing_mode: BillingMode.AUTO_CHARGE,
            next_billing_at: dueAt,
          }),
          makeSubscription({
            id: "sub_auto_2",
            customer_id: "cust_2",
            billing_mode: BillingMode.AUTO_CHARGE,
            next_billing_at: dueAt,
          }),
          makeSubscription({
            id: "sub_manual_1",
            customer_id: "cust_3",
            billing_mode: BillingMode.DRAFT_MANUAL,
            next_billing_at: dueAt,
          }),
        ],
        items: [
          makeSubItem({ subscription_id: "sub_auto_1" }),
          makeSubItem({ subscription_id: "sub_auto_2" }),
          makeSubItem({ subscription_id: "sub_manual_1" }),
        ],
      })

      const result = await runProcessDueSubscriptions(harness.container, { now })

      expect(result).toEqual({
        processed: 3,
        succeeded: 1,
        skipped_staging_lock: 2,
        failed_count: 0,
        failed: [],
      })
      expect(harness.paymentModuleService.createPaymentSession).not.toHaveBeenCalled()
      expect(harness.paymentModuleService.authorizePaymentSession).not.toHaveBeenCalled()
      expect(harness.logger.warn).toHaveBeenCalledTimes(2)
      expect(harness.state.cycles).toHaveLength(1)
      expect(harness.state.cycles[0].subscription_id).toBe("sub_manual_1")
    })

    it("isolates per-subscription failures, triggers handleBillingFailureWorkflow on auto_charge failure, and never throws from default job handler", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const dueAt = new Date("2026-05-10T08:00:00.000Z")

      const harness = createJobHarness({
        pluginOptions: { auto_billing_enabled: true },
        failAuthorizeForCustomerIds: ["cust_fail_charge"],
        subscriptions: [
          makeSubscription({
            id: "sub_ok_1",
            customer_id: "cust_1",
            billing_mode: BillingMode.DRAFT_MANUAL,
            next_billing_at: dueAt,
          }),
          makeSubscription({
            id: "sub_fail_charge",
            customer_id: "cust_fail_charge",
            billing_mode: BillingMode.AUTO_CHARGE,
            next_billing_at: dueAt,
          }),
          makeSubscription({
            id: "sub_ok_2",
            customer_id: "cust_2",
            billing_mode: BillingMode.DRAFT_MANUAL,
            next_billing_at: dueAt,
          }),
        ],
        items: [
          makeSubItem({ subscription_id: "sub_ok_1" }),
          makeSubItem({ subscription_id: "sub_fail_charge" }),
          makeSubItem({ subscription_id: "sub_ok_2" }),
        ],
      })

      const result = await runProcessDueSubscriptions(harness.container, { now })

      expect(result.processed).toBe(3)
      expect(result.succeeded).toBe(2)
      expect(result.failed_count).toBe(1)
      expect(result.failed[0].subscription_id).toBe("sub_fail_charge")
      expect(harness.logger.error).toHaveBeenCalled()

      // Failed auto_charge sub transitioned to on_hold with scheduled retry
      const failedSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_fail_charge"
      )
      expect(failedSub?.status).toBe(SubscriptionStatus.ON_HOLD)
      expect(failedSub?.payment_retry_at).toBeTruthy()
      expect(harness.state.retries).toHaveLength(1)
      expect(harness.state.retries[0].status).toBe(RetryStatus.PENDING)

      // Top-level default job wrapper must never throw even if listSubscriptions fails
      const failingHarness = createJobHarness({ failListSubscriptions: true })
      await expect(
        processDueSubscriptionsJob(failingHarness.container)
      ).resolves.toBeUndefined()
      expect(failingHarness.logger.error).toHaveBeenCalled()
    })
  })

  describe("process-payment-retries", () => {
    it("respects Staging Lock for on_hold auto_charge retries", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const harness = createJobHarness({
        pluginOptions: { auto_billing_enabled: false },
        subscriptions: [
          makeSubscription({
            id: "sub_retry_locked",
            customer_id: "cust_1",
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ON_HOLD,
            payment_retry_at: new Date("2026-05-10T08:00:00.000Z"),
          }),
        ],
        items: [makeSubItem({ subscription_id: "sub_retry_locked" })],
        retries: [
          {
            id: "retry_1",
            subscription_id: "sub_retry_locked",
            attempt_number: 1,
            status: RetryStatus.PENDING,
            scheduled_for: new Date("2026-05-10T08:00:00.000Z"),
          },
        ],
      })

      const result = await runProcessPaymentRetries(harness.container, { now })

      expect(result.skipped_staging_lock).toBe(1)
      expect(result.succeeded).toBe(0)
      expect(harness.paymentModuleService.createPaymentSession).not.toHaveBeenCalled()
      expect(harness.state.retries[0].status).toBe(RetryStatus.PENDING)
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.ON_HOLD
      )
    })

    it("executes retry workflow on success and calls handleBillingFailureWorkflow on failure until exhausted", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")

      const harness = createJobHarness({
        pluginOptions: {
          auto_billing_enabled: true,
          retry_intervals_hours: [12, 24],
        },
        failAuthorizeForCustomerIds: ["cust_exhaust"],
        subscriptions: [
          makeSubscription({
            id: "sub_retry_ok",
            customer_id: "cust_ok",
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ON_HOLD,
            payment_retry_at: new Date("2026-05-10T08:00:00.000Z"),
          }),
          makeSubscription({
            id: "sub_retry_exhaust",
            customer_id: "cust_exhaust",
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ON_HOLD,
            payment_retry_at: new Date("2026-05-10T08:00:00.000Z"),
          }),
        ],
        items: [
          makeSubItem({ subscription_id: "sub_retry_ok" }),
          makeSubItem({ subscription_id: "sub_retry_exhaust" }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_failed_exhaust",
            subscription_id: "sub_retry_exhaust",
            cycle_key: "sub_retry_exhaust:c1:2026-05-01",
            status: CycleStatus.FAILED,
            draft_order_id: null,
          }),
        ],
        retries: [
          {
            id: "retry_ok_1",
            subscription_id: "sub_retry_ok",
            attempt_number: 1,
            status: RetryStatus.PENDING,
            scheduled_for: new Date("2026-05-10T08:00:00.000Z"),
          },
          {
            id: "retry_ex_1",
            subscription_id: "sub_retry_exhaust",
            cycle_id: "cycle_failed_exhaust",
            attempt_number: 1,
            status: RetryStatus.FAILED,
            scheduled_for: new Date("2026-05-09T12:00:00.000Z"),
          },
          {
            id: "retry_ex_2",
            subscription_id: "sub_retry_exhaust",
            cycle_id: "cycle_failed_exhaust",
            attempt_number: 2,
            status: RetryStatus.PENDING,
            scheduled_for: new Date("2026-05-10T08:00:00.000Z"),
          },
        ],
      })

      const result = await runProcessPaymentRetries(harness.container, { now })

      expect(result.processed).toBe(2)
      expect(result.succeeded).toBe(1)
      expect(result.failed_count).toBe(1)
      expect(result.exhausted_count).toBe(1)

      const okSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_retry_ok"
      )
      expect(okSub?.status).toBe(SubscriptionStatus.ACTIVE)
      expect(okSub?.payment_retry_at).toBeNull()
      expect(okSub?.completed_cycles).toBe(1)
      expect(
        harness.state.retries.find((r) => r.id === "retry_ok_1")?.status
      ).toBe(RetryStatus.SUCCEEDED)

      const exhaustedSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_retry_exhaust"
      )
      expect(exhaustedSub?.status).toBe(SubscriptionStatus.FAILED)
      expect(exhaustedSub?.payment_retry_at).toBeNull()
      expect(exhaustedSub?.next_billing_at).toBeNull()
      expect(
        harness.state.emittedEvents.some(
          (e) => e.name === "subscription.payment_failed_permanently"
        )
      ).toBe(true)

      const failingHarness = createJobHarness({ failListSubscriptions: true })
      await expect(
        processPaymentRetriesJob(failingHarness.container)
      ).resolves.toBeUndefined()
    })
  })

  describe("process-expirations-and-grace", () => {
    it("expires active -> expired and pending_cancel -> canceled when end_at <= now", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const pastEnd = new Date("2026-05-09T10:00:00.000Z")
      const futureEnd = new Date("2026-06-09T10:00:00.000Z")

      const harness = createJobHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_active_exp",
            status: SubscriptionStatus.ACTIVE,
            end_at: pastEnd,
          }),
          makeSubscription({
            id: "sub_pending_cancel_exp",
            status: SubscriptionStatus.PENDING_CANCEL,
            end_at: pastEnd,
            canceled_at: new Date("2026-04-20T10:00:00.000Z"),
          }),
          makeSubscription({
            id: "sub_active_future",
            status: SubscriptionStatus.ACTIVE,
            end_at: futureEnd,
          }),
        ],
        retries: [
          {
            id: "retry_pc",
            subscription_id: "sub_pending_cancel_exp",
            status: RetryStatus.PENDING,
            scheduled_for: pastEnd,
          },
        ],
      })

      const result = await runProcessExpirationsAndGrace(harness.container, {
        now,
      })

      expect(result.subscriptions_processed).toBe(2)
      expect(result.subscriptions_expired).toBe(1)
      expect(result.subscriptions_canceled).toBe(1)

      const expiredSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_active_exp"
      )
      expect(expiredSub?.status).toBe(SubscriptionStatus.EXPIRED)
      expect(expiredSub?.next_billing_at).toBeNull()

      const canceledSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_pending_cancel_exp"
      )
      expect(canceledSub?.status).toBe(SubscriptionStatus.CANCELED)
      expect(canceledSub?.next_billing_at).toBeNull()
      expect(harness.state.retries[0].status).toBe(RetryStatus.CANCELED)

      const futureSub = harness.state.subscriptions.find(
        (s) => s.id === "sub_active_future"
      )
      expect(futureSub?.status).toBe(SubscriptionStatus.ACTIVE)

      expect(
        harness.state.emittedEvents.some(
          (e) =>
            e.name === "subscription.expired" &&
            e.data.subscription_id === "sub_active_exp"
        )
      ).toBe(true)
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.status_changed"
        )
      ).toHaveLength(2)
    })

    it("skips draft_open cycles past grace_expires_at, deletes stale drafts, advances next_billing_at, and transitions to on_hold on max_skipped_cycles", async () => {
      const now = new Date("2026-05-10T10:00:00.000Z")
      const expiredGrace = new Date("2026-05-08T10:00:00.000Z")
      const futureGrace = new Date("2026-05-15T10:00:00.000Z")

      const plan = makePlan({
        id: "plan_grace",
        interval_unit: IntervalUnit.MONTH,
        interval_count: 1,
        max_skipped_cycles: 2,
      })

      const harness = createJobHarness({
        plans: [plan],
        subscriptions: [
          makeSubscription({
            id: "sub_skip_advance",
            plan_id: "plan_grace",
            status: SubscriptionStatus.PENDING_PAYMENT,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
            skipped_cycles_count: 0,
          }),
          makeSubscription({
            id: "sub_skip_hold",
            plan_id: "plan_grace",
            status: SubscriptionStatus.PENDING_PAYMENT,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
            skipped_cycles_count: 1,
          }),
          makeSubscription({
            id: "sub_grace_valid",
            plan_id: "plan_grace",
            status: SubscriptionStatus.PENDING_PAYMENT,
            next_billing_at: new Date("2026-05-09T10:00:00.000Z"),
            skipped_cycles_count: 0,
          }),
        ],
        orders: [
          makeOrder({
            id: "order_draft_stale_1",
            status: OrderStatus.DRAFT,
            is_draft_order: true,
          }),
          makeOrder({
            id: "order_draft_stale_2",
            status: OrderStatus.DRAFT,
            is_draft_order: true,
          }),
          makeOrder({
            id: "order_draft_valid_3",
            status: OrderStatus.DRAFT,
            is_draft_order: true,
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_stale_1",
            subscription_id: "sub_skip_advance",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_draft_stale_1",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
            grace_expires_at: expiredGrace,
          }),
          makeCycle({
            id: "cycle_stale_2",
            subscription_id: "sub_skip_hold",
            cycle_key: "sub_skip_hold:c2:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_draft_stale_2",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
            grace_expires_at: expiredGrace,
          }),
          makeCycle({
            id: "cycle_valid_3",
            subscription_id: "sub_grace_valid",
            cycle_key: "sub_grace_valid:c1:2026-05-09",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_draft_valid_3",
            scheduled_for: new Date("2026-05-09T10:00:00.000Z"),
            grace_expires_at: futureGrace,
          }),
        ],
      })

      const result = await runProcessExpirationsAndGrace(harness.container, {
        now,
        page_size: 1, // Forces multiple cursor-paginated pages
      })

      expect(result.cycles_processed).toBe(2)
      expect(result.cycles_skipped).toBe(2)
      expect(result.subscriptions_put_on_hold).toBe(1)

      expect(mockOrderStore.deleteDraftOrderCalls).toEqual([
        ["order_draft_stale_1"],
        ["order_draft_stale_2"],
      ])
      expect(mockOrderStore.orders.map((o) => o.id)).toEqual([
        "order_draft_valid_3",
      ])

      const subAdvanced = harness.state.subscriptions.find(
        (s) => s.id === "sub_skip_advance"
      )
      expect(subAdvanced?.status).toBe(SubscriptionStatus.ACTIVE)
      expect(subAdvanced?.skipped_cycles_count).toBe(1)
      expect(new Date(subAdvanced.next_billing_at).toISOString()).toBe(
        "2026-06-01T10:00:00.000Z"
      )

      const subHeld = harness.state.subscriptions.find(
        (s) => s.id === "sub_skip_hold"
      )
      expect(subHeld?.status).toBe(SubscriptionStatus.ON_HOLD)
      expect(subHeld?.skipped_cycles_count).toBe(2)
      expect(subHeld?.next_billing_at).toBeNull()

      const c1 = harness.state.cycles.find((c) => c.id === "cycle_stale_1")
      const c2 = harness.state.cycles.find((c) => c.id === "cycle_stale_2")
      const c3 = harness.state.cycles.find((c) => c.id === "cycle_valid_3")
      expect(c1?.status).toBe(CycleStatus.SKIPPED)
      expect(c2?.status).toBe(CycleStatus.SKIPPED)
      expect(c3?.status).toBe(CycleStatus.DRAFT_OPEN)

      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_skipped"
        )
      ).toHaveLength(2)

      const failingHarness = createJobHarness({ failListSubscriptions: true })
      await expect(
        processExpirationsAndGraceJob(failingHarness.container)
      ).resolves.toBeUndefined()
    })
  })

  describe("draft-order-converted, payment-captured, and order-canceled subscribers", () => {
    it("handles order.placed idempotently for authorized (POS mark-as-paid) and then payment.captured -> paid", async () => {
      const harness = createJobHarness({
        plans: [makePlan({ duration_cycles: 3 })],
        subscriptions: [
          makeSubscription({
            id: "sub_pos_1",
            status: SubscriptionStatus.PENDING_PAYMENT,
            completed_cycles: 0,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_pos_1",
            subscription_id: "sub_pos_1",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_pos_1",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        orders: [
          makeOrder({
            id: "order_pos_1",
            status: OrderStatus.PENDING,
            is_draft_order: false,
            payment_collections: [
              {
                id: "pc_pos_1",
                status: PaymentCollectionStatus.AUTHORIZED,
                payments: [{ id: "pay_pos_1", captured_at: null }],
              },
            ],
          }),
        ],
        paymentCollections: [
          {
            id: "pc_pos_1",
            status: PaymentCollectionStatus.COMPLETED,
          },
        ],
        payments: [
          {
            id: "pay_pos_1",
            payment_collection_id: "pc_pos_1",
            captured_at: new Date("2026-05-02T14:30:00.000Z"),
          },
        ],
        orderPaymentLinks: [
          { order_id: "order_pos_1", payment_collection_id: "pc_pos_1" },
        ],
      })

      // First order.placed (authorized)
      await draftOrderConvertedHandler({
        event: { name: OrderWorkflowEvents.PLACED, data: { id: "order_pos_1" } },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(
        CycleStatus.PAYMENT_AUTHORIZED
      )
      expect(harness.state.cycles[0].converted_at).toBeTruthy()
      expect(harness.state.cycles[0].paid_at).toBeNull()
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.ACTIVE
      )
      expect(harness.state.subscriptions[0].completed_cycles).toBe(1)
      expect(
        new Date(harness.state.subscriptions[0].next_billing_at).toISOString()
      ).toBe("2026-06-01T10:00:00.000Z")
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_authorized"
        )
      ).toHaveLength(1)

      // Duplicate order.placed must be strictly idempotent (no double cycle increment or date jump)
      await draftOrderConvertedHandler({
        event: { name: OrderWorkflowEvents.PLACED, data: { id: "order_pos_1" } },
        container: harness.container,
      } as any)

      expect(harness.state.subscriptions[0].completed_cycles).toBe(1)
      expect(
        new Date(harness.state.subscriptions[0].next_billing_at).toISOString()
      ).toBe("2026-06-01T10:00:00.000Z")
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_authorized"
        )
      ).toHaveLength(1)

      // Now payment.captured promotes payment_authorized -> paid with paid_at
      await paymentCapturedHandler({
        event: { name: PaymentEvents.CAPTURED, data: { id: "pay_pos_1" } },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(CycleStatus.PAID)
      expect(new Date(harness.state.cycles[0].paid_at).toISOString()).toBe(
        "2026-05-02T14:30:00.000Z"
      )
      expect(harness.state.subscriptions[0].completed_cycles).toBe(1)
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_paid"
        )
      ).toHaveLength(1)

      // Duplicate payment.captured must be idempotent
      await paymentCapturedHandler({
        event: { name: PaymentEvents.CAPTURED, data: { id: "pay_pos_1" } },
        container: harness.container,
      } as any)
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_paid"
        )
      ).toHaveLength(1)
    })

    it("handles order.placed idempotently for captured/completed payments (Stripe) and expires at duration_cycles", async () => {
      const harness = createJobHarness({
        plans: [makePlan({ duration_cycles: 2 })],
        subscriptions: [
          makeSubscription({
            id: "sub_stripe_1",
            status: SubscriptionStatus.PENDING_PAYMENT,
            completed_cycles: 1,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_stripe_2",
            subscription_id: "sub_stripe_1",
            cycle_number: 2,
            cycle_key: "sub_stripe_1:c2:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_stripe_2",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        orders: [
          makeOrder({
            id: "order_stripe_2",
            status: OrderStatus.PENDING,
            is_draft_order: false,
            payment_collections: [
              {
                id: "pc_stripe_2",
                status: PaymentCollectionStatus.COMPLETED,
                payments: [
                  {
                    id: "pay_stripe_2",
                    captured_at: new Date("2026-05-01T12:00:00.000Z"),
                  },
                ],
              },
            ],
          }),
        ],
      })

      await draftOrderConvertedHandler({
        event: {
          name: OrderWorkflowEvents.PLACED,
          data: { id: "order_stripe_2" },
        },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(CycleStatus.PAID)
      expect(new Date(harness.state.cycles[0].paid_at).toISOString()).toBe(
        "2026-05-01T12:00:00.000Z"
      )
      expect(harness.state.subscriptions[0].completed_cycles).toBe(2)
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.EXPIRED
      )
      expect(harness.state.subscriptions[0].next_billing_at).toBeNull()
      expect(
        harness.state.emittedEvents.some(
          (e) => e.name === "subscription.cycle_paid"
        )
      ).toBe(true)
      expect(
        harness.state.emittedEvents.some(
          (e) => e.name === "subscription.expired"
        )
      ).toBe(true)

      // Replay must be idempotent
      await draftOrderConvertedHandler({
        event: {
          name: OrderWorkflowEvents.PLACED,
          data: { id: "order_stripe_2" },
        },
        container: harness.container,
      } as any)
      expect(harness.state.subscriptions[0].completed_cycles).toBe(2)
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_paid"
        )
      ).toHaveLength(1)

      // Unrelated regular order ignored cleanly
      await expect(
        draftOrderConvertedHandler({
          event: {
            name: OrderWorkflowEvents.PLACED,
            data: { id: "order_unrelated" },
          },
          container: harness.container,
        } as any)
      ).resolves.toBeUndefined()
    })

    it("marks cycle canceled, increments skipped_cycles_count, and pauses on max_skipped_cycles in order.canceled subscriber", async () => {
      const harness = createJobHarness({
        plans: [makePlan({ max_skipped_cycles: 2 })],
        subscriptions: [
          makeSubscription({
            id: "sub_cancel_1",
            status: SubscriptionStatus.PENDING_PAYMENT,
            skipped_cycles_count: 0,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
          makeSubscription({
            id: "sub_cancel_2",
            status: SubscriptionStatus.PENDING_PAYMENT,
            skipped_cycles_count: 1,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_cancel_1",
            subscription_id: "sub_cancel_1",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_cancel_1",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
          makeCycle({
            id: "cycle_cancel_2",
            subscription_id: "sub_cancel_2",
            cycle_key: "sub_cancel_2:c2:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_cancel_2",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
      })

      await orderCanceledHandler({
        event: {
          name: OrderWorkflowEvents.CANCELED,
          data: { id: "order_cancel_1" },
        },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(CycleStatus.CANCELED)
      expect(harness.state.subscriptions[0].skipped_cycles_count).toBe(1)
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.ACTIVE
      )
      expect(
        new Date(harness.state.subscriptions[0].next_billing_at).toISOString()
      ).toBe("2026-06-01T10:00:00.000Z")

      // Replay must be idempotent
      await orderCanceledHandler({
        event: {
          name: OrderWorkflowEvents.CANCELED,
          data: { id: "order_cancel_1" },
        },
        container: harness.container,
      } as any)
      expect(harness.state.subscriptions[0].skipped_cycles_count).toBe(1)

      // Second subscription reaches max_skipped_cycles = 2 => transitions to on_hold
      await orderCanceledHandler({
        event: {
          name: OrderWorkflowEvents.CANCELED,
          data: { id: "order_cancel_2" },
        },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[1].status).toBe(CycleStatus.CANCELED)
      expect(harness.state.subscriptions[1].skipped_cycles_count).toBe(2)
      expect(harness.state.subscriptions[1].status).toBe(
        SubscriptionStatus.ON_HOLD
      )
      expect(harness.state.subscriptions[1].next_billing_at).toBeNull()
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.cycle_canceled"
        )
      ).toHaveLength(2)

      // Unrelated payment / order ignored cleanly without throwing
      await expect(
        paymentCapturedHandler({
          event: { name: PaymentEvents.CAPTURED, data: { id: "pay_missing" } },
          container: harness.container,
        } as any)
      ).resolves.toBeUndefined()
      await expect(
        orderCanceledHandler({
          event: {
            name: OrderWorkflowEvents.CANCELED,
            data: { id: "order_missing" },
          },
          container: harness.container,
        } as any)
      ).resolves.toBeUndefined()
    })

    it("blocks auto_charge on environment_mismatch Staging Lock and handles deferred-payment capture + authorized-order cancel cleanly", async () => {
      const prevAppEnv = process.env.APP_ENV
      try {
        process.env.APP_ENV = "staging"
        const lockedHarness = createJobHarness({
          pluginOptions: {
            auto_billing_enabled: true,
            allowed_environment: "production",
          },
          subscriptions: [
            makeSubscription({
              id: "sub_env_locked",
              billing_mode: BillingMode.AUTO_CHARGE,
              next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
            }),
          ],
          items: [makeSubItem({ subscription_id: "sub_env_locked" })],
        })

        const lockResult = await runProcessDueSubscriptions(
          lockedHarness.container,
          { now: new Date("2026-05-10T10:00:00.000Z") }
        )
        expect(lockResult.skipped_staging_lock).toBe(1)
        expect(lockResult.succeeded).toBe(0)
        expect(
          lockedHarness.paymentModuleService.createPaymentSession
        ).not.toHaveBeenCalled()
      } finally {
        if (prevAppEnv === undefined) delete process.env.APP_ENV
        else process.env.APP_ENV = prevAppEnv
      }

      // 1) payment.captured while order is still a draft stays draft_open;
      // 2) order.placed with not_paid stays draft_open;
      // 3) payment.captured after convert-to-order completes draft_open -> paid
      const deferredHarness = createJobHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_def_1",
            status: SubscriptionStatus.PENDING_PAYMENT,
            completed_cycles: 0,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
          makeSubscription({
            id: "sub_auth_cancel",
            status: SubscriptionStatus.ACTIVE,
            completed_cycles: 1,
            next_billing_at: new Date("2026-06-01T10:00:00.000Z"),
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_def_1",
            subscription_id: "sub_def_1",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_def_1",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
          makeCycle({
            id: "cycle_auth_cancel",
            subscription_id: "sub_auth_cancel",
            cycle_key: "sub_auth_cancel:c1:2026-05-01",
            status: CycleStatus.PAYMENT_AUTHORIZED,
            draft_order_id: "order_auth_cancel",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        orders: [
          makeOrder({
            id: "order_def_1",
            status: OrderStatus.DRAFT,
            is_draft_order: true,
            total: 100,
            payment_collections: [
              { id: "pc_def_1", status: PaymentCollectionStatus.NOT_PAID },
            ],
          }),
        ],
        paymentCollections: [
          { id: "pc_def_1", status: PaymentCollectionStatus.COMPLETED },
        ],
        payments: [
          {
            id: "pay_def_1",
            payment_collection_id: "pc_def_1",
            captured_at: new Date("2026-05-03T09:00:00.000Z"),
          },
        ],
        orderPaymentLinks: [
          { order_id: "order_def_1", payment_collection_id: "pc_def_1" },
        ],
      })

      await paymentCapturedHandler({
        event: { name: PaymentEvents.CAPTURED, data: { id: "pay_def_1" } },
        container: deferredHarness.container,
      } as any)
      expect(deferredHarness.state.cycles[0].status).toBe(
        CycleStatus.DRAFT_OPEN
      )

      // Convert order while still unpaid
      mockOrderStore.orders[0].status = OrderStatus.PENDING
      mockOrderStore.orders[0].is_draft_order = false
      await draftOrderConvertedHandler({
        event: { name: OrderWorkflowEvents.PLACED, data: { id: "order_def_1" } },
        container: deferredHarness.container,
      } as any)
      expect(deferredHarness.state.cycles[0].status).toBe(
        CycleStatus.DRAFT_OPEN
      )

      // Now payment is captured after conversion -> promotes draft_open -> paid
      await paymentCapturedHandler({
        event: { name: PaymentEvents.CAPTURED, data: { id: "pay_def_1" } },
        container: deferredHarness.container,
      } as any)
      expect(deferredHarness.state.cycles[0].status).toBe(CycleStatus.PAID)
      expect(deferredHarness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.ACTIVE
      )
      expect(deferredHarness.state.subscriptions[0].completed_cycles).toBe(1)

      // Canceling an order that had payment_authorized decrements completed_cycles
      await orderCanceledHandler({
        event: {
          name: OrderWorkflowEvents.CANCELED,
          data: { id: "order_auth_cancel" },
        },
        container: deferredHarness.container,
      } as any)
      expect(deferredHarness.state.cycles[1].status).toBe(CycleStatus.CANCELED)
      expect(deferredHarness.state.subscriptions[1].status).toBe(
        SubscriptionStatus.ACTIVE
      )
      expect(
        deferredHarness.state.subscriptions[1].next_billing_at
      ).toBeTruthy()
      expect(
        new Date(
          deferredHarness.state.subscriptions[1].next_billing_at
        ).toISOString()
      ).toBe("2026-06-01T10:00:00.000Z")
      expect(deferredHarness.state.subscriptions[1].completed_cycles).toBe(0)
      expect(deferredHarness.state.subscriptions[1].skipped_cycles_count).toBe(
        1
      )
    })

    it("does not treat order.total === null or empty string with no payments as captured", async () => {
      const harness = createJobHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_null_total",
            status: SubscriptionStatus.PENDING_PAYMENT,
          }),
          makeSubscription({
            id: "sub_empty_total",
            status: SubscriptionStatus.PENDING_PAYMENT,
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_null_total",
            subscription_id: "sub_null_total",
            cycle_key: "sub_null_total:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_null_total",
          }),
          makeCycle({
            id: "cycle_empty_total",
            subscription_id: "sub_empty_total",
            cycle_key: "sub_empty_total:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_empty_total",
          }),
        ],
        orders: [
          makeOrder({
            id: "order_null_total",
            status: OrderStatus.PENDING,
            is_draft_order: false,
            total: null as any,
            payment_collections: [],
          }),
          makeOrder({
            id: "order_empty_total",
            status: OrderStatus.PENDING,
            is_draft_order: false,
            total: "" as any,
            payment_collections: [],
          }),
        ],
      })

      await draftOrderConvertedHandler({
        event: {
          name: OrderWorkflowEvents.PLACED,
          data: { id: "order_null_total" },
        },
        container: harness.container,
      } as any)

      await draftOrderConvertedHandler({
        event: {
          name: OrderWorkflowEvents.PLACED,
          data: { id: "order_empty_total" },
        },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(CycleStatus.DRAFT_OPEN)
      expect(harness.state.cycles[1].status).toBe(CycleStatus.DRAFT_OPEN)
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.PENDING_PAYMENT
      )
      expect(harness.state.subscriptions[1].status).toBe(
        SubscriptionStatus.PENDING_PAYMENT
      )
      expect(harness.state.emittedEvents).toHaveLength(0)
    })

    it("does not treat a payment collection with status requires_action (unconfirmed 3DS) as authorized", async () => {
      const order3ds = makeOrder({
        id: "order_3ds_pending",
        status: OrderStatus.PENDING,
        is_draft_order: false,
        total: 100,
        payment_collections: [
          {
            id: "pc_3ds_1",
            status: "requires_action",
            payments: [{ id: "pay_3ds_1", captured_at: null }],
          },
        ],
      })

      expect(inspectOrderPaymentState(order3ds)).toEqual({
        outcome: "unpaid",
        payment_id: null,
        captured_at: null,
      })

      const harness = createJobHarness({
        subscriptions: [
          makeSubscription({
            id: "sub_3ds_1",
            status: SubscriptionStatus.PENDING_PAYMENT,
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_3ds_1",
            subscription_id: "sub_3ds_1",
            cycle_key: "sub_3ds_1:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_3ds_pending",
          }),
        ],
        orders: [order3ds],
      })

      await draftOrderConvertedHandler({
        event: {
          name: OrderWorkflowEvents.PLACED,
          data: { id: "order_3ds_pending" },
        },
        container: harness.container,
      } as any)

      expect(harness.state.cycles[0].status).toBe(CycleStatus.DRAFT_OPEN)
      expect(harness.state.subscriptions[0].status).toBe(
        SubscriptionStatus.PENDING_PAYMENT
      )
      expect(harness.state.emittedEvents).toHaveLength(0)
    })

    it("expires subscription instead of reactivating when end_at <= now on grace expiration or order cancel (even when computedNext <= end_at)", async () => {
      const now = new Date("2026-05-12T10:00:00.000Z")
      const endAt = new Date("2026-05-08T10:00:00.000Z")
      const scheduledFor = new Date("2026-05-01T10:00:00.000Z")
      const graceExpired = new Date("2026-05-11T10:00:00.000Z")

      const shortIntervalPlan = makePlan({
        id: "plan_5d",
        interval_unit: IntervalUnit.DAY,
        interval_count: 5,
        grace_days: 10,
        max_skipped_cycles: 3,
      })

      const harness = createJobHarness({
        plans: [shortIntervalPlan],
        subscriptions: [
          makeSubscription({
            id: "sub_grace_past_end",
            plan_id: "plan_5d",
            status: SubscriptionStatus.PENDING_PAYMENT,
            next_billing_at: scheduledFor,
            end_at: endAt,
            skipped_cycles_count: 0,
          }),
          makeSubscription({
            id: "sub_cancel_past_end",
            plan_id: "plan_5d",
            status: SubscriptionStatus.PENDING_PAYMENT,
            next_billing_at: scheduledFor,
            end_at: endAt,
            skipped_cycles_count: 0,
          }),
        ],
        orders: [
          makeOrder({
            id: "order_grace_past_end",
            status: OrderStatus.DRAFT,
            is_draft_order: true,
          }),
          makeOrder({
            id: "order_cancel_past_end",
            status: OrderStatus.CANCELED,
            is_draft_order: false,
          }),
        ],
        cycles: [
          makeCycle({
            id: "cycle_grace_past_end",
            subscription_id: "sub_grace_past_end",
            cycle_key: "sub_grace_past_end:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_grace_past_end",
            scheduled_for: scheduledFor,
            grace_expires_at: graceExpired,
          }),
          makeCycle({
            id: "cycle_cancel_past_end",
            subscription_id: "sub_cancel_past_end",
            cycle_key: "sub_cancel_past_end:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_cancel_past_end",
            scheduled_for: scheduledFor,
            grace_expires_at: graceExpired,
          }),
        ],
      })

      const graceRes = await workflowsBarrel
        .expireGraceCycleWorkflow(harness.container)
        .run({
          input: { cycle_id: "cycle_grace_past_end", now },
        })

      expect(graceRes.result.skipped).toBe(true)
      expect(graceRes.result.subscription.status).toBe(
        SubscriptionStatus.EXPIRED
      )
      expect(graceRes.result.subscription.next_billing_at).toBeNull()

      const cancelRes = await workflowsBarrel
        .handleCycleOrderCanceledWorkflow(harness.container)
        .run({
          input: { order_id: "order_cancel_past_end", canceled_at: now },
        })

      expect(cancelRes.result.handled).toBe(true)
      expect(cancelRes.result.subscription?.status).toBe(
        SubscriptionStatus.EXPIRED
      )
      expect(cancelRes.result.subscription?.next_billing_at).toBeNull()
      expect(
        harness.state.emittedEvents.filter(
          (e) => e.name === "subscription.expired"
        )
      ).toHaveLength(2)
    })
  })
})
