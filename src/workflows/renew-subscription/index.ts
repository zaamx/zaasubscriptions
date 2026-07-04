import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaContainer, OrderDTO } from "@medusajs/framework/types"
import { validateSubscriptionOwnershipStep } from "./steps/validate-subscription-ownership"
import createSubscriptionOrderWorkflow from "../create-subscription-order"

type WorkflowInput = {
  subscription_id: string
  customer_id: string
}

// Step wrapper to avoid runAsStep complex union type inference
const runCreateSubscriptionOrderStep = createStep<
  { subscription_id: string },
  { order: OrderDTO },
  never
>(
  "run-create-subscription-order",
  async ({ subscription_id }, { container }) => {
    const { result } = await createSubscriptionOrderWorkflow(
      container as MedusaContainer
    ).run({ input: { subscription_id } })
    return new StepResponse({ order: result.order as OrderDTO })
  }
)

const renewSubscriptionWorkflow = createWorkflow(
  "renew-subscription",
  function (input: WorkflowInput) {
    validateSubscriptionOwnershipStep({
      subscription_id: input.subscription_id,
      customer_id: input.customer_id,
    })

    const result = runCreateSubscriptionOrderStep({
      subscription_id: input.subscription_id,
    })

    return new WorkflowResponse(result)
  }
)

export default renewSubscriptionWorkflow
