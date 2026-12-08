import { MedusaError } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import { emitEventStep } from "@medusajs/medusa/core-flows"
import { DateTime } from "luxon"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import {
  CycleStatus,
  RetryStatus,
  type SubscriptionCycleDTO,
  type SubscriptionDTO,
  type SubscriptionPaymentRetryDTO,
  SubscriptionStatus,
  SubscriptionWorkflowEvents,
} from "../../modules/subscription/types"
import { getSubscriptionPluginOptions } from "../../modules/subscription/utils/plugin-options"

export type HandleBillingFailureInput = {
  subscription_id: string
  cycle_id?: string | null
  error_code?: string | null
  error_message?: string | null
  failed_at?: Date | string
}

export type HandleBillingFailureResult = {
  subscription: SubscriptionDTO
  outcome: "retry_scheduled" | "exhausted"
  retry: SubscriptionPaymentRetryDTO | null
  attempt_number: number
  max_attempts: number
}

type FailureStepInternalResult = HandleBillingFailureResult & {
  previous_status: SubscriptionStatus
  cycle_id: string | null
  error_code: string | null
  error_message: string | null
}

type FailureCompensationData = {
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    next_billing_at: Date | string | null
    payment_retry_at: Date | string | null
  }
  previous_pending_retries: Array<{
    id: string
    status: RetryStatus
    attempted_at: Date | string | null
    error_code: string | null
    error_message: string | null
  }>
  created_retry_id: string | null
  previous_cycle: {
    id: string
    status: CycleStatus
  } | null
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) {
    return 0
  }
  const ms =
    value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : 0
}

function getEpisodeRetries(
  retries: SubscriptionPaymentRetryDTO[],
  cycleId?: string | null
): SubscriptionPaymentRetryDTO[] {
  const scoped = cycleId
    ? retries.filter((r) => !r.cycle_id || r.cycle_id === cycleId)
    : retries

  const sorted = [...scoped].sort((a, b) => {
    const schedDiff =
      toTimestampMs(a.scheduled_for) - toTimestampMs(b.scheduled_for)
    if (schedDiff !== 0) {
      return schedDiff
    }
    const createdDiff =
      toTimestampMs((a as { created_at?: Date | string | null }).created_at) -
      toTimestampMs((b as { created_at?: Date | string | null }).created_at)
    if (createdDiff !== 0) {
      return createdDiff
    }
    return (a.attempt_number ?? 0) - (b.attempt_number ?? 0)
  })

  let startIndex = 0
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (
      sorted[i].status === RetryStatus.SUCCEEDED ||
      sorted[i].status === RetryStatus.CANCELED
    ) {
      startIndex = i + 1
      break
    }
  }
  return sorted.slice(startIndex)
}

/**
 * Records a billing failure attempt, schedules the next `SubscriptionPaymentRetry`
 * using `retry_intervals_hours`, or transitions the subscription to `failed` when
 * all retries are exhausted.
 */
