import type { OrderDTO } from "@medusajs/framework/types"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { DateTime } from "luxon"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  BillingMode,
  type BillingModeValue,
  CycleStatus,
  RetryStatus,
  type SubscriptionCycleDTO,
  type SubscriptionDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import {
  type PlanScheduleSpec,
  calculateNextBillingDate,
} from "../../../modules/subscription/utils/calendar"
import type { ResolvedSubscriptionPluginOptions } from "../../../modules/subscription/utils/plugin-options"

export type FinalizeCycleStateInput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  cycle: SubscriptionCycleDTO
  draft_order: OrderDTO
  billing_mode: BillingModeValue
  plugin_options: ResolvedSubscriptionPluginOptions
  custom_next_billing_date?: Date | string | null
  paid_at?: Date | string | null
}

export type FinalizeCycleStateOutput = {
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
  draft_order: OrderDTO
}

type FinalizeCompensationData = {
  previous_cycle: {
    id: string
    status: CycleStatus
    draft_order_id: string | null
    grace_expires_at: Date | string | null
    converted_at: Date | string | null
    paid_at: Date | string | null
    metadata: Record<string, unknown> | null
  }
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    completed_cycles: number
    last_cycle_at: Date | string | null
    next_billing_at: Date | string | null
    payment_retry_at: Date | string | null
  }
  succeeded_retry_ids: string[]
}

