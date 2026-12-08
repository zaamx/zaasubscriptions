import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ActorType } from "../../../../../modules/subscription/types"
import { createSubscriptionsWorkflow } from "../../../../../workflows"
import { resolveStoreSalesChannelId } from "../../../../helpers"
import type { StoreCreateSubscriptionsType } from "../../../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data, metadata } = await query.graph({
    entity: "subscription",
    filters: {
      ...req.filterableFields,
      customer_id: req.auth_context.actor_id,
    },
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
  req: AuthenticatedMedusaRequest<StoreCreateSubscriptionsType>,
  res: MedusaResponse
) {
  const customerId = req.auth_context.actor_id
  const salesChannelId = await resolveStoreSalesChannelId(req)

  const { result } = await createSubscriptionsWorkflow(req.scope).run({
    input: {
      ...req.validatedBody,
      customer_id: customerId,
      created_by_actor_type: ActorType.CUSTOMER,
      created_by_actor_id: customerId,
      sales_channel_id: salesChannelId,
    },
  })

  return res.status(200).json({
    subscriptions: result.subscriptions,
    draft_orders: result.draft_orders,
  })
}
