import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework"
import moment from "moment"
import { SUBSCRIPTION_MODULE } from "../../../../modules/zaa-subscriptions"
import SubscriptionModuleService from "../../../../modules/zaa-subscriptions/service"
import { SubscriptionStatus } from "../../../../modules/zaa-subscriptions/types"
import createSubscriptionOrderWorkflow from "../../../../workflows/create-subscription-order"

const PAGE_SIZE = 20

export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const subscriptionModuleService: SubscriptionModuleService =
    req.scope.resolve(SUBSCRIPTION_MODULE)
  const logger = req.scope.resolve("logger")

  const beginningToday = moment().startOf("day").toDate()
  const endToday = moment().endOf("day").toDate()

  let page = 0
  let pagesCount = 0
  let processed = 0
  let succeeded = 0
  const failed: { subscription_id: string; error: string }[] = []

  do {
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
        processed++
        try {
          await createSubscriptionOrderWorkflow(req.scope).run({
            input: { subscription_id: subscription.id },
          })
          succeeded++
          logger.info(`[process-daily] Renewed subscription ${subscription.id}`)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          failed.push({ subscription_id: subscription.id, error: message })
          logger.error(
            `[process-daily] Failed to renew subscription ${subscription.id}: ${message}`
          )
        }
      })
    )

    if (!pagesCount) {
      pagesCount = Math.ceil(count / PAGE_SIZE) || 0
    }

    page++
  } while (page < pagesCount)

  res.json({
    processed,
    succeeded,
    failed_count: failed.length,
    failed,
  })
}
