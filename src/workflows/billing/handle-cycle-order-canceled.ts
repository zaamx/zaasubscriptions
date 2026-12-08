import { MedusaError } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createHook,
  createStep,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import { emitEventStep } from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import type SubscriptionModuleService from "../../modules/subscription/service"
import {
  BillingAnchorMode,
  CycleStatus,
  type ResolveNextBillingDateHookInput,
  RetryStatus,
  type SubscriptionCycleDTO,
  type SubscriptionDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
  SubscriptionWorkflowEvents,
} from "../../modules/subscription/types"
import { getSubscriptionPluginOptions } from "../../modules/subscription/utils/plugin-options"
import {
  type RetryCompensationSnapshot,
  computeNextCycleBillingDate,
  findNonDeletedCycleByOrderId,
  resolveSubscriptionAndPlan,
  toDateOrNull,
  transitionPendingRetries,
} from "./steps/cycle-lifecycle-helpers"

export type HandleCycleOrderCanceledInput = {
  order_id: string
  canceled_at?: Date | string
}

export type HandleCycleOrderCanceledOutput = {
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  handled: boolean
  already_handled: boolean
}

type PreparedCycleCancel = {
  should_apply: boolean
  already_handled: boolean
  order_id: string
  canceled_at_iso: string
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  plan: SubscriptionPlanDTO | null
  default_timezone: string
  will_reach_max_skipped: boolean
  needs_custom_hook: boolean
}

type CancelCycleStepResult = HandleCycleOrderCanceledOutput & {
  order_id: string
  previous_cycle_status: CycleStatus | null
  previous_status: SubscriptionStatus | null
  new_status: SubscriptionStatus | null
  put_on_hold: boolean
  expired: boolean
  skipped_cycles_count: number
}

type CancelCycleCompensationData = {
  previous_cycle: {
    id: string
    status: CycleStatus
    metadata: Record<string, unknown> | null
  }
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    skipped_cycles_count: number
    completed_cycles: number
    next_billing_at: Date | null
    payment_retry_at: Date | null
  }
  canceled_retries: RetryCompensationSnapshot[]
}

const ALREADY_HANDLED_CYCLE_STATUSES = new Set<string>([
  CycleStatus.CANCELED,
  CycleStatus.SKIPPED,
  CycleStatus.FAILED,
])

const TERMINAL_SUBSCRIPTION_STATUSES = new Set<string>([
  SubscriptionStatus.CANCELED,
  SubscriptionStatus.EXPIRED,
  SubscriptionStatus.FAILED,
])

export const prepareCycleOrderCanceledStep = createStep(
  "prepare-cycle-order-canceled",
  async (
    input: HandleCycleOrderCanceledInput,
    { container }
  ): Promise<StepResponse<PreparedCycleCancel>> => {
    if (
      typeof input.order_id !== "string" ||
      input.order_id.trim().length === 0
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid order_id: expected a non-empty string"
      )
    }

    const orderId = input.order_id.trim()
    const canceledAt = toDateOrNull(input.canceled_at) ?? new Date()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const cycle = await findNonDeletedCycleByOrderId(
      subscriptionModuleService,
      orderId
    )
    if (!cycle) {
      return new StepResponse({
        should_apply: false,
        already_handled: false,
        order_id: orderId,
        canceled_at_iso: canceledAt.toISOString(),
        cycle: null,
        subscription: null,
        plan: null,
        default_timezone: pluginOptions.default_timezone,
        will_reach_max_skipped: false,
        needs_custom_hook: false,
      })
    }

    if (ALREADY_HANDLED_CYCLE_STATUSES.has(cycle.status)) {
      return new StepResponse({
        should_apply: false,
        already_handled: true,
        order_id: orderId,
        canceled_at_iso: canceledAt.toISOString(),
        cycle,
        subscription: null,
        plan: null,
        default_timezone: pluginOptions.default_timezone,
        will_reach_max_skipped: false,
        needs_custom_hook: false,
      })
    }

    const { subscription, plan } = await resolveSubscriptionAndPlan(
      subscriptionModuleService,
      cycle.subscription_id
    )

    const nextSkippedCount = (subscription.skipped_cycles_count ?? 0) + 1
    const maxSkipped = plan?.max_skipped_cycles ?? null
    const willReachMaxSkipped =
      typeof maxSkipped === "number" && nextSkippedCount >= maxSkipped

    const canAdvanceOnCancel =
      cycle.status === CycleStatus.DRAFT_OPEN &&
      (subscription.status === SubscriptionStatus.PENDING_PAYMENT ||
        subscription.status === SubscriptionStatus.ACTIVE ||
        subscription.status === SubscriptionStatus.PENDING)

    const cycleMeta = cycle.metadata as Record<string, unknown> | null
    const hasPreResolvedCustomDate = Boolean(
      toDateOrNull(
        typeof cycleMeta?.resolved_next_billing_at === "string"
          ? cycleMeta.resolved_next_billing_at
          : null
      )
    )

    const needsCustomHook =
      !willReachMaxSkipped &&
      canAdvanceOnCancel &&
      plan?.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK &&
      !hasPreResolvedCustomDate

    return new StepResponse({
      should_apply: true,
      already_handled: false,
      order_id: orderId,
      canceled_at_iso: canceledAt.toISOString(),
      cycle,
      subscription,
      plan,
      default_timezone: pluginOptions.default_timezone,
      will_reach_max_skipped: willReachMaxSkipped,
      needs_custom_hook: needsCustomHook,
    })
  }
)

