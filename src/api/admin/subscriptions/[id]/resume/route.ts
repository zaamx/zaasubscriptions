import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runAdminSubscriptionTransition } from "../../../../helpers"
import type { AdminResumeSubscriptionType } from "../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<AdminResumeSubscriptionType>,
  res: MedusaResponse
) {
  return runAdminSubscriptionTransition(req, res, "resume")
}
