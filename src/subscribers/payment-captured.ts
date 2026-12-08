import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { PaymentEvents } from "@medusajs/framework/utils"
import { handlePaymentCapturedWorkflow } from "../workflows/billing/handle-payment-captured"
import { resolveLogger } from "../workflows/billing/steps/cycle-lifecycle-helpers"

export default async function paymentCapturedHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = resolveLogger(container)
  const paymentId = typeof data?.id === "string" ? data.id.trim() : ""
  if (!paymentId) {
    return
  }

  try {
    await handlePaymentCapturedWorkflow(container).run({
      input: { payment_id: paymentId },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(
      `[payment-captured] Failed to handle payment.captured for "${paymentId}": ${message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: PaymentEvents.CAPTURED,
}
