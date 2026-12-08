import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runAdminSubscriptionTransition } from "../../../../helpers"
import type { SubscriptionActionReasonType } from "../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<SubscriptionActionReasonType>,
  res: MedusaResponse
) {
  return runAdminSubscriptionTransition(req, res, "skip_cycle")
}
