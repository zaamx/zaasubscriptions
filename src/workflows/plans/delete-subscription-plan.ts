import {
  WorkflowResponse,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import {
  type DeleteSubscriptionPlanInput,
  type DeleteSubscriptionPlanResult,
  deleteSubscriptionPlanStep,
} from "./steps/plan-steps"

export type { DeleteSubscriptionPlanInput, DeleteSubscriptionPlanResult }

export const deleteSubscriptionPlanWorkflow = createWorkflow(
  "delete-subscription-plan",
  function (input: DeleteSubscriptionPlanInput) {
    const result = deleteSubscriptionPlanStep(input)

    return new WorkflowResponse(result)
  }
)

export default deleteSubscriptionPlanWorkflow
