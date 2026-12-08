import { defineLink } from "@medusajs/framework/utils"
import ProductModule from "@medusajs/medusa/product"
import SubscriptionModule from "../modules/subscription"

/**
 * 1:1 link between a Medusa Product and its ProductSubscriptionConfig.
 *
 * Link direction for createRemoteLinkStep / dismissRemoteLinkStep / link.create:
 *   {
 *     [Modules.PRODUCT]: { product_id },
 *     [SUBSCRIPTION_MODULE]: { product_subscription_config_id },
 *   }
 */
export default defineLink(
  ProductModule.linkable.product,
  SubscriptionModule.linkable.productSubscriptionConfig,
  {
    database: {
      table: "product_subscription_config_link",
    },
  }
)
