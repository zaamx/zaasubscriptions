import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  ActorType,
  BillingAnchorMode,
  RetryStatus,
  type SubscriptionDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import {
  calculateExpirationDate,
  calculateNextBillingDate,
} from "../../../modules/subscription/utils/calendar"
import { getSubscriptionPluginOptions } from "../../../modules/subscription/utils/plugin-options"
import {
  assertEnum,
  toPlanScheduleSpec,
} from "./validate-items-and-plans"

export type TransitionAction = "pause" | "resume" | "cancel" | "skip_cycle"

export type TransitionStatusStepInput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  action: TransitionAction
  customer_id?: string | null
  actor_type?: ActorType | `${ActorType}` | null
  actor_id?: string | null
  cancel_at_period_end?: boolean
  reason?: string | null
  next_billing_at?: Date | string | null
  clear_end_at?: boolean
  end_at?: Date | string | null
}

export type TransitionStatusStepOutput = {
  subscription: SubscriptionDTO
  previous_status: SubscriptionStatus
  new_status: SubscriptionStatus
  action: TransitionAction
  actor_type: ActorType
  actor_id: string | null
  reason: string | null
}

type TransitionCompensationData = {
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    next_billing_at: Date | string | null
    payment_retry_at: Date | string | null
    end_at: Date | string | null
    canceled_at: Date | string | null
    suspension_count: number
    skipped_cycles_count: number
  }
  canceled_retry_ids: string[]
}

const VALID_ACTIONS = new Set<string>([
  "pause",
  "resume",
  "cancel",
  "skip_cycle",
])
const VALID_ACTOR_TYPES = new Set<string>(Object.values(ActorType))

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

async function cancelPendingRetriesForSubscription(
  service: SubscriptionModuleService,
  subscriptionId: string,
  canceledRetryIds: string[]
): Promise<void> {
  if (typeof service.listSubscriptionPaymentRetries !== "function") {
    return
  }
  const pendingRetries = await service.listSubscriptionPaymentRetries({
    subscription_id: subscriptionId,
    status: RetryStatus.PENDING,
  })
  if (pendingRetries.length > 0) {
    await service.updateSubscriptionPaymentRetries(
      pendingRetries.map((r) => ({
        id: r.id,
        status: RetryStatus.CANCELED,
      }))
    )
    for (const r of pendingRetries) {
      canceledRetryIds.push(r.id)
    }
  }
}

async function revertTransitionMutations(
  subscriptionModuleService: SubscriptionModuleService,
  compData: TransitionCompensationData
): Promise<void> {
  await subscriptionModuleService
    .updateSubscriptions({
      ...compData.previous_subscription,
      next_billing_at: toDateOrNull(
        compData.previous_subscription.next_billing_at
      ),
      payment_retry_at: toDateOrNull(
        compData.previous_subscription.payment_retry_at
      ),
      end_at: toDateOrNull(compData.previous_subscription.end_at),
      canceled_at: toDateOrNull(compData.previous_subscription.canceled_at),
    })
    .catch(() => void 0)

  if (compData.canceled_retry_ids.length > 0) {
    await subscriptionModuleService
      .updateSubscriptionPaymentRetries(
        compData.canceled_retry_ids.map((id) => ({
          id,
          status: RetryStatus.PENDING,
        }))
      )
      .catch(() => void 0)
  }
}

/**
 * Enforces the subscription lifecycle state machine (`pause`, `resume`, `cancel`,
 * `skip_cycle`), customer suspension limits, `pending_cancel` handling, and
 * full snapshot rollback compensation.
 */
