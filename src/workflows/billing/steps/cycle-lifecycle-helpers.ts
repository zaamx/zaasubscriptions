import type {
  IPaymentModuleService,
  MedusaContainer,
  OrderDTO,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  PaymentCollectionStatus,
} from "@medusajs/framework/utils"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  BillingAnchorMode,
  type BillingModeValue,
  RetryStatus,
  type SubscriptionCycleDTO,
  type SubscriptionDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import type { ResolvedSubscriptionPluginOptions } from "../../../modules/subscription/utils/plugin-options"
import {
  type PlanScheduleSpec,
  calculateNextBillingDate,
} from "../../../modules/subscription/utils/calendar"

export type RetryCompensationSnapshot = {
  id: string
  status: RetryStatus
  attempted_at: Date | null
}

export type OrderPaymentInspection = {
  outcome: "captured" | "authorized" | "unpaid"
  payment_id: string | null
  captured_at: Date | null
}

export const ORDER_WITH_PAYMENTS_FIELDS = [
  "id",
  "status",
  "is_draft_order",
  "total",
  "currency_code",
  "metadata",
  "deleted_at",
  "payment_collections.*",
  "payment_collections.payments.*",
  "payment_collections.payments.captures.*",
]

export function toDateOrNull(
  value: Date | string | null | undefined
): Date | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function toFiniteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value === "object") {
    const obj = value as { numeric?: unknown; valueOf?: () => unknown }
    if (obj.numeric !== undefined && obj.numeric !== null) {
      const parsed = Number(obj.numeric)
      if (Number.isFinite(parsed)) {
        return parsed
      }
    }
    if (typeof obj.valueOf === "function") {
      const prim = obj.valueOf()
      if (prim !== value) {
        const parsed = Number(prim)
        if (Number.isFinite(parsed)) {
          return parsed
        }
      }
    }
    const strParsed = Number(String(value))
    if (Number.isFinite(strParsed)) {
      return strParsed
    }
  }
  return null
}

export function toPlanScheduleSpec(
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

export async function resolveSubscriptionAndPlan(
  service: SubscriptionModuleService,
  subscriptionId: string
): Promise<{
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
}> {
  const subscription = (await service.retrieveSubscription(subscriptionId, {
    relations: ["plan"],
  })) as SubscriptionDTO & { plan?: SubscriptionPlanDTO | null }

  let plan: SubscriptionPlanDTO | null = subscription.plan ?? null
  if (!plan && subscription.plan_id) {
    plan = await service
      .retrieveSubscriptionPlan(subscription.plan_id)
      .catch(() => null)
  }

  return { subscription, plan }
}

export async function findNonDeletedCycleByOrderId(
  service: SubscriptionModuleService,
  orderId: string
): Promise<SubscriptionCycleDTO | null> {
  const cycles = await service.listSubscriptionCycles({
    draft_order_id: orderId,
  })
  const nonDeleted = (cycles ?? []).filter((c) => !c.deleted_at)
  if (nonDeleted.length === 0) {
    return null
  }
  return nonDeleted.sort(
    (a, b) => (b.cycle_number ?? 0) - (a.cycle_number ?? 0)
  )[0]
}

export function computeNextCycleBillingDate(params: {
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  defaultTimezone: string
  customNextBillingDate?: Date | string | null
}): Date {
  const { cycle, subscription, plan, defaultTimezone, customNextBillingDate } =
    params

  if (!plan) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Subscription "${subscription.id}" has no associated plan to calculate next billing date`
    )
  }

  const cycleMeta = cycle.metadata as Record<string, unknown> | null
  const customDate =
    toDateOrNull(customNextBillingDate) ??
    toDateOrNull(
      typeof cycleMeta?.resolved_next_billing_at === "string"
        ? cycleMeta.resolved_next_billing_at
        : null
    )

  const baseDate =
    toDateOrNull(cycle.scheduled_for) ??
    toDateOrNull(subscription.next_billing_at) ??
    toDateOrNull(subscription.start_at) ??
    new Date()

  if (
    plan.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK &&
    !customDate
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Cannot calculate next billing date for custom_hook plan "${plan.id}" without resolved_next_billing_at`
    )
  }

  return calculateNextBillingDate({
    baseDate,
    plan: toPlanScheduleSpec(plan, defaultTimezone),
    customResolver: customDate ? () => customDate : undefined,
  })
}

