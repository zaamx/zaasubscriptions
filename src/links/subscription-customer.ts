import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"
import SubscriptionModule from "../modules/subscription"

/**
 * Many-to-one link associating multiple Subscriptions with a Customer.
 *
 * Link direction for createRemoteLinkStep / dismissRemoteLinkStep / link.create:
 *   {
 *     [SUBSCRIPTION_MODULE]: { subscription_id },
 *     [Modules.CUSTOMER]: { customer_id },
 *   }
 */
export default defineLink(
  {
    linkable: SubscriptionModule.linkable.subscription,
    isList: true,
  },
  CustomerModule.linkable.customer,
  {
    database: {
      table: "subscription_customer",
    },
  }
)
