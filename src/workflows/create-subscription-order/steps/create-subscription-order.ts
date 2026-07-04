import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import {
  IOrderModuleService,
  LinkDefinition,
  PaymentCollectionDTO,
  OrderDTO,
} from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { createOrderWorkflow } from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../../modules/zaa-subscriptions"
import {
  SubscriptionData,
  SubscriptionItemInput,
} from "../../../modules/zaa-subscriptions/types"

export type SubscriptionOrderItem = SubscriptionItemInput & {
  metadata?: Record<string, unknown> | string | null
}

type StepInput = {
  subscription: SubscriptionData
  originalOrder: OrderDTO
  payment_collection: PaymentCollectionDTO
  items: SubscriptionOrderItem[]
}

const parseMetadata = (
  metadata: Record<string, unknown> | string | null | undefined
): Record<string, unknown> | undefined => {
  if (!metadata) return undefined
  if (typeof metadata === "string") {
    try {
      return JSON.parse(metadata)
    } catch {
      return { raw: metadata }
    }
  }
  return metadata
}

function getOrderData({
  subscription,
  originalOrder,
  items,
}: Pick<StepInput, "subscription" | "originalOrder" | "items">) {
  return {
    region_id: originalOrder.region_id,
    customer_id: originalOrder.customer_id,
    sales_channel_id: originalOrder.sales_channel_id,
    email: originalOrder.email,
    currency_code: originalOrder.currency_code,
    shipping_address: originalOrder.shipping_address
      ? { ...originalOrder.shipping_address, id: null }
      : undefined,
    billing_address: originalOrder.billing_address
      ? { ...originalOrder.billing_address, id: null }
      : undefined,
    items: items.map((item) => ({
      title: item.title,
      variant_id: item.variant_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      metadata: parseMetadata(item.metadata) ?? {},
    })),
    shipping_methods: (originalOrder.shipping_methods || []).map((method) => ({
      name: method.name,
      amount: method.amount,
      is_tax_inclusive: method.is_tax_inclusive,
      shipping_option_id: method.shipping_option_id,
      data: method.data,
      tax_lines: (method.tax_lines || []).map((taxLine) => ({
        description: taxLine.description,
        tax_rate_id: taxLine.tax_rate_id,
        code: taxLine.code,
        rate: taxLine.rate,
        provider_id: taxLine.provider_id,
      })),
      adjustments: (method.adjustments || []).map((adjustment) => ({
        code: adjustment.code,
        amount: adjustment.amount,
        description: adjustment.description,
        promotion_id: adjustment.promotion_id,
        provider_id: adjustment.provider_id,
      })),
    })),
    metadata: {
      ...(originalOrder.metadata ?? {}),
      subscription_id: subscription.id,
    },
  }
}

const createSubscriptionOrderStep = createStep<
  StepInput,
  { order: OrderDTO; linkDefs: LinkDefinition[] },
  { order: OrderDTO }
>(
  "create-subscription-order",
  async (
    { subscription, originalOrder, payment_collection, items }: StepInput,
    { container, context }
  ) => {
    const logger = container.resolve("logger")

    logger.info(`[create-subscription-order] Subscription: ${subscription.id}`)
    logger.info(`[create-subscription-order] Orden original: ${originalOrder.id}`)
    logger.info(`[create-subscription-order] Payment collection: ${payment_collection.id}`)
    logger.info(`[create-subscription-order] Items: ${items.length} (${items.map(i => `${i.title} x${i.quantity}`).join(", ")})`)
    logger.info(`[create-subscription-order] Region: ${originalOrder.region_id} | Currency: ${originalOrder.currency_code} | Customer: ${originalOrder.customer_id}`)

    const linkDefs: LinkDefinition[] = []

    logger.info(`[create-subscription-order] Creando orden con createOrderWorkflow...`)

    const { result: order } = await createOrderWorkflow(container).run({
      input: getOrderData({ subscription, originalOrder, items }),
      context,
    })

    logger.info(`[create-subscription-order] ✅ Orden creada: ${order.id}`)

    linkDefs.push(
      {
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: payment_collection.id },
      },
      {
        [SUBSCRIPTION_MODULE]: { subscription_id: subscription.id },
        [Modules.ORDER]: { order_id: order.id },
      }
    )

    logger.info(`[create-subscription-order] Links preparados: order↔payment_collection, subscription↔order`)

    return new StepResponse({ order, linkDefs }, { order })
  },
  async (payload, { container }) => {
    if (!payload?.order) return
    const logger = container.resolve("logger")
    logger.warn(`[create-subscription-order] ↩ Compensación: cancelando orden ${payload.order.id}`)
    const orderModuleService: IOrderModuleService = container.resolve(Modules.ORDER)
    await orderModuleService.cancel(payload.order.id)
  }
)

export default createSubscriptionOrderStep
