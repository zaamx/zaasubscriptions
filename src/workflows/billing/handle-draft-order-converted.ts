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
  fetchOrderWithPayments,
  findNonDeletedCycleByOrderId,
  inspectOrderPaymentState,
  resolvePostCycleSubscriptionUpdate,
  resolveSubscriptionAndPlan,
  toDateOrNull,
  transitionPendingRetries,
} from "./steps/cycle-lifecycle-helpers"

export type HandleDraftOrderConvertedInput = {
  order_id: string
  converted_at?: Date | string
}

export type HandleDraftOrderConvertedOutput = {
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  handled: boolean
  outcome: "paid" | "payment_authorized" | "ignored"
}

type PreparedConversion = {
  should_apply: boolean
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  plan: SubscriptionPlanDTO | null
  outcome: "paid" | "payment_authorized" | "ignored"
  payment_id: string | null
  captured_at_iso: string | null
  effective_at_iso: string
  default_timezone: string
  needs_custom_hook: boolean
}

type ConversionStepResult = HandleDraftOrderConvertedOutput & {
  payment_id: string | null
  previous_status: SubscriptionStatus | null
  new_status: SubscriptionStatus | null
  expired: boolean
}

type ConversionCompensationData = {
  previous_cycle: {
    id: string
    status: CycleStatus
    converted_at: Date | null
    paid_at: Date | null
  }
  previous_subscription: {
    id: string
    status: SubscriptionStatus
    completed_cycles: number
    last_cycle_at: Date | null
    next_billing_at: Date | null
    payment_retry_at: Date | null
  }
  succeeded_retries: RetryCompensationSnapshot[]
}

export const prepareDraftOrderConversionStep = createStep(
  "prepare-draft-order-conversion",
  async (
    input: HandleDraftOrderConvertedInput,
    { container }
  ): Promise<StepResponse<PreparedConversion>> => {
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
    const effectiveAt = toDateOrNull(input.converted_at) ?? new Date()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const cycle = await findNonDeletedCycleByOrderId(
      subscriptionModuleService,
      orderId
    )
    if (!cycle || cycle.status !== CycleStatus.DRAFT_OPEN) {
      return new StepResponse({
        should_apply: false,
        cycle,
        subscription: null,
        plan: null,
        outcome: "ignored",
        payment_id: null,
        captured_at_iso: null,
        effective_at_iso: effectiveAt.toISOString(),
        default_timezone: pluginOptions.default_timezone,
        needs_custom_hook: false,
      })
    }

    const order = await fetchOrderWithPayments(container, orderId)
    const paymentState = inspectOrderPaymentState(order)
    if (paymentState.outcome === "unpaid") {
      return new StepResponse({
        should_apply: false,
        cycle,
        subscription: null,
        plan: null,
        outcome: "ignored",
        payment_id: null,
        captured_at_iso: null,
        effective_at_iso: effectiveAt.toISOString(),
        default_timezone: pluginOptions.default_timezone,
        needs_custom_hook: false,
      })
    }

    const { subscription, plan } = await resolveSubscriptionAndPlan(
      subscriptionModuleService,
      cycle.subscription_id
    )

    const nextCompleted = (subscription.completed_cycles ?? 0) + 1
    const reachedDuration =
      typeof plan?.duration_cycles === "number" &&
      nextCompleted >= plan.duration_cycles

    const cycleMeta = cycle.metadata as Record<string, unknown> | null
    const hasPreResolvedCustomDate = Boolean(
      toDateOrNull(
        typeof cycleMeta?.resolved_next_billing_at === "string"
          ? cycleMeta.resolved_next_billing_at
          : null
      )
    )

    const needsCustomHook =
      !reachedDuration &&
      plan?.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK &&
      !hasPreResolvedCustomDate

    return new StepResponse({
      should_apply: true,
      cycle,
      subscription,
      plan,
      outcome:
        paymentState.outcome === "captured" ? "paid" : "payment_authorized",
      payment_id: paymentState.payment_id,
      captured_at_iso: paymentState.captured_at
        ? paymentState.captured_at.toISOString()
        : null,
      effective_at_iso: effectiveAt.toISOString(),
      default_timezone: pluginOptions.default_timezone,
      needs_custom_hook: needsCustomHook,
    })
  }
)

