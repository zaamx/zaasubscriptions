import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runAdminSubscriptionTransition } from "../../../../helpers"
import type { AdminCancelSubscriptionType } from "../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<AdminCancelSubscriptionType>,
  res: MedusaResponse
) {
  return runAdminSubscriptionTransition(req, res, "cancel")
}
