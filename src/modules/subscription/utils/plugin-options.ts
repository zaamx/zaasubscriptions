import {
  AutoBillingCheckResult,
  BillingMode,
  PLUGIN_NAME,
  ResolvedSubscriptionPluginOptions,
  SubscriptionPluginOptions,
} from "../types"

export {
  PLUGIN_NAME,
  type AutoBillingCheckResult,
  type ResolvedSubscriptionPluginOptions,
  type SubscriptionPluginOptions,
}

export const DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS: ResolvedSubscriptionPluginOptions =
  {
    auto_billing_enabled: false,
    allowed_environment: undefined,
    default_timezone: "UTC",
    default_billing_mode: BillingMode.DRAFT_MANUAL,
    default_grace_days: 7,
    max_customer_suspensions: 3,
    billing_cron: "0 1 * * *",
    expiration_cron: "30 1 * * *",
    retry_intervals_hours: [12, 12, 24, 48, 72],
  }

type ContainerLike = {
  resolve: (key: string) => any
}

function mergeWithDefaults(
  raw: SubscriptionPluginOptions
): ResolvedSubscriptionPluginOptions {
  const allowedEnv =
    typeof raw.allowed_environment === "string" &&
    raw.allowed_environment.trim().length > 0
      ? raw.allowed_environment.trim()
      : undefined

  const defaultBillingMode =
    raw.default_billing_mode === BillingMode.AUTO_CHARGE
      ? BillingMode.AUTO_CHARGE
      : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.default_billing_mode

  return {
    auto_billing_enabled: raw.auto_billing_enabled === true,
    allowed_environment: allowedEnv,
    default_timezone:
      typeof raw.default_timezone === "string" &&
      raw.default_timezone.trim().length > 0
        ? raw.default_timezone.trim()
        : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.default_timezone,
    default_billing_mode: defaultBillingMode,
    default_grace_days:
      typeof raw.default_grace_days === "number" &&
      Number.isFinite(raw.default_grace_days)
        ? raw.default_grace_days
        : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.default_grace_days,
    max_customer_suspensions:
      typeof raw.max_customer_suspensions === "number" &&
      Number.isFinite(raw.max_customer_suspensions)
        ? raw.max_customer_suspensions
        : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.max_customer_suspensions,
    billing_cron:
      typeof raw.billing_cron === "string" && raw.billing_cron.trim().length > 0
        ? raw.billing_cron.trim()
        : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.billing_cron,
    expiration_cron:
      typeof raw.expiration_cron === "string" &&
      raw.expiration_cron.trim().length > 0
        ? raw.expiration_cron.trim()
        : DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.expiration_cron,
    retry_intervals_hours: Array.isArray(raw.retry_intervals_hours)
      ? [...raw.retry_intervals_hours]
      : [...DEFAULT_SUBSCRIPTION_PLUGIN_OPTIONS.retry_intervals_hours],
  }
}

/**
 * Resolves `@zaamx/medusa-subscriptions` options from Medusa's `configModule.plugins`
 * merged with safe defaults (auto-billing disabled by default).
 */
export function getSubscriptionPluginOptions(
  container?: ContainerLike | null
): ResolvedSubscriptionPluginOptions {
  if (!container) {
    return mergeWithDefaults({})
  }

  try {
    const config = container.resolve("configModule")
    const plugins: unknown[] = Array.isArray(config?.plugins)
      ? config.plugins
      : []

    const entry = plugins.find((plugin) => {
      if (typeof plugin === "string") {
        return plugin === PLUGIN_NAME
      }
      return (
        typeof plugin === "object" &&
        plugin !== null &&
        (plugin as { resolve?: unknown }).resolve === PLUGIN_NAME
      )
    })

    const rawOptions =
      typeof entry === "object" && entry !== null
        ? ((entry as { options?: SubscriptionPluginOptions }).options ?? {})
        : {}

    return mergeWithDefaults(rawOptions)
  } catch {
    return mergeWithDefaults({})
  }
}

/**
 * Staging Lock guard: prevents off-session auto-billing unless explicitly enabled
 * and (when `allowed_environment` is configured) the running environment matches.
 */
export function assertAutoBillingAllowed(
  options: Pick<
    SubscriptionPluginOptions,
    "auto_billing_enabled" | "allowed_environment"
  >,
  currentEnv?: string
): AutoBillingCheckResult {
  if (options.auto_billing_enabled !== true) {
    return { allowed: false, reason: "auto_billing_disabled" }
  }

  const allowedEnv = options.allowed_environment?.trim()
  if (allowedEnv) {
    const resolvedEnv = (
      currentEnv ??
      process.env.APP_ENV ??
      process.env.NODE_ENV ??
      ""
    ).trim()

    if (resolvedEnv !== allowedEnv) {
      return { allowed: false, reason: "environment_mismatch" }
    }
  }

  return { allowed: true }
}
