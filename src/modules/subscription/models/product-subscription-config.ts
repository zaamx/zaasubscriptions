import { model } from "@medusajs/framework/utils"
import SubscriptionPlan from "./subscription-plan"

const ProductSubscriptionConfig = model.define("product_subscription_config", {
  id: model.id().primaryKey(),
  product_id: model.text().unique(),
  is_subscribable: model.boolean().default(false),
  subscription_only: model.boolean().default(false),
  default_plan_id: model.text().nullable(),
  variant_plans: model.json().nullable(),
  metadata: model.json().nullable(),
  plans: model.manyToMany(() => SubscriptionPlan, {
    mappedBy: "product_configs",
    pivotTable: "product_subscription_plan",
  }),
})

export default ProductSubscriptionConfig
