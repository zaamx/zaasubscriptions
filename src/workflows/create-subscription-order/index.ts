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
import { SubscriptionData } from "../../modules/zaa-subscriptions/types"
import createSubscriptionOrderStep from "./steps/create-subscription-order"
import updateSubscriptionStep from "./steps/update-subscription"
import { getPaymentMethodStep } from "./steps/get-payment-method"

const DEFAULT_PROVIDER_ID = "pp_stripe_stripe"

type WorkflowInput = {
  subscription: SubscriptionData
}

const createSubscriptionOrderWorkflow = createWorkflow(
  "create-subscription-order",
  (input: WorkflowInput) => {
    const { data: subscriptions } = useQueryGraphStep({
      entity: "subscription",
      fields: [
        "*",
        "items.*",
        "cart.*",
        "cart.customer.*",
        "cart.customer.account_holder.*",
        "cart.shipping_methods.*",
        "cart.shipping_methods.tax_lines.*",
        "cart.shipping_methods.adjustments.*",
        "cart.payment_collection.*",
        "cart.payment_collection.payment_sessions.*",
      ],
      filters: {
        id: input.subscription.id,
      },
      options: {
        throwIfKeyNotFound: true,
      },
    })

    const subscriptionRecord = transform({ subscriptions }, (data) => {
      if (!data.subscriptions?.length) {
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          `Subscription ${input.subscription.id} was not found`
        )
      }

      return data.subscriptions[0]
    })

    const cart = transform({ subscription: subscriptionRecord }, (data) => {
      if (!data.subscription.cart) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Subscription is not linked to a source cart"
        )
      }

      return data.subscription.cart
    })

    const orderItems = transform({ subscription: subscriptionRecord }, (data) => {
      if (!data.subscription.items?.length) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Subscription does not have any items configured"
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

    const paymentCollectionData = transform(
      {
        subscription: subscriptionRecord,
        cart,
      },
      (data) => {
        const shippingTotal = (data.cart.shipping_methods || []).reduce(
          (total, method) => total + (method.amount ?? 0),
          0
        )

        const itemsTotal = (data.subscription.items || []).reduce(
          (total, item) => total + item.unit_price * item.quantity,
          0
        )

        if (!data.cart.currency_code) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Source cart is missing currency configuration"
          )
        }

        return {
          currency_code: data.cart.currency_code,
          amount: itemsTotal + shippingTotal,
          metadata: {
            ...(data.cart.payment_collection?.metadata ?? {}),
            subscription_id: data.subscription.id,
          },
        }
      }
    )

    const payment_collection = createPaymentCollectionsStep([
      paymentCollectionData,
    ])[0]

    const providerId = transform({ subscription: subscriptionRecord }, (data) => {
      return (
        (data.subscription.metadata?.payment_provider_id as string | undefined) ||
        data.subscription.cart?.payment_collection?.payment_sessions?.[0]
          ?.provider_id ||
        DEFAULT_PROVIDER_ID
      )
    })

    const customerForPayment = transform({ subscription: subscriptionRecord }, (data) => {
      const customer = data.subscription.cart?.customer

      if (!customer) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Subscription cart is not linked to a customer"
        )
      }

      if (!customer.account_holder) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Customer does not have a saved payment account holder"
        )
      }

      return customer
    })

    const defaultPaymentMethod = getPaymentMethodStep({
      customer: customerForPayment,
      provider_id: providerId,
    })

    const paymentSessionData = transform(
      {
        payment_collection,
        subscription: subscriptionRecord,
        defaultPaymentMethod,
        provider_id: providerId,
      },
      (data) => ({
        payment_collection_id: data.payment_collection.id,
        provider_id: data.provider_id,
        customer_id: data.subscription.cart.customer.id,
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

    const { order, linkDefs } = createSubscriptionOrderStep({
      subscription: subscriptionRecord,
      cart,
      payment_collection,
      items: orderItems,
    })

    createRemoteLinkStep(linkDefs)

    capturePaymentStep({
      payment_id: payment.id,
      amount: payment.amount,
    })

    updateSubscriptionStep({
      subscription_id: input.subscription.id,
    })

    return new WorkflowResponse({
      order,
    })
  }
)

export default createSubscriptionOrderWorkflow
