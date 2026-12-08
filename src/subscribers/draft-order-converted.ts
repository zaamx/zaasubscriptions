import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import { SUBSCRIPTION_MODULE } from "../modules/subscription"
import type SubscriptionModuleService from "../modules/subscription/service"
import { CycleStatus } from "../modules/subscription/types"
import { handleDraftOrderConvertedWorkflow } from "../workflows/billing/handle-draft-order-converted"
import {
  findNonDeletedCycleByOrderId,
  resolveLogger,
} from "../workflows/billing/steps/cycle-lifecycle-helpers"

export default async function draftOrderConvertedHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = resolveLogger(container)
  const orderId = typeof data?.id === "string" ? data.id.trim() : ""
  if (!orderId) {
    return
  }

  try {
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const cycle = await findNonDeletedCycleByOrderId(
      subscriptionModuleService,
      orderId
    )
    if (!cycle || cycle.status !== CycleStatus.DRAFT_OPEN) {
      return
    }

    await handleDraftOrderConvertedWorkflow(container).run({
      input: { order_id: orderId },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(
      `[draft-order-converted] Failed to handle order.placed for "${orderId}": ${message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: OrderWorkflowEvents.PLACED,
}
