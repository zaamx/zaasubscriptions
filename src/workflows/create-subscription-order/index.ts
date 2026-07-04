import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import {
  useQueryGraphStep,
  createPaymentCollectionsStep,
  createPaymentSessionsWorkflow,
  authorizePaymentSessionStep,
  capturePaymentStep,
  createRemoteLinkStep,
} from "@medusajs/medusa/core-flows"
import { MedusaError } from "@medusajs/framework/utils"
import createSubscriptionOrderStep from "./steps/create-subscription-order"
import updateSubscriptionStep from "./steps/update-subscription"
import { getPaymentMethodStep } from "./steps/get-payment-method"
import { getCustomerAccountHolderStep } from "./steps/get-customer-account-holder"
import { reserveSubscriptionInventoryStep } from "./steps/reserve-subscription-inventory"

const DEFAULT_PROVIDER_ID = "pp_stripe_stripe"

type WorkflowInput = {
  subscription_id: string
}

const createSubscriptionOrderWorkflow = createWorkflow(
  "create-subscription-order",
  function (input: WorkflowInput) {
    // 1. Fetch subscription with items
    const { data: subscriptions } = useQueryGraphStep({
      entity: "subscription",
      fields: ["*", "items.*"],
      filters: { id: input.subscription_id },
      options: { throwIfKeyNotFound: true },
    })

    const subscriptionRecord = transform({ subscriptions }, (data) => {
      if (!data.subscriptions?.length) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          "[workflow:1] Subscription no encontrada en BD"
        )
      }
      return data.subscriptions[0]
    })

    // 2. Extract original order ID from subscription metadata
    const originalOrderId = transform({ subscription: subscriptionRecord }, (data) => {
      const orderId = (data.subscription.metadata as Record<string, unknown>)?.order_id as string
      if (!orderId) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "[workflow:2] Subscription no tiene order_id en metadata — no puede renovarse sin orden original"
        )
      }
      return orderId
    })

    // 3. Fetch original order — sin customer.account_holder (es link cross-módulo, no ORM relation)
    const { data: orders } = useQueryGraphStep({
      entity: "order",
      fields: [
        "*",
        "shipping_address.*",
        "billing_address.*",
        "shipping_methods.*",
        "shipping_methods.tax_lines.*",
        "shipping_methods.adjustments.*",
      ],
      filters: { id: originalOrderId },
    }).config({ name: "fetch-original-order" })

    const originalOrder = transform({ orders }, (data) => {
      if (!data.orders?.length) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          "[workflow:3] Orden original no encontrada en BD"
        )
      }
      return data.orders[0]
    })

    // 4. Fetch customer with account_holder via step (cross-module link)
    const customerId = transform(
      { originalOrder },
      (data) => data.originalOrder.customer_id as string
    )

    const customerWithAccountHolder = getCustomerAccountHolderStep({ customer_id: customerId })

    // 5. Build order items from subscription items
    const orderItems = transform({ subscription: subscriptionRecord }, (data) => {
      if (!data.subscription.items?.length) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "[workflow:6] Subscription no tiene items configurados"
        )
      }
      return data.subscription.items.map((item) => ({
        title: item.title,
        variant_id: item.variant_id,
        quantity: item.quantity,
        unit_price: item.unit_price,
        metadata: item.metadata,
      }))
    })

    // 6. Build payment collection — items total + shipping from original order
    const paymentCollectionData = transform(
      { subscription: subscriptionRecord, originalOrder },
      (data) => {
        const shippingTotal = (data.originalOrder.shipping_methods || []).reduce(
          (total, method) => total + (method.amount ?? 0),
          0
        )
        const itemsTotal = (data.subscription.items || []).reduce(
          (total, item) => total + item.unit_price * item.quantity,
          0
        )
        if (!data.originalOrder.currency_code) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "[workflow:7] Orden original no tiene currency_code"
          )
        }
        return {
          currency_code: data.originalOrder.currency_code,
          amount: itemsTotal + shippingTotal,
          metadata: { subscription_id: data.subscription.id },
        }
      }
    )

    const payment_collection = createPaymentCollectionsStep([paymentCollectionData])[0]

    // 7. Resolve payment provider
    const providerId = transform(
      { subscription: subscriptionRecord },
      (data) =>
        (data.subscription.metadata?.payment_provider_id as string | undefined) ||
        DEFAULT_PROVIDER_ID
    )

    // 8. Get saved payment method from Stripe via account_holder
    const defaultPaymentMethod = getPaymentMethodStep({
      customer: customerWithAccountHolder,
      provider_id: providerId,
    })

    // 9. Create off-session payment session
    const paymentSessionData = transform(
      { payment_collection, originalOrder, defaultPaymentMethod, provider_id: providerId },
      (data) => ({
        payment_collection_id: data.payment_collection.id,
        provider_id: data.provider_id,
        customer_id: data.originalOrder.customer_id,
        data: {
          payment_method: data.defaultPaymentMethod.id,
          off_session: true,
          confirm: true,
          capture_method: "automatic",
        },
      })
    )

    const paymentSession = createPaymentSessionsWorkflow.runAsStep({
      input: paymentSessionData,
    })

    const payment = authorizePaymentSessionStep({
      id: paymentSession.id,
      context: paymentSession.context,
    })

    // 10. Create the renewal order using original order as template
    const { order, linkDefs } = createSubscriptionOrderStep({
      subscription: subscriptionRecord,
      originalOrder,
      payment_collection,
      items: orderItems,
    })

    createRemoteLinkStep(linkDefs)

    capturePaymentStep({
      payment_id: payment.id,
      amount: payment.amount,
    })

    // 11. Reserve inventory for the new order
    const shippingOptionId = transform({ originalOrder }, (data) => {
      return (data.originalOrder.shipping_methods || [])[0]?.shipping_option_id as string | undefined
    })

    reserveSubscriptionInventoryStep({
      order,
      shippingOptionId,
    })

    // 12. Advance subscription dates to next cycle
    updateSubscriptionStep({
      subscription_id: input.subscription_id,
    })

    return new WorkflowResponse({ order })
  }
)

export default createSubscriptionOrderWorkflow