export const handleBillingFailureStep = createStep(
  "handle-billing-failure",
  async (
    input: HandleBillingFailureInput,
    { container }
  ): Promise<StepResponse<FailureStepInternalResult, FailureCompensationData>> => {
    if (
      typeof input.subscription_id !== "string" ||
      input.subscription_id.trim().length === 0
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid subscription_id: expected a non-empty string"
      )
    }

    const subscriptionId = input.subscription_id.trim()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const subscription = (await subscriptionModuleService.retrieveSubscription(
      subscriptionId
    )) as SubscriptionDTO

    const failedAt = input.failed_at ? new Date(input.failed_at) : new Date()
    const errorCode = input.error_code ?? null
    const errorMessage = input.error_message ?? null

    const previousSubSnapshot: FailureCompensationData["previous_subscription"] =
      {
        id: subscription.id,
        status: subscription.status as SubscriptionStatus,
        next_billing_at: subscription.next_billing_at ?? null,
        payment_retry_at: subscription.payment_retry_at ?? null,
      }

    const allRetries =
      await subscriptionModuleService.listSubscriptionPaymentRetries({
        subscription_id: subscription.id,
      })
    const episodeRetries = getEpisodeRetries(allRetries, input.cycle_id)

    const pendingRetries = episodeRetries.filter(
      (r) => r.status === RetryStatus.PENDING
    )
    const previousPendingRetries: FailureCompensationData["previous_pending_retries"] =
      pendingRetries.map((r) => ({
        id: r.id,
        status: r.status as RetryStatus,
        attempted_at: r.attempted_at ?? null,
        error_code: r.error_code ?? null,
        error_message: r.error_message ?? null,
      }))

    if (pendingRetries.length > 0) {
      await subscriptionModuleService.updateSubscriptionPaymentRetries(
        pendingRetries.map((r) => ({
          id: r.id,
          status: RetryStatus.FAILED,
          attempted_at: failedAt,
          error_code: errorCode,
          error_message: errorMessage,
        }))
      )
    }

    const failedCount = episodeRetries.filter(
      (r) =>
        r.status === RetryStatus.FAILED || r.status === RetryStatus.PENDING
    ).length

    const intervals = pluginOptions.retry_intervals_hours.filter(
      (hours) => typeof hours === "number" && Number.isFinite(hours) && hours >= 0
    )

    if (failedCount < intervals.length) {
      const attemptNumber = failedCount + 1
      const delayHours = intervals[failedCount]
      const scheduledFor = DateTime.fromJSDate(failedAt, { zone: "UTC" })
        .plus({ hours: delayHours })
        .toJSDate()

      const createdRetryRaw =
        await subscriptionModuleService.createSubscriptionPaymentRetries({
          subscription_id: subscription.id,
          cycle_id: input.cycle_id ?? null,
          attempt_number: attemptNumber,
          status: RetryStatus.PENDING,
          scheduled_for: scheduledFor,
          attempted_at: null,
          error_code: errorCode,
          error_message: errorMessage,
        })
      const createdRetry = (
        Array.isArray(createdRetryRaw) ? createdRetryRaw[0] : createdRetryRaw
      ) as SubscriptionPaymentRetryDTO

      const updatedSubRaw = await subscriptionModuleService.updateSubscriptions({
        id: subscription.id,
        status: SubscriptionStatus.ON_HOLD,
        payment_retry_at: scheduledFor,
      })
      const updatedSubscription = (
        Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
      ) as SubscriptionDTO

      return new StepResponse(
        {
          subscription: updatedSubscription,
          outcome: "retry_scheduled",
          retry: createdRetry,
          attempt_number: attemptNumber,
          max_attempts: intervals.length,
          previous_status: previousSubSnapshot.status,
          cycle_id: input.cycle_id ?? null,
          error_code: errorCode,
          error_message: errorMessage,
        },
        {
          previous_subscription: previousSubSnapshot,
          previous_pending_retries: previousPendingRetries,
          created_retry_id: createdRetry.id,
          previous_cycle: null,
        }
      )
    }

    let previousCycleSnapshot: FailureCompensationData["previous_cycle"] = null
    if (input.cycle_id) {
      const cycle = (await subscriptionModuleService
        .retrieveSubscriptionCycle(input.cycle_id)
        .catch(() => null)) as SubscriptionCycleDTO | null
      if (cycle) {
        previousCycleSnapshot = {
          id: cycle.id,
          status: cycle.status as CycleStatus,
        }
        await subscriptionModuleService.updateSubscriptionCycles({
          id: cycle.id,
          status: CycleStatus.FAILED,
        })
      }
    }

    const updatedSubRaw = await subscriptionModuleService.updateSubscriptions({
      id: subscription.id,
      status: SubscriptionStatus.FAILED,
      next_billing_at: null,
      payment_retry_at: null,
    })
    const updatedSubscription = (
      Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
    ) as SubscriptionDTO

    return new StepResponse(
      {
        subscription: updatedSubscription,
        outcome: "exhausted",
        retry: null,
        attempt_number: failedCount,
        max_attempts: intervals.length,
        previous_status: previousSubSnapshot.status,
        cycle_id: input.cycle_id ?? null,
        error_code: errorCode,
        error_message: errorMessage,
      },
      {
        previous_subscription: previousSubSnapshot,
        previous_pending_retries: previousPendingRetries,
        created_retry_id: null,
        previous_cycle: previousCycleSnapshot,
      }
    )
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    if (compData.created_retry_id) {
      await subscriptionModuleService
        .deleteSubscriptionPaymentRetries(compData.created_retry_id)
        .catch(() => void 0)
    }
    if (compData.previous_pending_retries.length > 0) {
      await subscriptionModuleService
        .updateSubscriptionPaymentRetries(
          compData.previous_pending_retries.map((r) => ({
            ...r,
            attempted_at: toDateOrNull(r.attempted_at),
          }))
        )
        .catch(() => void 0)
    }
    if (compData.previous_cycle) {
      await subscriptionModuleService
        .updateSubscriptionCycles(compData.previous_cycle)
        .catch(() => void 0)
    }
    await subscriptionModuleService
      .updateSubscriptions({
        ...compData.previous_subscription,
        next_billing_at: toDateOrNull(
          compData.previous_subscription.next_billing_at
        ),
        payment_retry_at: toDateOrNull(
          compData.previous_subscription.payment_retry_at
        ),
      })
      .catch(() => void 0)
  }
)

export const handleBillingFailureWorkflow = createWorkflow(
  "handle-billing-failure",
  function (input: HandleBillingFailureInput) {
    const failureResult = handleBillingFailureStep(input)

    when(
      "billing-failure-emit-permanent",
      { failureResult },
      ({ failureResult }) => failureResult.outcome === "exhausted"
    ).then(() => {
      const eventData = transform({ failureResult }, ({ failureResult }) => ({
        subscription_id: failureResult.subscription.id,
        cycle_id: failureResult.cycle_id,
        attempt_number: failureResult.attempt_number,
        error_code: failureResult.error_code,
        error_message: failureResult.error_message,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.PAYMENT_FAILED_PERMANENTLY,
        data: eventData,
      })
    })

    when(
      "billing-failure-emit-status-changed",
      { failureResult },
      ({ failureResult }) =>
        failureResult.previous_status !== failureResult.subscription.status
    ).then(() => {
      const statusData = transform({ failureResult }, ({ failureResult }) => ({
        subscription_id: failureResult.subscription.id,
        previous_status: failureResult.previous_status,
        new_status: failureResult.subscription.status,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-failure-status-changed" })
    })

    const output = transform(
      { failureResult },
      ({ failureResult }): HandleBillingFailureResult => ({
        subscription: failureResult.subscription,
        outcome: failureResult.outcome,
        retry: failureResult.retry,
        attempt_number: failureResult.attempt_number,
        max_attempts: failureResult.max_attempts,
      })
    )

    return new WorkflowResponse(output)
  }
)

export default handleBillingFailureWorkflow
