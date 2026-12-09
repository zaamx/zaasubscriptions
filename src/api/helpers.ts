import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { ActorType } from "../modules/subscription/types"
import {
  type TransitionAction,
  transitionSubscriptionStatusWorkflow,
} from "../workflows"

type TransitionBody = {
  reason?: string | null
  cancel_at_period_end?: boolean
  next_billing_at?: Date | string | null
  clear_end_at?: boolean
  end_at?: Date | string | null
}

export async function runAdminSubscriptionTransition(
  req: AuthenticatedMedusaRequest<TransitionBody>,
  res: MedusaResponse,
  action: TransitionAction
) {
  const { result } = await transitionSubscriptionStatusWorkflow(req.scope).run({
    input: {
      subscription_id: req.params.id,
      action,
      actor_type: ActorType.ADMIN,
      actor_id: req.auth_context.actor_id,
      cancel_at_period_end: req.validatedBody?.cancel_at_period_end,
      reason: req.validatedBody?.reason ?? null,
      next_billing_at: req.validatedBody?.next_billing_at,
      clear_end_at: req.validatedBody?.clear_end_at,
      end_at: req.validatedBody?.end_at,
    },
  })

  return res.status(200).json({ subscription: result })
}

export async function runStoreSubscriptionTransition(
  req: AuthenticatedMedusaRequest<TransitionBody>,
  res: MedusaResponse,
  action: TransitionAction,
  overrides?: {
    cancel_at_period_end?: boolean
    reason?: string | null
  }
) {
  const customerId = req.auth_context.actor_id

  const { result } = await transitionSubscriptionStatusWorkflow(req.scope).run({
    input: {
      subscription_id: req.params.id,
      action,
      customer_id: customerId,
      actor_type: ActorType.CUSTOMER,
      actor_id: customerId,
      cancel_at_period_end:
        overrides?.cancel_at_period_end ??
        req.validatedBody?.cancel_at_period_end,
      reason:
        overrides?.reason !== undefined
          ? overrides.reason
          : req.validatedBody?.reason ?? null,
    },
  })

  return res.status(200).json({ subscription: result })
}

export async function resolveStoreSalesChannelId(
  req: AuthenticatedMedusaRequest
): Promise<string> {
  const fromPublishableKey =
    req.publishable_key_context?.sales_channel_ids?.[0]
  if (
    typeof fromPublishableKey === "string" &&
    fromPublishableKey.trim().length > 0
  ) {
    return fromPublishableKey.trim()
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: stores } = await query.graph({
    entity: "store",
    fields: ["id", "default_sales_channel_id"],
  })

  const defaultSalesChannelId = stores?.[0]?.default_sales_channel_id
  if (
    typeof defaultSalesChannelId === "string" &&
    defaultSalesChannelId.trim().length > 0
  ) {
    return defaultSalesChannelId.trim()
  }

  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    "Unable to resolve sales_channel_id from publishable key or store default"
  )
}