export const transitionStatusStep = createStep(
  "transition-subscription-status",
  async (
    input: TransitionStatusStepInput,
    { container }
  ): Promise<StepResponse<TransitionStatusStepOutput, TransitionCompensationData>> => {
    const action = assertEnum<TransitionAction>(
      input.action,
      VALID_ACTIONS,
      "action"
    )
    const effectiveActorType = assertEnum<ActorType>(
      input.actor_type ?? (input.customer_id ? ActorType.CUSTOMER : ActorType.ADMIN),
      VALID_ACTOR_TYPES,
      "actor_type"
    )
    const actorId =
      typeof input.actor_id === "string" && input.actor_id.trim().length > 0
        ? input.actor_id.trim()
        : typeof input.customer_id === "string" &&
            input.customer_id.trim().length > 0
          ? input.customer_id.trim()
          : null

    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const { subscription, plan } = input
    const now = new Date()
    const previousStatus = subscription.status as SubscriptionStatus

    const previousSnapshot: TransitionCompensationData["previous_subscription"] = {
      id: subscription.id,
      status: previousStatus,
      next_billing_at: subscription.next_billing_at ?? null,
      payment_retry_at: subscription.payment_retry_at ?? null,
      end_at: subscription.end_at ?? null,
      canceled_at: subscription.canceled_at ?? null,
      suspension_count: subscription.suspension_count ?? 0,
      skipped_cycles_count: subscription.skipped_cycles_count ?? 0,
    }

    let updatePatch: Record<string, unknown> = { id: subscription.id }
    let shouldCancelPendingRetries = false
    const canceledRetryIds: string[] = []

    if (action === "pause") {
      if (previousStatus !== SubscriptionStatus.ACTIVE) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Cannot pause subscription "${subscription.id}" in status "${previousStatus}"`
        )
      }

      const currentSuspensions = subscription.suspension_count ?? 0
      if (
        effectiveActorType === ActorType.CUSTOMER &&
        currentSuspensions >= pluginOptions.max_customer_suspensions
      ) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Customer suspension limit (${pluginOptions.max_customer_suspensions}) reached for subscription "${subscription.id}"`
        )
      }

      updatePatch = {
        id: subscription.id,
        status: SubscriptionStatus.ON_HOLD,
        suspension_count: currentSuspensions + 1,
        next_billing_at: null,
        payment_retry_at: null,
      }
    } else if (action === "resume") {
      if (
        previousStatus !== SubscriptionStatus.ON_HOLD &&
        previousStatus !== SubscriptionStatus.PENDING_CANCEL
      ) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Cannot resume subscription "${subscription.id}" from status "${previousStatus}"`
        )
      }

      const currentEndAt = toDateOrNull(subscription.end_at)
      if (previousStatus === SubscriptionStatus.PENDING_CANCEL) {
        if (!currentEndAt || currentEndAt.getTime() <= now.getTime()) {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `Cannot resume subscription "${subscription.id}": period end_at has already passed`
          )
        }

        const startAt = toDateOrNull(subscription.start_at)
        let restoredEndAt: Date | null = null
        if (
          plan &&
          typeof plan.duration_cycles === "number" &&
          startAt &&
          plan.billing_anchor_mode !== BillingAnchorMode.CUSTOM_HOOK
        ) {
          restoredEndAt = calculateExpirationDate(
            startAt,
            toPlanScheduleSpec(plan, pluginOptions.default_timezone)
          )
        }

        updatePatch = {
          id: subscription.id,
          status: SubscriptionStatus.ACTIVE,
          next_billing_at: currentEndAt,
          end_at: restoredEndAt,
          canceled_at: null,
          payment_retry_at: null,
        }
      } else {
        let effectiveEndAt: Date | null = currentEndAt
        let shouldPatchEndAt = false

        if (effectiveActorType === ActorType.ADMIN) {
          if (input.clear_end_at === true) {
            effectiveEndAt = null
            shouldPatchEndAt = true
          } else if (input.end_at !== undefined) {
            if (input.end_at === null) {
              effectiveEndAt = null
              shouldPatchEndAt = true
            } else {
              const parsedEndAt = toDateOrNull(input.end_at)
              if (!parsedEndAt) {
                throw new MedusaError(
                  MedusaError.Types.INVALID_DATA,
                  "Invalid end_at date"
                )
              }
              effectiveEndAt = parsedEndAt
              shouldPatchEndAt = true
            }
          }
        }

        if (effectiveEndAt && effectiveEndAt.getTime() <= now.getTime()) {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `Cannot resume subscription "${subscription.id}": end_at has already passed`
          )
        }

        const existingNext = toDateOrNull(subscription.next_billing_at)
        let restoredNextBilling: Date
        if (
          effectiveActorType === ActorType.ADMIN &&
          input.next_billing_at !== undefined &&
          input.next_billing_at !== null
        ) {
          const parsedNext = toDateOrNull(input.next_billing_at)
          if (!parsedNext) {
            throw new MedusaError(
              MedusaError.Types.INVALID_DATA,
              "Invalid next_billing_at date"
            )
          }
          restoredNextBilling = parsedNext
        } else if (existingNext && existingNext.getTime() > now.getTime()) {
          restoredNextBilling = existingNext
        } else if (
          plan &&
          plan.billing_anchor_mode !== BillingAnchorMode.CUSTOM_HOOK
        ) {
          restoredNextBilling = calculateNextBillingDate({
            baseDate: now,
            plan: toPlanScheduleSpec(plan, pluginOptions.default_timezone),
          })
        } else {
          restoredNextBilling = now
        }

        updatePatch = {
          id: subscription.id,
          status: SubscriptionStatus.ACTIVE,
          next_billing_at: restoredNextBilling,
          ...(shouldPatchEndAt ? { end_at: effectiveEndAt } : {}),
          canceled_at: null,
          payment_retry_at: null,
        }
      }

      shouldCancelPendingRetries = true
    } else if (action === "cancel") {
      if (
        previousStatus === SubscriptionStatus.CANCELED ||
        previousStatus === SubscriptionStatus.EXPIRED
      ) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Cannot cancel subscription "${subscription.id}" because it is already "${previousStatus}"`
        )
      }
      if (
        previousStatus === SubscriptionStatus.PENDING_CANCEL &&
        input.cancel_at_period_end === true
      ) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Subscription "${subscription.id}" is already pending cancellation`
        )
      }

      const currentNextBilling = toDateOrNull(subscription.next_billing_at)
      const shouldDeferCancel =
        input.cancel_at_period_end === true &&
        previousStatus === SubscriptionStatus.ACTIVE &&
        currentNextBilling !== null &&
        currentNextBilling.getTime() > now.getTime()

      if (shouldDeferCancel) {
        updatePatch = {
          id: subscription.id,
          status: SubscriptionStatus.PENDING_CANCEL,
          end_at: currentNextBilling,
          next_billing_at: null,
          canceled_at: now,
        }
      } else {
        updatePatch = {
          id: subscription.id,
          status: SubscriptionStatus.CANCELED,
          next_billing_at: null,
          payment_retry_at: null,
          canceled_at: now,
        }
        shouldCancelPendingRetries = true
      }
    } else if (action === "skip_cycle") {
      if (previousStatus !== SubscriptionStatus.ACTIVE) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Cannot skip cycle for subscription "${subscription.id}" in status "${previousStatus}"`
        )
      }

      const nextSkippedCount = (subscription.skipped_cycles_count ?? 0) + 1
      const maxSkipped = plan?.max_skipped_cycles ?? null

      if (typeof maxSkipped === "number" && nextSkippedCount >= maxSkipped) {
        updatePatch = {
          id: subscription.id,
          status: SubscriptionStatus.ON_HOLD,
          skipped_cycles_count: nextSkippedCount,
          next_billing_at: null,
        }
      } else {
        if (!plan) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            `Subscription "${subscription.id}" has no associated plan to calculate next billing date`
          )
        }
        if (plan.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            `Cannot skip cycle automatically for custom_hook plan "${plan.id}"`
          )
        }
        const baseDate =
          toDateOrNull(subscription.next_billing_at) ??
          toDateOrNull(subscription.start_at) ??
          now
        const nextBillingAt = calculateNextBillingDate({
          baseDate,
          plan: toPlanScheduleSpec(plan, pluginOptions.default_timezone),
        })

        updatePatch = {
          id: subscription.id,
          skipped_cycles_count: nextSkippedCount,
          next_billing_at: nextBillingAt,
        }
      }
    }

    const updatedRaw =
      await subscriptionModuleService.updateSubscriptions(updatePatch)
    const updatedSubscription = (
      Array.isArray(updatedRaw) ? updatedRaw[0] : updatedRaw
    ) as SubscriptionDTO

    if (shouldCancelPendingRetries) {
      try {
        await cancelPendingRetriesForSubscription(
          subscriptionModuleService,
          subscription.id,
          canceledRetryIds
        )
      } catch (err) {
        await revertTransitionMutations(subscriptionModuleService, {
          previous_subscription: previousSnapshot,
          canceled_retry_ids: canceledRetryIds,
        })
        throw err
      }
    }

    const newStatus = updatedSubscription.status as SubscriptionStatus

    return new StepResponse(
      {
        subscription: updatedSubscription,
        previous_status: previousStatus,
        new_status: newStatus,
        action,
        actor_type: effectiveActorType,
        actor_id: actorId,
        reason: input.reason ?? null,
      },
      {
        previous_subscription: previousSnapshot,
        canceled_retry_ids: canceledRetryIds,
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
    await revertTransitionMutations(subscriptionModuleService, compData)
  }
)