export const applyCycleOrderCanceledStep = createStep(
  "apply-cycle-order-canceled",
  async (
    params: {
      prepared: PreparedCycleCancel
      custom_next_billing_date?: Date | string | null
    },
    { container }
  ): Promise<
    StepResponse<CancelCycleStepResult, CancelCycleCompensationData | null>
  > => {
    const { prepared } = params
    if (!prepared.should_apply || !prepared.cycle || !prepared.subscription) {
      return new StepResponse(
        {
          cycle: prepared.cycle,
          subscription: prepared.subscription,
          handled: false,
          already_handled: prepared.already_handled,
          order_id: prepared.order_id,
          previous_cycle_status: null,
          previous_status: null,
          new_status: null,
          put_on_hold: false,
          expired: false,
          skipped_cycles_count: 0,
        },
        null
      )
    }

    const { cycle, subscription, plan } = prepared
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const canceledAt = toDateOrNull(prepared.canceled_at_iso) ?? new Date()
    const previousCycleStatus = cycle.status as CycleStatus
    const previousStatus = subscription.status as SubscriptionStatus

    const compData: CancelCycleCompensationData = {
      previous_cycle: {
        id: cycle.id,
        status: previousCycleStatus,
        metadata: cycle.metadata ? { ...cycle.metadata } : null,
      },
      previous_subscription: {
        id: subscription.id,
        status: previousStatus,
        skipped_cycles_count: subscription.skipped_cycles_count ?? 0,
        completed_cycles: subscription.completed_cycles ?? 0,
        next_billing_at: toDateOrNull(subscription.next_billing_at),
        payment_retry_at: toDateOrNull(subscription.payment_retry_at),
      },
      canceled_retries: [],
    }

    const updatedCycleRaw =
      await subscriptionModuleService.updateSubscriptionCycles({
        id: cycle.id,
        status: CycleStatus.CANCELED,
        metadata: {
          ...(cycle.metadata ?? {}),
          canceled_at: canceledAt.toISOString(),
          previous_status: previousCycleStatus,
        },
      })
    const updatedCycle = (
      Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
    ) as SubscriptionCycleDTO

    const nextSkippedCount = (subscription.skipped_cycles_count ?? 0) + 1
    const wasCountedAsCompleted =
      previousCycleStatus === CycleStatus.PAID ||
      previousCycleStatus === CycleStatus.PAYMENT_AUTHORIZED
    const nextCompletedCycles = wasCountedAsCompleted
      ? Math.max(0, (subscription.completed_cycles ?? 0) - 1)
      : subscription.completed_cycles ?? 0

    let subPatch: Record<string, unknown> = {
      id: subscription.id,
      skipped_cycles_count: nextSkippedCount,
      completed_cycles: nextCompletedCycles,
    }
    let putOnHold = false
    let expired = false

    if (!TERMINAL_SUBSCRIPTION_STATUSES.has(previousStatus)) {
      if (prepared.will_reach_max_skipped) {
        putOnHold = true
        subPatch = {
          ...subPatch,
          status: SubscriptionStatus.ON_HOLD,
          next_billing_at: null,
          payment_retry_at: null,
        }
      } else if (
        previousCycleStatus === CycleStatus.DRAFT_OPEN &&
        (previousStatus === SubscriptionStatus.PENDING_PAYMENT ||
          previousStatus === SubscriptionStatus.ACTIVE ||
          previousStatus === SubscriptionStatus.PENDING)
      ) {
        const computedNext = computeNextCycleBillingDate({
          cycle,
          subscription,
          plan,
          defaultTimezone: prepared.default_timezone,
          customNextBillingDate: params.custom_next_billing_date,
        })
        const endAt = toDateOrNull(subscription.end_at)
        if (endAt && computedNext.getTime() > endAt.getTime()) {
          expired = true
          subPatch = {
            ...subPatch,
            status: SubscriptionStatus.EXPIRED,
            next_billing_at: null,
            payment_retry_at: null,
          }
        } else {
          subPatch = {
            ...subPatch,
            status: SubscriptionStatus.ACTIVE,
            next_billing_at: computedNext,
            payment_retry_at: null,
          }
        }
      }
    }

    let updatedSubscription: SubscriptionDTO
    try {
      const updatedSubRaw =
        await subscriptionModuleService.updateSubscriptions(subPatch)
      updatedSubscription = (
        Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
      ) as SubscriptionDTO

      compData.canceled_retries = await transitionPendingRetries(
        subscriptionModuleService,
        {
          subscriptionId: subscription.id,
          cycleId: cycle.id,
          targetStatus: RetryStatus.CANCELED,
        }
      )
    } catch (err) {
      await subscriptionModuleService
        .updateSubscriptionCycles(compData.previous_cycle)
        .catch(() => void 0)
      await subscriptionModuleService
        .updateSubscriptions(compData.previous_subscription)
        .catch(() => void 0)
      throw err
    }

    const newStatus = updatedSubscription.status as SubscriptionStatus

    return new StepResponse(
      {
        cycle: updatedCycle,
        subscription: updatedSubscription,
        handled: true,
        already_handled: false,
        order_id: prepared.order_id,
        previous_cycle_status: previousCycleStatus,
        previous_status: previousStatus,
        new_status: newStatus,
        put_on_hold: putOnHold,
        expired,
        skipped_cycles_count: nextSkippedCount,
      },
      compData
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
      .updateSubscriptionCycles(compData.previous_cycle)
      .catch(() => void 0)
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

export const handleCycleOrderCanceledWorkflow = createWorkflow(
  "handle-cycle-order-canceled",
  function (input: HandleCycleOrderCanceledInput) {
    const prepared = prepareCycleOrderCanceledStep(input)

    const resolveDateHookBox = when(
      "order-canceled-resolve-next-billing-date-hook",
      { prepared },
      ({ prepared }) => prepared.should_apply && prepared.needs_custom_hook
    ).then(() => {
      const hookInput = transform(
        { prepared },
        ({ prepared }): ResolveNextBillingDateHookInput => ({
          subscription: prepared.subscription!,
          plan: prepared.plan!,
          base_date: new Date(prepared.cycle!.scheduled_for),
        })
      )
      const resolveNextBillingDate = createHook<
        "resolveNextBillingDate",
        ResolveNextBillingDateHookInput,
        Date | string | undefined | void
      >("resolveNextBillingDate", hookInput)

      return {
        result: resolveNextBillingDate.getResult(),
        hooks: [resolveNextBillingDate] as const,
      }
    })

    const applyInput = transform(
      { prepared, resolveDateHookBox },
      ({ prepared, resolveDateHookBox }) => ({
        prepared,
        custom_next_billing_date:
          (resolveDateHookBox?.result as Date | string | undefined) ?? null,
      })
    )

    const applied = applyCycleOrderCanceledStep(applyInput)

    when(
      "order-canceled-emit-cycle-canceled",
      { applied },
      ({ applied }) => applied.handled
    ).then(() => {
      const eventData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        cycle_id: applied.cycle!.id,
        order_id: applied.order_id,
        previous_cycle_status: applied.previous_cycle_status,
        skipped_cycles_count: applied.skipped_cycles_count,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_CANCELED,
        data: eventData,
      })
    })

    when(
      "order-canceled-emit-expired",
      { applied },
      ({ applied }) => applied.handled && applied.expired
    ).then(() => {
      const expiredData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        previous_status: applied.previous_status,
        new_status: applied.new_status,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.EXPIRED,
        data: expiredData,
      }).config({ name: "emit-canceled-expired" })
    })

    when(
      "order-canceled-emit-status-changed",
      { applied },
      ({ applied }) =>
        applied.handled && applied.previous_status !== applied.new_status
    ).then(() => {
      const statusData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        previous_status: applied.previous_status,
        new_status: applied.new_status,
        reason: applied.put_on_hold
          ? "max_skipped_cycles_reached"
          : applied.expired
            ? "subscription_end_at_reached"
            : "cycle_order_canceled",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-canceled-status-changed" })
    })

    const output = transform(
      { applied },
      ({ applied }): HandleCycleOrderCanceledOutput => ({
        cycle: applied.cycle,
        subscription: applied.subscription,
        handled: applied.handled,
        already_handled: applied.already_handled,
      })
    )

    return new WorkflowResponse(output, {
      hooks: [resolveDateHookBox.hooks[0]] as const,
    })
  }
)

export default handleCycleOrderCanceledWorkflow
