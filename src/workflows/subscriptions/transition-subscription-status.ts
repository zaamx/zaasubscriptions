import {
  WorkflowResponse,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import { emitEventStep } from "@medusajs/medusa/core-flows"
import {
  ActorType,
  SubscriptionWorkflowEvents,
} from "../../modules/subscription/types"
import {
  type TransitionAction,
  transitionStatusStep,
} from "./steps/transition-status"
import { validateSubscriptionOwnershipStep } from "./steps/validate-ownership"

export type { TransitionAction }

export type TransitionSubscriptionStatusWorkflowInput = {
  subscription_id: string
  action: TransitionAction
  customer_id?: string | null
  actor_type?: ActorType | `${ActorType}` | null
  actor_id?: string | null
  cancel_at_period_end?: boolean
  reason?: string | null
  next_billing_at?: Date | string | null
  clear_end_at?: boolean
  end_at?: Date | string | null
}

export type TransitionSubscriptionStatusInput =
  TransitionSubscriptionStatusWorkflowInput

export const transitionSubscriptionStatusWorkflow = createWorkflow(
  "transition-subscription-status",
  function (input: TransitionSubscriptionStatusWorkflowInput) {
    const ownershipInput = transform({ input }, function (data) {
      return {
        subscription_id: data.input.subscription_id,
        customer_id: data.input.customer_id,
        actor_type: data.input.actor_type,
      }
    })

    const ownership = validateSubscriptionOwnershipStep(ownershipInput)

    const transitionInput = transform(
      { input, ownership },
      function (data) {
        return {
          subscription: data.ownership.subscription,
          plan: data.ownership.plan,
          action: data.input.action,
          customer_id: data.input.customer_id,
          actor_type: data.input.actor_type,
          actor_id: data.input.actor_id,
          cancel_at_period_end: data.input.cancel_at_period_end,
          reason: data.input.reason,
          next_billing_at: data.input.next_billing_at,
          clear_end_at: data.input.clear_end_at,
          end_at: data.input.end_at,
        }
      }
    )

    const transitionResult = transitionStatusStep(transitionInput)

    when(
      "transition-subscription-emit-status-changed",
      { transitionResult },
      function (data) {
        return (
          data.transitionResult.previous_status !==
          data.transitionResult.new_status
        )
      }
    ).then(function () {
      const eventData = transform({ transitionResult }, function (data) {
        return {
          subscription_id: data.transitionResult.subscription.id,
          previous_status: data.transitionResult.previous_status,
          new_status: data.transitionResult.new_status,
          action: data.transitionResult.action,
          actor_type: data.transitionResult.actor_type,
          actor_id: data.transitionResult.actor_id,
          reason: data.transitionResult.reason,
        }
      })

      emitEventStep({
        eventName: SubscriptionWorkflowEvents.STATUS_CHANGED,
        data: eventData,
      })
    })

    const output = transform({ transitionResult }, function (data) {
      return data.transitionResult.subscription
    })

    return new WorkflowResponse(output)
  }
)

export default transitionSubscriptionStatusWorkflow
