import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import { SUBSCRIPTION_MODULE } from "../modules/subscription"
import type SubscriptionModuleService from "../modules/subscription/service"
import { CycleStatus } from "../modules/subscription/types"
import { handleCycleOrderCanceledWorkflow } from "../workflows/billing/handle-cycle-order-canceled"
import {
  findNonDeletedCycleByOrderId,
  resolveLogger,
} from "../workflows/billing/steps/cycle-lifecycle-helpers"

const TERMINAL_CYCLE_STATUSES = new Set<string>([
  CycleStatus.CANCELED,
  CycleStatus.SKIPPED,
  CycleStatus.FAILED,
])

export default async function orderCanceledHandler({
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
    if (!cycle || TERMINAL_CYCLE_STATUSES.has(cycle.status)) {
      return
    }

    await handleCycleOrderCanceledWorkflow(container).run({
      input: { order_id: orderId },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(
      `[order-canceled] Failed to handle order.canceled for "${orderId}": ${message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: OrderWorkflowEvents.CANCELED,
}
