import { MedusaContainer } from "@medusajs/framework/types"
import moment from "moment"
import createSubscriptionOrderWorkflow from "../workflows/create-subscription-order"
import SubscriptionModuleService from "../modules/zaa-subscriptions/service"
import { SUBSCRIPTION_MODULE } from "../modules/zaa-subscriptions"
import { SubscriptionStatus } from "../modules/zaa-subscriptions/types"

const PAGE_SIZE = 20

export default async function createSubscriptionOrdersJob(
  container: MedusaContainer
) {
  const subscriptionModuleService: SubscriptionModuleService =
    container.resolve(SUBSCRIPTION_MODULE)
  const logger = container.resolve("logger")

  let page = 0
  let pagesCount = 0

  do {
    const beginningToday = moment(new Date())
      .startOf("day")
      .toDate()
    const endToday = moment(new Date())
      .endOf("day")
      .toDate()

    const [subscriptions, count] = await subscriptionModuleService
      .listAndCountSubscriptions(
        {
          next_order_date: {
            $gte: beginningToday,
            $lte: endToday,
          },
          status: SubscriptionStatus.ACTIVE,
        },
        {
          skip: page * PAGE_SIZE,
          take: PAGE_SIZE,
        }
      )

    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          const { result } = await createSubscriptionOrderWorkflow(container).run({
            input: {
              subscription_id: subscription.id,
            },
          })

          logger.info(
            `Created order ${result.order.id} for subscription ${subscription.id}`
          )
        } catch (error) {
          const currentMetadata = (subscription.metadata as Record<string, unknown>) || {}
          const retryCount = (currentMetadata.retry_count as number) || 0

          if (retryCount < 5) {
            const nextRetryDate = moment().add(1, "days").toDate()
            const nextRetryCount = retryCount + 1

            await subscriptionModuleService.updateSubscription(subscription.id, {
              next_order_date: nextRetryDate,
              metadata: {
                ...currentMetadata,
                retry_count: nextRetryCount,
              },
            })

            logger.info(
              `Payment failed for subscription ${subscription.id}. Scheduling retry ${nextRetryCount}/5 for ${nextRetryDate}`
            )
          } else {
            logger.error(
              `Failed to create order for subscription ${subscription.id}. Max retries reached.`,
              error
            )
          }
        }
      })
    )

    if (!pagesCount) {
      pagesCount = Math.ceil(count / PAGE_SIZE) || 0
    }

    page += 1
  } while (page < pagesCount)
}

export const config = {
  name: "create-subscription-orders",
  schedule: "0 1 * * *", // every day at 01:00 AM
}
