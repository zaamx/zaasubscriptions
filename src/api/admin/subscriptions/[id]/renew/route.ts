import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework"
import createSubscriptionOrderWorkflow from "../../../../../workflows/create-subscription-order"

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const logger = req.scope.resolve("logger")
  const subscription_id = req.params.id

  logger.info(`[renew] ▶ Iniciando renovación manual para subscription ${subscription_id}`)

  try {
    const { result } = await createSubscriptionOrderWorkflow(req.scope).run({
      input: { subscription_id },
    })

    logger.info(`[renew] ✅ Orden creada: ${result.order?.id} para subscription ${subscription_id}`)
    res.json({ order: result.order })
  } catch (error) {
    logger.error(`[renew] ❌ Error renovando subscription ${subscription_id}`)
    logger.error(`[renew]    Tipo:    ${error?.type || error?.name || "desconocido"}`)
    logger.error(`[renew]    Mensaje: ${error?.message}`)
    if (error?.stack) {
      logger.error(`[renew]    Stack:\n${error.stack}`)
    }
    throw error
  }
}
