import type { LinkDefinition, OrderDTO } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  WorkflowResponse,
  createHook,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import {
  createRemoteLinkStep,
  emitEventStep,
} from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import {
  StartMode,
  type SubscriptionDTO,
  SubscriptionWorkflowEvents,
  type ValidateSubscriptionItemsHookInput,
} from "../../modules/subscription/types"
import {
  createGroupedSubscriptionsStep,
  triggerImmediateDraftsStep,
} from "./steps/create-grouped-subscriptions"
import {
  type CreateSubscriptionItemInput,
  type CreateSubscriptionsWorkflowInput,
  validateItemsAndPlansStep,
} from "./steps/validate-items-and-plans"

export type {
  CreateSubscriptionItemInput,
  CreateSubscriptionsWorkflowInput,
}

export type CreateSubscriptionsWorkflowOutput = {
  subscriptions: SubscriptionDTO[]
  draft_orders: OrderDTO[]
}

export const createSubscriptionsWorkflow = createWorkflow(
  "create-subscriptions",
  function (input: CreateSubscriptionsWorkflowInput) {
    const validated = validateItemsAndPlansStep(input)

    const validateHookInput = transform(
      { validated },
      function (data): ValidateSubscriptionItemsHookInput {
        return {
          items: data.validated.normalized_items,
          plan:
            data.validated.plans.length === 1
              ? data.validated.plans[0]
              : null,
          plans: data.validated.plans,
          plans_by_id: data.validated.plans_by_id,
          customer_id: data.validated.customer.id,
          region_id: data.validated.region.id,
          metadata: data.validated.metadata,
        }
      }
    )

    const validateSubscriptionItems = createHook(
      "validateSubscriptionItems",
      validateHookInput
    )

    const createStepInput = transform(
      {
        validated,
        hookResult: validateSubscriptionItems.getResult(),
      },
      function (data) {
        return {
          validated: data.validated,
          hook_result: data.hookResult,
        }
      }
    )

    const createdResult = createGroupedSubscriptionsStep(createStepInput)

    const customerLinksData = transform(
      { createdResult, validated },
      function (data): LinkDefinition[] {
        return data.createdResult.subscriptions.map(function (sub) {
          return {
            [SUBSCRIPTION_MODULE]: {
              subscription_id: sub.id,
            },
            [Modules.CUSTOMER]: {
              customer_id: data.validated.customer.id,
            },
          }
        })
      }
    )

    createRemoteLinkStep(customerLinksData)

    const immediateResult = when(
      "create-subscriptions-immediate-drafts",
      { validated },
      function (data) {
        return data.validated.start_mode === StartMode.IMMEDIATE
      }
    ).then(function () {
      const triggerInput = transform(
        { createdResult },
        function (data) {
          return {
            subscriptions: data.createdResult.subscriptions,
          }
        }
      )
      return triggerImmediateDraftsStep(triggerInput)
    })

    const finalSubscriptions = transform(
      { createdResult, immediateResult },
      function (data) {
        if (data.immediateResult) {
          return data.immediateResult.subscriptions
        }
        return data.createdResult.subscriptions
      }
    )

    const createdEventData = transform(
      { finalSubscriptions },
      function (data) {
        return data.finalSubscriptions.map(function (sub) {
          return {
            subscription_id: sub.id,
            customer_id: sub.customer_id,
            plan_id: sub.plan_id,
            status: sub.status,
            start_mode: sub.start_mode,
            billing_mode: sub.billing_mode,
          }
        })
      }
    )

    emitEventStep({
      eventName: SubscriptionWorkflowEvents.CREATED,
      data: createdEventData,
    })

    const output = transform(
      { finalSubscriptions, immediateResult },
      function (data): CreateSubscriptionsWorkflowOutput {
        return {
          subscriptions: data.finalSubscriptions,
          draft_orders: data.immediateResult
            ? data.immediateResult.draft_orders
            : [],
        }
      }
    )

    return new WorkflowResponse(output, {
      hooks: [validateSubscriptionItems] as const,
    })
  }
)

export default createSubscriptionsWorkflow
