import { 
    AuthenticatedMedusaRequest, 
    MedusaResponse
  } from "@medusajs/framework";
  import SubscriptionModuleService from "../../../../../../modules/zaa-subscriptions/service";
  import { 
    SUBSCRIPTION_MODULE
  } from "../../../../../../modules/zaa-subscriptions";
import { 
  SubscriptionStatus, 
  SubscriptionInterval, 
  SubscriptionItemInput
} from "../../../../../../modules/zaa-subscriptions/types";

type UpdateSubscriptionInput = {
  status?: SubscriptionStatus
  interval?: SubscriptionInterval
  period?: number
  subscription_date?: Date
  last_order_date?: Date
  next_order_date?: Date | null
  expiration_date?: Date
  metadata?: Record<string, unknown>
  items?: SubscriptionItemInput[]
}

  export const DELETE = async (
    req: AuthenticatedMedusaRequest,
    res: MedusaResponse
  ) => {
    const subscriptionModuleService: SubscriptionModuleService =
      req.scope.resolve(SUBSCRIPTION_MODULE)
  
    const subscription = await subscriptionModuleService
      .cancelSubscriptions(
        req.params.id
      )
  
    res.json({
      subscription
    })
  }

  export const GET = async (
    req: AuthenticatedMedusaRequest,
    res: MedusaResponse
  ) => {
    const subscriptionModuleService: SubscriptionModuleService =
      req.scope.resolve(SUBSCRIPTION_MODULE)

    const subscription = await subscriptionModuleService
      .getSubscription(
        req.params.id
      )
    // console.log('subscription', JSON.stringify(subscription, null, 2))

    res.json({
      subscription
    })
  }

  export const PUT = async (
    req: AuthenticatedMedusaRequest,
    res: MedusaResponse
  ) => {
    const subscriptionModuleService: SubscriptionModuleService =
      req.scope.resolve(SUBSCRIPTION_MODULE)
    const subscription = await subscriptionModuleService
      .updateSubscription(
        req.params.id,
        req.body as UpdateSubscriptionInput
      )

    res.json({
      subscription
    })
  }
