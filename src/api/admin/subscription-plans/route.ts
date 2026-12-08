import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createSubscriptionPlanWorkflow } from "../../../workflows"
import type { AdminCreateSubscriptionPlanType } from "../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const filters = { ...(req.filterableFields ?? {}) } as Record<
    string,
    unknown
  >

  const searchQuery =
    typeof filters.q === "string" && filters.q.trim().length > 0
      ? filters.q.trim()
      : null
  delete filters.q

  if (searchQuery) {
    filters.$or = [
      { name: { $ilike: `%${searchQuery}%` } },
      { code: { $ilike: `%${searchQuery}%` } },
    ]
  }

  const { data, metadata } = await query.graph({
    entity: "subscription_plan",
    filters,
    ...req.queryConfig,
  })

  return res.status(200).json({
    subscription_plans: data,
    count: metadata?.count ?? data.length,
    offset: req.queryConfig.pagination?.skip ?? 0,
    limit: req.queryConfig.pagination?.take ?? 20,
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest<AdminCreateSubscriptionPlanType>,
  res: MedusaResponse
) {
  const { result } = await createSubscriptionPlanWorkflow(req.scope).run({
    input: req.validatedBody,
  })

  return res.status(200).json({
    subscription_plan: result,
  })
}
