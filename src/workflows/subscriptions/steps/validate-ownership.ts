import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  ActorType,
  type SubscriptionDTO,
  type SubscriptionItemDTO,
  type SubscriptionPlanDTO,
} from "../../../modules/subscription/types"
import { assertRequiredString } from "./validate-items-and-plans"

export type ValidateSubscriptionOwnershipInput = {
  subscription_id: string
  customer_id?: string | null
  actor_type?: ActorType | `${ActorType}` | null
}

export type ValidateSubscriptionOwnershipOutput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO | null
  items: SubscriptionItemDTO[]
}

async function resolveLinkedCustomerIds(
  container: { resolve: (key: string) => any },
  subscriptionId: string
): Promise<string[]> {
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "subscription",
      fields: ["id", "customer.id", "customers.id"],
      filters: { id: subscriptionId },
    })
    const row = data?.[0]
    if (!row) {
      return []
    }
    const ids: string[] = []
    if (row.customer?.id && typeof row.customer.id === "string") {
      ids.push(row.customer.id)
    }
    if (Array.isArray(row.customers)) {
      for (const c of row.customers) {
        if (c?.id && typeof c.id === "string") {
          ids.push(c.id)
        }
      }
    }
    return ids
  } catch {
    return []
  }
}

/**
 * Loads a subscription (with plan & active items) and enforces customer ownership
 * whenever `customer_id` is supplied (or `actor_type === "customer"`), checking
 * `subscription.customer_id` first and falling back to the `subscription_customer` link.
 */
export const validateSubscriptionOwnershipStep = createStep(
  "validate-subscription-ownership",
  async (
    input: ValidateSubscriptionOwnershipInput,
    { container }
  ): Promise<StepResponse<ValidateSubscriptionOwnershipOutput>> => {
    const subscriptionId = assertRequiredString(
      input.subscription_id,
      "subscription_id"
    )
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

    let plan: SubscriptionPlanDTO | null = subscription.plan ?? null
    if (!plan && subscription.plan_id) {
      plan = await subscriptionModuleService
        .retrieveSubscriptionPlan(subscription.plan_id)
        .catch(() => null)
    }

    const items = Array.isArray(subscription.items)
      ? subscription.items.filter((item) => !item.deleted_at)
      : []

    if (
      input.actor_type === ActorType.CUSTOMER &&
      (input.customer_id === undefined ||
        input.customer_id === null ||
        String(input.customer_id).trim().length === 0)
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "customer_id is required when acting as a customer"
      )
    }

    if (input.customer_id !== undefined && input.customer_id !== null) {
      const actorCustomerId =
        typeof input.customer_id === "string" ? input.customer_id.trim() : ""
      if (!actorCustomerId) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Subscription ownership validation failed: empty customer_id"
        )
      }

      const ownerCustomerId =
        typeof subscription.customer_id === "string" &&
        subscription.customer_id.trim().length > 0
          ? subscription.customer_id.trim()
          : null

      if (ownerCustomerId) {
        if (ownerCustomerId !== actorCustomerId) {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `Customer "${actorCustomerId}" is not allowed to access subscription "${subscription.id}"`
          )
        }
      } else {
        const linkedIds = await resolveLinkedCustomerIds(
          container,
          subscription.id
        )
        if (!linkedIds.includes(actorCustomerId)) {
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            `Customer "${actorCustomerId}" is not allowed to access subscription "${subscription.id}"`
          )
        }
      }
    }

    return new StepResponse({
      subscription,
      plan,
      items,
    })
  }
)
