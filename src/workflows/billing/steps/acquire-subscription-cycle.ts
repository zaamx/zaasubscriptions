import type { OrderDTO } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { setTimeout as delay } from "timers/promises"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  BillingMode,
  type BillingModeValue,
  CycleStatus,
  type SubscriptionCycleDTO,
  type SubscriptionDTO,
  type SubscriptionItemDTO,
  type SubscriptionPlanDTO,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import { buildCycleKey } from "../../../modules/subscription/utils/calendar"
import {
  type ResolvedSubscriptionPluginOptions,
  assertAutoBillingAllowed,
  getSubscriptionPluginOptions,
} from "../../../modules/subscription/utils/plugin-options"
import { fetchOrderById } from "./order-fields"

export type BillingTrigger = "scheduled" | "immediate" | "manual_early" | "retry"

export type AcquireSubscriptionCycleInput = {
  subscription_id: string
  trigger: BillingTrigger
  force_cycle_key?: string
}

export type AcquireSubscriptionCycleOutput = {
  already_existed: boolean
  cycle: SubscriptionCycleDTO
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  items: SubscriptionItemDTO[]
  effective_billing_mode: BillingModeValue
  plugin_options: ResolvedSubscriptionPluginOptions
  existing_draft_order: OrderDTO | null
}

type CycleCompensationData =
  | { created_cycle_id: string }
  | {
      restored_cycle: {
        id: string
        status: CycleStatus
        draft_order_id: string | null
        metadata: Record<string, unknown> | null
      }
    }
  | null

const VALID_TRIGGERS = new Set<BillingTrigger>([
  "scheduled",
  "immediate",
  "manual_early",
  "retry",
])

const TERMINAL_STATUSES = new Set<string>([
  SubscriptionStatus.CANCELED,
  SubscriptionStatus.EXPIRED,
  SubscriptionStatus.FAILED,
  SubscriptionStatus.PENDING_CANCEL,
])

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false
  }
  const e = err as { code?: unknown; type?: unknown; message?: unknown }
  if (
    e.code === "23505" ||
    e.type === MedusaError.Types.DUPLICATE_ERROR
  ) {
    return true
  }
  const msg = typeof e.message === "string" ? e.message : ""
  return /duplicate key|unique constraint|UQ_subscription_cycle_key/i.test(msg)
}

function resolveScheduledFor(
  subscription: SubscriptionDTO,
  trigger: BillingTrigger
): Date {
  if (trigger === "immediate") {
    return subscription.start_at ? new Date(subscription.start_at) : new Date()
  }
  if (trigger === "manual_early") {
    return subscription.next_billing_at
      ? new Date(subscription.next_billing_at)
      : new Date()
  }
  if (subscription.next_billing_at) {
    return new Date(subscription.next_billing_at)
  }
  return subscription.start_at ? new Date(subscription.start_at) : new Date()
}

async function resolveInFlightCycle(
  service: SubscriptionModuleService,
  subscriptionId: string,
  cycleKey: string
): Promise<SubscriptionCycleDTO | undefined> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = await service.listSubscriptionCycles({
      subscription_id: subscriptionId,
      cycle_key: cycleKey,
    })
    const cycle = found.find((c) => !c.deleted_at)
    if (!cycle || cycle.draft_order_id || cycle.status !== CycleStatus.CREATING) {
      return cycle
    }
    await delay(30)
  }
  const latest = await service.listSubscriptionCycles({
    subscription_id: subscriptionId,
    cycle_key: cycleKey,
  })
  return latest.find((c) => !c.deleted_at)
}

function buildExistingOutput(
  cycle: SubscriptionCycleDTO,
  subscription: SubscriptionDTO,
  plan: SubscriptionPlanDTO,
  items: SubscriptionItemDTO[],
  effectiveBillingMode: BillingModeValue,
  pluginOptions: ResolvedSubscriptionPluginOptions,
  existingOrder: OrderDTO
): AcquireSubscriptionCycleOutput {
  return {
    already_existed: true,
    cycle,
    subscription,
    plan,
    items,
    effective_billing_mode: effectiveBillingMode,
    plugin_options: pluginOptions,
    existing_draft_order: existingOrder,
  }
}

