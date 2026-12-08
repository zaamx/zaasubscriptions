import { model } from "@medusajs/framework/utils"
import Subscription from "./subscription"

const SubscriptionItem = model.define("subscription_item", {
  id: model.id().primaryKey(),
  product_id: model.text().nullable(),
  variant_id: model.text(),
  quantity: model.number(),
  item_type: model.text().default("standard"),
  item_config: model.json().nullable(),
  override_unit_price: model.bigNumber().nullable(),

  // Legacy v1 columns retained as nullable for zero-data-loss migration
  title: model.text().nullable(),
  unit_price: model.number().nullable(),

  metadata: model.json().nullable(),
  subscription: model.belongsTo(() => Subscription, {
    mappedBy: "items",
  }),
})

export default SubscriptionItem
