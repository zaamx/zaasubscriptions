import type {
  IPaymentModuleService,
  MedusaContainer,
  OrderDTO,
  PaymentAccountHolderDTO,
  PaymentCustomerDTO,
  PaymentDTO,
} from "@medusajs/framework/types"
import { Modules, OrderStatus } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { convertDraftOrderWorkflow } from "@medusajs/medusa/core-flows"
import { buildOffSessionPaymentSessionPayload } from "../../../providers/payment"
import { fetchOrderById } from "./order-fields"

export type ChargeAndConvertDraftInput = {
  order_id: string
  payment_collection_id: string
  currency_code: string
  amount: number
  cycle_id: string
  attempt_number?: number
  subscription_id: string
  provider_id: string
  payment_method_id: string
  customer: PaymentCustomerDTO
  account_holder: PaymentAccountHolderDTO
  session_data?: Record<string, unknown> | null
  extra_session_context?: Record<string, unknown> | null
  extra_authorize_context?: Record<string, unknown> | null
}

export type ChargeAndConvertDraftOutput = {
  order: OrderDTO
  payment_id: string | null
  payment_session_id: string | null
  captured_at: Date | null
}

type ChargeCompensationData = {
  order_id: string
  payment_id: string | null
  amount: number
  was_captured: boolean
  convert_transaction: unknown
}

async function isPaymentCaptured(
  paymentModule: IPaymentModuleService,
  payment: PaymentDTO
): Promise<{ payment: PaymentDTO; captured: boolean }> {
  let latest = payment
  if (typeof paymentModule.retrievePayment === "function") {
    const refreshed = await paymentModule
      .retrievePayment(payment.id, { relations: ["captures"] })
      .catch(() => null)
    if (refreshed) {
      latest = refreshed
    }
  }
  const captured =
    Boolean(latest.captured_at) ||
    (Array.isArray(latest.captures) && latest.captures.length > 0)
  return { payment: latest, captured }
}

async function revertConvertedOrder(
  container: MedusaContainer,
  orderId: string,
  convertTransaction: unknown
): Promise<void> {
  if (convertTransaction) {
    try {
      await convertDraftOrderWorkflow(container).cancel({
        transaction: convertTransaction as any,
      })
      return
    } catch {
      // Fall back to direct status reset if workflow transaction cancel is unavailable
    }
  }
  const orderModule = container.resolve(Modules.ORDER)
  await orderModule
    .updateOrders([
      {
        id: orderId,
        status: OrderStatus.DRAFT,
        is_draft_order: true,
      },
    ])
    .catch(() => void 0)
}

