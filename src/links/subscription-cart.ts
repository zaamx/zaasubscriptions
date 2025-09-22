import { defineLink } from "@medusajs/framework/utils"
import SubscriptionModule from "../modules/zaa-subscriptions"
import CartModule from "@medusajs/medusa/cart"

/**
 * Link subscriptions to their source cart so renewal workflows can reuse
 * checkout context (addresses, shipping, etc.).
 */
export default defineLink(
  SubscriptionModule.linkable.subscription,
  CartModule.linkable.cart
)
