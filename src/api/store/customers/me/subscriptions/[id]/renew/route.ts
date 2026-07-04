import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework"
import renewSubscriptionWorkflow from "../../../../../../../workflows/renew-subscription"

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const logger = req.scope.resolve("logger")
  const customer_id = req.auth_context.actor_id
  const subscription_id = req.params.id

  logger.info(`[store:renew] Customer ${customer_id} renovando subscription ${subscription_id}`)

  try {
    const { result } = await renewSubscriptionWorkflow(req.scope).run({
      input: { subscription_id, customer_id },
    })

    logger.info(`[store:renew] ✅ Orden creada: ${result.order?.id}`)
    res.json({ order: result.order })
  } catch (error) {
    logger.error(`[store:renew] ❌ Error: ${error?.message}`)
    throw error
  }
}
