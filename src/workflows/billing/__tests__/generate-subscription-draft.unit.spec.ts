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
  failConvertDraftOrder: boolean
  convertDraftOrderCalls: string[]
  createOrderCalls: any[]
  deleteDraftOrderCalls: string[][]
  overrideOrderTotal: any
} = {
  orders: [],
  failConvertDraftOrder: false,
  convertDraftOrderCalls: [],
  createOrderCalls: [],
  deleteDraftOrderCalls: [],
  overrideOrderTotal: undefined,
}

let mockOrderSeq = 1

jest.mock("@medusajs/medusa/core-flows", () => {
  const actual = jest.requireActual("@medusajs/medusa/core-flows")

  const createOrderWorkflowMock = (_container?: any) => ({
    run: jest.fn(async ({ input }: { input: any }) => {
      mockOrderStore.createOrderCalls.push(input)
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
        total:
          mockOrderStore.overrideOrderTotal !== undefined
            ? mockOrderStore.overrideOrderTotal
            : itemsSubtotal + shippingTotal,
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
      mockOrderStore.convertDraftOrderCalls.push(input.id)
      if (mockOrderStore.failConvertDraftOrder) {
        throw new Error("Simulated inventory failure during convertDraftOrderWorkflow")
      }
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
  clearCustomSubscriptionPaymentAdapters,
  registerSubscriptionPaymentAdapter,
} from "../../../providers/payment"
import { convertSubscriptionDraftWorkflow } from "../convert-subscription-draft"
import { generateSubscriptionDraftWorkflow } from "../generate-subscription-draft"
import { handleBillingFailureWorkflow } from "../handle-billing-failure"

let generateBeforeConvertHookImpl: ((payload: any) => Promise<any>) | null = null
let convertBeforeConvertHookImpl: ((payload: any) => Promise<any>) | null = null
let resolveOffSessionPaymentDataHookImpl:
  | ((payload: any) => Promise<any>)
  | null = null

generateSubscriptionDraftWorkflow.hooks.beforeSubscriptionDraftConvert(
  async (payload) => {
    if (generateBeforeConvertHookImpl) {
      return await generateBeforeConvertHookImpl(payload)
    }
    return new StepResponse(undefined)
  }
)

generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData(
  async (payload) => {
    if (resolveOffSessionPaymentDataHookImpl) {
      return await resolveOffSessionPaymentDataHookImpl(payload)
    }
    return new StepResponse(undefined)
  }
)

convertSubscriptionDraftWorkflow.hooks.beforeSubscriptionDraftConvert(
  async (payload) => {
    if (convertBeforeConvertHookImpl) {
      return await convertBeforeConvertHookImpl(payload)
    }
    return new StepResponse(undefined)
  }
)

type MockHarnessOptions = {
  pluginOptions?: Record<string, unknown>
  plans?: any[]
  subscriptions?: any[]
  items?: any[]
  cycles?: any[]
  retries?: any[]
  regions?: any[]
  customers?: any[]
  customerGroupsByCustomer?: Record<string, Array<{ id: string }>>
  products?: any[]
  shippingOptions?: any[]
  simulateUniqueViolationOnCycleCreate?: {
    winningCycle: any
    winningOrder: MockOrder
  }
  autoCaptureOnAuthorize?: boolean
  failCapturePayment?: boolean
}

function createBillingHarness(opts: MockHarnessOptions = {}) {
  mockOrderStore.orders = []
  mockOrderStore.failConvertDraftOrder = false
  mockOrderStore.convertDraftOrderCalls = []
  mockOrderStore.createOrderCalls = []
  mockOrderStore.deleteDraftOrderCalls = []
  mockOrderStore.overrideOrderTotal = undefined
  mockOrderSeq = 1

  const state = {
    plans: (opts.plans ?? []).map((p) => ({ ...p })),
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
        phone: "555-0100",
        company_name: null,
        groups: [{ id: "cg_vip" }],
        addresses: [
          {
            id: "caddr_ship_1",
            customer_id: "cust_1",
            address_name: "Home",
            is_default_shipping: true,
            first_name: "Alice",
            last_name: "Smith",
            address_1: "123 Main St",
            address_2: "Apt 4",
            city: "Austin",
            country_code: "us",
            province: "tx",
            postal_code: "78701",
            phone: "555-0100",
          },
          {
            id: "caddr_bill_1",
            customer_id: "cust_1",
            address_name: "Billing",
            is_default_billing: true,
            first_name: "Alice",
            last_name: "Smith",
            address_1: "999 Billing Ave",
            city: "Austin",
            country_code: "us",
            province: "tx",
            postal_code: "78702",
          },
        ],
        account_holders: [
          {
            id: "ah_paypal",
            provider_id: "pp_paypal_paypal",
            data: { id: "pp_cust_999" },
            deleted_at: null,
          },
          {
            id: "ah_stripe",
            provider_id: "pp_stripe_stripe",
            data: { id: "cus_stripe_123" },
            deleted_at: null,
          },
        ],
      },
    ],
    customerGroupsByCustomer: opts.customerGroupsByCustomer ?? {
      cust_1: [{ id: "cg_vip" }],
    },
    products: opts.products ?? [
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
              is_calculated_price_price_list: true,
              is_calculated_price_tax_inclusive: false,
            },
          },
          {
            id: "var_base",
            title: "Chocolate",
            sku: "PROT-CHOC",
            calculated_price: {
              calculated_amount: 80,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
          {
            id: "var_bundle_parent",
            title: "Starter Pack",
            sku: "BUNDLE-START",
            calculated_price: {
              calculated_amount: 150,
              is_calculated_price_price_list: true,
              is_calculated_price_tax_inclusive: false,
            },
          },
          {
            id: "var_child_1",
            title: "Child Item 1",
            sku: "CHILD-1",
            calculated_price: {
              calculated_amount: 40,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
          {
            id: "var_child_2",
            title: "Child Item 2",
            sku: "CHILD-2",
            calculated_price: {
              calculated_amount: 60,
              is_calculated_price_price_list: false,
              is_calculated_price_tax_inclusive: false,
            },
          },
        ],
      },
    ],
    shippingOptions: opts.shippingOptions ?? [
      {
        id: "so_std",
        name: "Standard Ground",
        price_type: "flat",
        data: { carrier: "ups" },
        calculated_price: {
          calculated_amount: 15,
          is_calculated_price_tax_inclusive: false,
        },
      },
    ],
    paymentCollections: [] as any[],
    paymentSessions: [] as any[],
    payments: [] as any[],
    links: [] as any[],
    emittedEvents: [] as Array<{ name: string; data: any }>,
    capturedQueryContexts: [] as any[],
  }

  let cycleSeq = state.cycles.length + 1
  let retrySeq = state.retries.length + 1
  let payColSeq = 1
  let paySesSeq = 1
  let paySeq = 1
  let raceTriggered = false

  if (opts.simulateUniqueViolationOnCycleCreate) {
    mockOrderStore.orders.push({ ...opts.simulateUniqueViolationOnCycleCreate.winningOrder })
  }

  const subscriptionModuleService = {
    retrieveSubscription: jest.fn(async (id: string, config: any = {}) => {
      const sub = state.subscriptions.find((s) => s.id === id)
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
          .filter((i) => i.subscription_id === sub.id)
          .map((i) => ({ ...i }))
      }
      return hydrated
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
    listSubscriptionCycles: jest.fn(async (filters: Record<string, any> = {}) => {
      return state.cycles
        .filter((c) => {
          if (c.deleted_at) return false
          if (filters.id !== undefined && c.id !== filters.id) return false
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
          return true
        })
        .map((c) => ({ ...c }))
    }),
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
        if (opts.simulateUniqueViolationOnCycleCreate && !raceTriggered) {
          raceTriggered = true
          state.cycles.push({
            ...opts.simulateUniqueViolationOnCycleCreate.winningCycle,
          })
          const pgErr: any = new Error(
            'duplicate key value violates unique constraint "UQ_subscription_cycle_key"'
          )
          pgErr.code = "23505"
          throw pgErr
        }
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
            if (filters.subscription_id && r.subscription_id !== filters.subscription_id) {
              return false
            }
            if (filters.status) {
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
          data: state.regions.filter((r) => !id || r.id === id),
        }
      }
      if (args.entity === "customer") {
        const id = args.filters?.id
        return {
          data: state.customers.filter((c) => !id || c.id === id),
        }
      }
      if (args.entity === "customer_group") {
        const customerId = args.filters?.customers?.id
        return {
          data: state.customerGroupsByCustomer[customerId] ?? [],
        }
      }
      if (args.entity === "product") {
        if (args.context?.variants?.calculated_price) {
          state.capturedQueryContexts.push(args.context.variants.calculated_price)
        }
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
    authorizePaymentSession: jest.fn(async (sessionId: string, _context: any) => {
      const session = state.paymentSessions.find((s) => s.id === sessionId)
      if (!session) {
        throw new Error(`Session ${sessionId} not found`)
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
        throw new Error(`Payment ${paymentId} not found`)
      }
      return { ...payment }
    }),
    capturePayment: jest.fn(async ({ payment_id, amount }: any) => {
      if (opts.failCapturePayment) {
        throw new Error("Simulated capture failure")
      }
      const payment = state.payments.find((p) => p.id === payment_id)
      if (!payment) {
        throw new Error(`Payment ${payment_id} not found`)
      }
      if (payment.captured_at) {
        throw new Error("Payment already captured")
      }
      payment.captured_at = new Date()
      payment.captures = [{ id: `cap_1`, amount: amount ?? payment.amount }]
      return { ...payment }
    }),
    cancelPayment: jest.fn(async (paymentId: string) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (payment) {
        payment.canceled_at = new Date()
      }
      return payment ? { ...payment } : null
    }),
    refundPayment: jest.fn(async ({ payment_id, amount }: any) => {
      const payment = state.payments.find((p) => p.id === payment_id)
      if (payment) {
        payment.refunds = [
          ...(payment.refunds ?? []),
          { id: `ref_1`, amount: amount ?? payment.amount },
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
    paymentModuleService,
    orderModuleService,
    link,
    eventBus,
  }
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
    max_skipped_cycles: null,
    metadata: null,
    ...overrides,
  }
}

function makeSubscription(overrides: Record<string, any> = {}) {
  return {
    id: "sub_1",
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
    payment_provider_id: null,
    payment_method_id: null,
    start_mode: StartMode.IMMEDIATE,
    start_at: new Date("2026-05-01T10:00:00.000Z"),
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
    unit_price: 999, // legacy v1 price that MUST be ignored
    metadata: null,
    ...overrides,
  }
}

describe("Task 7: Clean Draft Generation, Dual Billing & Failure Handling", () => {
  afterEach(() => {
    generateBeforeConvertHookImpl = null
    convertBeforeConvertHookImpl = null
    resolveOffSessionPaymentDataHookImpl = null
    clearCustomSubscriptionPaymentAdapters()
  })

  describe("Idempotency & Race Conditions (Review Focus #2)", () => {
    it("returns already_existed: true on duplicate (subscription_id, cycle_key) without creating a second order or charge", async () => {
      const { container, state, paymentModuleService } = createBillingHarness({
        plans: [makePlan()],
        subscriptions: [makeSubscription()],
        items: [makeSubItem()],
      })

      const first = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
          force_cycle_key: "sub_1:c1:2026-05-01",
        },
      })

      expect(first.result.already_existed).toBe(false)
      expect(first.result.draft_order.id).toBeDefined()
      expect(mockOrderStore.orders).toHaveLength(1)
      expect(state.cycles).toHaveLength(1)
      expect(paymentModuleService.createPaymentCollections).toHaveBeenCalledTimes(1)

      const second = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
          force_cycle_key: "sub_1:c1:2026-05-01",
        },
      })

      expect(second.result.already_existed).toBe(true)
      expect(second.result.draft_order.id).toBe(first.result.draft_order.id)
      expect(second.result.cycle.id).toBe(first.result.cycle.id)
      expect(mockOrderStore.orders).toHaveLength(1)
      expect(state.cycles).toHaveLength(1)
      expect(mockOrderStore.createOrderCalls).toHaveLength(1)
      expect(paymentModuleService.createPaymentCollections).toHaveBeenCalledTimes(1)
      expect(paymentModuleService.authorizePaymentSession).not.toHaveBeenCalled()
    })

    it("handles Postgres 23505 unique race gracefully by re-fetching winning cycle & draft order", async () => {
      const winningCycle = {
        id: "cycle_winner",
        subscription_id: "sub_1",
        cycle_number: 1,
        cycle_key: "sub_1:c1:2026-05-01",
        status: CycleStatus.DRAFT_OPEN,
        draft_order_id: "order_winner",
        scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
        grace_expires_at: new Date("2026-05-08T10:00:00.000Z"),
        converted_at: null,
        paid_at: null,
        metadata: null,
        deleted_at: null,
      }
      const winningOrder: MockOrder = {
        id: "order_winner",
        status: OrderStatus.DRAFT,
        is_draft_order: true,
        region_id: "reg_1",
        customer_id: "cust_1",
        sales_channel_id: "sc_1",
        currency_code: "usd",
        total: 115,
        subtotal: 100,
        tax_total: 0,
        discount_total: 0,
        shipping_total: 15,
        items: [{ id: "oli_1", variant_id: "var_1", quantity: 1, unit_price: 100 }],
        shipping_methods: [],
        metadata: {
          is_subscription: "true",
          subscription_id: "sub_1",
          subscription_cycle_id: "cycle_winner",
          subscription_plan_id: "plan_1",
          billing_mode: BillingMode.DRAFT_MANUAL,
        },
      }

      const { container, state } = createBillingHarness({
        plans: [makePlan()],
        subscriptions: [makeSubscription()],
        items: [makeSubItem()],
        simulateUniqueViolationOnCycleCreate: {
          winningCycle,
          winningOrder,
        },
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.already_existed).toBe(true)
      expect(result.cycle.id).toBe("cycle_winner")
      expect(result.draft_order.id).toBe("order_winner")
      expect(state.cycles).toHaveLength(1)
      expect(mockOrderStore.createOrderCalls).toHaveLength(0)
    })
  })

  describe("Clean Draft Order Metadata, Addresses & Shipping", () => {
    it("creates a clean draft order with ONLY subscription metadata keys and no legacy promo/loyalty leakage", async () => {
      const { container, state } = createBillingHarness({
        plans: [makePlan()],
        subscriptions: [
          makeSubscription({
            metadata: {
              coupons: ["PROMO_ONCE"],
              payment_method: "pay-loyalty",
              legacy_order_id: "ord_legacy_99",
              adjustments: [{ code: "OLD_DISC", amount: 50 }],
            },
          }),
        ],
        items: [makeSubItem({ quantity: 2 })],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
        },
      })

      const orderInput = mockOrderStore.createOrderCalls[0]
      expect(orderInput.status).toBe(OrderStatus.DRAFT)
      expect(orderInput.is_draft_order).toBe(true)
      expect(orderInput.promo_codes).toBeUndefined()
      expect(orderInput.credit_lines).toBeUndefined()
      expect(orderInput.metadata).toEqual({
        is_subscription: "true",
        subscription_id: "sub_1",
        subscription_cycle_id: result.cycle.id,
        subscription_plan_id: "plan_1",
        billing_mode: BillingMode.DRAFT_MANUAL,
      })
      expect(orderInput.shipping_address).toMatchObject({
        first_name: "Alice",
        address_1: "123 Main St",
        city: "Austin",
        country_code: "us",
      })
      expect(orderInput.shipping_address.id).toBeUndefined()
      expect(orderInput.billing_address).toMatchObject({
        address_1: "999 Billing Ave",
      })
      expect(orderInput.billing_address.id).toBeUndefined()
      expect(orderInput.shipping_methods).toEqual([
        {
          name: "Standard Ground",
          shipping_option_id: "so_std",
          amount: 15,
          is_tax_inclusive: false,
          data: { carrier: "ups" },
        },
      ])
      expect(state.links).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            [Modules.ORDER]: { order_id: result.draft_order.id },
            [Modules.PAYMENT]: { payment_collection_id: expect.any(String) },
          }),
          expect.objectContaining({
            [SUBSCRIPTION_MODULE]: { subscription_id: "sub_1" },
            [Modules.ORDER]: { order_id: result.draft_order.id },
            data: { cycle_id: result.cycle.id },
          }),
        ])
      )
    })
  })

  describe("Server-Side Group Pricing & Plan Pricing Modes", () => {
    it("resolves customer group price list via QueryContext and applies catalog_discount (100 -> 90, stored as-is)", async () => {
      const { container, state } = createBillingHarness({
        plans: [
          makePlan({
            pricing_mode: PricingMode.CATALOG_DISCOUNT,
            discount_pct: 10,
          }),
        ],
        subscriptions: [makeSubscription({ shipping_option_id: null })],
        items: [makeSubItem({ variant_id: "var_1", quantity: 2 })],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
        },
      })

      expect(state.capturedQueryContexts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            region_id: "reg_1",
            currency_code: "usd",
            customer: { id: "cust_1", groups: [{ id: "cg_vip" }] },
          }),
        ])
      )

      const orderInput = mockOrderStore.createOrderCalls[0]
      expect(orderInput.items[0].unit_price).toBe(90)
      expect(result.draft_order.total).toBe(180)
    })

    it("supports fixed_override pricing mode using subscription_item.override_unit_price", async () => {
      const { container } = createBillingHarness({
        plans: [
          makePlan({
            pricing_mode: PricingMode.FIXED_OVERRIDE,
          }),
        ],
        subscriptions: [makeSubscription({ shipping_option_id: null })],
        items: [makeSubItem({ variant_id: "var_base", override_unit_price: 49.99 })],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
        },
      })

      expect(mockOrderStore.createOrderCalls[0].items[0].unit_price).toBe(49.99)
      expect(result.draft_order.total).toBe(49.99)
    })

    it("reads BigNumber-like and numeric-string order.total under PricingMode.CATALOG when unit_price is omitted", async () => {
      const { container, state } = createBillingHarness({
        plans: [makePlan({ pricing_mode: PricingMode.CATALOG })],
        subscriptions: [makeSubscription({ shipping_option_id: null })],
        items: [makeSubItem({ variant_id: "var_base", quantity: 1 })],
      })

      mockOrderStore.overrideOrderTotal = {
        numeric: 80,
        valueOf: () => 80,
        toString: () => "80",
      }

      const bigNumberRun = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
          force_cycle_key: "sub_1:c1:big",
        },
      })

      expect(mockOrderStore.createOrderCalls[0].items[0].unit_price).toBe(80)
      expect(mockOrderStore.createOrderCalls[0].items[0].is_tax_inclusive).toBe(false)
      expect(bigNumberRun.result.already_existed).toBe(false)
      expect(state.paymentCollections[0].amount).toBe(80)

      const stringHarness = createBillingHarness({
        plans: [makePlan({ pricing_mode: PricingMode.CATALOG })],
        subscriptions: [makeSubscription({ shipping_option_id: null })],
        items: [makeSubItem({ variant_id: "var_base", quantity: 1 })],
      })
      mockOrderStore.overrideOrderTotal = "80"

      await generateSubscriptionDraftWorkflow(stringHarness.container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
          force_cycle_key: "sub_1:c1:str",
        },
      })

      expect(stringHarness.state.paymentCollections[0].amount).toBe(80)
    })
  })

  describe("draft_manual Billing Mode", () => {
    it("leaves order as draft, sets cycle draft_open, subscription pending_payment, and grace_expires_at = now + grace_days", async () => {
      const { container, state } = createBillingHarness({
        plans: [makePlan({ grace_days: 5 })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.DRAFT_MANUAL,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        items: [makeSubItem()],
      })

      const beforeMs = Date.now()
      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })
      const afterMs = Date.now()

      expect(result.draft_order.status).toBe(OrderStatus.DRAFT)
      expect(result.draft_order.is_draft_order).toBe(true)
      expect(result.cycle.status).toBe(CycleStatus.DRAFT_OPEN)
      expect(result.cycle.draft_order_id).toBe(result.draft_order.id)

      const graceMs = new Date(result.cycle.grace_expires_at!).getTime()
      const fiveDaysMs = 5 * 86_400_000
      expect(graceMs).toBeGreaterThanOrEqual(beforeMs + fiveDaysMs - 2000)
      expect(graceMs).toBeLessThanOrEqual(afterMs + fiveDaysMs + 2000)

      expect(state.subscriptions[0].status).toBe(
        SubscriptionStatus.PENDING_PAYMENT
      )
      expect(state.emittedEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "subscription.draft_created",
            data: expect.objectContaining({
              subscription_id: "sub_1",
              cycle_id: result.cycle.id,
              draft_order_id: result.draft_order.id,
              billing_mode: BillingMode.DRAFT_MANUAL,
            }),
          }),
        ])
      )
    })
  })

  describe("auto_charge Mode, Multi-Provider Filtering, Capture Handling & Staging Lock", () => {
    it("blocks scheduled and retry auto_charge when Staging Lock is active", async () => {
      const { container, state } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: false },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_1",
          }),
        ],
        items: [makeSubItem()],
      })

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "scheduled",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
        message: expect.stringContaining("Staging Lock"),
      })

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "retry",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
      })

      expect(state.cycles).toHaveLength(0)
      expect(mockOrderStore.orders).toHaveLength(0)
    })

    it("filters account_holder by provider_id, passes off_session/confirm/manual/idempotency_key, converts draft before capture, and advances cycle", async () => {
      const callOrder: string[] = []
      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: {
          auto_billing_enabled: true,
          allowed_environment: "test",
        },
        plans: [
          makePlan({
            interval_unit: IntervalUnit.MONTH,
            interval_count: 1,
            default_billing_mode: BillingMode.AUTO_CHARGE,
          }),
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        items: [makeSubItem()],
        retries: [
          {
            id: "retry_prev_pending",
            subscription_id: "sub_1",
            cycle_id: null,
            attempt_number: 1,
            status: RetryStatus.PENDING,
            scheduled_for: new Date("2026-05-01T08:00:00.000Z"),
          },
        ],
      })

      const origAuth = paymentModuleService.authorizePaymentSession
      paymentModuleService.authorizePaymentSession = jest.fn(
        async (id: string, ctx: any) => {
          callOrder.push("authorize")
          return origAuth(id, ctx)
        }
      )
      const origCapture = paymentModuleService.capturePayment
      paymentModuleService.capturePayment = jest.fn(async (input: any) => {
        callOrder.push("capture")
        expect(mockOrderStore.convertDraftOrderCalls).toHaveLength(1)
        return origCapture(input)
      })

      const prevEnv = process.env.NODE_ENV
      process.env.NODE_ENV = "test"
      try {
        const { result } = await generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "scheduled",
          },
        })

        expect(callOrder).toEqual(["authorize", "capture"])
        expect(result.cycle.status).toBe(CycleStatus.PAID)
        expect(result.draft_order.is_draft_order).toBe(false)
        expect(result.draft_order.status).toBe(OrderStatus.PENDING)

        expect(paymentModuleService.createPaymentSession).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            provider_id: "pp_stripe_stripe",
            data: expect.objectContaining({
              off_session: true,
              confirm: true,
              capture_method: "manual",
              automatic_payment_methods: {
                enabled: true,
                allow_redirects: "never",
              },
              payment_method: "pm_card_visa",
              idempotency_key: `${result.cycle.id}-attempt-0`,
            }),
            context: expect.objectContaining({
              idempotency_key: `${result.cycle.id}-attempt-0`,
              account_holder: expect.objectContaining({
                data: { id: "cus_stripe_123" },
              }),
            }),
          })
        )

        expect(state.subscriptions[0].status).toBe(SubscriptionStatus.ACTIVE)
        expect(state.subscriptions[0].completed_cycles).toBe(1)
        expect(state.subscriptions[0].payment_retry_at).toBeNull()
        expect(
          new Date(state.subscriptions[0].next_billing_at).toISOString()
        ).toBe("2026-06-01T10:00:00.000Z")
        expect(state.retries[0].status).toBe(RetryStatus.SUCCEEDED)
        expect(state.emittedEvents.map((e) => e.name)).toEqual(
          expect.arrayContaining([
            "subscription.draft_created",
            "subscription.cycle_paid",
          ])
        )
      } finally {
        process.env.NODE_ENV = prevEnv
      }
    })

    it("skips capturePayment when Stripe capture: true already captured during authorizePaymentSession", async () => {
      const { container, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        autoCaptureOnAuthorize: true,
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "immediate",
        },
      })

      expect(result.cycle.status).toBe(CycleStatus.PAID)
      expect(paymentModuleService.authorizePaymentSession).toHaveBeenCalledTimes(1)
      expect(paymentModuleService.capturePayment).not.toHaveBeenCalled()
    })

    it("cancels uncaptured authorization and rolls back draft + cycle if convertDraftOrderWorkflow fails", async () => {
      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        autoCaptureOnAuthorize: false,
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      mockOrderStore.failConvertDraftOrder = true

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "immediate",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("inventory failure"),
      })

      expect(paymentModuleService.cancelPayment).toHaveBeenCalledTimes(1)
      expect(paymentModuleService.refundPayment).not.toHaveBeenCalled()
      expect(mockOrderStore.orders).toHaveLength(0)
      expect(state.cycles).toHaveLength(0)
      expect(state.paymentCollections).toHaveLength(0)
      expect(state.links).toHaveLength(0)
    })

    it("refunds already-captured payment if convertDraftOrderWorkflow fails under capture: true", async () => {
      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        autoCaptureOnAuthorize: true,
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      mockOrderStore.failConvertDraftOrder = true

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "immediate",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("inventory failure"),
      })

      expect(paymentModuleService.refundPayment).toHaveBeenCalledTimes(1)
      expect(paymentModuleService.cancelPayment).not.toHaveBeenCalled()
      expect(mockOrderStore.orders).toHaveLength(0)
      expect(state.cycles).toHaveLength(0)
    })

    it("rejects auto_charge when customer lacks account_holder for the subscription payment_provider_id", async () => {
      const { container } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        customers: [
          {
            id: "cust_1",
            email: "alice@example.com",
            groups: [],
            addresses: [],
            account_holders: [
              {
                id: "ah_paypal",
                provider_id: "pp_paypal_paypal",
                data: { id: "pp_cust_999" },
                deleted_at: null,
              },
            ],
          },
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "immediate",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.INVALID_DATA,
        message: expect.stringContaining("pp_stripe_stripe"),
      })
    })

    it("reverts order back to draft and cancels authorization if capturePayment fails", async () => {
      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        failCapturePayment: true,
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "immediate",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("capture failure"),
      })

      expect(paymentModuleService.cancelPayment).toHaveBeenCalledTimes(1)
      expect(mockOrderStore.orders).toHaveLength(0)
      expect(state.cycles).toHaveLength(0)
    })

    it("transitions subscription to expired when duration_cycles is completed", async () => {
      const { container, state } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [
          makePlan({
            duration_cycles: 2,
            default_billing_mode: BillingMode.AUTO_CHARGE,
          }),
        ],
        subscriptions: [
          makeSubscription({
            completed_cycles: 1,
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.cycle.cycle_number).toBe(2)
      expect(state.subscriptions[0].completed_cycles).toBe(2)
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.EXPIRED)
      expect(state.subscriptions[0].next_billing_at).toBeNull()
    })

    it("does not call calculateNextBillingDate or throw for custom_hook plans when duration_cycles is reached on final cycle", async () => {
      const { container, state } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [
          makePlan({
            billing_anchor_mode: BillingAnchorMode.CUSTOM_HOOK,
            duration_cycles: 2,
            default_billing_mode: BillingMode.AUTO_CHARGE,
          }),
        ],
        subscriptions: [
          makeSubscription({
            completed_cycles: 1,
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.cycle.cycle_number).toBe(2)
      expect(result.cycle.status).toBe(CycleStatus.PAID)
      expect(state.subscriptions[0].completed_cycles).toBe(2)
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.EXPIRED)
      expect(state.subscriptions[0].next_billing_at).toBeNull()
    })

    it("retries a FAILED cycle that already has a draft_order_id using per-attempt idempotency_key and still deduplicates concurrent calls", async () => {
      const failedCycle = {
        id: "cycle_failed_1",
        subscription_id: "sub_1",
        cycle_number: 1,
        cycle_key: "sub_1:c1:2026-05-01",
        status: CycleStatus.FAILED,
        draft_order_id: "order_old_failed_draft",
        scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
        grace_expires_at: null,
        converted_at: null,
        paid_at: null,
        metadata: { trigger: "scheduled", retry_attempt: 0 },
        deleted_at: null,
      }

      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            status: SubscriptionStatus.ON_HOLD,
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
        cycles: [failedCycle],
      })

      mockOrderStore.orders.push({
        id: "order_old_failed_draft",
        status: OrderStatus.DRAFT,
        is_draft_order: true,
        region_id: "reg_1",
        customer_id: "cust_1",
        sales_channel_id: "sc_1",
        currency_code: "usd",
        total: 115,
        subtotal: 100,
        tax_total: 0,
        discount_total: 0,
        shipping_total: 15,
        items: [{ id: "oli_old", variant_id: "var_1", quantity: 1, unit_price: 100 }],
        shipping_methods: [],
        metadata: null,
      })

      const retryRun = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "retry",
          force_cycle_key: "sub_1:c1:2026-05-01",
        },
      })

      expect(retryRun.result.already_existed).toBe(false)
      expect(retryRun.result.cycle.id).toBe("cycle_failed_1")
      expect(retryRun.result.cycle.status).toBe(CycleStatus.PAID)
      expect(retryRun.result.draft_order.id).not.toBe("order_old_failed_draft")
      expect(paymentModuleService.createPaymentSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          data: expect.objectContaining({
            idempotency_key: "cycle_failed_1-attempt-1",
          }),
          context: expect.objectContaining({
            idempotency_key: "cycle_failed_1-attempt-1",
          }),
        })
      )
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.ACTIVE)

      // Duplicate call on the same settled cycle still short-circuits idempotently
      const dupRun = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "retry",
          force_cycle_key: "sub_1:c1:2026-05-01",
        },
      })
      expect(dupRun.result.already_existed).toBe(true)
      expect(dupRun.result.draft_order.id).toBe(retryRun.result.draft_order.id)
      expect(paymentModuleService.createPaymentSession).toHaveBeenCalledTimes(1)
    })

    it("preserves monotonic retry_attempt across failed retry compensation so retry #2 uses -attempt-2", async () => {
      const failedCycle = {
        id: "cycle_failed_mono",
        subscription_id: "sub_1",
        cycle_number: 1,
        cycle_key: "sub_1:c1:2026-05-01",
        status: CycleStatus.FAILED,
        draft_order_id: null,
        scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
        grace_expires_at: null,
        converted_at: null,
        paid_at: null,
        metadata: { trigger: "scheduled", retry_attempt: 0 },
        deleted_at: null,
      }

      const { container, state, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            status: SubscriptionStatus.ON_HOLD,
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
        cycles: [failedCycle],
      })

      const origAuth = paymentModuleService.authorizePaymentSession
      paymentModuleService.authorizePaymentSession = jest
        .fn()
        .mockRejectedValueOnce(new Error("card_declined on retry 1"))
        .mockImplementationOnce(origAuth)

      // Retry #1 uses attempt-1 and fails in authorizePaymentSession -> triggers compensation
      await expect(
        generateSubscriptionDraftWorkflow(container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "retry",
            force_cycle_key: "sub_1:c1:2026-05-01",
          },
        })
      ).rejects.toMatchObject({
        message: expect.stringContaining("card_declined on retry 1"),
      })

      expect(state.cycles[0].status).toBe(CycleStatus.FAILED)
      expect(state.cycles[0].metadata).toMatchObject({ retry_attempt: 1 })
      expect(paymentModuleService.createPaymentSession).toHaveBeenNthCalledWith(
        1,
        expect.any(String),
        expect.objectContaining({
          data: expect.objectContaining({
            idempotency_key: "cycle_failed_mono-attempt-1",
          }),
          context: expect.objectContaining({
            idempotency_key: "cycle_failed_mono-attempt-1",
          }),
        })
      )

      // Retry #2 must advance monotonically to attempt-2
      const retry2 = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "retry",
          force_cycle_key: "sub_1:c1:2026-05-01",
        },
      })

      expect(retry2.result.already_existed).toBe(false)
      expect(retry2.result.cycle.status).toBe(CycleStatus.PAID)
      expect(paymentModuleService.createPaymentSession).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        expect.objectContaining({
          data: expect.objectContaining({
            idempotency_key: "cycle_failed_mono-attempt-2",
          }),
          context: expect.objectContaining({
            idempotency_key: "cycle_failed_mono-attempt-2",
          }),
        })
      )
    })
  })

  describe("handleBillingFailureWorkflow", () => {
    it("schedules retries per retry_intervals_hours and transitions to failed + emits event when retries are exhausted", async () => {
      const { container, state } = createBillingHarness({
        pluginOptions: { retry_intervals_hours: [12, 24] },
        plans: [makePlan()],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ACTIVE,
            next_billing_at: new Date("2026-05-01T10:00:00.000Z"),
          }),
        ],
        items: [makeSubItem()],
      })

      // Failure #1 -> schedules attempt 1 (+12h) and puts subscription on_hold
      const r1 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          error_code: "card_declined",
          error_message: "Insufficient funds",
          failed_at: new Date("2026-05-01T10:00:00.000Z"),
        },
      })
      expect(r1.result.outcome).toBe("retry_scheduled")
      expect(r1.result.attempt_number).toBe(1)
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.ON_HOLD)
      expect(
        new Date(state.subscriptions[0].payment_retry_at).toISOString()
      ).toBe("2026-05-01T22:00:00.000Z")
      expect(state.retries).toHaveLength(1)
      expect(state.retries[0]).toMatchObject({
        attempt_number: 1,
        status: RetryStatus.PENDING,
        error_code: "card_declined",
      })

      // Failure #2 -> marks attempt 1 failed, schedules attempt 2 (+24h)
      const r2 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          error_code: "card_declined",
          error_message: "Insufficient funds",
          failed_at: new Date("2026-05-01T22:00:00.000Z"),
        },
      })
      expect(r2.result.outcome).toBe("retry_scheduled")
      expect(r2.result.attempt_number).toBe(2)
      expect(state.retries[0].status).toBe(RetryStatus.FAILED)
      expect(state.retries[1].status).toBe(RetryStatus.PENDING)
      expect(
        new Date(state.subscriptions[0].payment_retry_at).toISOString()
      ).toBe("2026-05-02T22:00:00.000Z")

      // Failure #3 -> marks attempt 2 failed, retries exhausted -> failed + clear dates + emit event
      const r3 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          error_code: "card_declined",
          error_message: "Do not honor",
          failed_at: new Date("2026-05-02T22:00:00.000Z"),
        },
      })
      expect(r3.result.outcome).toBe("exhausted")
      expect(state.retries[1].status).toBe(RetryStatus.FAILED)
      expect(state.retries).toHaveLength(2)
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.FAILED)
      expect(state.subscriptions[0].next_billing_at).toBeNull()
      expect(state.subscriptions[0].payment_retry_at).toBeNull()
      expect(state.emittedEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "subscription.payment_failed_permanently",
            data: expect.objectContaining({
              subscription_id: "sub_1",
              error_code: "card_declined",
              error_message: "Do not honor",
            }),
          }),
        ])
      )
    })

    it("handles multi-episode retry progression without looping at attempt 1 after an earlier cycle succeeded at attempt 2", async () => {
      const { container, state } = createBillingHarness({
        pluginOptions: { retry_intervals_hours: [12, 24] },
        plans: [makePlan()],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            status: SubscriptionStatus.ACTIVE,
            completed_cycles: 1,
            last_cycle_at: new Date("2026-05-02T10:00:00.000Z"),
            next_billing_at: new Date("2026-06-01T10:00:00.000Z"),
          }),
        ],
        items: [makeSubItem()],
        retries: [
          // Prior Cycle 1 failed at attempt 1, then succeeded at attempt 2
          {
            id: "c1_retry_1",
            subscription_id: "sub_1",
            cycle_id: "cycle_1",
            attempt_number: 1,
            status: RetryStatus.FAILED,
            scheduled_for: new Date("2026-05-01T22:00:00.000Z"),
            attempted_at: new Date("2026-05-01T22:00:00.000Z"),
          },
          {
            id: "c1_retry_2",
            subscription_id: "sub_1",
            cycle_id: "cycle_1",
            attempt_number: 2,
            status: RetryStatus.SUCCEEDED,
            scheduled_for: new Date("2026-05-02T10:00:00.000Z"),
            attempted_at: new Date("2026-05-02T10:00:00.000Z"),
          },
        ],
      })

      // Cycle 2 failure #1 -> attempt 1
      const c2r1 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          cycle_id: "cycle_2",
          error_code: "card_declined",
          error_message: "Insufficient funds",
          failed_at: new Date("2026-06-01T10:00:00.000Z"),
        },
      })
      expect(c2r1.result.outcome).toBe("retry_scheduled")
      expect(c2r1.result.attempt_number).toBe(1)

      // Cycle 2 failure #2 -> MUST advance to attempt 2 (not loop at attempt 1!)
      const c2r2 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          cycle_id: "cycle_2",
          error_code: "card_declined",
          error_message: "Insufficient funds",
          failed_at: new Date("2026-06-01T22:00:00.000Z"),
        },
      })
      expect(c2r2.result.outcome).toBe("retry_scheduled")
      expect(c2r2.result.attempt_number).toBe(2)

      // Cycle 2 failure #3 -> exhausts retries and transitions to failed
      const c2r3 = await handleBillingFailureWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          cycle_id: "cycle_2",
          error_code: "card_declined",
          error_message: "Lost card",
          failed_at: new Date("2026-06-02T22:00:00.000Z"),
        },
      })
      expect(c2r3.result.outcome).toBe("exhausted")
      expect(state.subscriptions[0].status).toBe(SubscriptionStatus.FAILED)
      expect(state.subscriptions[0].next_billing_at).toBeNull()
      expect(state.subscriptions[0].payment_retry_at).toBeNull()
    })
  })

  describe("Workflow Hooks (expandSubscriptionDraftItems, afterSubscriptionDraftCreated, resolveNextBillingDate)", () => {
    it("invokes expandSubscriptionDraftItems, afterSubscriptionDraftCreated, and resolveNextBillingDate hooks", async () => {
      const afterCreatedCalls: any[] = []
      const resolveDateCalls: any[] = []

      generateSubscriptionDraftWorkflow.hooks.expandSubscriptionDraftItems(
        async ({ items }) => {
          const expanded: any[] = []
          for (const item of items) {
            if (item.item_type === "bundle") {
              expanded.push(
                {
                  variant_id: "var_bundle_parent",
                  quantity: item.quantity,
                  subscription_item_id: item.id,
                  metadata: { bundle_id: "b_uuid_1", bundle_type: "parent" },
                },
                {
                  variant_id: "var_child_1",
                  quantity: 1,
                  unit_price: 0,
                  metadata: { bundled_by: "b_uuid_1", bundle_type: "child" },
                },
                {
                  variant_id: "var_child_2",
                  quantity: 2,
                  unit_price: 0,
                  metadata: { bundled_by: "b_uuid_1", bundle_type: "child" },
                }
              )
            } else {
              expanded.push({
                variant_id: item.variant_id,
                quantity: item.quantity,
                subscription_item_id: item.id,
              })
            }
          }
          return new StepResponse(expanded)
        }
      )

      generateSubscriptionDraftWorkflow.hooks.afterSubscriptionDraftCreated(
        async (payload) => {
          afterCreatedCalls.push(payload)
          return new StepResponse(undefined)
        }
      )

      generateSubscriptionDraftWorkflow.hooks.resolveNextBillingDate(
        async (payload) => {
          resolveDateCalls.push(payload)
          return new StepResponse(new Date("2026-06-15T12:00:00.000Z"))
        }
      )

      const { container, state } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [
          makePlan({
            billing_anchor_mode: BillingAnchorMode.CUSTOM_HOOK,
            pricing_mode: PricingMode.CATALOG_DISCOUNT,
            discount_pct: 10,
            default_billing_mode: BillingMode.AUTO_CHARGE,
          }),
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
            shipping_option_id: null,
          }),
        ],
        items: [
          makeSubItem({
            id: "subitem_bundle",
            variant_id: "var_bundle_parent",
            quantity: 1,
            item_type: "bundle",
            item_config: {
              bundle_children: [
                { variant_id: "var_child_1", quantity: 1 },
                { variant_id: "var_child_2", quantity: 2 },
              ],
            },
          }),
        ],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      const orderInput = mockOrderStore.createOrderCalls[0]
      expect(orderInput.items).toHaveLength(3)
      // Parent bundle price: 150 * 0.90 = 135; children stay strictly 0
      expect(orderInput.items[0]).toMatchObject({
        variant_id: "var_bundle_parent",
        unit_price: 135,
        metadata: { bundle_id: "b_uuid_1", bundle_type: "parent" },
      })
      expect(orderInput.items[1]).toMatchObject({
        variant_id: "var_child_1",
        unit_price: 0,
        metadata: { bundled_by: "b_uuid_1", bundle_type: "child" },
      })
      expect(orderInput.items[2]).toMatchObject({
        variant_id: "var_child_2",
        unit_price: 0,
        metadata: { bundled_by: "b_uuid_1", bundle_type: "child" },
      })

      expect(afterCreatedCalls).toHaveLength(1)
      expect(afterCreatedCalls[0]).toMatchObject({
        subscription: expect.objectContaining({ id: "sub_1" }),
        cycle: expect.objectContaining({ id: result.cycle.id }),
        draft_order: expect.objectContaining({ id: result.draft_order.id }),
      })

      expect(resolveDateCalls).toHaveLength(1)
      expect(
        new Date(state.subscriptions[0].next_billing_at).toISOString()
      ).toBe("2026-06-15T12:00:00.000Z")

      // Duplicate call with same cycle_key skips hooks cleanly
      const duplicate = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
          force_cycle_key: result.cycle.cycle_key,
        },
      })
      expect(duplicate.result.already_existed).toBe(true)
      expect(afterCreatedCalls).toHaveLength(1)
      expect(resolveDateCalls).toHaveLength(1)
    })

    it("fires beforeSubscriptionDraftConvert before charging/converting in auto_charge and blocks with zero payment calls when hook throws", async () => {
      const callOrder: string[] = []
      const hookPayloads: any[] = []

      generateBeforeConvertHookImpl = async (payload) => {
        callOrder.push("beforeSubscriptionDraftConvert")
        hookPayloads.push(payload)
        return new StepResponse(undefined)
      }

      const okHarness = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      const origCreateSession = okHarness.paymentModuleService.createPaymentSession
      okHarness.paymentModuleService.createPaymentSession = jest.fn(
        async (pcId: string, data: any) => {
          callOrder.push("createPaymentSession")
          return origCreateSession(pcId, data)
        }
      )
      const origAuthorize =
        okHarness.paymentModuleService.authorizePaymentSession
      okHarness.paymentModuleService.authorizePaymentSession = jest.fn(
        async (id: string, ctx: any) => {
          callOrder.push("authorizePaymentSession")
          return origAuthorize(id, ctx)
        }
      )

      const okRun = await generateSubscriptionDraftWorkflow(
        okHarness.container
      ).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(okRun.result.cycle.status).toBe(CycleStatus.PAID)
      expect(hookPayloads).toHaveLength(1)
      expect(hookPayloads[0]).toMatchObject({
        subscription: expect.objectContaining({ id: "sub_1" }),
        cycle: expect.objectContaining({ id: okRun.result.cycle.id }),
        draft_order: expect.objectContaining({
          id: okRun.result.draft_order.id,
        }),
      })
      expect(callOrder).toEqual([
        "beforeSubscriptionDraftConvert",
        "createPaymentSession",
        "authorizePaymentSession",
      ])

      // Now block conversion in beforeSubscriptionDraftConvert -> zero payment calls and full rollback
      generateBeforeConvertHookImpl = async () => {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Insufficient stock for auto-charge conversion"
        )
      }

      const blockedHarness = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      await expect(
        generateSubscriptionDraftWorkflow(blockedHarness.container).run({
          input: {
            subscription_id: "sub_1",
            trigger: "scheduled",
          },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
        message: expect.stringContaining("Insufficient stock"),
      })

      expect(
        blockedHarness.paymentModuleService.listPaymentMethods
      ).not.toHaveBeenCalled()
      expect(
        blockedHarness.paymentModuleService.createPaymentSession
      ).not.toHaveBeenCalled()
      expect(
        blockedHarness.paymentModuleService.authorizePaymentSession
      ).not.toHaveBeenCalled()
      expect(
        blockedHarness.paymentModuleService.capturePayment
      ).not.toHaveBeenCalled()
      expect(mockOrderStore.convertDraftOrderCalls).toHaveLength(0)
      expect(mockOrderStore.orders).toHaveLength(0)
      expect(blockedHarness.state.cycles).toHaveLength(0)
      expect(blockedHarness.state.paymentCollections).toHaveLength(0)
      expect(blockedHarness.state.links).toHaveLength(0)
    })

    it("convertSubscriptionDraftWorkflow is exported and fires beforeSubscriptionDraftConvert before convertDraftOrderWorkflow", async () => {
      expect(typeof workflowsBarrel.convertSubscriptionDraftWorkflow).toBe(
        "function"
      )

      const events: string[] = []
      const hookPayloads: any[] = []
      convertBeforeConvertHookImpl = async (payload) => {
        events.push("beforeSubscriptionDraftConvert")
        expect(mockOrderStore.convertDraftOrderCalls).toHaveLength(0)
        hookPayloads.push(payload)
        return new StepResponse(undefined)
      }

      const { container } = createBillingHarness({
        plans: [makePlan()],
        subscriptions: [
          makeSubscription({
            status: SubscriptionStatus.PENDING_PAYMENT,
          }),
        ],
        items: [makeSubItem()],
        cycles: [
          {
            id: "cycle_manual_1",
            subscription_id: "sub_1",
            cycle_number: 1,
            cycle_key: "sub_1:c1:2026-05-01",
            status: CycleStatus.DRAFT_OPEN,
            draft_order_id: "order_manual_1",
            scheduled_for: new Date("2026-05-01T10:00:00.000Z"),
            grace_expires_at: new Date("2026-05-08T10:00:00.000Z"),
            converted_at: null,
            paid_at: null,
            metadata: null,
            deleted_at: null,
          },
        ],
      })

      mockOrderStore.orders.push({
        id: "order_manual_1",
        status: OrderStatus.DRAFT,
        is_draft_order: true,
        region_id: "reg_1",
        customer_id: "cust_1",
        sales_channel_id: "sc_1",
        currency_code: "usd",
        total: 100,
        subtotal: 100,
        tax_total: 0,
        discount_total: 0,
        shipping_total: 0,
        items: [{ id: "oli_1", variant_id: "var_1", quantity: 1, unit_price: 100 }],
        shipping_methods: [],
        metadata: { is_subscription: "true" },
      })

      const res = await convertSubscriptionDraftWorkflow(container).run({
        input: { draft_order_id: "order_manual_1" },
      })

      expect(hookPayloads).toHaveLength(1)
      expect(hookPayloads[0]).toMatchObject({
        subscription: expect.objectContaining({ id: "sub_1" }),
        cycle: expect.objectContaining({ id: "cycle_manual_1" }),
        draft_order: expect.objectContaining({ id: "order_manual_1" }),
      })
      expect(events).toEqual(["beforeSubscriptionDraftConvert"])
      expect(mockOrderStore.convertDraftOrderCalls).toEqual(["order_manual_1"])
      expect(res.result.order.status).toBe(OrderStatus.PENDING)
      expect(res.result.order.is_draft_order).toBe(false)

      // Blocking in hook prevents convertDraftOrderWorkflow from running
      mockOrderStore.convertDraftOrderCalls = []
      mockOrderStore.orders[0].status = OrderStatus.DRAFT
      mockOrderStore.orders[0].is_draft_order = true
      convertBeforeConvertHookImpl = async () => {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Draft conversion blocked by host rule"
        )
      }

      await expect(
        convertSubscriptionDraftWorkflow(container).run({
          input: { cycle_id: "cycle_manual_1" },
        })
      ).rejects.toMatchObject({
        __isMedusaError: true,
        type: MedusaError.Types.NOT_ALLOWED,
        message: expect.stringContaining("Draft conversion blocked"),
      })

      expect(mockOrderStore.convertDraftOrderCalls).toHaveLength(0)
      expect(mockOrderStore.orders[0].status).toBe(OrderStatus.DRAFT)
      expect(mockOrderStore.orders[0].is_draft_order).toBe(true)
    })
  })

  describe("Payment Provider Adapters & resolveOffSessionPaymentData Hook", () => {
    it("uses the built-in Stripe adapter automatically for pp_stripe_stripe", async () => {
      const { container, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_stripe_auto",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.cycle.status).toBe(CycleStatus.PAID)
      expect(paymentModuleService.createPaymentSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          provider_id: "pp_stripe_stripe",
          data: {
            off_session: true,
            confirm: true,
            capture_method: "manual",
            automatic_payment_methods: {
              enabled: true,
              allow_redirects: "never",
            },
            payment_method: "pm_stripe_auto",
            idempotency_key: `${result.cycle.id}-attempt-0`,
            metadata: {
              idempotency_key: `${result.cycle.id}-attempt-0`,
              subscription_id: "sub_1",
              subscription_cycle_id: result.cycle.id,
            },
          },
        })
      )
    })

    it("uses the generic default adapter for non-Stripe providers without leaking Stripe keys", async () => {
      const { container, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        customers: [
          {
            id: "cust_1",
            email: "alice@example.com",
            first_name: "Alice",
            last_name: "Smith",
            phone: "555-0100",
            company_name: null,
            groups: [],
            addresses: [],
            account_holders: [
              {
                id: "ah_custom",
                provider_id: "pp_custom_gateway",
                data: { id: "cust_gw_77" },
                deleted_at: null,
              },
            ],
          },
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_custom_gateway",
            payment_method_id: "tok_custom_42",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.cycle.status).toBe(CycleStatus.PAID)
      const [, sessionPayload] =
        paymentModuleService.createPaymentSession.mock.calls[0]
      expect(sessionPayload.provider_id).toBe("pp_custom_gateway")
      expect(sessionPayload.data).toEqual({
        off_session: true,
        confirm: true,
        payment_method: "tok_custom_42",
        idempotency_key: `${result.cycle.id}-attempt-0`,
        metadata: {
          idempotency_key: `${result.cycle.id}-attempt-0`,
          subscription_id: "sub_1",
          subscription_cycle_id: result.cycle.id,
        },
      })
      expect(sessionPayload.data.capture_method).toBeUndefined()
      expect(sessionPayload.data.automatic_payment_methods).toBeUndefined()
    })

    it("uses a custom registered adapter via registerSubscriptionPaymentAdapter for provider-specific payload and context", async () => {
      registerSubscriptionPaymentAdapter({
        id: "mercadopago-mx",
        matches: (providerId) =>
          providerId.toLowerCase().startsWith("pp_mercadopago"),
        buildOffSessionSessionPayload: (ctx) => ({
          data: {
            token: ctx.payment_method_id,
            installments: 1,
            external_reference: ctx.cycle_id,
            idempotency_key: ctx.idempotency_key,
          },
          context: {
            mp_region: "MX",
          },
          authorize_context: {
            mp_capture_mode: "deferred",
          },
        }),
      })

      const { container, paymentModuleService } = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        customers: [
          {
            id: "cust_1",
            email: "alice@example.com",
            first_name: "Alice",
            last_name: "Smith",
            phone: "555-0100",
            company_name: null,
            groups: [],
            addresses: [],
            account_holders: [
              {
                id: "ah_mp",
                provider_id: "pp_mercadopago_mx",
                data: { id: "mp_cust_555" },
                deleted_at: null,
              },
            ],
          },
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_mercadopago_mx",
            payment_method_id: "mp_card_token_99",
          }),
        ],
        items: [makeSubItem()],
      })

      const { result } = await generateSubscriptionDraftWorkflow(container).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(result.cycle.status).toBe(CycleStatus.PAID)
      expect(paymentModuleService.createPaymentSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          provider_id: "pp_mercadopago_mx",
          data: {
            token: "mp_card_token_99",
            installments: 1,
            external_reference: result.cycle.id,
            idempotency_key: `${result.cycle.id}-attempt-0`,
          },
          context: expect.objectContaining({
            mp_region: "MX",
            idempotency_key: `${result.cycle.id}-attempt-0`,
            account_holder: { data: { id: "mp_cust_555" } },
          }),
        })
      )
      expect(paymentModuleService.authorizePaymentSession).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          mp_capture_mode: "deferred",
          idempotency_key: `${result.cycle.id}-attempt-0:auth`,
          account_holder: { data: { id: "mp_cust_555" } },
        })
      )
    })

    it("allows resolveOffSessionPaymentData hook to override adapter payload and falls back cleanly when returning undefined", async () => {
      const hookInputs: any[] = []

      // 1. Hook overrides built-in Stripe adapter payload with structured { data, context, authorize_context }
      resolveOffSessionPaymentDataHookImpl = async (payload) => {
        hookInputs.push(payload)
        return new StepResponse({
          data: {
            ...payload.default_data,
            statement_descriptor_suffix: "SUBS_VIP",
            capture_method: "automatic",
          },
          context: {
            hook_session_tag: "override-1",
          },
          authorize_context: {
            hook_auth_tag: "auth-override-1",
          },
        })
      }

      const overrideHarness = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_stripe_stripe",
            payment_method_id: "pm_card_visa",
          }),
        ],
        items: [makeSubItem()],
      })

      const overrideRun = await generateSubscriptionDraftWorkflow(
        overrideHarness.container
      ).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(overrideRun.result.cycle.status).toBe(CycleStatus.PAID)
      expect(hookInputs).toHaveLength(1)
      expect(hookInputs[0]).toMatchObject({
        provider_id: "pp_stripe_stripe",
        payment_method_id: "pm_card_visa",
        adapter_id: "stripe",
        attempt_number: 0,
        idempotency_key: `${overrideRun.result.cycle.id}-attempt-0`,
        default_data: expect.objectContaining({
          capture_method: "manual",
          off_session: true,
          confirm: true,
        }),
      })
      expect(
        overrideHarness.paymentModuleService.createPaymentSession
      ).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          provider_id: "pp_stripe_stripe",
          data: expect.objectContaining({
            capture_method: "automatic",
            statement_descriptor_suffix: "SUBS_VIP",
          }),
          context: expect.objectContaining({
            hook_session_tag: "override-1",
            idempotency_key: `${overrideRun.result.cycle.id}-attempt-0`,
          }),
        })
      )
      expect(
        overrideHarness.paymentModuleService.authorizePaymentSession
      ).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          hook_auth_tag: "auth-override-1",
          idempotency_key: `${overrideRun.result.cycle.id}-attempt-0:auth`,
        })
      )

      // 2. Hook returning StepResponse(undefined) falls back cleanly to registered/built-in adapter
      registerSubscriptionPaymentAdapter({
        id: "mercadopago-mx",
        matches: (id) => id === "pp_mercadopago_mx",
        buildOffSessionSessionPayload: (ctx) => ({
          token: ctx.payment_method_id,
          installments: 1,
        }),
      })

      resolveOffSessionPaymentDataHookImpl = async (payload) => {
        hookInputs.push(payload)
        return new StepResponse(undefined)
      }

      const fallbackHarness = createBillingHarness({
        pluginOptions: { auto_billing_enabled: true },
        plans: [makePlan({ default_billing_mode: BillingMode.AUTO_CHARGE })],
        customers: [
          {
            id: "cust_1",
            email: "alice@example.com",
            first_name: "Alice",
            last_name: "Smith",
            phone: "555-0100",
            company_name: null,
            groups: [],
            addresses: [],
            account_holders: [
              {
                id: "ah_mp",
                provider_id: "pp_mercadopago_mx",
                data: { id: "mp_cust_555" },
                deleted_at: null,
              },
            ],
          },
        ],
        subscriptions: [
          makeSubscription({
            billing_mode: BillingMode.AUTO_CHARGE,
            payment_provider_id: "pp_mercadopago_mx",
            payment_method_id: "mp_tok_fallback",
          }),
        ],
        items: [makeSubItem()],
      })

      const fallbackRun = await generateSubscriptionDraftWorkflow(
        fallbackHarness.container
      ).run({
        input: {
          subscription_id: "sub_1",
          trigger: "scheduled",
        },
      })

      expect(fallbackRun.result.cycle.status).toBe(CycleStatus.PAID)
      expect(hookInputs).toHaveLength(2)
      expect(hookInputs[1].adapter_id).toBe("mercadopago-mx")
      expect(
        fallbackHarness.paymentModuleService.createPaymentSession
      ).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          provider_id: "pp_mercadopago_mx",
          data: {
            token: "mp_tok_fallback",
            installments: 1,
          },
        })
      )
    })
  })
})
