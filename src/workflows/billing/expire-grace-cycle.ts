import { MedusaError, OrderStatus } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createHook,
  createStep,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import {
  deleteDraftOrdersWorkflow,
  emitEventStep,
} from "@medusajs/medusa/core-flows"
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
  fetchOrderWithPayments,
  resolveSubscriptionAndPlan,
  toDateOrNull,
  transitionPendingRetries,
} from "./steps/cycle-lifecycle-helpers"

export type ExpireGraceCycleInput = {
  cycle_id: string
  now?: Date | string
}

export type ExpireGraceCycleOutput = {
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
  skipped: boolean
  put_on_hold: boolean
  draft_deleted: boolean
  already_handled: boolean
}

type PreparedGraceCycle = {
  should_apply: boolean
  already_handled: boolean
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  now_iso: string
  default_timezone: string
  should_delete_draft: boolean
  will_reach_max_skipped: boolean
  needs_custom_hook: boolean
}

type GraceStepResult = ExpireGraceCycleOutput & {
  previous_status: SubscriptionStatus
  new_status: SubscriptionStatus
  expired: boolean
  next_billing_at: string | null
  skipped_cycles_count: number
}

type GraceCompensationData = {
  previous_cycle: {
    id: string
    status: CycleStatus
    draft_order_id: string | null
    metadata: Record<string, unknown> | null
  }
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    skipped_cycles_count: number
    next_billing_at: Date | null
    payment_retry_at: Date | null
  }
  canceled_retries: RetryCompensationSnapshot[]
}

const TERMINAL_STATUSES = new Set<string>([
  SubscriptionStatus.CANCELED,
  SubscriptionStatus.EXPIRED,
  SubscriptionStatus.FAILED,
])

export const prepareExpireGraceCycleStep = createStep(
  "prepare-expire-grace-cycle",
  async (
    input: ExpireGraceCycleInput,
    { container }
  ): Promise<StepResponse<PreparedGraceCycle>> => {
    if (
      typeof input.cycle_id !== "string" ||
      input.cycle_id.trim().length === 0
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid cycle_id: expected a non-empty string"
      )
    }

    const cycleId = input.cycle_id.trim()
    const now = toDateOrNull(input.now) ?? new Date()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const cycle = (await subscriptionModuleService.retrieveSubscriptionCycle(
      cycleId
    )) as SubscriptionCycleDTO

    const { subscription, plan } = await resolveSubscriptionAndPlan(
      subscriptionModuleService,
      cycle.subscription_id
    )

    const graceExpiresAt = toDateOrNull(cycle.grace_expires_at)
    if (
      cycle.status !== CycleStatus.DRAFT_OPEN ||
      !graceExpiresAt ||
      graceExpiresAt.getTime() > now.getTime()
    ) {
      return new StepResponse({
        should_apply: false,
        already_handled: cycle.status !== CycleStatus.DRAFT_OPEN,
        cycle,
        subscription,
        plan,
        now_iso: now.toISOString(),
        default_timezone: pluginOptions.default_timezone,
        should_delete_draft: false,
        will_reach_max_skipped: false,
        needs_custom_hook: false,
      })
    }

    let shouldDeleteDraft = false
    if (cycle.draft_order_id) {
      const order = await fetchOrderWithPayments(container, cycle.draft_order_id)
      if (order && !order.deleted_at) {
        if (
          order.status === OrderStatus.DRAFT &&
          order.is_draft_order !== false
        ) {
          shouldDeleteDraft = true
        } else if (order.status !== OrderStatus.CANCELED) {
          // Order was already converted to a placed non-canceled order; do not expire grace
          return new StepResponse({
            should_apply: false,
            already_handled: true,
            cycle,
            subscription,
            plan,
            now_iso: now.toISOString(),
            default_timezone: pluginOptions.default_timezone,
            should_delete_draft: false,
            will_reach_max_skipped: false,
            needs_custom_hook: false,
          })
        }
      }
    }

    const nextSkippedCount = (subscription.skipped_cycles_count ?? 0) + 1
    const maxSkipped = plan?.max_skipped_cycles ?? null
    const willReachMaxSkipped =
      typeof maxSkipped === "number" && nextSkippedCount >= maxSkipped

    const canAdvanceStatus =
      subscription.status === SubscriptionStatus.PENDING_PAYMENT ||
      subscription.status === SubscriptionStatus.ACTIVE ||
      subscription.status === SubscriptionStatus.PENDING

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
      canAdvanceStatus &&
      plan?.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK &&
      !hasPreResolvedCustomDate

    return new StepResponse({
      should_apply: true,
      already_handled: false,
      cycle,
      subscription,
      plan,
      now_iso: now.toISOString(),
      default_timezone: pluginOptions.default_timezone,
      should_delete_draft: shouldDeleteDraft,
      will_reach_max_skipped: willReachMaxSkipped,
      needs_custom_hook: needsCustomHook,
    })
  }
)

