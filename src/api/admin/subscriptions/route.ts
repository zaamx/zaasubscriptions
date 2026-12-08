import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ActorType } from "../../../modules/subscription/types"
import { createSubscriptionsWorkflow } from "../../../workflows"
import type { AdminCreateSubscriptionsType } from "../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data, metadata } = await query.graph({
    entity: "subscription",
    filters: req.filterableFields,
    ...req.queryConfig,
  })

  return res.status(200).json({
    subscriptions: data,
    count: metadata?.count ?? data.length,
    offset: req.queryConfig.pagination?.skip ?? 0,
    limit: req.queryConfig.pagination?.take ?? 20,
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest<AdminCreateSubscriptionsType>,
  res: MedusaResponse
) {
  const { result } = await createSubscriptionsWorkflow(req.scope).run({
    input: {
      ...req.validatedBody,
      created_by_actor_type: ActorType.ADMIN,
      created_by_actor_id: req.auth_context.actor_id,
    },
  })

  return res.status(200).json({
    subscriptions: result.subscriptions,
    draft_orders: result.draft_orders,
  })
}