export const applyDraftOrderConversionStep = createStep(
  "apply-draft-order-conversion",
  async (
    params: {
      prepared: PreparedConversion
      custom_next_billing_date?: Date | string | null
    },
    { container }
  ): Promise<StepResponse<ConversionStepResult, ConversionCompensationData | null>> => {
    const { prepared } = params
    if (
      !prepared.should_apply ||
      !prepared.cycle ||
      !prepared.subscription ||
      prepared.outcome === "ignored"
    ) {
      return new StepResponse(
        {
          cycle: prepared.cycle,
          subscription: prepared.subscription,
          handled: false,
          outcome: "ignored",
          payment_id: null,
          previous_status: null,
          new_status: null,
          expired: false,
        },
        null
      )
    }

    const { cycle, subscription, plan } = prepared
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const effectiveAt = toDateOrNull(prepared.effective_at_iso) ?? new Date()
    const paidAt =
      prepared.outcome === "paid"
        ? toDateOrNull(prepared.captured_at_iso) ?? effectiveAt
        : null
    const previousStatus = subscription.status as SubscriptionStatus

    const compData: ConversionCompensationData = {
      previous_cycle: {
        id: cycle.id,
        status: cycle.status as CycleStatus,
        converted_at: toDateOrNull(cycle.converted_at),
        paid_at: toDateOrNull(cycle.paid_at),
      },
      previous_subscription: {
        id: subscription.id,
        status: previousStatus,
        completed_cycles: subscription.completed_cycles ?? 0,
        last_cycle_at: toDateOrNull(subscription.last_cycle_at),
        next_billing_at: toDateOrNull(subscription.next_billing_at),
        payment_retry_at: toDateOrNull(subscription.payment_retry_at),
      },
      succeeded_retries: [],
    }

    const nextCompletedCycles = (subscription.completed_cycles ?? 0) + 1
    const { nextStatus, nextBillingAt } = resolvePostCycleSubscriptionUpdate({
      subscription,
      plan,
      cycle,
      nextCompletedCycles,
      defaultTimezone: prepared.default_timezone,
      customNextBillingDate: params.custom_next_billing_date,
    })

    const targetCycleStatus =
      prepared.outcome === "paid"
        ? CycleStatus.PAID
        : CycleStatus.PAYMENT_AUTHORIZED

    const updatedCycleRaw =
      await subscriptionModuleService.updateSubscriptionCycles({
        id: cycle.id,
        status: targetCycleStatus,
        converted_at: effectiveAt,
        paid_at: paidAt,
      })
    const updatedCycle = (
      Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
    ) as SubscriptionCycleDTO

    let updatedSubscription: SubscriptionDTO
    try {
      const updatedSubRaw =
        await subscriptionModuleService.updateSubscriptions({
          id: subscription.id,
          status: nextStatus,
          completed_cycles: nextCompletedCycles,
          last_cycle_at: effectiveAt,
          next_billing_at: nextBillingAt,
          payment_retry_at: null,
        })
      updatedSubscription = (
        Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
      ) as SubscriptionDTO

      compData.succeeded_retries = await transitionPendingRetries(
        subscriptionModuleService,
        {
          subscriptionId: subscription.id,
          cycleId: cycle.id,
          targetStatus: RetryStatus.SUCCEEDED,
          attemptedAt: effectiveAt,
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

    const finalStatus = updatedSubscription.status as SubscriptionStatus

    return new StepResponse(
      {
        cycle: updatedCycle,
        subscription: updatedSubscription,
        handled: true,
        outcome: prepared.outcome,
        payment_id: prepared.payment_id,
        previous_status: previousStatus,
        new_status: finalStatus,
        expired:
          finalStatus === SubscriptionStatus.EXPIRED &&
          previousStatus !== SubscriptionStatus.EXPIRED,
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
    if (compData.succeeded_retries.length > 0) {
      await subscriptionModuleService
        .updateSubscriptionPaymentRetries(
          compData.succeeded_retries.map((r) => ({
            id: r.id,
            status: r.status,
            attempted_at: r.attempted_at,
          }))
        )
        .catch(() => void 0)
    }
  }
)

export const handleDraftOrderConvertedWorkflow = createWorkflow(
  "handle-draft-order-converted",
  function (input: HandleDraftOrderConvertedInput) {
    const prepared = prepareDraftOrderConversionStep(input)

    const resolveDateHookBox = when(
      "converted-resolve-next-billing-date-hook",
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

    const applied = applyDraftOrderConversionStep(applyInput)

    when(
      "converted-emit-cycle-paid",
      { applied },
      ({ applied }) => applied.handled && applied.outcome === "paid"
    ).then(() => {
      const paidData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        cycle_id: applied.cycle!.id,
        order_id: applied.cycle!.draft_order_id,
        payment_id: applied.payment_id,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_PAID,
        data: paidData,
      })
    })

    when(
      "converted-emit-cycle-authorized",
      { applied },
      ({ applied }) =>
        applied.handled && applied.outcome === "payment_authorized"
    ).then(() => {
      const authData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        cycle_id: applied.cycle!.id,
        order_id: applied.cycle!.draft_order_id,
        payment_id: applied.payment_id,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_AUTHORIZED,
        data: authData,
      }).config({ name: "emit-cycle-authorized" })
    })

    when(
      "converted-emit-expired",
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
      }).config({ name: "emit-converted-expired" })
    })

    when(
      "converted-emit-status-changed",
      { applied },
      ({ applied }) =>
        applied.handled && applied.previous_status !== applied.new_status
    ).then(() => {
      const statusData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        previous_status: applied.previous_status,
        new_status: applied.new_status,
        reason: applied.expired
          ? "subscription_duration_completed"
          : "draft_order_converted",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-converted-status-changed" })
    })

    const output = transform(
      { applied },
      ({ applied }): HandleDraftOrderConvertedOutput => ({
        cycle: applied.cycle,
        subscription: applied.subscription,
        handled: applied.handled,
        outcome: applied.outcome,
      })
    )

    return new WorkflowResponse(output, {
      hooks: [resolveDateHookBox.hooks[0]] as const,
    })
  }
)

export default handleDraftOrderConvertedWorkflow
