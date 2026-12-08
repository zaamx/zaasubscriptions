import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runStoreSubscriptionTransition } from "../../../../../../helpers"
import type { StoreSkipCycleSubscriptionType } from "../../../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<StoreSkipCycleSubscriptionType>,
  res: MedusaResponse
) {
  return runStoreSubscriptionTransition(req, res, "skip_cycle")
}