export const applyExpireGraceCycleStep = createStep(
  "apply-expire-grace-cycle",
  async (
    params: {
      prepared: PreparedGraceCycle
      custom_next_billing_date?: Date | string | null
    },
    { container }
  ): Promise<StepResponse<GraceStepResult, GraceCompensationData | null>> => {
    const { prepared } = params
    const { cycle, subscription, plan } = prepared
    const previousStatus = subscription.status as SubscriptionStatus

    if (!prepared.should_apply) {
      return new StepResponse(
        {
          cycle,
          subscription,
          skipped: false,
          put_on_hold: false,
          draft_deleted: false,
          already_handled: prepared.already_handled,
          previous_status: previousStatus,
          new_status: previousStatus,
          expired: false,
          next_billing_at: toDateOrNull(subscription.next_billing_at)
            ? toDateOrNull(subscription.next_billing_at)!.toISOString()
            : null,
          skipped_cycles_count: subscription.skipped_cycles_count ?? 0,
        },
        null
      )
    }

    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const now = toDateOrNull(prepared.now_iso) ?? new Date()

    const compData: GraceCompensationData = {
      previous_cycle: {
        id: cycle.id,
        status: cycle.status as CycleStatus,
        draft_order_id: cycle.draft_order_id ?? null,
        metadata: cycle.metadata ? { ...cycle.metadata } : null,
      },
      previous_subscription: {
        id: subscription.id,
        status: previousStatus,
        skipped_cycles_count: subscription.skipped_cycles_count ?? 0,
        next_billing_at: toDateOrNull(subscription.next_billing_at),
        payment_retry_at: toDateOrNull(subscription.payment_retry_at),
      },
      canceled_retries: [],
    }

    const draftOrderIdToDelete =
      prepared.should_delete_draft && cycle.draft_order_id
        ? cycle.draft_order_id
        : null
    const draftDeleted = Boolean(draftOrderIdToDelete)

    const nextSkippedCount = (subscription.skipped_cycles_count ?? 0) + 1
    let subPatch: Record<string, unknown> = {
      id: subscription.id,
      skipped_cycles_count: nextSkippedCount,
    }
    let putOnHold = false
    let shouldCancelRetries = false

    if (TERMINAL_STATUSES.has(previousStatus)) {
      subPatch = {
        ...subPatch,
        next_billing_at: null,
        payment_retry_at: null,
      }
    } else if (previousStatus === SubscriptionStatus.PENDING_CANCEL) {
      subPatch = {
        ...subPatch,
        next_billing_at: null,
        payment_retry_at: null,
      }
    } else if (prepared.will_reach_max_skipped) {
      putOnHold = true
      shouldCancelRetries = true
      subPatch = {
        ...subPatch,
        status: SubscriptionStatus.ON_HOLD,
        next_billing_at: null,
        payment_retry_at: null,
      }
    } else if (previousStatus === SubscriptionStatus.ON_HOLD) {
      subPatch = {
        ...subPatch,
        next_billing_at: null,
      }
    } else {
      const computedNext = computeNextCycleBillingDate({
        cycle,
        subscription,
        plan,
        defaultTimezone: prepared.default_timezone,
        customNextBillingDate: params.custom_next_billing_date,
      })
      const endAt = toDateOrNull(subscription.end_at)
      if (endAt && computedNext.getTime() > endAt.getTime()) {
        shouldCancelRetries = true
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

    let updatedCycle: SubscriptionCycleDTO
    let updatedSubscription: SubscriptionDTO
    try {
      const updatedCycleRaw =
        await subscriptionModuleService.updateSubscriptionCycles({
          id: cycle.id,
          status: CycleStatus.SKIPPED,
          draft_order_id: draftDeleted ? null : cycle.draft_order_id,
          metadata: {
            ...(cycle.metadata ?? {}),
            skipped_reason: "grace_expired",
            skipped_at: now.toISOString(),
            ...(draftOrderIdToDelete
              ? { deleted_draft_order_id: draftOrderIdToDelete }
              : {}),
          },
        })
      updatedCycle = (
        Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
      ) as SubscriptionCycleDTO

      const updatedSubRaw =
        await subscriptionModuleService.updateSubscriptions(subPatch)
      updatedSubscription = (
        Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
      ) as SubscriptionDTO

      if (shouldCancelRetries) {
        compData.canceled_retries = await transitionPendingRetries(
          subscriptionModuleService,
          {
            subscriptionId: subscription.id,
            targetStatus: RetryStatus.CANCELED,
          }
        )
      }

      if (draftOrderIdToDelete) {
        await deleteDraftOrdersWorkflow(container).run({
          input: { order_ids: [draftOrderIdToDelete] },
        })
      }
    } catch (err) {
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
      throw err
    }

    const newStatus = updatedSubscription.status as SubscriptionStatus
    const nextBillingAt = toDateOrNull(updatedSubscription.next_billing_at)

    return new StepResponse(
      {
        cycle: updatedCycle,
        subscription: updatedSubscription,
        skipped: true,
        put_on_hold: putOnHold,
        draft_deleted: draftDeleted,
        already_handled: false,
        previous_status: previousStatus,
        new_status: newStatus,
        expired:
          newStatus === SubscriptionStatus.EXPIRED &&
          previousStatus !== SubscriptionStatus.EXPIRED,
        next_billing_at: nextBillingAt ? nextBillingAt.toISOString() : null,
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

export const expireGraceCycleWorkflow = createWorkflow(
  "expire-grace-cycle",
  function (input: ExpireGraceCycleInput) {
    const prepared = prepareExpireGraceCycleStep(input)

    const resolveDateHookBox = when(
      "grace-resolve-next-billing-date-hook",
      { prepared },
      ({ prepared }) => prepared.should_apply && prepared.needs_custom_hook
    ).then(() => {
      const hookInput = transform(
        { prepared },
        ({ prepared }): ResolveNextBillingDateHookInput => ({
          subscription: prepared.subscription,
          plan: prepared.plan!,
          base_date: new Date(prepared.cycle.scheduled_for),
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

    const applied = applyExpireGraceCycleStep(applyInput)

    when(
      "grace-emit-cycle-skipped",
      { applied },
      ({ applied }) => applied.skipped
    ).then(() => {
      const eventData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription.id,
        cycle_id: applied.cycle.id,
        cycle_number: applied.cycle.cycle_number,
        skipped_cycles_count: applied.skipped_cycles_count,
        next_billing_at: applied.next_billing_at,
        reason: "grace_expired",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_SKIPPED,
        data: eventData,
      })
    })

    when(
      "grace-emit-expired",
      { applied },
      ({ applied }) => applied.skipped && applied.expired
    ).then(() => {
      const expiredData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription.id,
        previous_status: applied.previous_status,
        new_status: applied.new_status,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.EXPIRED,
        data: expiredData,
      }).config({ name: "emit-grace-expired" })
    })

    when(
      "grace-emit-status-changed",
      { applied },
      ({ applied }) =>
        applied.skipped && applied.previous_status !== applied.new_status
    ).then(() => {
      const statusData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription.id,
        previous_status: applied.previous_status,
        new_status: applied.new_status,
        reason: applied.put_on_hold
          ? "max_skipped_cycles_reached"
          : applied.expired
            ? "subscription_end_at_reached"
            : "grace_cycle_skipped",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-grace-status-changed" })
    })

    const output = transform(
      { applied },
      ({ applied }): ExpireGraceCycleOutput => ({
        cycle: applied.cycle,
        subscription: applied.subscription,
        skipped: applied.skipped,
        put_on_hold: applied.put_on_hold,
        draft_deleted: applied.draft_deleted,
        already_handled: applied.already_handled,
      })
    )

    return new WorkflowResponse(output, {
      hooks: [resolveDateHookBox.hooks[0]] as const,
    })
  }
)

export default expireGraceCycleWorkflow
