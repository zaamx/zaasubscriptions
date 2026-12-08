import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runStoreSubscriptionTransition } from "../../../../../../helpers"
import type { StoreResumeSubscriptionType } from "../../../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<StoreResumeSubscriptionType>,
  res: MedusaResponse
) {
  return runStoreSubscriptionTransition(req, res, "resume")
}
