import { model } from "@medusajs/framework/utils"
import { CycleStatus } from "../types"
import Subscription from "./subscription"
import SubscriptionPaymentRetry from "./subscription-payment-retry"

const SubscriptionCycle = model
  .define("subscription_cycle", {
    id: model.id().primaryKey(),
    cycle_number: model.number(),
    cycle_key: model.text(),
    status: model.enum(CycleStatus).default(CycleStatus.CREATING),
    draft_order_id: model.text().nullable(),
    scheduled_for: model.dateTime(),
    grace_expires_at: model.dateTime().nullable(),
    converted_at: model.dateTime().nullable(),
    paid_at: model.dateTime().nullable(),
    metadata: model.json().nullable(),
    subscription: model.belongsTo(() => Subscription, {
      mappedBy: "cycles",
    }),
    payment_retries: model.hasMany(() => SubscriptionPaymentRetry, {
      mappedBy: "cycle",
    }),
  })
  .indexes([
    {
      name: "UQ_subscription_cycle_key",
      on: ["subscription_id", "cycle_key"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_cycle_draft_order_id",
      on: ["draft_order_id"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_cycle_grace_expires_at",
      on: ["grace_expires_at"],
      where: "deleted_at IS NULL",
    },
  ])

export default SubscriptionCycle
