import { MedusaError, Modules } from "@medusajs/framework/utils"
import {
  AccountHolderDTO,
  CustomerDTO,
  PaymentMethodDTO,
} from "@medusajs/framework/types"
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"

export interface GetPaymentMethodStepInput {
  customer: CustomerDTO & {
    account_holder?: AccountHolderDTO | null
  }
  provider_id?: string
}

const getLatestPaymentMethod = (paymentMethods: PaymentMethodDTO[]) => {
  return paymentMethods
    .slice()
    .sort(
      (a, b) =>
        ((b.data?.created as number) ?? 0) - ((a.data?.created as number) ?? 0)
    )[0]
}

export const getPaymentMethodStep = createStep(
  "get-payment-method",
  async ({ customer, provider_id }: GetPaymentMethodStepInput, { container }) => {
    const paymentModuleService = container.resolve(Modules.PAYMENT)
    const accountHolder = customer.account_holder

    if (!accountHolder) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Customer does not have an account holder configured"
      )
    }

    const providerId = provider_id || "pp_stripe_stripe"

    const paymentMethods = await paymentModuleService.listPaymentMethods(
      {
        provider_id: providerId,
        context: {
          account_holder: accountHolder,
        },
      }
    )

    if (!paymentMethods.length) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `No saved payment method found for provider ${providerId}`
      )
    }

    const paymentMethodToUse = getLatestPaymentMethod(paymentMethods)

    return new StepResponse(paymentMethodToUse, accountHolder)
  }
)
