import { MedusaModule } from "@medusajs/framework/modules-sdk"
import {
  DmlEntity,
  DefineLinkSymbol,
  toMikroOrmEntities,
} from "@medusajs/framework/utils"
import { MetadataStorage } from "@medusajs/framework/mikro-orm/core"
import ProductModule from "@medusajs/medusa/product"
import CustomerModule from "@medusajs/medusa/customer"
import OrderModule from "@medusajs/medusa/order"
import SubscriptionModule, { SUBSCRIPTION_MODULE } from "../index"
import SubscriptionModuleService from "../service"
import ProductSubscriptionConfig from "../models/product-subscription-config"
import SubscriptionPlan from "../models/subscription-plan"
import Subscription from "../models/subscription"
import SubscriptionItem from "../models/subscription-item"
import SubscriptionCycle from "../models/subscription-cycle"
import SubscriptionPaymentRetry from "../models/subscription-payment-retry"
import { Migration20261208000001 } from "../migrations/Migration20261208000001"
import { Migration20261209000001 } from "../migrations/Migration20261209000001"
import productSubscriptionConfigLink from "../../../links/product-subscription-config"
import subscriptionCustomerLink from "../../../links/subscription-customer"
import subscriptionOrderLink from "../../../links/subscription-order"

describe("Subscription v2 module, DML models, links, and migration", () => {
  it("exports camelCase SUBSCRIPTION_MODULE and valid Module definition", () => {
    expect(SUBSCRIPTION_MODULE).toBe("subscription")
    expect(SubscriptionModule.service).toBe(SubscriptionModuleService)

    expect(SubscriptionModule.linkable.productSubscriptionConfig.id).toMatchObject(
      {
        serviceName: "subscription",
        linkable: "product_subscription_config_id",
        primaryKey: "id",
      }
    )
    expect(SubscriptionModule.linkable.subscriptionPlan.id).toMatchObject({
      serviceName: "subscription",
      linkable: "subscription_plan_id",
      primaryKey: "id",
    })
    expect(SubscriptionModule.linkable.subscription.id).toMatchObject({
      serviceName: "subscription",
      linkable: "subscription_id",
      primaryKey: "id",
    })
    expect(SubscriptionModule.linkable.subscriptionItem.id).toMatchObject({
      serviceName: "subscription",
      linkable: "subscription_item_id",
      primaryKey: "id",
    })
    expect(SubscriptionModule.linkable.subscriptionCycle.id).toMatchObject({
      serviceName: "subscription",
      linkable: "subscription_cycle_id",
      primaryKey: "id",
    })
    expect(
      SubscriptionModule.linkable.subscriptionPaymentRetry.id
    ).toMatchObject({
      serviceName: "subscription",
      linkable: "subscription_payment_retry_id",
      primaryKey: "id",
    })
  })

  it("registers all 6 DML models and CRUD methods on SubscriptionModuleService", () => {
    const joinerConfig = SubscriptionModuleService.prototype.__joinerConfig()
    expect(joinerConfig.serviceName).toBe("subscription")

    const registeredEntities = (joinerConfig.alias ?? [])
      .map((entry: { entity?: string }) => entry.entity)
      .sort()
    expect(registeredEntities).toEqual([
      "ProductSubscriptionConfig",
      "Subscription",
      "SubscriptionCycle",
      "SubscriptionItem",
      "SubscriptionPaymentRetry",
      "SubscriptionPlan",
    ])

    const expectedCrudMethods = [
      "createProductSubscriptionConfigs",
      "retrieveProductSubscriptionConfig",
      "listProductSubscriptionConfigs",
      "updateProductSubscriptionConfigs",
      "deleteProductSubscriptionConfigs",
      "createSubscriptionPlans",
      "retrieveSubscriptionPlan",
      "listSubscriptionPlans",
      "updateSubscriptionPlans",
      "deleteSubscriptionPlans",
      "createSubscriptions",
      "retrieveSubscription",
      "listSubscriptions",
      "listAndCountSubscriptions",
      "updateSubscriptions",
      "softDeleteSubscriptions",
      "createSubscriptionItems",
      "retrieveSubscriptionItem",
      "listSubscriptionItems",
      "updateSubscriptionItems",
      "deleteSubscriptionItems",
      "createSubscriptionCycles",
      "retrieveSubscriptionCycle",
      "listSubscriptionCycles",
      "updateSubscriptionCycles",
      "createSubscriptionPaymentRetries",
      "retrieveSubscriptionPaymentRetry",
      "listSubscriptionPaymentRetries",
      "updateSubscriptionPaymentRetries",
    ]

    for (const methodName of expectedCrudMethods) {
      expect(
        typeof (SubscriptionModuleService.prototype as Record<string, unknown>)[
          methodName
        ]
      ).toBe("function")
    }
  })

  it("defines valid DML schemas with auto-injected timestamp columns and converts cleanly to MikroORM entities", () => {
    const models = [
      ProductSubscriptionConfig,
      SubscriptionPlan,
      Subscription,
      SubscriptionItem,
      SubscriptionCycle,
      SubscriptionPaymentRetry,
    ]

    for (const dmlModel of models) {
      expect(DmlEntity.isDmlEntity(dmlModel)).toBe(true)
      const parsed = dmlModel.parse()
      expect(parsed.schema).toHaveProperty("created_at")
      expect(parsed.schema).toHaveProperty("updated_at")
      expect(parsed.schema).toHaveProperty("deleted_at")
    }

    const subscriptionParsed = Subscription.parse()
    expect(subscriptionParsed.indexes.map((idx) => idx.name)).toEqual(
      expect.arrayContaining([
        "IDX_subscription_next_billing_at",
        "IDX_subscription_payment_retry_at",
        "IDX_subscription_end_at",
        "IDX_subscription_customer_id",
        "IDX_subscription_status",
      ])
    )
    expect(Object.keys(subscriptionParsed.schema)).toEqual(
      expect.arrayContaining([
        "interval",
        "period",
        "subscription_date",
        "last_order_date",
        "next_order_date",
        "expiration_date",
      ])
    )

    const cycleParsed = SubscriptionCycle.parse()
    expect(cycleParsed.indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "UQ_subscription_cycle_key",
          on: ["subscription_id", "cycle_key"],
          unique: true,
          where: "deleted_at IS NULL",
        }),
        expect.objectContaining({
          name: "IDX_subscription_cycle_draft_order_id",
          on: ["draft_order_id"],
        }),
        expect.objectContaining({
          name: "IDX_subscription_cycle_grace_expires_at",
          on: ["grace_expires_at"],
        }),
      ])
    )

    const mikroEntities = toMikroOrmEntities(models)
    expect(mikroEntities).toHaveLength(6)

    const configMeta = MetadataStorage.getMetadataFromDecorator(mikroEntities[0])
    expect(configMeta.tableName).toBe("product_subscription_config")
    expect(configMeta.properties.variant_plans).toBeDefined()
    expect(configMeta.properties.variant_plans.nullable).toBe(true)
    expect(configMeta.properties.plans.pivotTable).toBe(
      "product_subscription_plan"
    )
  })

  it("exports and registers valid module links for product config, customer, and order", () => {
    const links = [
      productSubscriptionConfigLink,
      subscriptionCustomerLink,
      subscriptionOrderLink,
    ]

    for (const link of links) {
      expect((link as unknown as Record<symbol, unknown>)[DefineLinkSymbol]).toBe(
        true
      )
      expect(typeof link.serviceName).toBe("string")
    }

    const joinerConfigs = [
      ProductModule.service.prototype.__joinerConfig(),
      CustomerModule.service.prototype.__joinerConfig(),
      OrderModule.service.prototype.__joinerConfig(),
      SubscriptionModule.service.prototype.__joinerConfig(),
    ]

    const registeredLinks = MedusaModule.getCustomLinks().map((registerFn) =>
      registerFn(joinerConfigs)
    )

    const productConfigDef = registeredLinks.find(
      (def) => def.databaseConfig?.tableName === "product_subscription_config_link"
    )
    expect(productConfigDef).toBeDefined()
    expect(productSubscriptionConfigLink.entryPoint).toBe(
      "product_product_subscription_config"
    )
    expect(productConfigDef?.relationships).toHaveLength(2)

    const customerDef = registeredLinks.find(
      (def) => def.databaseConfig?.tableName === "subscription_customer"
    )
    expect(customerDef).toBeDefined()
    expect(subscriptionCustomerLink.entryPoint).toBe("subscription_customer")
    expect(customerDef?.relationships?.[0]).toMatchObject({
      serviceName: "subscription",
      foreignKey: "subscription_id",
      hasMany: true,
    })

    const orderDef = registeredLinks.find(
      (def) => def.databaseConfig?.tableName === "subscription_order"
    )
    expect(orderDef).toBeDefined()
    expect(subscriptionOrderLink.entryPoint).toBe("subscription_order")
    expect(orderDef?.databaseConfig?.extraFields).toEqual({
      cycle_id: {
        type: "text",
        nullable: true,
      },
    })
    expect(orderDef?.relationships?.[1]).toMatchObject({
      serviceName: "order",
      foreignKey: "order_id",
      hasMany: true,
    })
  })

  it("emits idempotent additive SQL in Migration20261208000001", async () => {
    const queries: string[] = []
    const migration = Object.create(
      Migration20261208000001.prototype
    ) as Migration20261208000001 & { addSql: (sql: string) => void }
    migration.addSql = (sql: string) => {
      queries.push(sql)
    }

    await migration.up()
    const combinedSql = queries.join("\n")

    expect(combinedSql).toContain(
      'create table if not exists "product_subscription_config"'
    )
    expect(combinedSql).toContain('create table if not exists "subscription_plan"')
    expect(combinedSql).toContain(
      'create table if not exists "product_subscription_plan"'
    )
    expect(combinedSql).toContain(
      'create table if not exists "subscription_cycle"'
    )
    expect(combinedSql).toContain(
      'create table if not exists "subscription_payment_retry"'
    )
    expect(combinedSql).toContain(
      'alter table if exists "subscription" add column if not exists'
    )
    expect(combinedSql).toContain(
      'alter table if exists "subscription_item" add column if not exists'
    )
    expect(combinedSql).toContain('"raw_override_unit_price" jsonb null')
    expect(combinedSql).toContain(
      `check ("status" in ('pending', 'active', 'pending_payment', 'on_hold', 'pending_cancel', 'canceled', 'expired', 'failed'))`
    )
    expect(combinedSql).toContain('alter column "interval" drop not null')
    expect(combinedSql).toContain('alter column "unit_price" drop not null')
    expect(combinedSql).toContain('alter column "title" drop not null')
    expect(combinedSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "UQ_subscription_cycle_key" ON "subscription_cycle" ("subscription_id", "cycle_key") WHERE deleted_at IS NULL;'
    )
  })

  it("emits idempotent additive variant_plans SQL in Migration20261209000001 up() and down()", async () => {
    const upQueries: string[] = []
    const downQueries: string[] = []
    const migration = Object.create(
      Migration20261209000001.prototype
    ) as Migration20261209000001 & { addSql: (sql: string) => void }

    migration.addSql = (sql: string) => {
      upQueries.push(sql)
    }
    await migration.up()

    migration.addSql = (sql: string) => {
      downQueries.push(sql)
    }
    await migration.down()

    expect(upQueries).toEqual([
      'ALTER TABLE "product_subscription_config" ADD COLUMN IF NOT EXISTS "variant_plans" jsonb NULL;',
    ])
    expect(downQueries).toEqual([
      'ALTER TABLE "product_subscription_config" DROP COLUMN IF EXISTS "variant_plans";',
    ])
  })
})
