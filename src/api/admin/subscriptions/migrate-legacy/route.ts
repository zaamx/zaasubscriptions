import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { migrateLegacySubscriptionsWorkflow } from "../../../../workflows"
import type { AdminMigrateLegacySubscriptionsType } from "../../../middlewares"

export async function POST(
  req: AuthenticatedMedusaRequest<AdminMigrateLegacySubscriptionsType>,
  res: MedusaResponse
) {
  const { result } = await migrateLegacySubscriptionsWorkflow(req.scope).run({
    input: {
      dry_run: req.validatedBody?.dry_run,
      default_billing_mode: req.validatedBody?.default_billing_mode,
    },
  })

  return res.status(200).json(result)
}
