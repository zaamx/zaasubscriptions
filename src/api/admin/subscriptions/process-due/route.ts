import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { runProcessDueSubscriptions } from "../../../../jobs/process-due-subscriptions"
import type { AdminProcessDueSubscriptionsType } from "../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<AdminProcessDueSubscriptionsType>,
  res: MedusaResponse
) {
  const result = await runProcessDueSubscriptions(req.scope, {
    now: req.validatedBody?.now ?? undefined,
    page_size: req.validatedBody?.page_size,
  })

  return res.status(200).json(result)
}
