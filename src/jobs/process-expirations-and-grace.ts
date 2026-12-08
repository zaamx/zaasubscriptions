import type { MedusaContainer } from "@medusajs/framework/types"
import { SUBSCRIPTION_MODULE } from "../modules/subscription"
import type SubscriptionModuleService from "../modules/subscription/service"
import { CycleStatus, SubscriptionStatus } from "../modules/subscription/types"
import { expireGraceCycleWorkflow } from "../workflows/billing/expire-grace-cycle"
import {
  forEachCursorPage,
  resolveLogger,
} from "../workflows/billing/steps/cycle-lifecycle-helpers"
import { expireSubscriptionWorkflow } from "../workflows/subscriptions/expire-subscription"

export type ProcessExpirationsAndGraceOptions = {
  now?: Date
  page_size?: number
}

export type ProcessExpirationFailure = {
  entity_type: "subscription" | "cycle"
  entity_id: string
  error: string
}

export type ProcessExpirationsAndGraceResult = {
  subscriptions_processed: number
  subscriptions_expired: number
  subscriptions_canceled: number
  cycles_processed: number
  cycles_skipped: number
  subscriptions_put_on_hold: number
  failed_count: number
  failed: ProcessExpirationFailure[]
}

const DEFAULT_PAGE_SIZE = 20

/**
 * Expires `active` / `pending_cancel` subscriptions past `end_at <= now`, and skips
 * `draft_open` cycles past `grace_expires_at <= now` using cursor pagination.
 */
export async function runProcessExpirationsAndGrace(
  container: MedusaContainer,
  opts: ProcessExpirationsAndGraceOptions = {}
): Promise<ProcessExpirationsAndGraceResult> {
  const logger = resolveLogger(container)
  const subscriptionModuleService = container.resolve(
    SUBSCRIPTION_MODULE
  ) as SubscriptionModuleService
  const now = opts.now instanceof Date ? opts.now : new Date()
  const pageSize =
    typeof opts.page_size === "number" && opts.page_size > 0
      ? Math.floor(opts.page_size)
      : DEFAULT_PAGE_SIZE

  let subscriptionsProcessed = 0
  let subscriptionsExpired = 0
  let subscriptionsCanceled = 0
  let cyclesProcessed = 0
  let cyclesSkipped = 0
  let subscriptionsPutOnHold = 0
  const failed: ProcessExpirationFailure[] = []

  // Phase 1: Subscriptions with end_at <= now in active or pending_cancel
  await forEachCursorPage(
    async (cursor, take) => {
      return await subscriptionModuleService.listSubscriptions(
        {
          status: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PENDING_CANCEL],
          end_at: { $lte: now },
          ...cursor,
        },
        {
          take,
          order: { id: "ASC" },
        }
      )
    },
    pageSize,
    async (batch) => {
      for (const subscription of batch) {
        subscriptionsProcessed += 1
        try {
          const { result } = await expireSubscriptionWorkflow(container).run({
            input: {
              subscription_id: subscription.id,
              now,
            },
          })
          if (result.expired) {
            subscriptionsExpired += 1
          } else if (result.canceled_pending_cancel) {
            subscriptionsCanceled += 1
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.error(
            `[process-expirations-and-grace] Failed to expire subscription "${subscription.id}": ${message}`
          )
          failed.push({
            entity_type: "subscription",
            entity_id: subscription.id,
            error: message,
          })
        }
      }
    }
  )

  // Phase 2: draft_open cycles past grace_expires_at <= now
  await forEachCursorPage(
    async (cursor, take) => {
      return await subscriptionModuleService.listSubscriptionCycles(
        {
          status: CycleStatus.DRAFT_OPEN,
          grace_expires_at: { $lte: now },
          ...cursor,
        },
        {
          take,
          order: { id: "ASC" },
        }
      )
    },
    pageSize,
    async (batch) => {
      for (const cycle of batch) {
        cyclesProcessed += 1
        try {
          const { result } = await expireGraceCycleWorkflow(container).run({
            input: {
              cycle_id: cycle.id,
              now,
            },
          })
          if (result.skipped) {
            cyclesSkipped += 1
          }
          if (result.put_on_hold) {
            subscriptionsPutOnHold += 1
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.error(
            `[process-expirations-and-grace] Failed to expire grace cycle "${cycle.id}": ${message}`
          )
          failed.push({
            entity_type: "cycle",
            entity_id: cycle.id,
            error: message,
          })
        }
      }
    }
  )

  return {
    subscriptions_processed: subscriptionsProcessed,
    subscriptions_expired: subscriptionsExpired,
    subscriptions_canceled: subscriptionsCanceled,
    cycles_processed: cyclesProcessed,
    cycles_skipped: cyclesSkipped,
    subscriptions_put_on_hold: subscriptionsPutOnHold,
    failed_count: failed.length,
    failed,
  }
}

export default async function processExpirationsAndGraceJob(
  container: MedusaContainer
): Promise<void> {
  const logger = resolveLogger(container)
  try {
    const result = await runProcessExpirationsAndGrace(container)
    logger.info(
      `[process-expirations-and-grace] subs_expired=${result.subscriptions_expired} subs_canceled=${result.subscriptions_canceled} cycles_skipped=${result.cycles_skipped} put_on_hold=${result.subscriptions_put_on_hold} failed=${result.failed_count}`
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(`[process-expirations-and-grace] Job failed: ${message}`)
  }
}

export const config = {
  name: "process-expirations-and-grace",
  schedule: "30 1 * * *",
}
