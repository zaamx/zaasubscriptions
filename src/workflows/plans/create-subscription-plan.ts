import {
  WorkflowResponse,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import {
  type CreateSubscriptionPlanInput,
  createSubscriptionPlanStep,
} from "./steps/plan-steps"

export type { CreateSubscriptionPlanInput }

export const createSubscriptionPlanWorkflow = createWorkflow(
  "create-subscription-plan",
  function (input: CreateSubscriptionPlanInput) {
    const plan = createSubscriptionPlanStep(input)

    return new WorkflowResponse(plan)
  }
)

export default createSubscriptionPlanWorkflow
