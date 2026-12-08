import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261208000001 extends Migration {
  override async up(): Promise<void> {
    // 1. Product subscription configuration (1:1 with Medusa Product via link)
    this.addSql(
      `create table if not exists "product_subscription_config" ("id" text not null, "product_id" text not null, "is_subscribable" boolean not null default false, "subscription_only" boolean not null default false, "default_plan_id" text null, "metadata" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "product_subscription_config_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_product_subscription_config_product_id_unique" ON "product_subscription_config" ("product_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_subscription_config_deleted_at" ON "product_subscription_config" ("deleted_at") WHERE deleted_at IS NULL;`
    )

    // 2. Reusable or product-exclusive subscription plans
    this.addSql(
      `create table if not exists "subscription_plan" ("id" text not null, "name" text not null, "code" text not null, "active" boolean not null default true, "scope" text check ("scope" in ('global', 'product')) not null default 'global', "interval_unit" text check ("interval_unit" in ('day', 'week', 'month', 'year')) not null, "interval_count" integer not null default 1, "duration_cycles" integer null, "billing_anchor_mode" text check ("billing_anchor_mode" in ('relative', 'fixed_month_day', 'fixed_weekday', 'fixed_year_date', 'custom_hook')) not null default 'relative', "anchor_day" integer null, "anchor_month" integer null, "anchor_cutoff_days" integer not null default 0, "timezone" text not null default 'UTC', "pricing_mode" text check ("pricing_mode" in ('catalog', 'catalog_discount', 'fixed_override')) not null default 'catalog', "discount_pct" real null, "default_billing_mode" text check ("default_billing_mode" in ('draft_manual', 'auto_charge')) not null default 'draft_manual', "grace_days" integer not null default 7, "max_skipped_cycles" integer null, "metadata" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "subscription_plan_pkey" primary key ("id"));`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_subscription_plan_code_unique" ON "subscription_plan" ("code") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_plan_deleted_at" ON "subscription_plan" ("deleted_at") WHERE deleted_at IS NULL;`
    )

    // 3. Pivot table for ProductSubscriptionConfig <-> SubscriptionPlan (many-to-many)
    this.addSql(
      `create table if not exists "product_subscription_plan" ("product_subscription_config_id" text not null, "subscription_plan_id" text not null, constraint "product_subscription_plan_pkey" primary key ("product_subscription_config_id", "subscription_plan_id"));`
    )
    this.addSql(
      `alter table if exists "product_subscription_plan" drop constraint if exists "product_subscription_plan_product_subscription_c_070bd_foreign";`
    )
    this.addSql(
      `alter table if exists "product_subscription_plan" add constraint "product_subscription_plan_product_subscription_c_070bd_foreign" foreign key ("product_subscription_config_id") references "product_subscription_config" ("id") on update cascade on delete cascade;`
    )
    this.addSql(
      `alter table if exists "product_subscription_plan" drop constraint if exists "product_subscription_plan_subscription_plan_id_foreign";`
    )
    this.addSql(
      `alter table if exists "product_subscription_plan" add constraint "product_subscription_plan_subscription_plan_id_foreign" foreign key ("subscription_plan_id") references "subscription_plan" ("id") on update cascade on delete cascade;`
    )

    // 4. Additive upgrade of existing "subscription" table (preserves all legacy rows)
    this.addSql(
      `alter table if exists "subscription" add column if not exists "plan_id" text null, add column if not exists "grouping_key" text null, add column if not exists "customer_id" text null, add column if not exists "created_by_actor_type" text check ("created_by_actor_type" in ('customer', 'agent', 'admin')) null, add column if not exists "created_by_actor_id" text null, add column if not exists "region_id" text null, add column if not exists "sales_channel_id" text null, add column if not exists "stock_location_id" text null, add column if not exists "currency_code" text null, add column if not exists "shipping_option_id" text null, add column if not exists "shipping_address_id" text null, add column if not exists "shipping_address_snapshot" jsonb null, add column if not exists "billing_address_id" text null, add column if not exists "billing_mode" text check ("billing_mode" in ('draft_manual', 'auto_charge')) not null default 'draft_manual', add column if not exists "payment_provider_id" text null, add column if not exists "payment_method_id" text null, add column if not exists "start_mode" text check ("start_mode" in ('immediate', 'scheduled')) not null default 'immediate', add column if not exists "start_at" timestamptz null, add column if not exists "trial_end_at" timestamptz null, add column if not exists "last_cycle_at" timestamptz null, add column if not exists "next_billing_at" timestamptz null, add column if not exists "payment_retry_at" timestamptz null, add column if not exists "end_at" timestamptz null, add column if not exists "canceled_at" timestamptz null, add column if not exists "completed_cycles" integer not null default 0, add column if not exists "suspension_count" integer not null default 0, add column if not exists "skipped_cycles_count" integer not null default 0;`
    )
    this.addSql(
      `alter table if exists "subscription" drop constraint if exists "subscription_status_check";`
    )
    this.addSql(
      `alter table if exists "subscription" add constraint "subscription_status_check" check ("status" in ('pending', 'active', 'pending_payment', 'on_hold', 'pending_cancel', 'canceled', 'expired', 'failed'));`
    )
    this.addSql(
      `alter table if exists "subscription" alter column "interval" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription" alter column "period" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription" alter column "subscription_date" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription" alter column "last_order_date" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription" alter column "expiration_date" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription" drop constraint if exists "subscription_plan_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription" add constraint "subscription_plan_id_foreign" foreign key ("plan_id") references "subscription_plan" ("id") on update cascade on delete set null;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_plan_id" ON "subscription" ("plan_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_next_billing_at" ON "subscription" ("next_billing_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_payment_retry_at" ON "subscription" ("payment_retry_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_end_at" ON "subscription" ("end_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_customer_id" ON "subscription" ("customer_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_status" ON "subscription" ("status") WHERE deleted_at IS NULL;`
    )

    // 5. Additive upgrade of existing "subscription_item" table
    this.addSql(
      `alter table if exists "subscription_item" add column if not exists "product_id" text null, add column if not exists "item_type" text not null default 'standard', add column if not exists "item_config" jsonb null, add column if not exists "override_unit_price" numeric null, add column if not exists "raw_override_unit_price" jsonb null;`
    )
    this.addSql(
      `alter table if exists "subscription_item" alter column "title" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription_item" alter column "unit_price" drop not null;`
    )
    this.addSql(
      `alter table if exists "subscription_item" drop constraint if exists "subscription_item_subscription_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_item" add constraint "subscription_item_subscription_id_foreign" foreign key ("subscription_id") references "subscription" ("id") on update cascade on delete cascade;`
    )

    // 6. Idempotent billing cycle tracker
    this.addSql(
      `create table if not exists "subscription_cycle" ("id" text not null, "cycle_number" integer not null, "cycle_key" text not null, "status" text check ("status" in ('creating', 'draft_open', 'payment_authorized', 'paid', 'failed', 'skipped', 'canceled')) not null default 'creating', "draft_order_id" text null, "scheduled_for" timestamptz not null, "grace_expires_at" timestamptz null, "converted_at" timestamptz null, "paid_at" timestamptz null, "metadata" jsonb null, "subscription_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "subscription_cycle_pkey" primary key ("id"));`
    )
    this.addSql(
      `alter table if exists "subscription_cycle" drop constraint if exists "subscription_cycle_subscription_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_cycle" add constraint "subscription_cycle_subscription_id_foreign" foreign key ("subscription_id") references "subscription" ("id") on update cascade on delete cascade;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_cycle_subscription_id" ON "subscription_cycle" ("subscription_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_cycle_deleted_at" ON "subscription_cycle" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_subscription_cycle_key" ON "subscription_cycle" ("subscription_id", "cycle_key") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_cycle_draft_order_id" ON "subscription_cycle" ("draft_order_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_cycle_grace_expires_at" ON "subscription_cycle" ("grace_expires_at") WHERE deleted_at IS NULL;`
    )

    // 7. Dunning payment retry log & schedule
    this.addSql(
      `create table if not exists "subscription_payment_retry" ("id" text not null, "attempt_number" integer not null default 1, "status" text check ("status" in ('pending', 'succeeded', 'failed', 'canceled')) not null default 'pending', "scheduled_for" timestamptz not null, "attempted_at" timestamptz null, "error_code" text null, "error_message" text null, "metadata" jsonb null, "subscription_id" text not null, "cycle_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "subscription_payment_retry_pkey" primary key ("id"));`
    )
    this.addSql(
      `alter table if exists "subscription_payment_retry" drop constraint if exists "subscription_payment_retry_subscription_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_payment_retry" add constraint "subscription_payment_retry_subscription_id_foreign" foreign key ("subscription_id") references "subscription" ("id") on update cascade on delete cascade;`
    )
    this.addSql(
      `alter table if exists "subscription_payment_retry" drop constraint if exists "subscription_payment_retry_cycle_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_payment_retry" add constraint "subscription_payment_retry_cycle_id_foreign" foreign key ("cycle_id") references "subscription_cycle" ("id") on update cascade on delete set null;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_payment_retry_subscription_id" ON "subscription_payment_retry" ("subscription_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_payment_retry_cycle_id" ON "subscription_payment_retry" ("cycle_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_payment_retry_deleted_at" ON "subscription_payment_retry" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_subscription_payment_retry_status_scheduled" ON "subscription_payment_retry" ("status", "scheduled_for") WHERE deleted_at IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "subscription_payment_retry" drop constraint if exists "subscription_payment_retry_cycle_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_payment_retry" drop constraint if exists "subscription_payment_retry_subscription_id_foreign";`
    )
    this.addSql(`drop table if exists "subscription_payment_retry" cascade;`)

    this.addSql(
      `alter table if exists "subscription_cycle" drop constraint if exists "subscription_cycle_subscription_id_foreign";`
    )
    this.addSql(`drop table if exists "subscription_cycle" cascade;`)

    this.addSql(
      `alter table if exists "subscription_item" drop constraint if exists "subscription_item_subscription_id_foreign";`
    )
    this.addSql(
      `alter table if exists "subscription_item" add constraint "subscription_item_subscription_id_foreign" foreign key ("subscription_id") references "subscription" ("id") on update cascade;`
    )
    this.addSql(
      `alter table if exists "subscription_item" drop column if exists "product_id", drop column if exists "item_type", drop column if exists "item_config", drop column if exists "override_unit_price", drop column if exists "raw_override_unit_price";`
    )

    this.addSql(
      `alter table if exists "subscription" drop constraint if exists "subscription_plan_id_foreign";`
    )
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_plan_id";`)
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_next_billing_at";`)
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_payment_retry_at";`)
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_end_at";`)
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_customer_id";`)
    this.addSql(`DROP INDEX IF EXISTS "IDX_subscription_status";`)
    this.addSql(
      `alter table if exists "subscription" drop column if exists "plan_id", drop column if exists "grouping_key", drop column if exists "customer_id", drop column if exists "created_by_actor_type", drop column if exists "created_by_actor_id", drop column if exists "region_id", drop column if exists "sales_channel_id", drop column if exists "stock_location_id", drop column if exists "currency_code", drop column if exists "shipping_option_id", drop column if exists "shipping_address_id", drop column if exists "shipping_address_snapshot", drop column if exists "billing_address_id", drop column if exists "billing_mode", drop column if exists "payment_provider_id", drop column if exists "payment_method_id", drop column if exists "start_mode", drop column if exists "start_at", drop column if exists "trial_end_at", drop column if exists "last_cycle_at", drop column if exists "next_billing_at", drop column if exists "payment_retry_at", drop column if exists "end_at", drop column if exists "canceled_at", drop column if exists "completed_cycles", drop column if exists "suspension_count", drop column if exists "skipped_cycles_count";`
    )
    this.addSql(
      `alter table if exists "subscription" drop constraint if exists "subscription_status_check";`
    )
    this.addSql(
      `alter table if exists "subscription" add constraint "subscription_status_check" check ("status" in ('active', 'canceled', 'expired', 'failed'));`
    )

    this.addSql(
      `alter table if exists "product_subscription_plan" drop constraint if exists "product_subscription_plan_subscription_plan_id_foreign";`
    )
    this.addSql(
      `alter table if exists "product_subscription_plan" drop constraint if exists "product_subscription_plan_product_subscription_c_070bd_foreign";`
    )
    this.addSql(`drop table if exists "product_subscription_plan" cascade;`)
    this.addSql(`drop table if exists "subscription_plan" cascade;`)
    this.addSql(`drop table if exists "product_subscription_config" cascade;`)
  }
}
