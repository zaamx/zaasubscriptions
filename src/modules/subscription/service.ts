import { MedusaService } from "@medusajs/framework/utils"
import ProductSubscriptionConfig from "./models/product-subscription-config"
import Subscription from "./models/subscription"
import SubscriptionCycle from "./models/subscription-cycle"
import SubscriptionItem from "./models/subscription-item"
import SubscriptionPaymentRetry from "./models/subscription-payment-retry"
import SubscriptionPlan from "./models/subscription-plan"

class SubscriptionModuleService extends MedusaService({
  ProductSubscriptionConfig,
  SubscriptionPlan,
  Subscription,
  SubscriptionItem,
  SubscriptionCycle,
  SubscriptionPaymentRetry,
}) {}

export default SubscriptionModuleService
