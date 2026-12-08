import { defineLink } from "@medusajs/framework/utils"
import OrderModule from "@medusajs/medusa/order"
import SubscriptionModule from "../modules/subscription"

/**
 * One-to-many link associating a Subscription with its generated Orders
 * (with extra column `cycle_id` referencing the billing cycle).
 *
 * Link direction for createRemoteLinkStep / dismissRemoteLinkStep / link.create:
 *   {
 *     [SUBSCRIPTION_MODULE]: { subscription_id },
 *     [Modules.ORDER]: { order_id },
 *     data: { cycle_id },
 *   }
 */
export default defineLink(
  SubscriptionModule.linkable.subscription,
  {
    linkable: OrderModule.linkable.order,
    isList: true,
  },
  {
    database: {
      table: "subscription_order",
      extraColumns: {
        cycle_id: {
          type: "text",
          nullable: true,
        },
      },
    },
  }
)