function toValidDateOrUndefined(value: Date | string | null | undefined): Date | undefined {
  if (!value) {
    return undefined
  }
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function toPlanScheduleSpec(
  plan: SubscriptionPlanDTO,
  defaultTimezone: string
): PlanScheduleSpec {
  return {
    id: plan.id,
    interval_unit: plan.interval_unit,
    interval_count: plan.interval_count,
    duration_cycles: plan.duration_cycles,
    billing_anchor_mode: plan.billing_anchor_mode,
    anchor_day: plan.anchor_day,
    anchor_month: plan.anchor_month,
    anchor_cutoff_days: plan.anchor_cutoff_days,
    timezone: plan.timezone || defaultTimezone || "UTC",
  }
}

/**
 * Transitions `SubscriptionCycle` and `Subscription` to their post-generation states:
 * - `draft_manual`: cycle `draft_open` with `grace_expires_at`, subscription `pending_payment`.
 * - `auto_charge`: cycle `paid`, increments `completed_cycles`, advances `next_billing_at`
 *   (or expires when `duration_cycles`/`end_at` reached), and resolves any pending retries.
 */
export const finalizeCycleStateStep = createStep(
  "finalize-cycle-state",
  async (
    input: FinalizeCycleStateInput,
    { container }
  ): Promise<StepResponse<FinalizeCycleStateOutput, FinalizeCompensationData>> => {
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const { subscription, plan, cycle, draft_order, billing_mode, plugin_options } =
      input
    const now = new Date()
    const customNextDate = toValidDateOrUndefined(input.custom_next_billing_date)

    const previousCycleSnapshot: FinalizeCompensationData["previous_cycle"] = {
      id: cycle.id,
      status: cycle.status as CycleStatus,
      draft_order_id: cycle.draft_order_id ?? null,
      grace_expires_at: cycle.grace_expires_at ?? null,
      converted_at: cycle.converted_at ?? null,
      paid_at: cycle.paid_at ?? null,
      metadata: cycle.metadata ? { ...cycle.metadata } : null,
    }

    const previousSubscriptionSnapshot: FinalizeCompensationData["previous_subscription"] =
      {
        id: subscription.id,
        status: subscription.status as SubscriptionStatus,
        completed_cycles: subscription.completed_cycles ?? 0,
        last_cycle_at: subscription.last_cycle_at ?? null,
        next_billing_at: subscription.next_billing_at ?? null,
        payment_retry_at: subscription.payment_retry_at ?? null,
      }

    if (billing_mode === BillingMode.AUTO_CHARGE) {
      const paidAt = toValidDateOrUndefined(input.paid_at) ?? now
      const nextCompletedCycles = (subscription.completed_cycles ?? 0) + 1
      const reachedDuration =
        typeof plan.duration_cycles === "number" &&
        nextCompletedCycles >= plan.duration_cycles

      let computedNextBilling: Date | null = null
      let pastEndAt = false
      if (!reachedDuration) {
        const baseDate = new Date(cycle.scheduled_for)
        computedNextBilling = calculateNextBillingDate({
          baseDate,
          plan: toPlanScheduleSpec(plan, plugin_options.default_timezone),
          customResolver: customNextDate ? () => customNextDate : undefined,
        })
        pastEndAt = subscription.end_at
          ? computedNextBilling.getTime() >
            new Date(subscription.end_at).getTime()
          : false
      }

      const nextStatus =
        reachedDuration || pastEndAt
          ? SubscriptionStatus.EXPIRED
          : SubscriptionStatus.ACTIVE
      const nextBillingAt =
        reachedDuration || pastEndAt ? null : computedNextBilling

      const updatedCycleRaw =
        await subscriptionModuleService.updateSubscriptionCycles({
          id: cycle.id,
          status: CycleStatus.PAID,
          draft_order_id: draft_order.id,
          converted_at: paidAt,
          paid_at: paidAt,
        })
      const updatedCycle = (
        Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
      ) as SubscriptionCycleDTO

      const updatedSubRaw = await subscriptionModuleService.updateSubscriptions({
        id: subscription.id,
        status: nextStatus,
        completed_cycles: nextCompletedCycles,
        last_cycle_at: paidAt,
        next_billing_at: nextBillingAt,
        payment_retry_at: null,
      })
      const updatedSubscription = (
        Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
      ) as SubscriptionDTO

      const pendingRetries =
        await subscriptionModuleService.listSubscriptionPaymentRetries({
          subscription_id: subscription.id,
          status: RetryStatus.PENDING,
        })
      const succeededRetryIds: string[] = []
      if (pendingRetries.length > 0) {
        await subscriptionModuleService.updateSubscriptionPaymentRetries(
          pendingRetries.map((r) => {
            succeededRetryIds.push(r.id)
            return {
              id: r.id,
              status: RetryStatus.SUCCEEDED,
              attempted_at: paidAt,
            }
          })
        )
      }

      return new StepResponse(
        {
          cycle: updatedCycle,
          subscription: updatedSubscription,
          draft_order,
        },
        {
          previous_cycle: previousCycleSnapshot,
          previous_subscription: previousSubscriptionSnapshot,
          succeeded_retry_ids: succeededRetryIds,
        }
      )
    }

    const graceDays =
      typeof plan.grace_days === "number"
        ? plan.grace_days
        : plugin_options.default_grace_days
    const graceExpiresAt = DateTime.fromJSDate(now, { zone: "UTC" })
      .plus({ days: Math.max(0, graceDays) })
      .toJSDate()

    const cycleMetadata = {
      ...(cycle.metadata ?? {}),
      ...(customNextDate
        ? { resolved_next_billing_at: customNextDate.toISOString() }
        : {}),
    }

    const updatedCycleRaw =
      await subscriptionModuleService.updateSubscriptionCycles({
        id: cycle.id,
        status: CycleStatus.DRAFT_OPEN,
        draft_order_id: draft_order.id,
        grace_expires_at: graceExpiresAt,
        metadata: cycleMetadata,
      })
    const updatedCycle = (
      Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
    ) as SubscriptionCycleDTO

    const updatedSubRaw = await subscriptionModuleService.updateSubscriptions({
      id: subscription.id,
      status: SubscriptionStatus.PENDING_PAYMENT,
      last_cycle_at: now,
      payment_retry_at: null,
    })
    const updatedSubscription = (
      Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
    ) as SubscriptionDTO

    return new StepResponse(
      {
        cycle: updatedCycle,
        subscription: updatedSubscription,
        draft_order,
      },
      {
        previous_cycle: previousCycleSnapshot,
        previous_subscription: previousSubscriptionSnapshot,
        succeeded_retry_ids: [],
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
      .updateSubscriptionCycles({
        ...compData.previous_cycle,
        grace_expires_at:
          toValidDateOrUndefined(compData.previous_cycle.grace_expires_at) ??
          null,
        converted_at:
          toValidDateOrUndefined(compData.previous_cycle.converted_at) ?? null,
        paid_at:
          toValidDateOrUndefined(compData.previous_cycle.paid_at) ?? null,
      })
      .catch(() => void 0)
    await subscriptionModuleService
      .updateSubscriptions({
        ...compData.previous_subscription,
        last_cycle_at:
          toValidDateOrUndefined(compData.previous_subscription.last_cycle_at) ??
          null,
        next_billing_at:
          toValidDateOrUndefined(
            compData.previous_subscription.next_billing_at
          ) ?? null,
        payment_retry_at:
          toValidDateOrUndefined(
            compData.previous_subscription.payment_retry_at
          ) ?? null,
      })
      .catch(() => void 0)

    if (compData.succeeded_retry_ids.length > 0) {
      await subscriptionModuleService
        .updateSubscriptionPaymentRetries(
          compData.succeeded_retry_ids.map((id) => ({
            id,
            status: RetryStatus.PENDING,
            attempted_at: null,
          }))
        )
        .catch(() => void 0)
    }
  }
)
