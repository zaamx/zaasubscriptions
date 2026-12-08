import type { MedusaContainer } from "@medusajs/framework/types"
import { SUBSCRIPTION_MODULE } from "../modules/subscription"
import type SubscriptionModuleService from "../modules/subscription/service"
import {
  BillingMode,
  RetryStatus,
  SubscriptionStatus,
} from "../modules/subscription/types"
import {
  assertAutoBillingAllowed,
  getSubscriptionPluginOptions,
} from "../modules/subscription/utils/plugin-options"
import { generateSubscriptionDraftWorkflow } from "../workflows/billing/generate-subscription-draft"
import { handleBillingFailureWorkflow } from "../workflows/billing/handle-billing-failure"
import {
  forEachCursorPage,
  resolveEffectiveBillingMode,
  resolveLogger,
} from "../workflows/billing/steps/cycle-lifecycle-helpers"

export type ProcessPaymentRetriesOptions = {
  now?: Date
  page_size?: number
}

export type ProcessPaymentRetryFailure = {
  subscription_id: string
  error: string
  outcome: "retry_scheduled" | "exhausted" | "error"
}

export type ProcessPaymentRetriesResult = {
  processed: number
  succeeded: number
  skipped_staging_lock: number
  failed_count: number
  exhausted_count: number
  failed: ProcessPaymentRetryFailure[]
}

const DEFAULT_PAGE_SIZE = 20

/**
 * Retries `on_hold` subscriptions whose `payment_retry_at <= now` using
 * cursor pagination (`id > lastId`, `order: { id: "ASC" }`) and Staging Lock checks.
 */
export async function runProcessPaymentRetries(
  container: MedusaContainer,
  opts: ProcessPaymentRetriesOptions = {}
): Promise<ProcessPaymentRetriesResult> {
  const logger = resolveLogger(container)
  const subscriptionModuleService = container.resolve(
    SUBSCRIPTION_MODULE
  ) as SubscriptionModuleService
  const now = opts.now instanceof Date ? opts.now : new Date()
  const pageSize =
    typeof opts.page_size === "number" && opts.page_size > 0
      ? Math.floor(opts.page_size)
      : DEFAULT_PAGE_SIZE

  const pluginOptions = getSubscriptionPluginOptions(container)
  const autoBillingCheck = assertAutoBillingAllowed(pluginOptions)

  let processed = 0
  let succeeded = 0
  let skippedStagingLock = 0
  let exhaustedCount = 0
  const failed: ProcessPaymentRetryFailure[] = []

  await forEachCursorPage(
    async (cursor, take) => {
      return await subscriptionModuleService.listSubscriptions(
        {
          status: SubscriptionStatus.ON_HOLD,
          payment_retry_at: { $lte: now },
          ...cursor,
        },
        {
          take,
          order: { id: "ASC" },
          relations: ["plan"],
        }
      )
    },
    pageSize,
    async (batch) => {
      for (const subscription of batch) {
        processed += 1
        const effectiveBillingMode = await resolveEffectiveBillingMode(
          subscriptionModuleService,
          subscription,
          pluginOptions
        )

        if (
          effectiveBillingMode === BillingMode.AUTO_CHARGE &&
          !autoBillingCheck.allowed
        ) {
          logger.warn(
            `[process-payment-retries] Skipping auto_charge retry for "${subscription.id}" due to Staging Lock (${autoBillingCheck.reason ?? "blocked"})`
          )
          skippedStagingLock += 1
          continue
        }

        let pendingCycleId: string | null = null
        try {
          const pendingRetries =
            await subscriptionModuleService.listSubscriptionPaymentRetries({
              subscription_id: subscription.id,
              status: RetryStatus.PENDING,
            })
          const latestPending = [...(pendingRetries ?? [])].sort(
            (a, b) => (b.attempt_number ?? 0) - (a.attempt_number ?? 0)
          )[0]
          pendingCycleId = latestPending?.cycle_id ?? null

          await generateSubscriptionDraftWorkflow(container).run({
            input: {
              subscription_id: subscription.id,
              trigger: "retry",
            },
          })
          succeeded += 1
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.error(
            `[process-payment-retries] Retry failed for subscription "${subscription.id}": ${message}`
          )

          let outcome: ProcessPaymentRetryFailure["outcome"] = "error"
          try {
            const { result: failureResult } =
              await handleBillingFailureWorkflow(container).run({
                input: {
                  subscription_id: subscription.id,
                  cycle_id: pendingCycleId,
                  error_code: "payment_retry_failed",
                  error_message: message,
                  failed_at: now,
                },
              })
            outcome = failureResult.outcome
            if (failureResult.outcome === "exhausted") {
              exhaustedCount += 1
            }
          } catch (failureErr) {
            const failMsg =
              failureErr instanceof Error
                ? failureErr.message
                : String(failureErr)
            logger.error(
              `[process-payment-retries] Failed to record retry failure for "${subscription.id}": ${failMsg}`
            )
          }

          failed.push({
            subscription_id: subscription.id,
            error: message,
            outcome,
          })
        }
      }
    }
  )

  return {
    processed,
    succeeded,
    skipped_staging_lock: skippedStagingLock,
    failed_count: failed.length,
    exhausted_count: exhaustedCount,
    failed,
  }
}

export default async function processPaymentRetriesJob(
  container: MedusaContainer
): Promise<void> {
  const logger = resolveLogger(container)
  try {
    const result = await runProcessPaymentRetries(container)
    logger.info(
      `[process-payment-retries] processed=${result.processed} succeeded=${result.succeeded} skipped_staging_lock=${result.skipped_staging_lock} failed=${result.failed_count} exhausted=${result.exhausted_count}`
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(`[process-payment-retries] Job failed: ${message}`)
  }
}

export const config = {
  name: "process-payment-retries",
  schedule: "0 * * * *",
}