/**
 * Idempotently acquires a `SubscriptionCycle` row for `(subscription_id, cycle_key)`,
 * enforcing Staging Lock before any mutation when `auto_charge` is triggered automatically.
 */
export const acquireSubscriptionCycleStep = createStep(
  "acquire-subscription-cycle",
  async (
    input: AcquireSubscriptionCycleInput,
    { container }
  ): Promise<StepResponse<AcquireSubscriptionCycleOutput, CycleCompensationData>> => {
    if (
      typeof input.subscription_id !== "string" ||
      input.subscription_id.trim().length === 0
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid subscription_id: expected a non-empty string"
      )
    }
    if (!VALID_TRIGGERS.has(input.trigger)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid billing trigger "${String(input.trigger)}"`
      )
    }

    const subscriptionId = input.subscription_id.trim()
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    const subscription = (await subscriptionModuleService.retrieveSubscription(
      subscriptionId,
      { relations: ["plan", "items"] }
    )) as SubscriptionDTO & {
      plan?: SubscriptionPlanDTO | null
      items?: SubscriptionItemDTO[]
    }

    let plan = subscription.plan ?? null
    if (!plan && subscription.plan_id) {
      plan = await subscriptionModuleService.retrieveSubscriptionPlan(
        subscription.plan_id
      )
    }
    if (!plan) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription "${subscription.id}" has no associated plan`
      )
    }

    const items = Array.isArray(subscription.items)
      ? subscription.items.filter((i) => !i.deleted_at)
      : []
    if (items.length === 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription "${subscription.id}" has no items to bill`
      )
    }

    if (TERMINAL_STATUSES.has(subscription.status)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot generate draft for subscription "${subscription.id}" in status "${subscription.status}"`
      )
    }
    if (
      subscription.status === SubscriptionStatus.ON_HOLD &&
      input.trigger !== "retry"
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Subscription "${subscription.id}" is on_hold and can only be billed via retry`
      )
    }

    const pluginOptions = getSubscriptionPluginOptions(container)
    const effectiveBillingMode: BillingModeValue =
      (subscription.billing_mode as BillingModeValue | undefined) ??
      (plan.default_billing_mode as BillingModeValue | undefined) ??
      pluginOptions.default_billing_mode

    if (
      effectiveBillingMode === BillingMode.AUTO_CHARGE &&
      (input.trigger === "scheduled" || input.trigger === "retry")
    ) {
      const check = assertAutoBillingAllowed(pluginOptions)
      if (!check.allowed) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Automatic billing is blocked by Staging Lock (${check.reason ?? "not_allowed"})`
        )
      }
    }

    const scheduledFor = resolveScheduledFor(subscription, input.trigger)
    const cycleNumber = (subscription.completed_cycles ?? 0) + 1
    const cycleKey =
      input.force_cycle_key?.trim() ||
      buildCycleKey(subscription.id, cycleNumber, scheduledFor)

    const existingList = await subscriptionModuleService.listSubscriptionCycles({
      subscription_id: subscription.id,
      cycle_key: cycleKey,
    })
    const existing = existingList.find((c) => !c.deleted_at)

    if (existing) {
      if (
        existing.status === CycleStatus.FAILED &&
        input.trigger === "retry"
      ) {
        const previousMetadata = existing.metadata
          ? { ...existing.metadata }
          : null
        const prevAttempt =
          typeof previousMetadata?.retry_attempt === "number" &&
          Number.isFinite(previousMetadata.retry_attempt)
            ? previousMetadata.retry_attempt
            : 0
        const nextRetryAttempt = prevAttempt + 1
        const restoredMetadata = {
          ...(previousMetadata ?? {}),
          retry_attempt: nextRetryAttempt,
        }

        const resetRaw = await subscriptionModuleService.updateSubscriptionCycles({
          id: existing.id,
          status: CycleStatus.CREATING,
          draft_order_id: null,
          metadata: {
            ...restoredMetadata,
            trigger: input.trigger,
          },
        })
        const resetCycle = (
          Array.isArray(resetRaw) ? resetRaw[0] : resetRaw
        ) as SubscriptionCycleDTO

        return new StepResponse(
          {
            already_existed: false,
            cycle: resetCycle,
            subscription,
            plan,
            items,
            effective_billing_mode: effectiveBillingMode,
            plugin_options: pluginOptions,
            existing_draft_order: null,
          },
          {
            restored_cycle: {
              id: existing.id,
              status: CycleStatus.FAILED,
              draft_order_id: existing.draft_order_id ?? null,
              metadata: restoredMetadata,
            },
          }
        )
      }

      if (existing.draft_order_id) {
        const existingOrder = await fetchOrderById(
          container,
          existing.draft_order_id
        )
        if (!existingOrder) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `Existing draft order "${existing.draft_order_id}" for cycle "${existing.id}" was not found`
          )
        }
        return new StepResponse(
          buildExistingOutput(
            existing,
            subscription,
            plan,
            items,
            effectiveBillingMode,
            pluginOptions,
            existingOrder
          ),
          null
        )
      }

      if (existing.status === CycleStatus.CREATING) {
        const settled = await resolveInFlightCycle(
          subscriptionModuleService,
          subscription.id,
          cycleKey
        )
        if (settled?.draft_order_id) {
          const existingOrder = await fetchOrderById(
            container,
            settled.draft_order_id
          )
          if (existingOrder) {
            return new StepResponse(
              buildExistingOutput(
                settled,
                subscription,
                plan,
                items,
                effectiveBillingMode,
                pluginOptions,
                existingOrder
              ),
              null
            )
          }
        }
        throw new MedusaError(
          MedusaError.Types.CONFLICT,
          `Subscription cycle "${cycleKey}" is already in progress`
        )
      }

      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        `Subscription cycle "${cycleKey}" already exists in status "${existing.status}"`
      )
    }

    try {
      const createdRaw = await subscriptionModuleService.createSubscriptionCycles({
        subscription_id: subscription.id,
        cycle_number: cycleNumber,
        cycle_key: cycleKey,
        status: CycleStatus.CREATING,
        scheduled_for: scheduledFor,
        draft_order_id: null,
        grace_expires_at: null,
        converted_at: null,
        paid_at: null,
        metadata: { trigger: input.trigger, retry_attempt: 0 },
      })
      const cycle = (
        Array.isArray(createdRaw) ? createdRaw[0] : createdRaw
      ) as SubscriptionCycleDTO

      return new StepResponse(
        {
          already_existed: false,
          cycle,
          subscription,
          plan,
          items,
          effective_billing_mode: effectiveBillingMode,
          plugin_options: pluginOptions,
          existing_draft_order: null,
        },
        { created_cycle_id: cycle.id }
      )
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err
      }

      const winner = await resolveInFlightCycle(
        subscriptionModuleService,
        subscription.id,
        cycleKey
      )
      if (winner?.draft_order_id) {
        const winnerOrder = await fetchOrderById(container, winner.draft_order_id)
        if (winnerOrder) {
          return new StepResponse(
            buildExistingOutput(
              winner,
              subscription,
              plan,
              items,
              effectiveBillingMode,
              pluginOptions,
              winnerOrder
            ),
            null
          )
        }
      }

      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        `Concurrent billing cycle acquisition conflict for "${cycleKey}"`
      )
    }
  },
  async (compData, { container }) => {
    if (!compData) {
      return
    }
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService

    if ("created_cycle_id" in compData) {
      await subscriptionModuleService.deleteSubscriptionCycles(
        compData.created_cycle_id
      )
      return
    }

    if ("restored_cycle" in compData) {
      await subscriptionModuleService.updateSubscriptionCycles(
        compData.restored_cycle
      )
    }
  }
)
