import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { ActorType } from "../../../../../../modules/subscription/types"
import { updateSubscriptionWorkflow } from "../../../../../../workflows"
import { runStoreSubscriptionTransition } from "../../../../../helpers"
import type {
  StoreCancelSubscriptionQueryType,
  StoreCancelSubscriptionType,
  StoreUpdateSubscriptionType,
} from "../../../../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "subscription",
    filters: {
      id: req.params.id,
      customer_id: req.auth_context.actor_id,
    },
    ...req.queryConfig,
  })

  if (!data?.length) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Subscription "${req.params.id}" not found`
    )
  }

  return res.status(200).json({
    subscription: data[0],
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest<StoreUpdateSubscriptionType>,
  res: MedusaResponse
) {
  const customerId = req.auth_context.actor_id

  const { result } = await updateSubscriptionWorkflow(req.scope).run({
    input: {
      id: req.params.id,
      customer_id: customerId,
      actor_type: ActorType.CUSTOMER,
      ...req.validatedBody,
    },
  })

  return res.status(200).json({
    subscription: result,
  })
}

export async function DELETE(
  req: AuthenticatedMedusaRequest<
    StoreCancelSubscriptionType,
    StoreCancelSubscriptionQueryType
  >,
  res: MedusaResponse
) {
  const cancelAtPeriodEnd =
    req.validatedBody?.cancel_at_period_end ??
    req.validatedQuery?.cancel_at_period_end
  const reason =
    req.validatedBody?.reason ?? req.validatedQuery?.reason ?? null

  return runStoreSubscriptionTransition(req, res, "cancel", {
    cancel_at_period_end: cancelAtPeriodEnd,
    reason,
  })
}
