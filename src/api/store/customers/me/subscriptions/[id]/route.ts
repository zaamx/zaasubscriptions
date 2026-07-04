import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework"
import { MedusaError } from "@medusajs/framework/utils"
import SubscriptionModuleService from "../../../../../../modules/zaa-subscriptions/service"
import { SUBSCRIPTION_MODULE } from "../../../../../../modules/zaa-subscriptions"
import {
  SubscriptionStatus,
  SubscriptionInterval,
  SubscriptionItemInput,
} from "../../../../../../modules/zaa-subscriptions/types"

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

const verifyOwnership = async (
  req: AuthenticatedMedusaRequest,
  subscription_id: string
) => {
  const customer_id = req.auth_context.actor_id
  const query = req.scope.resolve("query")

  const { data: [customer] } = await query.graph({
    entity: "customer",
    fields: ["subscriptions.*"],
    filters: { id: customer_id },
  })

  const owned = (customer?.subscriptions || []).some(
    (s: { id: string }) => s.id === subscription_id
  )

  if (!owned) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Subscription does not belong to this customer"
    )
  }
}

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  await verifyOwnership(req, req.params.id)

  const subscriptionModuleService: SubscriptionModuleService =
    req.scope.resolve(SUBSCRIPTION_MODULE)

  const subscription = await subscriptionModuleService.getSubscription(req.params.id)

  res.json({ subscription })
}

export const PUT = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  await verifyOwnership(req, req.params.id)

  const subscriptionModuleService: SubscriptionModuleService =
    req.scope.resolve(SUBSCRIPTION_MODULE)

  const subscription = await subscriptionModuleService.updateSubscription(
    req.params.id,
    req.body as UpdateSubscriptionInput
  )

  res.json({ subscription })
}

export const DELETE = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  await verifyOwnership(req, req.params.id)

  const subscriptionModuleService: SubscriptionModuleService =
    req.scope.resolve(SUBSCRIPTION_MODULE)

  const subscription = await subscriptionModuleService.cancelSubscriptions(req.params.id)

  res.json({ subscription })
}
