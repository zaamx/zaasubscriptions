import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

type StepInput = {
  subscription_id: string
  customer_id: string
}

export const validateSubscriptionOwnershipStep = createStep(
  "validate-subscription-ownership",
  async ({ subscription_id, customer_id }: StepInput, { container }) => {
    const query = container.resolve("query")

    const { data: customers } = await query.graph({
      entity: "customer",
      fields: ["id", "subscriptions.*"],
      filters: { id: customer_id },
    })

    const customer = customers[0]
    if (!customer) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
    }

    const hasSubscription = (customer.subscriptions || []).some(
      (sub: { id: string }) => sub.id === subscription_id
    )

    if (!hasSubscription) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Subscription does not belong to this customer"
      )
    }

    return new StepResponse({ subscription_id, customer_id })
  }
)
