import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { generateCustomerSubscriptionDraftWorkflow } from "../../../../../../../workflows"
import type { StoreGenerateDraftType } from "../../../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<StoreGenerateDraftType>,
  res: MedusaResponse
) {
  const { result } = await generateCustomerSubscriptionDraftWorkflow(
    req.scope
  ).run({
    input: {
      subscription_id: req.params.id,
      customer_id: req.auth_context.actor_id,
      trigger: "manual_early",
    },
  })

  return res.status(200).json({
    cycle: result.cycle,
    draft_order: result.draft_order,
    already_existed: result.already_existed,
  })
}
