import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  deleteSubscriptionPlanWorkflow,
  updateSubscriptionPlanWorkflow,
} from "../../../../workflows"
import type { AdminUpdateSubscriptionPlanType } from "../../../middlewares"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "subscription_plan",
    filters: { id: req.params.id },
    ...req.queryConfig,
  })

  if (!data?.length) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Subscription plan "${req.params.id}" not found`
    )
  }

  return res.status(200).json({
    subscription_plan: data[0],
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest<AdminUpdateSubscriptionPlanType>,
  res: MedusaResponse
) {
  const { result } = await updateSubscriptionPlanWorkflow(req.scope).run({
    input: {
      id: req.params.id,
      ...req.validatedBody,
    },
  })

  return res.status(200).json({
    subscription_plan: result,
  })
}

export async function DELETE(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { result } = await deleteSubscriptionPlanWorkflow(req.scope).run({
    input: {
      id: req.params.id,
    },
  })

  return res.status(200).json({
    id: result.id,
    object: "subscription_plan",
    deleted: result.deleted,
  })
}
