import {
  authenticate,
  defineMiddlewares,
  validateAndTransformBody,
  validateAndTransformQuery,
} from "@medusajs/framework/http"
import {
  AdminCancelSubscriptionSchema,
  AdminCreateSubscriptionPlanSchema,
  AdminCreateSubscriptionsSchema,
  AdminGenerateDraftSchema,
  AdminGetProductSubscriptionConfigQuerySchema,
  AdminGetSubscriptionPlanQuerySchema,
  AdminGetSubscriptionPlansQuerySchema,
  AdminGetSubscriptionQuerySchema,
  AdminGetSubscriptionsQuerySchema,
  AdminMigrateLegacySubscriptionsSchema,
  AdminProcessDueSubscriptionsSchema,
  AdminResumeSubscriptionSchema,
  AdminUpdateSubscriptionPlanSchema,
  AdminUpdateSubscriptionSchema,
  AdminUpsertProductSubscriptionConfigSchema,
  StoreCancelSubscriptionQuerySchema,
  StoreCancelSubscriptionSchema,
  StoreCreateSubscriptionsSchema,
  StoreGenerateDraftSchema,
  StoreGetSubscriptionQuerySchema,
  StoreGetSubscriptionsQuerySchema,
  StorePauseSubscriptionSchema,
  StoreResumeSubscriptionSchema,
  StoreSkipCycleSubscriptionSchema,
  StoreUpdateSubscriptionSchema,
  SubscriptionActionReasonSchema,
} from "./validators"

export * from "./validators"

const ADMIN_SUBSCRIPTION_PLAN_DEFAULTS = [
  "id",
  "name",
  "code",
  "active",
  "scope",
  "interval_unit",
  "interval_count",
  "duration_cycles",
  "billing_anchor_mode",
  "anchor_day",
  "anchor_month",
  "anchor_cutoff_days",
  "timezone",
  "pricing_mode",
  "discount_pct",
  "default_billing_mode",
  "grace_days",
  "max_skipped_cycles",
  "metadata",
  "created_at",
  "updated_at",
]

const ADMIN_PRODUCT_CONFIG_DEFAULTS = [
  "id",
  "product_id",
  "is_subscribable",
  "subscription_only",
  "default_plan_id",
  "variant_plans",
  "metadata",
  "plans.*",
  "created_at",
  "updated_at",
]

const ADMIN_SUBSCRIPTION_LIST_DEFAULTS = [
  "id",
  "plan_id",
  "grouping_key",
  "status",
  "customer_id",
  "created_by_actor_type",
  "created_by_actor_id",
  "region_id",
  "sales_channel_id",
  "stock_location_id",
  "currency_code",
  "shipping_option_id",
  "shipping_address_id",
  "shipping_address_snapshot",
  "billing_address_id",
  "billing_mode",
  "payment_provider_id",
  "payment_method_id",
  "start_mode",
  "start_at",
  "trial_end_at",
  "last_cycle_at",
  "next_billing_at",
  "payment_retry_at",
  "end_at",
  "canceled_at",
  "completed_cycles",
  "suspension_count",
  "skipped_cycles_count",
  "metadata",
  "created_at",
  "updated_at",
  "plan.*",
  "items.*",
]

const ADMIN_SUBSCRIPTION_RETRIEVE_DEFAULTS = [
  ...ADMIN_SUBSCRIPTION_LIST_DEFAULTS,
  "cycles.*",
  "payment_retries.*",
]

const STORE_SUBSCRIPTION_LIST_DEFAULTS = [
  "id",
  "plan_id",
  "grouping_key",
  "status",
  "customer_id",
  "region_id",
  "sales_channel_id",
  "currency_code",
  "shipping_option_id",
  "shipping_address_id",
  "shipping_address_snapshot",
  "billing_address_id",
  "billing_mode",
  "payment_provider_id",
  "payment_method_id",
  "start_mode",
  "start_at",
  "trial_end_at",
  "last_cycle_at",
  "next_billing_at",
  "payment_retry_at",
  "end_at",
  "canceled_at",
  "completed_cycles",
  "suspension_count",
  "skipped_cycles_count",
  "metadata",
  "created_at",
  "updated_at",
  "plan.*",
  "items.*",
]

const STORE_SUBSCRIPTION_RETRIEVE_DEFAULTS = [
  ...STORE_SUBSCRIPTION_LIST_DEFAULTS,
  "cycles.*",
]