export function resolvePostCycleSubscriptionUpdate(params: {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  cycle: SubscriptionCycleDTO
  nextCompletedCycles: number
  defaultTimezone: string
  customNextBillingDate?: Date | string | null
}): {
  nextStatus: SubscriptionStatus
  nextBillingAt: Date | null
} {
  const {
    subscription,
    plan,
    cycle,
    nextCompletedCycles,
    defaultTimezone,
    customNextBillingDate,
  } = params
  const currentStatus = subscription.status as SubscriptionStatus
  const reachedDuration =
    typeof plan?.duration_cycles === "number" &&
    nextCompletedCycles >= plan.duration_cycles

  if (
    currentStatus === SubscriptionStatus.CANCELED ||
    currentStatus === SubscriptionStatus.EXPIRED ||
    currentStatus === SubscriptionStatus.FAILED
  ) {
    return {
      nextStatus: currentStatus,
      nextBillingAt: null,
    }
  }

  if (currentStatus === SubscriptionStatus.PENDING_CANCEL) {
    return {
      nextStatus: reachedDuration
        ? SubscriptionStatus.EXPIRED
        : SubscriptionStatus.PENDING_CANCEL,
      nextBillingAt: null,
    }
  }

  if (reachedDuration) {
    return {
      nextStatus: SubscriptionStatus.EXPIRED,
      nextBillingAt: null,
    }
  }

  const computedNext = computeNextCycleBillingDate({
    cycle,
    subscription,
    plan,
    defaultTimezone,
    customNextBillingDate,
  })

  const endAt = toDateOrNull(subscription.end_at)
  if (endAt && computedNext.getTime() > endAt.getTime()) {
    return {
      nextStatus: SubscriptionStatus.EXPIRED,
      nextBillingAt: null,
    }
  }

  return {
    nextStatus: SubscriptionStatus.ACTIVE,
    nextBillingAt: computedNext,
  }
}

const TERMINAL_SUBSCRIPTION_STATUSES = new Set<string>([
  SubscriptionStatus.CANCELED,
  SubscriptionStatus.EXPIRED,
  SubscriptionStatus.FAILED,
])

export function resolveSkippedCycleSubscriptionPatch(params: {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  cycle: SubscriptionCycleDTO
  nextSkippedCount: number
  willReachMaxSkipped: boolean
  canAdvanceSchedule: boolean
  now: Date
  defaultTimezone: string
  customNextBillingDate?: Date | string | null
  completedCycles?: number
}): {
  patch: Record<string, unknown>
  putOnHold: boolean
  expired: boolean
  shouldCancelRetries: boolean
} {
  const {
    subscription,
    plan,
    cycle,
    nextSkippedCount,
    willReachMaxSkipped,
    canAdvanceSchedule,
    now,
    defaultTimezone,
    customNextBillingDate,
    completedCycles,
  } = params

  const previousStatus = subscription.status as SubscriptionStatus
  const basePatch: Record<string, unknown> = {
    id: subscription.id,
    skipped_cycles_count: nextSkippedCount,
    ...(completedCycles !== undefined
      ? { completed_cycles: completedCycles }
      : {}),
  }

  if (TERMINAL_SUBSCRIPTION_STATUSES.has(previousStatus)) {
    return {
      patch: {
        ...basePatch,
        next_billing_at: null,
        payment_retry_at: null,
      },
      putOnHold: false,
      expired: false,
      shouldCancelRetries: false,
    }
  }

  if (previousStatus === SubscriptionStatus.PENDING_CANCEL) {
    return {
      patch: {
        ...basePatch,
        next_billing_at: null,
        payment_retry_at: null,
      },
      putOnHold: false,
      expired: false,
      shouldCancelRetries: false,
    }
  }

  const endAt = toDateOrNull(subscription.end_at)
  if (canAdvanceSchedule && endAt && endAt.getTime() <= now.getTime()) {
    return {
      patch: {
        ...basePatch,
        status: SubscriptionStatus.EXPIRED,
        next_billing_at: null,
        payment_retry_at: null,
      },
      putOnHold: false,
      expired: true,
      shouldCancelRetries: true,
    }
  }

  if (willReachMaxSkipped) {
    return {
      patch: {
        ...basePatch,
        status: SubscriptionStatus.ON_HOLD,
        next_billing_at: null,
        payment_retry_at: null,
      },
      putOnHold: true,
      expired: false,
      shouldCancelRetries: true,
    }
  }

  if (canAdvanceSchedule) {
    const computedNext = computeNextCycleBillingDate({
      cycle,
      subscription,
      plan,
      defaultTimezone,
      customNextBillingDate,
    })
    if (
      endAt &&
      (computedNext.getTime() > endAt.getTime() ||
        endAt.getTime() <= now.getTime())
    ) {
      return {
        patch: {
          ...basePatch,
          status: SubscriptionStatus.EXPIRED,
          next_billing_at: null,
          payment_retry_at: null,
        },
        putOnHold: false,
        expired: true,
        shouldCancelRetries: true,
      }
    }
    return {
      patch: {
        ...basePatch,
        status: SubscriptionStatus.ACTIVE,
        next_billing_at: computedNext,
        payment_retry_at: null,
      },
      putOnHold: false,
      expired: false,
      shouldCancelRetries: false,
    }
  }

  return {
    patch: {
      ...basePatch,
      ...(previousStatus === SubscriptionStatus.ON_HOLD
        ? { next_billing_at: null }
        : {}),
    },
    putOnHold: false,
    expired: false,
    shouldCancelRetries: false,
  }
}

