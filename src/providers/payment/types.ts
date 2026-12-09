import type {
  OrderDTO,
  PaymentAccountHolderDTO,
  PaymentCustomerDTO,
} from "@medusajs/framework/types"
import type {
  SubscriptionCycleDTO,
  SubscriptionDTO,
} from "../../modules/subscription/types"

export type OffSessionPaymentDataContext = {
  provider_id: string
  payment_method_id: string
  amount: number
  currency_code: string
  order_id: string
  payment_collection_id: string
  subscription_id: string
  cycle_id: string
  attempt_number: number
  idempotency_key: string
  customer: PaymentCustomerDTO
  account_holder: PaymentAccountHolderDTO
  subscription?: SubscriptionDTO | null
  cycle?: SubscriptionCycleDTO | null
  draft_order?: OrderDTO | null
}

export type OffSessionPaymentSessionPayload = {
  data: Record<string, unknown>
  context?: Record<string, unknown>
  authorize_context?: Record<string, unknown>
}

export type SubscriptionPaymentAdapter = {
  id: string
  matches: (providerId: string) => boolean
  buildOffSessionSessionPayload: (
    ctx: OffSessionPaymentDataContext
  ) => OffSessionPaymentSessionPayload | Record<string, unknown>
}

export type ResolvedOffSessionPaymentPayload = {
  adapter_id: string
  data: Record<string, unknown>
  context?: Record<string, unknown>
  authorize_context?: Record<string, unknown>
}
