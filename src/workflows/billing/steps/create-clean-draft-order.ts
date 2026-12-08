import type { OrderDTO } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderStatus,
  QueryContext,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import {
  createOrderWorkflow,
  deleteDraftOrdersWorkflow,
} from "@medusajs/medusa/core-flows"
import type {
  BillingModeValue,
  SubscriptionCycleDTO,
  SubscriptionDTO,
  SubscriptionPlanDTO,
} from "../../../modules/subscription/types"
import { fetchOrderById } from "./order-fields"
import type {
  CleanOrderAddress,
  ResolvedDraftOrderLineItem,
} from "./resolve-subscription-pricing"

export type CreateCleanDraftOrderInput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  cycle: SubscriptionCycleDTO
  billing_mode: BillingModeValue
  currency_code: string
  customer_email: string | null
  shipping_address?: CleanOrderAddress
  billing_address?: CleanOrderAddress
  items: ResolvedDraftOrderLineItem[]
}

export type CreateCleanDraftOrderOutput = {
  draft_order: OrderDTO
  amount: number
  currency_code: string
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value === "object") {
    const obj = value as { numeric?: unknown; valueOf?: () => unknown }
    if (obj.numeric !== undefined && obj.numeric !== null) {
      const parsed = Number(obj.numeric)
      if (Number.isFinite(parsed)) {
        return parsed
      }
    }
    if (typeof obj.valueOf === "function") {
      const prim = obj.valueOf()
      if (prim !== value) {
        const parsed = Number(prim)
        if (Number.isFinite(parsed)) {
          return parsed
        }
      }
    }
    const strParsed = Number(String(value))
    if (Number.isFinite(strParsed)) {
      return strParsed
    }
  }
  return null
}

function computeFallbackOrderTotal(
  order: OrderDTO,
  items: ResolvedDraftOrderLineItem[]
): number {
  const directTotal = toFiniteNumber(order.total)
  if (directTotal !== null) {
    return directTotal
  }

  const orderItems = Array.isArray(order.items) ? order.items : []
  const itemsTotal =
    orderItems.length > 0
      ? orderItems.reduce((sum: number, item: any) => {
          const itemTotal = toFiniteNumber(item?.total)
          if (itemTotal !== null) {
            return sum + itemTotal
          }
          const unitPrice = toFiniteNumber(item?.unit_price) ?? 0
          const quantity = toFiniteNumber(item?.quantity) ?? 1
          return sum + unitPrice * quantity
        }, 0)
      : items.reduce(
          (sum, item) =>
            sum + Number(item.unit_price ?? 0) * Number(item.quantity ?? 1),
          0
        )

  const shippingTotal = (order.shipping_methods ?? []).reduce(
    (sum: number, sm: any) => sum + (toFiniteNumber(sm?.amount) ?? 0),
    0
  )
  return itemsTotal + shippingTotal
}

/**
 * Creates a brand-new Draft Order from scratch using `createOrderWorkflow`
 * (`status: OrderStatus.DRAFT, is_draft_order: true`) with clean items,
 * addresses, shipping method, and clean subscription metadata only.
 */
export const createCleanDraftOrderStep = createStep(
  "create-clean-draft-order",
  async (
    input: CreateCleanDraftOrderInput,
    { container }
  ): Promise<StepResponse<CreateCleanDraftOrderOutput, string>> => {
    const { subscription, plan, cycle, billing_mode, currency_code } = input
    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    const shippingMethods: Array<{
      name: string
      shipping_option_id: string
      amount: number
      is_tax_inclusive?: boolean
      data?: Record<string, unknown>
    }> = []

    if (subscription.shipping_option_id) {
      const { data: shippingOptions } = await query.graph({
        entity: "shipping_option",
        fields: [
          "id",
          "name",
          "price_type",
          "data",
          "calculated_price.calculated_amount",
          "calculated_price.is_calculated_price_tax_inclusive",
        ],
        filters: { id: subscription.shipping_option_id },
        context: {
          calculated_price: QueryContext({
            currency_code,
            region_id: subscription.region_id,
          }),
        },
      })
      const option = shippingOptions?.[0]
      if (!option) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Shipping option "${subscription.shipping_option_id}" was not found`
        )
      }
      const shippingAmount = option.calculated_price?.calculated_amount
      if (typeof shippingAmount !== "number" || !Number.isFinite(shippingAmount)) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Shipping option "${option.id}" has no calculated price for currency "${currency_code}"`
        )
      }
      shippingMethods.push({
        name: option.name,
        shipping_option_id: option.id,
        amount: shippingAmount,
        is_tax_inclusive: Boolean(
          option.calculated_price?.is_calculated_price_tax_inclusive
        ),
        ...(option.data ? { data: option.data } : {}),
      })
    }

    const cleanMetadata: Record<string, string> = {
      is_subscription: "true",
      subscription_id: subscription.id,
      subscription_cycle_id: cycle.id,
      subscription_plan_id: plan.id,
      billing_mode,
    }

    const orderWorkflowInput: Record<string, unknown> = {
      region_id: subscription.region_id ?? undefined,
      customer_id: subscription.customer_id ?? undefined,
      email: input.customer_email ?? undefined,
      sales_channel_id: subscription.sales_channel_id ?? undefined,
      currency_code,
      status: OrderStatus.DRAFT,
      is_draft_order: true,
      no_notification: true,
      items: input.items,
      metadata: cleanMetadata,
    }

    if (input.shipping_address) {
      orderWorkflowInput.shipping_address = input.shipping_address
    }
    if (input.billing_address) {
      orderWorkflowInput.billing_address = input.billing_address
    }
    if (shippingMethods.length > 0) {
      orderWorkflowInput.shipping_methods = shippingMethods
    }

    const { result: created } = await createOrderWorkflow(container).run({
      input: orderWorkflowInput as any,
    })

    const freshOrder = (await fetchOrderById(container, created.id)) ?? created
    const amount = computeFallbackOrderTotal(freshOrder, input.items)

    return new StepResponse(
      {
        draft_order: freshOrder,
        amount,
        currency_code: freshOrder.currency_code ?? currency_code,
      },
      freshOrder.id
    )
  },
  async (createdOrderId, { container }) => {
    if (!createdOrderId) {
      return
    }
    try {
      await deleteDraftOrdersWorkflow(container).run({
        input: { order_ids: [createdOrderId] },
      })
    } catch {
      const orderModule = container.resolve(Modules.ORDER)
      await orderModule.deleteOrders([createdOrderId]).catch(() => void 0)
    }
  }
)
