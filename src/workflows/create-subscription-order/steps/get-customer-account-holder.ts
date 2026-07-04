import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

type StepInput = {
  customer_id: string
}

type AccountHolderResult = {
  id: string
  provider_id: string
  data: Record<string, unknown>
}

type StepOutput = {
  id: string
  account_holder: AccountHolderResult
}

export const getCustomerAccountHolderStep = createStep<StepInput, StepOutput, never>(
  "get-customer-account-holder",
  async ({ customer_id }: StepInput, { container }) => {
    const logger = container.resolve("logger")

    logger.info(`[get-customer-account-holder] Customer: ${customer_id}`)

    // customer → account_holder es un link cross-módulo.
    // query.graph({ entity: "customer" }) delega al CustomerModuleService (ORM) que no
    // expone account_holder como relación. Usamos JOIN directo en las tablas del link.
    const pgConnection = container.resolve("__pg_connection__") as any

    const [accountHolder] = await pgConnection("account_holder as ah")
      .join("customer_account_holder as cah", "cah.account_holder_id", "ah.id")
      .where("cah.customer_id", customer_id)
      .whereNull("cah.deleted_at")
      .whereNull("ah.deleted_at")
      .select("ah.id", "ah.provider_id", "ah.data")
      .limit(1)

    logger.info(`[get-customer-account-holder] account_holder: ${accountHolder?.id ?? "NO ENCONTRADO"} | provider: ${accountHolder?.provider_id ?? "-"}`)

    if (!accountHolder) {
      logger.error(`[get-customer-account-holder] ❌ Customer ${customer_id} sin account_holder — debe tener método de pago guardado en Stripe`)
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `[workflow:5] Customer ${customer_id} no tiene account_holder — debe tener método de pago guardado en Stripe`
      )
    }

    // data puede venir como string (Knex no parsea JSONB automáticamente)
    const data = typeof accountHolder.data === "string"
      ? JSON.parse(accountHolder.data)
      : accountHolder.data

    logger.info(`[get-customer-account-holder] ✅ Stripe account holder id: ${data?.id}`)

    return new StepResponse({
      id: customer_id,
      account_holder: {
        id: accountHolder.id,
        provider_id: accountHolder.provider_id,
        data,
      },
    })
  }
)
