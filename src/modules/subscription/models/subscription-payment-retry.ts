import { model } from "@medusajs/framework/utils"
import { RetryStatus } from "../types"
import Subscription from "./subscription"
import SubscriptionCycle from "./subscription-cycle"

const SubscriptionPaymentRetry = model
  .define("subscription_payment_retry", {
    id: model.id().primaryKey(),
    attempt_number: model.number().default(1),
    status: model.enum(RetryStatus).default(RetryStatus.PENDING),
    scheduled_for: model.dateTime(),
    attempted_at: model.dateTime().nullable(),
    error_code: model.text().nullable(),
    error_message: model.text().nullable(),
    metadata: model.json().nullable(),
    subscription: model.belongsTo(() => Subscription, {
      mappedBy: "payment_retries",
    }),
    cycle: model
      .belongsTo(() => SubscriptionCycle, {
        mappedBy: "payment_retries",
      })
      .nullable(),
  })
  .indexes([
    {
      name: "IDX_subscription_payment_retry_status_scheduled",
      on: ["status", "scheduled_for"],
      where: "deleted_at IS NULL",
    },
  ])

export default SubscriptionPaymentRetry
