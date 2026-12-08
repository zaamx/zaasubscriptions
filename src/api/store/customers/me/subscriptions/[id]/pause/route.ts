import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runStoreSubscriptionTransition } from "../../../../../../helpers"
import type { StorePauseSubscriptionType } from "../../../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<StorePauseSubscriptionType>,
  res: MedusaResponse
) {
  return runStoreSubscriptionTransition(req, res, "pause")
}
