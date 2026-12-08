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
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import {
  RetryStatus,
  type SubscriptionDTO,
  SubscriptionStatus,
  SubscriptionWorkflowEvents,
} from "../../modules/subscription/types"
import {
  type RetryCompensationSnapshot,
  toDateOrNull,
  transitionPendingRetries,
} from "../billing/steps/cycle-lifecycle-helpers"

export type ExpireSubscriptionInput = {
  subscription_id: string
  now?: Date | string
}

export type ExpireSubscriptionOutput = {
  subscription: SubscriptionDTO
  previous_status: SubscriptionStatus
  new_status: SubscriptionStatus
  expired: boolean
  canceled_pending_cancel: boolean
  skipped: boolean
}

type ExpireStepInternalResult = ExpireSubscriptionOutput & {
  end_at: string | null
}

type ExpireSubscriptionCompensation = {
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    next_billing_at: Date | null
    payment_retry_at: Date | null
    canceled_at: Date | null
  }
  canceled_retries: RetryCompensationSnapshot[]
}

/**
 * Transitions an `active` subscription with `end_at <= now` to `expired`, or a
 * `pending_cancel` subscription with `end_at <= now` to `canceled`.
 */
export const expireSubscriptionStep = createStep(
  "expire-subscription",
  async (
    input: ExpireSubscriptionInput,
    { container }
  ): Promise<
    StepResponse<ExpireStepInternalResult, ExpireSubscriptionCompensation | null>
  > => {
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
    const now = toDateOrNull(input.now) ?? new Date()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const subscription = (await subscriptionModuleService.retrieveSubscription(
      subscriptionId
    )) as SubscriptionDTO

    const previousStatus = subscription.status as SubscriptionStatus
    const endAt = toDateOrNull(subscription.end_at)

    const canExpireActive = previousStatus === SubscriptionStatus.ACTIVE
    const canFinalizeCancel =
      previousStatus === SubscriptionStatus.PENDING_CANCEL

    if (
      (!canExpireActive && !canFinalizeCancel) ||
      !endAt ||
      endAt.getTime() > now.getTime()
    ) {
      return new StepResponse(
        {
          subscription,
          previous_status: previousStatus,
          new_status: previousStatus,
          expired: false,
          canceled_pending_cancel: false,
          skipped: true,
          end_at: endAt ? endAt.toISOString() : null,
        },
        null
      )
    }

    const previousSnapshot: ExpireSubscriptionCompensation["previous_subscription"] =
      {
        id: subscription.id,
        status: previousStatus,
        next_billing_at: toDateOrNull(subscription.next_billing_at),
        payment_retry_at: toDateOrNull(subscription.payment_retry_at),
        canceled_at: toDateOrNull(subscription.canceled_at),
      }

    const newStatus = canFinalizeCancel
      ? SubscriptionStatus.CANCELED
      : SubscriptionStatus.EXPIRED

    const updatedRaw = await subscriptionModuleService.updateSubscriptions({
      id: subscription.id,
      status: newStatus,
      next_billing_at: null,
      payment_retry_at: null,
      ...(canFinalizeCancel
        ? { canceled_at: toDateOrNull(subscription.canceled_at) ?? now }
        : {}),
    })
    const updatedSubscription = (
      Array.isArray(updatedRaw) ? updatedRaw[0] : updatedRaw
    ) as SubscriptionDTO

    let canceledRetries: RetryCompensationSnapshot[] = []
    try {
      canceledRetries = await transitionPendingRetries(
        subscriptionModuleService,
        {
          subscriptionId: subscription.id,
          targetStatus: RetryStatus.CANCELED,
        }
      )
    } catch (err) {
      await subscriptionModuleService
        .updateSubscriptions(previousSnapshot)
        .catch(() => void 0)
      throw err
    }

    return new StepResponse(
      {
        subscription: updatedSubscription,
        previous_status: previousStatus,
        new_status: newStatus,
        expired: newStatus === SubscriptionStatus.EXPIRED,
        canceled_pending_cancel: newStatus === SubscriptionStatus.CANCELED,
        skipped: false,
        end_at: endAt.toISOString(),
      },
      {
        previous_subscription: previousSnapshot,
        canceled_retries: canceledRetries,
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

    await subscriptionModuleService
      .updateSubscriptions(compData.previous_subscription)
      .catch(() => void 0)

    if (compData.canceled_retries.length > 0) {
      await subscriptionModuleService
        .updateSubscriptionPaymentRetries(
          compData.canceled_retries.map((r) => ({
            id: r.id,
            status: r.status,
            attempted_at: r.attempted_at,
          }))
        )
        .catch(() => void 0)
    }
  }
)

export const expireSubscriptionWorkflow = createWorkflow(
  "expire-subscription",
  function (input: ExpireSubscriptionInput) {
    const result = expireSubscriptionStep(input)

    when(
      "expire-subscription-emit-expired",
      { result },
      ({ result }) => !result.skipped && result.expired
    ).then(() => {
      const expiredData = transform({ result }, ({ result }) => ({
        subscription_id: result.subscription.id,
        previous_status: result.previous_status,
        new_status: result.new_status,
        end_at: result.end_at,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.EXPIRED,
        data: expiredData,
      })
    })

    when(
      "expire-subscription-emit-status-changed",
      { result },
      ({ result }) =>
        !result.skipped && result.previous_status !== result.new_status
    ).then(() => {
      const statusData = transform({ result }, ({ result }) => ({
        subscription_id: result.subscription.id,
        previous_status: result.previous_status,
        new_status: result.new_status,
        reason: result.expired
          ? "subscription_end_at_reached"
          : "pending_cancel_period_ended",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-expire-status-changed" })
    })

    const output = transform(
      { result },
      ({ result }): ExpireSubscriptionOutput => ({
        subscription: result.subscription,
        previous_status: result.previous_status,
        new_status: result.new_status,
        expired: result.expired,
        canceled_pending_cancel: result.canceled_pending_cancel,
        skipped: result.skipped,
      })
    )

    return new WorkflowResponse(output)
  }
)

export default expireSubscriptionWorkflow
