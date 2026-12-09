import type {
  OffSessionPaymentDataContext,
  OffSessionPaymentSessionPayload,
  SubscriptionPaymentAdapter,
} from "../types"

/**
 * Provider-agnostic fallback adapter for any payment provider without a dedicated adapter.
 * Emits only generic off-session billing fields without provider-specific options.
 */
export const defaultPaymentAdapter: SubscriptionPaymentAdapter = {
  id: "default",
  matches(): boolean {
    return true
  },
  buildOffSessionSessionPayload(
    ctx: OffSessionPaymentDataContext
  ): OffSessionPaymentSessionPayload {
    return {
      data: {
        off_session: true,
        confirm: true,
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

export default defaultPaymentAdapter
