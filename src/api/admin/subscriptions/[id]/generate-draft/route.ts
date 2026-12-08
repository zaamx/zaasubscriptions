import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { generateSubscriptionDraftWorkflow } from "../../../../../workflows"
import type { AdminGenerateDraftType } from "../../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<AdminGenerateDraftType>,
  res: MedusaResponse
) {
  const { result } = await generateSubscriptionDraftWorkflow(req.scope).run({
    input: {
      subscription_id: req.params.id,
      trigger: req.validatedBody?.trigger ?? "manual_early",
      ...(req.validatedBody?.force_cycle_key
        ? { force_cycle_key: req.validatedBody.force_cycle_key }
        : {}),
    },
  })

  return res.status(200).json({
    cycle: result.cycle,
    draft_order: result.draft_order,
    already_existed: result.already_existed,
  })
}
