import type {
  OffSessionPaymentDataContext,
  OffSessionPaymentSessionPayload,
  SubscriptionPaymentAdapter,
} from "../types"

/**
 * Built-in off-session billing adapter for Medusa's default `@medusajs/payment-stripe` provider.
 * Keeps `@zaamx/medusa-subscriptions` free of any Stripe SDK dependency while ensuring
 * PaymentIntents are created for off-session manual-capture confirmation without redirects.
 */
export const stripePaymentAdapter: SubscriptionPaymentAdapter = {
  id: "stripe",
  matches(providerId: string): boolean {
    if (typeof providerId !== "string") {
      return false
    }
    const normalized = providerId.trim().toLowerCase()
    return (
      normalized === "stripe" ||
      normalized === "pp_stripe" ||
      normalized.startsWith("pp_stripe_")
    )
  },
  buildOffSessionSessionPayload(
    ctx: OffSessionPaymentDataContext
  ): OffSessionPaymentSessionPayload {
    return {
      data: {
        off_session: true,
        confirm: true,
        capture_method: "manual",
        automatic_payment_methods: {
          enabled: true,
          allow_redirects: "never",
        },
        payment_method: ctx.payment_method_id,
        idempotency_key: ctx.idempotency_key,
        metadata: {
          idempotency_key: ctx.idempotency_key,
          subscription_id: ctx.subscription_id,
          subscription_cycle_id: ctx.cycle_id,
        },
      },
    }
  },
}

export default stripePaymentAdapter
