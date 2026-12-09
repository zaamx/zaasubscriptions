import { defaultPaymentAdapter } from "./default"
import { stripePaymentAdapter } from "./stripe"
import type {
  OffSessionPaymentDataContext,
  OffSessionPaymentSessionPayload,
  ResolvedOffSessionPaymentPayload,
  SubscriptionPaymentAdapter,
} from "./types"

export * from "./types"
export { defaultPaymentAdapter } from "./default"
export { stripePaymentAdapter } from "./stripe"

const ALLOWED_PAYLOAD_KEYS = new Set(["data", "context", "authorize_context"])

const builtInAdapters: readonly SubscriptionPaymentAdapter[] = [
  stripePaymentAdapter,
]

const customAdapters: SubscriptionPaymentAdapter[] = []

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Registers a custom off-session subscription payment adapter.
 * Most recently registered adapters take precedence over earlier custom adapters
 * and over built-in adapters. Re-registering an existing custom adapter `id` replaces it
 * and moves it to the highest precedence position.
 */
export function registerSubscriptionPaymentAdapter(
  adapter: SubscriptionPaymentAdapter
): void {
  if (!adapter || typeof adapter.id !== "string" || !adapter.id.trim()) {
    throw new Error(
      "Subscription payment adapter must provide a non-empty string `id`"
    )
  }
  if (typeof adapter.matches !== "function") {
    throw new Error(
      `Subscription payment adapter "${adapter.id}" must provide a \`matches\` function`
    )
  }
  if (typeof adapter.buildOffSessionSessionPayload !== "function") {
    throw new Error(
      `Subscription payment adapter "${adapter.id}" must provide a \`buildOffSessionSessionPayload\` function`
    )
  }

  const normalizedId = adapter.id.trim()
  const existingIdx = customAdapters.findIndex((a) => a.id === normalizedId)
  if (existingIdx !== -1) {
    customAdapters.splice(existingIdx, 1)
  }
  customAdapters.unshift(
    normalizedId === adapter.id ? adapter : { ...adapter, id: normalizedId }
  )
}

/**
 * Unregisters a previously registered custom subscription payment adapter by `id`.
 * Built-in adapters and the default fallback adapter cannot be removed via this function.
 */
export function unregisterSubscriptionPaymentAdapter(id: string): boolean {
  if (typeof id !== "string" || !id.trim()) {
    return false
  }
  const normalizedId = id.trim()
  const idx = customAdapters.findIndex((a) => a.id === normalizedId)
  if (idx === -1) {
    return false
  }
  customAdapters.splice(idx, 1)
  return true
}

/**
 * Clears all custom registered subscription payment adapters (useful for test isolation).
 */
export function clearCustomSubscriptionPaymentAdapters(): void {
  customAdapters.length = 0
}

/**
 * Returns all active adapters in resolution precedence order:
 * custom adapters (most recent first), built-in adapters, and finally `defaultPaymentAdapter`.
 */
export function listSubscriptionPaymentAdapters(): SubscriptionPaymentAdapter[] {
  return [...customAdapters, ...builtInAdapters, defaultPaymentAdapter]
}

/**
 * Resolves the highest-precedence adapter matching `providerId`, falling back to `defaultPaymentAdapter`.
 */
export function resolveSubscriptionPaymentAdapter(
  providerId: string
): SubscriptionPaymentAdapter {
  for (const adapter of customAdapters) {
    if (adapter.matches(providerId)) {
      return adapter
    }
  }
  for (const adapter of builtInAdapters) {
    if (adapter.matches(providerId)) {
      return adapter
    }
  }
  return defaultPaymentAdapter
}

/**
 * Normalizes a hook or adapter return value into an `OffSessionPaymentSessionPayload`.
 * - Plain objects containing a plain-object `data` property with all keys within
 *   `["data", "context", "authorize_context"]` are returned in structured form.
 * - Any other plain object is treated directly as `{ data: raw }`.
 * - Non-objects, arrays, `null`, and `undefined` return `null`.
 */
export function normalizeOffSessionHookResult(
  raw: unknown
): OffSessionPaymentSessionPayload | null {
  if (!isPlainObject(raw)) {
    return null
  }

  const keys = Object.keys(raw)
  if (
    isPlainObject(raw.data) &&
    keys.every((k) => ALLOWED_PAYLOAD_KEYS.has(k))
  ) {
    const normalized: OffSessionPaymentSessionPayload = {
      data: raw.data,
    }
    if (isPlainObject(raw.context)) {
      normalized.context = raw.context
    }
    if (isPlainObject(raw.authorize_context)) {
      normalized.authorize_context = raw.authorize_context
    }
    return normalized
  }

  return { data: raw }
}

/**
 * Resolves the matching adapter for `ctx.provider_id` and builds the normalized
 * off-session payment session payload.
 */
export function buildOffSessionPaymentSessionPayload(
  ctx: OffSessionPaymentDataContext
): ResolvedOffSessionPaymentPayload {
  const adapter = resolveSubscriptionPaymentAdapter(ctx.provider_id)
  const rawPayload = adapter.buildOffSessionSessionPayload(ctx)
  const normalized =
    normalizeOffSessionHookResult(rawPayload) ??
    (defaultPaymentAdapter.buildOffSessionSessionPayload(
      ctx
    ) as OffSessionPaymentSessionPayload)

  const resolved: ResolvedOffSessionPaymentPayload = {
    adapter_id: adapter.id,
    data: normalized.data,
  }
  if (normalized.context) {
    resolved.context = normalized.context
  }
  if (normalized.authorize_context) {
    resolved.authorize_context = normalized.authorize_context
  }
  return resolved
}
