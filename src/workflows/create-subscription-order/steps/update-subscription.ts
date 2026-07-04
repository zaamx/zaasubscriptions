import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/zaa-subscriptions"
import SubscriptionModuleService from "../../../modules/zaa-subscriptions/service"
import { SubscriptionData } from "../../../modules/zaa-subscriptions/types"

type StepInput = {
  subscription_id: string
}

const updateSubscriptionStep = createStep<
  StepInput,
  { subscription: SubscriptionData },
  { prev_data: SubscriptionData }
>(
  "update-subscription",
  async ({ subscription_id }: StepInput, { container }) => {
    const logger = container.resolve("logger")
    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    logger.info(`[update-subscription] Registrando nueva orden para subscription ${subscription_id}`)

    const previous = await subscriptionModuleService.retrieveSubscription(subscription_id)
    logger.info(`[update-subscription] next_order_date anterior: ${previous.next_order_date}`)

    const subscription = await subscriptionModuleService.recordNewSubscriptionOrder(subscription_id)

    logger.info(`[update-subscription] ✅ Actualizado — last_order_date: ${subscription.last_order_date} | next_order_date: ${subscription.next_order_date}`)

    return new StepResponse(
      { subscription },
      { prev_data: previous }
    )
  },
  async (payload, { container }) => {
    const prev_data = payload?.prev_data
    if (!prev_data) return

    const logger = container.resolve("logger")
    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    logger.warn(`[update-subscription] ↩ Compensación: restaurando fechas de subscription ${prev_data.id}`)
    await subscriptionModuleService.updateSubscriptions({
      id: prev_data.id,
      last_order_date: prev_data.last_order_date,
      next_order_date: prev_data.next_order_date,
    })
  }
)

export default updateSubscriptionStep
