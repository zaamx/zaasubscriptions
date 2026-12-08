import { model } from "@medusajs/framework/utils"
import {
  BillingAnchorMode,
  BillingMode,
  IntervalUnit,
  PlanScope,
  PricingMode,
} from "../types"
import ProductSubscriptionConfig from "./product-subscription-config"
import Subscription from "./subscription"

const SubscriptionPlan = model.define("subscription_plan", {
  id: model.id().primaryKey(),
  name: model.text(),
  code: model.text().unique(),
  active: model.boolean().default(true),
  scope: model.enum(PlanScope).default(PlanScope.GLOBAL),
  interval_unit: model.enum(IntervalUnit),
  interval_count: model.number().default(1),
  duration_cycles: model.number().nullable(),
  billing_anchor_mode: model
    .enum(BillingAnchorMode)
    .default(BillingAnchorMode.RELATIVE),
  anchor_day: model.number().nullable(),
  anchor_month: model.number().nullable(),
  anchor_cutoff_days: model.number().default(0),
  timezone: model.text().default("UTC"),
  pricing_mode: model.enum(PricingMode).default(PricingMode.CATALOG),
  discount_pct: model.float().nullable(),
  default_billing_mode: model
    .enum(BillingMode)
    .default(BillingMode.DRAFT_MANUAL),
  grace_days: model.number().default(7),
  max_skipped_cycles: model.number().nullable(),
  metadata: model.json().nullable(),
  product_configs: model.manyToMany(() => ProductSubscriptionConfig, {
    mappedBy: "plans",
  }),
  subscriptions: model.hasMany(() => Subscription, {
    mappedBy: "plan",
  }),
})

export default SubscriptionPlan
