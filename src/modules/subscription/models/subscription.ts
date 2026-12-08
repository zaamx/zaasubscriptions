import { model } from "@medusajs/framework/utils"
import {
  ActorType,
  BillingMode,
  StartMode,
  SubscriptionStatus,
} from "../types"
import SubscriptionCycle from "./subscription-cycle"
import SubscriptionItem from "./subscription-item"
import SubscriptionPaymentRetry from "./subscription-payment-retry"
import SubscriptionPlan from "./subscription-plan"

const Subscription = model
  .define("subscription", {
    id: model.id().primaryKey(),
    plan: model
      .belongsTo(() => SubscriptionPlan, {
        mappedBy: "subscriptions",
      })
      .nullable(),
    grouping_key: model.text().nullable(),
    status: model
      .enum(SubscriptionStatus)
      .default(SubscriptionStatus.ACTIVE),

    // Clean context for draft order generation
    customer_id: model.text().nullable(),
    created_by_actor_type: model.enum(ActorType).nullable(),
    created_by_actor_id: model.text().nullable(),
    region_id: model.text().nullable(),
    sales_channel_id: model.text().nullable(),
    stock_location_id: model.text().nullable(),
    currency_code: model.text().nullable(),

    // Delivery configuration & snapshot
    shipping_option_id: model.text().nullable(),
    shipping_address_id: model.text().nullable(),
    shipping_address_snapshot: model.json().nullable(),
    billing_address_id: model.text().nullable(),

    // Billing configuration
    billing_mode: model
      .enum(BillingMode)
      .default(BillingMode.DRAFT_MANUAL),
    payment_provider_id: model.text().nullable(),
    payment_method_id: model.text().nullable(),

    // Schedule (stored in UTC)
    start_mode: model.enum(StartMode).default(StartMode.IMMEDIATE),
    start_at: model.dateTime().nullable(),
    trial_end_at: model.dateTime().nullable(),
    last_cycle_at: model.dateTime().nullable(),
    next_billing_at: model.dateTime().nullable(),
    payment_retry_at: model.dateTime().nullable(),
    end_at: model.dateTime().nullable(),
    canceled_at: model.dateTime().nullable(),

    // Lifecycle counters
    completed_cycles: model.number().default(0),
    suspension_count: model.number().default(0),
    skipped_cycles_count: model.number().default(0),

    // Legacy v1 columns retained as nullable for zero-data-loss migration
    interval: model.text().nullable(),
    period: model.number().nullable(),
    subscription_date: model.dateTime().nullable(),
    last_order_date: model.dateTime().nullable(),
    next_order_date: model.dateTime().nullable(),
    expiration_date: model.dateTime().nullable(),

    metadata: model.json().nullable(),

    items: model.hasMany(() => SubscriptionItem, {
      mappedBy: "subscription",
    }),
    cycles: model.hasMany(() => SubscriptionCycle, {
      mappedBy: "subscription",
    }),
    payment_retries: model.hasMany(() => SubscriptionPaymentRetry, {
      mappedBy: "subscription",
    }),
  })
  .cascades({
    delete: ["items", "cycles", "payment_retries"],
  })
  .indexes([
    {
      name: "IDX_subscription_next_billing_at",
      on: ["next_billing_at"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_payment_retry_at",
      on: ["payment_retry_at"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_end_at",
      on: ["end_at"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_customer_id",
      on: ["customer_id"],
      where: "deleted_at IS NULL",
    },
    {
      name: "IDX_subscription_status",
      on: ["status"],
      where: "deleted_at IS NULL",
    },
  ])

export default Subscription
