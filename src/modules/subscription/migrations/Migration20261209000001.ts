import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261209000001 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `ALTER TABLE "product_subscription_config" ADD COLUMN IF NOT EXISTS "variant_plans" jsonb NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `ALTER TABLE "product_subscription_config" DROP COLUMN IF EXISTS "variant_plans";`
    )
  }
}
