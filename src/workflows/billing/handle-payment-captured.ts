import {
  MedusaError,
  OrderStatus,
  PaymentCollectionStatus,
} from "@medusajs/framework/utils"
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
  resolvePaymentAndOrderForCapture,
  resolvePostCycleSubscriptionUpdate,
  resolveSubscriptionAndPlan,
  toDateOrNull,
  transitionPendingRetries,
} from "./steps/cycle-lifecycle-helpers"

export type HandlePaymentCapturedInput = {
  payment_id: string
  paid_at?: Date | string
}

export type HandlePaymentCapturedOutput = {
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  handled: boolean
  already_paid: boolean
}

type PreparedPaymentCapture = {
  should_apply: boolean
  already_paid: boolean
  mode: "promote_authorized" | "complete_draft_open" | "noop"
  payment_id: string
  order_id: string | null
  paid_at_iso: string
  cycle: SubscriptionCycleDTO | null
  subscription: SubscriptionDTO | null
  plan: SubscriptionPlanDTO | null
  default_timezone: string
  needs_custom_hook: boolean
}

type CaptureStepResult = HandlePaymentCapturedOutput & {
  payment_id: string
  order_id: string | null
  previous_status: SubscriptionStatus | null
  new_status: SubscriptionStatus | null
  expired: boolean
}

type CaptureCompensationData = {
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
  } | null
  succeeded_retries: RetryCompensationSnapshot[]
}

export const preparePaymentCapturedStep = createStep(
  "prepare-payment-captured",
  async (
    input: HandlePaymentCapturedInput,
    { container }
  ): Promise<StepResponse<PreparedPaymentCapture>> => {
    if (
      typeof input.payment_id !== "string" ||
      input.payment_id.trim().length === 0
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid payment_id: expected a non-empty string"
      )
    }

    const paymentId = input.payment_id.trim()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pluginOptions = getSubscriptionPluginOptions(container)

    const { payment, paymentCollection, orderId } =
      await resolvePaymentAndOrderForCapture(container, paymentId)

    const fallbackPaidAt = toDateOrNull(input.paid_at) ?? new Date()
    const paidAt =
      toDateOrNull(payment?.captured_at as Date | string | undefined) ??
      fallbackPaidAt

    const noopBase: PreparedPaymentCapture = {
      should_apply: false,
      already_paid: false,
      mode: "noop",
      payment_id: paymentId,
      order_id: orderId,
      paid_at_iso: paidAt.toISOString(),
      cycle: null,
      subscription: null,
      plan: null,
      default_timezone: pluginOptions.default_timezone,
      needs_custom_hook: false,
    }

    if (!payment) {
      return new StepResponse(noopBase)
    }

    let cycle: SubscriptionCycleDTO | null = null
    if (orderId) {
      cycle = await findNonDeletedCycleByOrderId(
        subscriptionModuleService,
        orderId
      )
    }
    if (
      !cycle &&
      typeof payment.metadata?.subscription_cycle_id === "string" &&
      payment.metadata.subscription_cycle_id.trim().length > 0
    ) {
      const candidate = await subscriptionModuleService
        .retrieveSubscriptionCycle(payment.metadata.subscription_cycle_id.trim())
        .catch(() => null)
      if (candidate && !candidate.deleted_at) {
        cycle = candidate as SubscriptionCycleDTO
      }
    }

    if (!cycle) {
      return new StepResponse(noopBase)
    }

    if (cycle.status === CycleStatus.PAID) {
      return new StepResponse({
        ...noopBase,
        already_paid: true,
        cycle,
      })
    }

    if (
      paymentCollection?.status === PaymentCollectionStatus.PARTIALLY_CAPTURED
    ) {
      return new StepResponse({
        ...noopBase,
        cycle,
      })
    }

    const { subscription, plan } = await resolveSubscriptionAndPlan(
      subscriptionModuleService,
      cycle.subscription_id
    )

    if (cycle.status === CycleStatus.PAYMENT_AUTHORIZED) {
      return new StepResponse({
        should_apply: true,
        already_paid: false,
        mode: "promote_authorized",
        payment_id: paymentId,
        order_id: orderId ?? cycle.draft_order_id ?? null,
        paid_at_iso: paidAt.toISOString(),
        cycle,
        subscription,
        plan,
        default_timezone: pluginOptions.default_timezone,
        needs_custom_hook: false,
      })
    }

    if (cycle.status === CycleStatus.DRAFT_OPEN) {
      const targetOrderId = orderId ?? cycle.draft_order_id
      const order = targetOrderId
        ? await fetchOrderWithPayments(container, targetOrderId)
        : null
      const orderConverted =
        Boolean(order) &&
        !order!.deleted_at &&
        order!.is_draft_order === false &&
        order!.status !== OrderStatus.DRAFT &&
        order!.status !== OrderStatus.CANCELED

      if (!orderConverted) {
        return new StepResponse({
          ...noopBase,
          cycle,
          subscription,
          plan,
        })
      }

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
        already_paid: false,
        mode: "complete_draft_open",
        payment_id: paymentId,
        order_id: targetOrderId ?? null,
        paid_at_iso: paidAt.toISOString(),
        cycle,
        subscription,
        plan,
        default_timezone: pluginOptions.default_timezone,
        needs_custom_hook: needsCustomHook,
      })
    }

    return new StepResponse({
      ...noopBase,
      cycle,
      subscription,
      plan,
    })
  }
)

