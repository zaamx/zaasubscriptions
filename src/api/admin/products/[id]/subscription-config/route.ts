import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { upsertProductSubscriptionConfigWorkflow } from "../../../../../workflows"
import type { AdminUpsertProductSubscriptionConfigType } from "../../../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_subscription_config",
    filters: { product_id: req.params.id },
    ...req.queryConfig,
  })

  return res.status(200).json({
    product_subscription_config: data?.[0] ?? null,
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest<AdminUpsertProductSubscriptionConfigType>,
  res: MedusaResponse
) {
  const { result } = await upsertProductSubscriptionConfigWorkflow(
    req.scope
  ).run({
    input: {
      product_id: req.params.id,
      ...req.validatedBody,
    },
  })

  return res.status(200).json({
    product_subscription_config: result,
  })
}
