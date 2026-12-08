import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { ActorType } from "../../../../modules/subscription/types"
import { updateSubscriptionWorkflow } from "../../../../workflows"
import type { AdminUpdateSubscriptionType } from "../../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "subscription",
    filters: { id: req.params.id },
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
  req: AuthenticatedMedusaRequest<AdminUpdateSubscriptionType>,
  res: MedusaResponse
) {
  const { result } = await updateSubscriptionWorkflow(req.scope).run({
    input: {
      id: req.params.id,
      actor_type: ActorType.ADMIN,
      ...req.validatedBody,
    },
  })

  return res.status(200).json({
    subscription: result,
  })
}