export const applyPaymentCapturedStep = createStep(
  "apply-payment-captured",
  async (
    params: {
      prepared: PreparedPaymentCapture
      custom_next_billing_date?: Date | string | null
    },
    { container }
  ): Promise<StepResponse<CaptureStepResult, CaptureCompensationData | null>> => {
    const { prepared } = params
    if (
      !prepared.should_apply ||
      !prepared.cycle ||
      !prepared.subscription ||
      prepared.mode === "noop"
    ) {
      return new StepResponse(
        {
          cycle: prepared.cycle,
          subscription: prepared.subscription,
          handled: false,
          already_paid: prepared.already_paid,
          payment_id: prepared.payment_id,
          order_id: prepared.order_id,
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
    const paidAt = toDateOrNull(prepared.paid_at_iso) ?? new Date()
    const previousStatus = subscription.status as SubscriptionStatus

    const compData: CaptureCompensationData = {
      previous_cycle: {
        id: cycle.id,
        status: cycle.status as CycleStatus,
        converted_at: toDateOrNull(cycle.converted_at),
        paid_at: toDateOrNull(cycle.paid_at),
      },
      previous_subscription: null,
      succeeded_retries: [],
    }

    const updatedCycleRaw =
      await subscriptionModuleService.updateSubscriptionCycles({
        id: cycle.id,
        status: CycleStatus.PAID,
        converted_at: toDateOrNull(cycle.converted_at) ?? paidAt,
        paid_at: paidAt,
      })
    const updatedCycle = (
      Array.isArray(updatedCycleRaw) ? updatedCycleRaw[0] : updatedCycleRaw
    ) as SubscriptionCycleDTO

    let updatedSubscription = subscription
    let expired = false

    try {
      if (prepared.mode === "complete_draft_open") {
        compData.previous_subscription = {
          id: subscription.id,
          status: previousStatus,
          completed_cycles: subscription.completed_cycles ?? 0,
          last_cycle_at: toDateOrNull(subscription.last_cycle_at),
          next_billing_at: toDateOrNull(subscription.next_billing_at),
          payment_retry_at: toDateOrNull(subscription.payment_retry_at),
        }

        const nextCompletedCycles = (subscription.completed_cycles ?? 0) + 1
        const { nextStatus, nextBillingAt } =
          resolvePostCycleSubscriptionUpdate({
            subscription,
            plan,
            cycle,
            nextCompletedCycles,
            defaultTimezone: prepared.default_timezone,
            customNextBillingDate: params.custom_next_billing_date,
          })

        const updatedSubRaw =
          await subscriptionModuleService.updateSubscriptions({
            id: subscription.id,
            status: nextStatus,
            completed_cycles: nextCompletedCycles,
            last_cycle_at: paidAt,
            next_billing_at: nextBillingAt,
            payment_retry_at: null,
          })
        updatedSubscription = (
          Array.isArray(updatedSubRaw) ? updatedSubRaw[0] : updatedSubRaw
        ) as SubscriptionDTO
        expired =
          nextStatus === SubscriptionStatus.EXPIRED &&
          previousStatus !== SubscriptionStatus.EXPIRED
      }

      compData.succeeded_retries = await transitionPendingRetries(
        subscriptionModuleService,
        {
          subscriptionId: subscription.id,
          cycleId: cycle.id,
          targetStatus: RetryStatus.SUCCEEDED,
          attemptedAt: paidAt,
        }
      )
    } catch (err) {
      await subscriptionModuleService
        .updateSubscriptionCycles(compData.previous_cycle)
        .catch(() => void 0)
      if (compData.previous_subscription) {
        await subscriptionModuleService
          .updateSubscriptions(compData.previous_subscription)
          .catch(() => void 0)
      }
      throw err
    }

    const newStatus = updatedSubscription.status as SubscriptionStatus

    return new StepResponse(
      {
        cycle: updatedCycle,
        subscription: updatedSubscription,
        handled: true,
        already_paid: false,
        payment_id: prepared.payment_id,
        order_id: prepared.order_id,
        previous_status: previousStatus,
        new_status: newStatus,
        expired,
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

    if (compData.previous_subscription) {
      await subscriptionModuleService
        .updateSubscriptions(compData.previous_subscription)
        .catch(() => void 0)
    }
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

export const handlePaymentCapturedWorkflow = createWorkflow(
  "handle-payment-captured",
  function (input: HandlePaymentCapturedInput) {
    const prepared = preparePaymentCapturedStep(input)

    const resolveDateHookBox = when(
      "payment-captured-resolve-next-billing-date-hook",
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

    const applied = applyPaymentCapturedStep(applyInput)

    when(
      "payment-captured-emit-cycle-paid",
      { applied },
      ({ applied }) => applied.handled
    ).then(() => {
      const paidData = transform({ applied }, ({ applied }) => ({
        subscription_id: applied.subscription!.id,
        cycle_id: applied.cycle!.id,
        order_id: applied.order_id ?? applied.cycle!.draft_order_id,
        payment_id: applied.payment_id,
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_PAID,
        data: paidData,
      })
    })

    when(
      "payment-captured-emit-expired",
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
      }).config({ name: "emit-captured-expired" })
    })

    when(
      "payment-captured-emit-status-changed",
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
          : "payment_captured",
      }))
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: statusData,
      }).config({ name: "emit-captured-status-changed" })
    })

    const output = transform(
      { applied },
      ({ applied }): HandlePaymentCapturedOutput => ({
        cycle: applied.cycle,
        subscription: applied.subscription,
        handled: applied.handled,
        already_paid: applied.already_paid,
      })
    )

    return new WorkflowResponse(output, {
      hooks: [resolveDateHookBox.hooks[0]] as const,
    })
  }
)

export default handlePaymentCapturedWorkflow
