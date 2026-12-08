import {
  WorkflowResponse,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import { ActorType } from "../../modules/subscription/types"
import { validateSubscriptionOwnershipStep } from "../subscriptions/steps/validate-ownership"
import {
  type GenerateSubscriptionDraftOutput,
  generateSubscriptionDraftWorkflow,
} from "./generate-subscription-draft"
import type { BillingTrigger } from "./steps/acquire-subscription-cycle"

export type GenerateCustomerSubscriptionDraftInput = {
  subscription_id: string
  customer_id: string
  trigger?: BillingTrigger
  force_cycle_key?: string
}

export const generateCustomerSubscriptionDraftWorkflow = createWorkflow(
  "generate-customer-subscription-draft",
  function (input: GenerateCustomerSubscriptionDraftInput) {
    const ownershipInput = transform({ input }, function (data) {
      return {
        subscription_id: data.input.subscription_id,
        customer_id: data.input.customer_id,
        actor_type: ActorType.CUSTOMER,
      }
    })

    const ownership = validateSubscriptionOwnershipStep(ownershipInput)

    const draftInput = transform({ input, ownership }, function (data) {
      return {
        subscription_id: data.ownership.subscription.id,
        trigger: data.input.trigger ?? ("manual_early" as const),
        ...(data.input.force_cycle_key
          ? { force_cycle_key: data.input.force_cycle_key }
          : {}),
      }
    })

    const result = generateSubscriptionDraftWorkflow.runAsStep({
      input: draftInput,
    })

    return new WorkflowResponse(result)
  }
)

export type { GenerateSubscriptionDraftOutput }

export default generateCustomerSubscriptionDraftWorkflow