export async function transitionPendingRetries(
  service: SubscriptionModuleService,
  params: {
    subscriptionId: string
    cycleId?: string | null
    targetStatus: RetryStatus.SUCCEEDED | RetryStatus.CANCELED
    attemptedAt?: Date
  }
): Promise<RetryCompensationSnapshot[]> {
  if (typeof service.listSubscriptionPaymentRetries !== "function") {
    return []
  }

  const pending = await service.listSubscriptionPaymentRetries({
    subscription_id: params.subscriptionId,
    status: RetryStatus.PENDING,
  })

  const matching = params.cycleId
    ? pending.filter((r) => !r.cycle_id || r.cycle_id === params.cycleId)
    : pending

  if (matching.length === 0) {
    return []
  }

  const snapshots: RetryCompensationSnapshot[] = matching.map((r) => ({
    id: r.id,
    status: RetryStatus.PENDING,
    attempted_at: toDateOrNull(r.attempted_at),
  }))

  await service.updateSubscriptionPaymentRetries(
    matching.map((r) => ({
      id: r.id,
      status: params.targetStatus,
      ...(params.attemptedAt ? { attempted_at: params.attemptedAt } : {}),
    }))
  )

  return snapshots
}

export async function fetchOrderWithPayments(
  container: MedusaContainer,
  orderId: string
): Promise<(OrderDTO & { payment_collections?: any[]; deleted_at?: Date | null }) | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_WITH_PAYMENTS_FIELDS,
    filters: { id: orderId },
  })
  return (data?.[0] as any) ?? null
}

export function inspectOrderPaymentState(
  order: Record<string, any> | null
): OrderPaymentInspection {
  if (!order) {
    return { outcome: "unpaid", payment_id: null, captured_at: null }
  }

  const collections: any[] = Array.isArray(order.payment_collections)
    ? order.payment_collections.filter(
        (pc) =>
          pc &&
          !pc.deleted_at &&
          pc.status !== PaymentCollectionStatus.CANCELED
      )
    : []

  for (const pc of collections) {
    const payments: any[] = Array.isArray(pc.payments)
      ? pc.payments.filter((p) => p && !p.deleted_at && !p.canceled_at)
      : []

    const capturedPayment = payments.find(
      (p) =>
        Boolean(p.captured_at) ||
        (Array.isArray(p.captures) && p.captures.length > 0)
    )

    if (
      pc.status === PaymentCollectionStatus.COMPLETED ||
      pc.status === "captured"
    ) {
      const targetPayment = capturedPayment ?? payments[0] ?? null
      return {
        outcome: "captured",
        payment_id: targetPayment?.id ?? null,
        captured_at: toDateOrNull(targetPayment?.captured_at) ?? new Date(),
      }
    }

    if (
      capturedPayment &&
      pc.status !== PaymentCollectionStatus.PARTIALLY_CAPTURED &&
      pc.status !== PaymentCollectionStatus.AUTHORIZED &&
      pc.status !== "requires_action"
    ) {
      return {
        outcome: "captured",
        payment_id: capturedPayment.id ?? null,
        captured_at: toDateOrNull(capturedPayment.captured_at) ?? new Date(),
      }
    }
  }

  for (const pc of collections) {
    const payments: any[] = Array.isArray(pc.payments)
      ? pc.payments.filter((p) => p && !p.deleted_at && !p.canceled_at)
      : []

    if (
      pc.status === PaymentCollectionStatus.AUTHORIZED ||
      pc.status === PaymentCollectionStatus.PARTIALLY_AUTHORIZED ||
      pc.status === PaymentCollectionStatus.PARTIALLY_CAPTURED
    ) {
      return {
        outcome: "authorized",
        payment_id: payments[0]?.id ?? null,
        captured_at: null,
      }
    }

    if (
      payments.length > 0 &&
      pc.status !== PaymentCollectionStatus.NOT_PAID &&
      pc.status !== PaymentCollectionStatus.AWAITING &&
      pc.status !== PaymentCollectionStatus.FAILED &&
      pc.status !== "requires_action"
    ) {
      return {
        outcome: "authorized",
        payment_id: payments[0].id ?? null,
        captured_at: null,
      }
    }
  }

  const totalNum = toFiniteNumberOrNull(order.total)
  if (totalNum !== null && totalNum <= 0) {
    return {
      outcome: "captured",
      payment_id: null,
      captured_at: new Date(),
    }
  }

  return { outcome: "unpaid", payment_id: null, captured_at: null }
}

