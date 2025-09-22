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
    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    const previous = await subscriptionModuleService.retrieveSubscription(
      subscription_id
    )

    const subscription = await subscriptionModuleService.recordNewSubscriptionOrder(
      subscription_id
    )

    return new StepResponse(
      {
        subscription,
      },
      {
        prev_data: previous,
      }
    )
  },
  async (payload, { container }) => {
    const prev_data = payload?.prev_data

    if (!prev_data) {
      return
    }

    const subscriptionModuleService: SubscriptionModuleService =
      container.resolve(SUBSCRIPTION_MODULE)

    await subscriptionModuleService.updateSubscriptions({
      id: prev_data.id,
      last_order_date: prev_data.last_order_date,
      next_order_date: prev_data.next_order_date,
    })
  }
)

export default updateSubscriptionStep
