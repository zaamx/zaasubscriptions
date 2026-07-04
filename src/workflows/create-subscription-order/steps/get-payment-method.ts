import { MedusaError, Modules } from "@medusajs/framework/utils"
import { PaymentMethodDTO } from "@medusajs/framework/types"
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"

export interface GetPaymentMethodStepInput {
  customer: {
    id: string
    account_holder?: {
      id: string
      provider_id: string
      data: Record<string, unknown>
    } | null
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
    const logger = container.resolve("logger")
    const paymentModuleService = container.resolve(Modules.PAYMENT)
    const accountHolder = customer.account_holder

    if (!accountHolder) {
      logger.error(`[get-payment-method] ❌ Customer ${customer.id} sin account_holder`)
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Customer does not have an account holder configured"
      )
    }

    // Usar provider_id del account_holder o el pasado como parámetro
    const providerId = accountHolder.provider_id || provider_id || "pp_stripe_stripe"

    // Stripe customer ID guardado en account_holder.data.id (patrón de la doc oficial)
    const stripeAccountHolderId = accountHolder.data?.id as string | undefined

    logger.info(`[get-payment-method] Customer: ${customer.id} | Provider: ${providerId} | Stripe account_holder id: ${stripeAccountHolderId}`)

    // Patrón exacto de la documentación oficial de Medusa
    const paymentMethods = await paymentModuleService.listPaymentMethods(
      {
        provider_id: providerId,
        context: {
          account_holder: {
            data: {
              id: stripeAccountHolderId,
            },
          },
        },
      }
    )

    logger.info(`[get-payment-method] Payment methods encontrados: ${paymentMethods.length}`)

    if (!paymentMethods.length) {
      logger.error(`[get-payment-method] ❌ No hay payment methods guardados en ${providerId} para customer ${customer.id}`)
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `No saved payment method found for provider ${providerId}`
      )
    }

    const paymentMethodToUse = getLatestPaymentMethod(paymentMethods)
    logger.info(`[get-payment-method] ✅ Usando payment method: ${paymentMethodToUse.id}`)

    return new StepResponse(paymentMethodToUse, accountHolder)
  }
)
