import type { MedusaContainer } from "@medusajs/framework/types"
import { SUBSCRIPTION_MODULE } from "../modules/subscription"
import type SubscriptionModuleService from "../modules/subscription/service"
import {
  BillingMode,
  CycleStatus,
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

export type ProcessDueSubscriptionsOptions = {
  now?: Date
  page_size?: number
}

export type ProcessDueFailure = {
  subscription_id: string
  error: string
}

export type ProcessDueSubscriptionsResult = {
  processed: number
  succeeded: number
  skipped_staging_lock: number
  failed_count: number
  failed: ProcessDueFailure[]
}

const DEFAULT_PAGE_SIZE = 20

/**
 * Processes all `active` subscriptions whose `next_billing_at <= now` using
 * cursor pagination (`id > lastId`, `order: { id: "ASC" }`) and Staging Lock checks.
 * Exported for reuse by `POST /admin/subscriptions/process-due`.
 */
export async function runProcessDueSubscriptions(
  container: MedusaContainer,
  opts: ProcessDueSubscriptionsOptions = {}
): Promise<ProcessDueSubscriptionsResult> {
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
  const failed: ProcessDueFailure[] = []

  await forEachCursorPage(
    async (cursor, take) => {
      return await subscriptionModuleService.listSubscriptions(
        {
          status: SubscriptionStatus.ACTIVE,
          next_billing_at: { $lte: now },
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
            `[process-due-subscriptions] Skipping auto_charge subscription "${subscription.id}" due to Staging Lock (${autoBillingCheck.reason ?? "blocked"})`
          )
          skippedStagingLock += 1
          continue
        }

        try {
          await generateSubscriptionDraftWorkflow(container).run({
            input: {
              subscription_id: subscription.id,
              trigger: "scheduled",
            },
          })
          succeeded += 1
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.error(
            `[process-due-subscriptions] Failed to process subscription "${subscription.id}": ${message}`
          )
          failed.push({
            subscription_id: subscription.id,
            error: message,
          })

          if (effectiveBillingMode === BillingMode.AUTO_CHARGE) {
            try {
              const expectedCycleNumber =
                (subscription.completed_cycles ?? 0) + 1
              const existingCycles =
                await subscriptionModuleService.listSubscriptionCycles({
                  subscription_id: subscription.id,
                })
              const matchingCycle = (existingCycles ?? []).find(
                (c) =>
                  !c.deleted_at &&
                  c.cycle_number === expectedCycleNumber &&
                  (c.status === CycleStatus.FAILED ||
                    c.status === CycleStatus.CREATING)
              )
              await handleBillingFailureWorkflow(container).run({
                input: {
                  subscription_id: subscription.id,
                  cycle_id: matchingCycle?.id ?? null,
                  error_code: "scheduled_billing_error",
                  error_message: message,
                },
              })
            } catch (failureErr) {
              const failMsg =
                failureErr instanceof Error
                  ? failureErr.message
                  : String(failureErr)
              logger.error(
                `[process-due-subscriptions] Failed to record billing failure for "${subscription.id}": ${failMsg}`
              )
            }
          }
        }
      }
    }
  )

  return {
    processed,
    succeeded,
    skipped_staging_lock: skippedStagingLock,
    failed_count: failed.length,
    failed,
  }
}

export default async function processDueSubscriptionsJob(
  container: MedusaContainer
): Promise<void> {
  const logger = resolveLogger(container)
  try {
    const result = await runProcessDueSubscriptions(container)
    logger.info(
      `[process-due-subscriptions] processed=${result.processed} succeeded=${result.succeeded} skipped_staging_lock=${result.skipped_staging_lock} failed=${result.failed_count}`
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(`[process-due-subscriptions] Job failed: ${message}`)
  }
}

export const config = {
  name: "process-due-subscriptions",
  schedule: "0 1 * * *",
}
