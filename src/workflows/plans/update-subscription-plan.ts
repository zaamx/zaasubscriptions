import {
  WorkflowResponse,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import {
  type UpdateSubscriptionPlanInput,
  type UpdateSubscriptionPlanWorkflowInput,
  updateSubscriptionPlanStep,
} from "./steps/plan-steps"

export type {
  UpdateSubscriptionPlanInput,
  UpdateSubscriptionPlanWorkflowInput,
}

export const updateSubscriptionPlanWorkflow = createWorkflow(
  "update-subscription-plan",
  function (input: UpdateSubscriptionPlanWorkflowInput) {
    const plan = updateSubscriptionPlanStep(input)

    return new WorkflowResponse(plan)
  }
)

export default updateSubscriptionPlanWorkflow