async function reversePayment(
  paymentModule: IPaymentModuleService,
  paymentId: string,
  amount: number,
  wasCaptured: boolean
): Promise<void> {
  if (wasCaptured) {
    await paymentModule.refundPayment({
      payment_id: paymentId,
      amount,
    })
    return
  }
  await paymentModule.cancelPayment(paymentId)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Executes off-session `auto_charge`:
 * 1. Creates `PaymentSession` with provider payload resolved via `session_data` (from hook/caller)
 *    or the registered subscription payment adapter (`buildOffSessionPaymentSessionPayload`)
 * 2. Authorizes the payment session and inspects `captured_at` (for `capture: true` providers)
 * 3. Converts the draft order via `convertDraftOrderWorkflow` BEFORE manual capture
 * 4. Captures payment only if not already captured; refunds or cancels on any failure.
 */
export const chargeAndConvertDraftStep = createStep(
  "charge-and-convert-draft",
  async (
    input: ChargeAndConvertDraftInput,
    { container }
  ): Promise<StepResponse<ChargeAndConvertDraftOutput, ChargeCompensationData>> => {
    const paymentModule = container.resolve(
      Modules.PAYMENT
    ) as IPaymentModuleService

    if (input.amount <= 0) {
      const convertRun = await convertDraftOrderWorkflow(container).run({
        input: { id: input.order_id },
      })
      const order =
        (await fetchOrderById(container, input.order_id)) ??
        (convertRun.result as OrderDTO)
      return new StepResponse(
        {
          order,
          payment_id: null,
          payment_session_id: null,
          captured_at: new Date(),
        },
        {
          order_id: input.order_id,
          payment_id: null,
          amount: input.amount,
          was_captured: false,
          convert_transaction: convertRun.transaction ?? null,
        }
      )
    }

    const attemptNumber =
      typeof input.attempt_number === "number" &&
      Number.isFinite(input.attempt_number)
        ? input.attempt_number
        : 0
    const idempotencyKey = `${input.cycle_id}-attempt-${attemptNumber}`

    const hasExplicitSessionData = isPlainObject(input.session_data)
    const adapterPayload = hasExplicitSessionData
      ? null
      : buildOffSessionPaymentSessionPayload({
          provider_id: input.provider_id,
          payment_method_id: input.payment_method_id,
          amount: input.amount,
          currency_code: input.currency_code,
          order_id: input.order_id,
          payment_collection_id: input.payment_collection_id,
          subscription_id: input.subscription_id,
          cycle_id: input.cycle_id,
          attempt_number: attemptNumber,
          idempotency_key: idempotencyKey,
          customer: input.customer,
          account_holder: input.account_holder,
        })

    const sessionData: Record<string, unknown> = hasExplicitSessionData
      ? (input.session_data as Record<string, unknown>)
      : adapterPayload!.data

    const extraSessionContext = isPlainObject(input.extra_session_context)
      ? input.extra_session_context
      : adapterPayload?.context

    const extraAuthorizeContext = isPlainObject(input.extra_authorize_context)
      ? input.extra_authorize_context
      : adapterPayload?.authorize_context

    const session = await paymentModule.createPaymentSession(
      input.payment_collection_id,
      {
        provider_id: input.provider_id,
        currency_code: input.currency_code,
        amount: input.amount,
        data: sessionData,
        context: {
          ...(extraSessionContext ?? {}),
          idempotency_key: idempotencyKey,
          customer: input.customer,
          account_holder: input.account_holder,
        },
        metadata: {
          idempotency_key: idempotencyKey,
          subscription_id: input.subscription_id,
          subscription_cycle_id: input.cycle_id,
        },
      }
    )

    let authorizedPayment: PaymentDTO
    try {
      authorizedPayment = await paymentModule.authorizePaymentSession(session.id, {
        ...(extraAuthorizeContext ?? {}),
        idempotency_key: `${idempotencyKey}:auth`,
        customer: input.customer,
        account_holder: input.account_holder,
      })
    } catch (authErr) {
      await paymentModule.deletePaymentSession(session.id).catch(() => void 0)
      throw authErr
    }

    const initialCheck = await isPaymentCaptured(paymentModule, authorizedPayment)
    let latestPayment = initialCheck.payment
    let wasCaptured = initialCheck.captured
    const resolvedPaymentAmount = Number(latestPayment.amount ?? input.amount)

    let convertRun: { result: any; transaction?: any }
    try {
      convertRun = await convertDraftOrderWorkflow(container).run({
        input: { id: input.order_id },
      })
    } catch (convertErr) {
      await reversePayment(
        paymentModule,
        latestPayment.id,
        resolvedPaymentAmount,
        wasCaptured
      ).catch(() => void 0)
      throw convertErr
    }

    if (!wasCaptured) {
      try {
        latestPayment = await paymentModule.capturePayment({
          payment_id: latestPayment.id,
          amount: resolvedPaymentAmount,
        })
        wasCaptured = true
      } catch (captureErr) {
        await revertConvertedOrder(
          container,
          input.order_id,
          convertRun.transaction
        ).catch(() => void 0)
        await reversePayment(
          paymentModule,
          latestPayment.id,
          resolvedPaymentAmount,
          false
        ).catch(() => void 0)
        throw captureErr
      }
    }

    const convertedOrder =
      (await fetchOrderById(container, input.order_id)) ??
      (convertRun.result as OrderDTO)

    return new StepResponse(
      {
        order: convertedOrder,
        payment_id: latestPayment.id,
        payment_session_id: session.id,
        captured_at: latestPayment.captured_at
          ? new Date(latestPayment.captured_at)
          : new Date(),
      },
      {
        order_id: input.order_id,
        payment_id: latestPayment.id,
        amount: resolvedPaymentAmount,
        was_captured: wasCaptured,
        convert_transaction: convertRun.transaction ?? null,
      }
    )
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    await revertConvertedOrder(
      container,
      compData.order_id,
      compData.convert_transaction
    ).catch(() => void 0)

    if (compData.payment_id) {
      const paymentModule = container.resolve(
        Modules.PAYMENT
      ) as IPaymentModuleService
      await reversePayment(
        paymentModule,
        compData.payment_id,
        compData.amount,
        compData.was_captured
      ).catch(() => void 0)
    }
  }
)
