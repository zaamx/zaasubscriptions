import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import {
  CartWorkflowDTO,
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
  cart: CartWorkflowDTO
  payment_collection: PaymentCollectionDTO
  items: SubscriptionOrderItem[]
}

const parseMetadata = (
  metadata: Record<string, unknown> | string | null | undefined
): Record<string, unknown> | undefined => {
  if (!metadata) {
    return undefined
  }

  if (typeof metadata === "string") {
    try {
      return JSON.parse(metadata)
    } catch (error) {
      return { raw: metadata }
    }
  }

  return metadata
}

function getOrderData({
  subscription,
  cart,
  items,
}: Pick<StepInput, "subscription" | "cart" | "items">) {
  return {
    region_id: cart.region_id,
    customer_id: cart.customer_id,
    sales_channel_id: cart.sales_channel_id,
    email: cart.email,
    currency_code: cart.currency_code,
    shipping_address: cart.shipping_address
      ? {
          ...cart.shipping_address,
          id: null,
        }
      : undefined,
    billing_address: cart.billing_address
      ? {
          ...cart.billing_address,
          id: null,
        }
      : undefined,
    items: items.map((item) => ({
      title: item.title,
      variant_id: item.variant_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      metadata: parseMetadata(item.metadata) ?? {},
    })),
    shipping_methods: (cart.shipping_methods || []).map((method) => ({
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
      ...(cart.metadata ?? {}),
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
  async ({ subscription, cart, payment_collection, items }: StepInput, { container, context }) => {
    const linkDefs: LinkDefinition[] = []

    const { result: order } = await createOrderWorkflow(container).run({
      input: getOrderData({ subscription, cart, items }),
      context,
    })

    linkDefs.push(
      {
        [Modules.ORDER]: {
          order_id: order.id,
        },
        [Modules.PAYMENT]: {
          payment_collection_id: payment_collection.id,
        },
      },
      {
        [SUBSCRIPTION_MODULE]: {
          subscription_id: subscription.id,
        },
        [Modules.ORDER]: {
          order_id: order.id,
        },
      }
    )

    return new StepResponse(
      {
        order,
        linkDefs,
      },
      {
        order,
      }
    )
  },
  async (payload, { container }) => {
    const order = payload?.order

    if (!order) {
      return
    }

    const orderModuleService: IOrderModuleService = container.resolve(
      Modules.ORDER
    )

    await orderModuleService.cancel(order.id)
  }
)

export default createSubscriptionOrderStep
