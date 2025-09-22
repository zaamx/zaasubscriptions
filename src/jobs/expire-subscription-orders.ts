import { MedusaContainer } from "@medusajs/framework/types"
import moment from "moment"
import SubscriptionModuleService from "../modules/zaa-subscriptions/service"
import { SUBSCRIPTION_MODULE } from "../modules/zaa-subscriptions"
import { SubscriptionStatus } from "../modules/zaa-subscriptions/types"

const PAGE_SIZE = 20

export default async function expireSubscriptionOrdersJob(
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
          expiration_date: {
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

    if (subscriptions.length) {
      const subscriptionIds = subscriptions.map((subscription) => subscription.id)

      await subscriptionModuleService.expireSubscription(subscriptionIds)

      logger.info(`Expired subscriptions: ${subscriptionIds.join(", ")}`)
    }

    if (!pagesCount) {
      pagesCount = Math.ceil(count / PAGE_SIZE) || 0
    }

    page += 1
  } while (page < pagesCount)
}

export const config = {
  name: "expire-subscriptions",
  schedule: "30 1 * * *", // every day at 01:30 AM
}