export async function resolvePaymentAndOrderForCapture(
  container: MedusaContainer,
  paymentId: string
): Promise<{
  payment: Record<string, any> | null
  paymentCollection: Record<string, any> | null
  orderId: string | null
}> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  let payment: Record<string, any> | null = null

  try {
    const { data } = await query.graph({
      entity: "payment",
      fields: [
        "id",
        "captured_at",
        "payment_collection_id",
        "metadata",
        "payment_collection.id",
        "payment_collection.status",
        "payment_collection.order.id",
      ],
      filters: { id: paymentId },
    })
    payment = (data?.[0] as Record<string, any>) ?? null
  } catch {
    payment = null
  }

  if (!payment) {
    try {
      const paymentModule = container.resolve(
        Modules.PAYMENT
      ) as IPaymentModuleService
      payment = (await paymentModule
        .retrievePayment(paymentId)
        .catch(() => null)) as Record<string, any> | null
    } catch {
      payment = null
    }
  }

  if (!payment) {
    return { payment: null, paymentCollection: null, orderId: null }
  }

  const paymentCollection =
    (payment.payment_collection as Record<string, any> | undefined) ?? null
  let orderId: string | null =
    typeof paymentCollection?.order?.id === "string"
      ? paymentCollection.order.id
      : null

  const paymentCollectionId =
    (payment.payment_collection_id as string | undefined) ??
    (paymentCollection?.id as string | undefined) ??
    null

  if (!orderId && paymentCollectionId) {
    try {
      const { data: orderPayCols } = await query.graph({
        entity: "order_payment_collection",
        fields: ["order_id", "order.id", "payment_collection_id"],
        filters: { payment_collection_id: paymentCollectionId },
      })
      const linkRow = orderPayCols?.[0] as Record<string, any> | undefined
      orderId =
        (typeof linkRow?.order?.id === "string" ? linkRow.order.id : null) ??
        (typeof linkRow?.order_id === "string" ? linkRow.order_id : null)
    } catch {
      // Ignore if link query unavailable
    }
  }

  return { payment, paymentCollection, orderId }
}

export function resolveLogger(container: MedusaContainer): {
  info: (msg: string) => void
  warn: (msg: string) => void
  error: (msg: string) => void
} {
  try {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
      info?: (msg: string) => void
      warn?: (msg: string) => void
      error?: (msg: string) => void
    }
    if (logger && typeof logger.error === "function") {
      return {
        info: (msg: string) => logger.info?.(msg),
        warn: (msg: string) => logger.warn?.(msg),
        error: (msg: string) => logger.error?.(msg),
      }
    }
  } catch {
    // Fall back to console when logger is not registered
  }
  return console
}

export async function resolveEffectiveBillingMode(
  service: SubscriptionModuleService,
  subscription: SubscriptionDTO & { plan?: SubscriptionPlanDTO | null },
  pluginOptions: ResolvedSubscriptionPluginOptions
): Promise<BillingModeValue> {
  if (subscription.billing_mode) {
    return subscription.billing_mode as BillingModeValue
  }
  if (subscription.plan?.default_billing_mode) {
    return subscription.plan.default_billing_mode as BillingModeValue
  }
  if (subscription.plan_id) {
    const plan = await service
      .retrieveSubscriptionPlan(subscription.plan_id)
      .catch(() => null)
    if (plan?.default_billing_mode) {
      return plan.default_billing_mode as BillingModeValue
    }
  }
  return pluginOptions.default_billing_mode
}

/**
 * Cursor-paginates queries ordered by `id ASC` using `id > lastId` (never offset `skip`)
 * so mutating records out of the filter never skips pages or items.
 */
export async function forEachCursorPage<T extends { id: string }>(
  fetchPage: (cursor: { id?: { $gt: string } }, take: number) => Promise<T[]>,
  pageSize: number,
  onBatch: (batch: T[]) => Promise<void>
): Promise<void> {
  const normalizedPageSize =
    typeof pageSize === "number" && pageSize > 0 ? Math.floor(pageSize) : 20
  let lastId: string | undefined = undefined

  while (true) {
    const cursor = lastId ? { id: { $gt: lastId } } : {}
    const batch = await fetchPage(cursor, normalizedPageSize)
    if (!Array.isArray(batch) || batch.length === 0) {
      break
    }
    await onBatch(batch)
    lastId = batch[batch.length - 1].id
    if (batch.length < normalizedPageSize) {
      break
    }
  }
}