export default defineMiddlewares({
  routes: [
    // -----------------------------------------------------------------------
    // Admin: Subscription Plans
    // -----------------------------------------------------------------------
    {
      methods: ["GET"],
      matcher: "/admin/subscription-plans",
      middlewares: [
        validateAndTransformQuery(AdminGetSubscriptionPlansQuerySchema, {
          defaults: ADMIN_SUBSCRIPTION_PLAN_DEFAULTS,
          isList: true,
          defaultLimit: 20,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscription-plans",
      middlewares: [validateAndTransformBody(AdminCreateSubscriptionPlanSchema)],
    },
    {
      methods: ["GET"],
      matcher: "/admin/subscription-plans/:id",
      middlewares: [
        validateAndTransformQuery(AdminGetSubscriptionPlanQuerySchema, {
          defaults: ADMIN_SUBSCRIPTION_PLAN_DEFAULTS,
          isList: false,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscription-plans/:id",
      middlewares: [validateAndTransformBody(AdminUpdateSubscriptionPlanSchema)],
    },

    // -----------------------------------------------------------------------
    // Admin: Product Subscription Config
    // -----------------------------------------------------------------------
    {
      methods: ["GET"],
      matcher: "/admin/products/:id/subscription-config",
      middlewares: [
        validateAndTransformQuery(AdminGetProductSubscriptionConfigQuerySchema, {
          defaults: ADMIN_PRODUCT_CONFIG_DEFAULTS,
          isList: false,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/products/:id/subscription-config",
      middlewares: [
        validateAndTransformBody(AdminUpsertProductSubscriptionConfigSchema),
      ],
    },

    // -----------------------------------------------------------------------
    // Admin: Subscriptions
    // -----------------------------------------------------------------------
    {
      methods: ["GET"],
      matcher: "/admin/subscriptions",
      middlewares: [
        validateAndTransformQuery(AdminGetSubscriptionsQuerySchema, {
          defaults: ADMIN_SUBSCRIPTION_LIST_DEFAULTS,
          isList: true,
          defaultLimit: 20,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions",
      middlewares: [validateAndTransformBody(AdminCreateSubscriptionsSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/process-due",
      middlewares: [
        validateAndTransformBody(AdminProcessDueSubscriptionsSchema),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/migrate-legacy",
      middlewares: [
        validateAndTransformBody(AdminMigrateLegacySubscriptionsSchema),
      ],
    },
    {
      methods: ["GET"],
      matcher: "/admin/subscriptions/:id",
      middlewares: [
        validateAndTransformQuery(AdminGetSubscriptionQuerySchema, {
          defaults: ADMIN_SUBSCRIPTION_RETRIEVE_DEFAULTS,
          isList: false,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id",
      middlewares: [validateAndTransformBody(AdminUpdateSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id/pause",
      middlewares: [validateAndTransformBody(SubscriptionActionReasonSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id/resume",
      middlewares: [validateAndTransformBody(AdminResumeSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id/cancel",
      middlewares: [validateAndTransformBody(AdminCancelSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id/skip-cycle",
      middlewares: [validateAndTransformBody(SubscriptionActionReasonSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/admin/subscriptions/:id/generate-draft",
      middlewares: [validateAndTransformBody(AdminGenerateDraftSchema)],
    },

    // -----------------------------------------------------------------------
    // Store: Authenticated Customer Subscriptions
    // -----------------------------------------------------------------------
    {
      matcher: "/store/customers/me/subscriptions",
      middlewares: [authenticate("customer", ["session", "bearer"])],
    },
    {
      methods: ["GET"],
      matcher: "/store/customers/me/subscriptions",
      middlewares: [
        validateAndTransformQuery(StoreGetSubscriptionsQuerySchema, {
          defaults: STORE_SUBSCRIPTION_LIST_DEFAULTS,
          isList: true,
          defaultLimit: 20,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions",
      middlewares: [validateAndTransformBody(StoreCreateSubscriptionsSchema)],
    },
    {
      methods: ["GET"],
      matcher: "/store/customers/me/subscriptions/:id",
      middlewares: [
        validateAndTransformQuery(StoreGetSubscriptionQuerySchema, {
          defaults: STORE_SUBSCRIPTION_RETRIEVE_DEFAULTS,
          isList: false,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions/:id",
      middlewares: [validateAndTransformBody(StoreUpdateSubscriptionSchema)],
    },
    {
      methods: ["DELETE"],
      matcher: "/store/customers/me/subscriptions/:id",
      middlewares: [
        validateAndTransformBody(StoreCancelSubscriptionSchema),
        validateAndTransformQuery(StoreCancelSubscriptionQuerySchema, {
          isList: false,
        }),
      ],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions/:id/pause",
      middlewares: [validateAndTransformBody(StorePauseSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions/:id/resume",
      middlewares: [validateAndTransformBody(StoreResumeSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions/:id/skip-cycle",
      middlewares: [validateAndTransformBody(StoreSkipCycleSubscriptionSchema)],
    },
    {
      methods: ["POST"],
      matcher: "/store/customers/me/subscriptions/:id/generate-draft",
      middlewares: [validateAndTransformBody(StoreGenerateDraftSchema)],
    },
  ],
})
