import type {
  IPaymentModuleService,
  PaymentAccountHolderDTO,
  PaymentCustomerDTO,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"

export type ResolveCustomerPaymentMethodInput = {
  customer_id: string | null | undefined
  payment_provider_id: string | null | undefined
  payment_method_id: string | null | undefined
}

export type ResolveCustomerPaymentMethodOutput = {
  customer: PaymentCustomerDTO
  account_holder: PaymentAccountHolderDTO
  provider_id: string
  payment_method_id: string
}

/**
 * Resolves the customer's `account_holder` via `query.graph` strictly filtered by
 * `provider_id` (supporting multi-provider customers with zero raw SQL), along with
 * the off-session `payment_method_id`.
 */
export const resolveCustomerPaymentMethodStep = createStep(
  "resolve-customer-payment-method",
  async (
    input: ResolveCustomerPaymentMethodInput,
    { container }
  ): Promise<StepResponse<ResolveCustomerPaymentMethodOutput>> => {
    const customerId = input.customer_id?.trim()
    if (!customerId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Subscription has no customer_id for auto_charge"
      )
    }

    const providerId = input.payment_provider_id?.trim()
    if (!providerId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription for customer "${customerId}" has no payment_provider_id configured for auto_charge`
      )
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data: customers } = await query.graph({
      entity: "customer",
      fields: [
        "id",
        "email",
        "first_name",
        "last_name",
        "phone",
        "company_name",
        "account_holders.*",
      ],
      filters: { id: customerId },
    })

    const customer = customers?.[0] as Record<string, any> | undefined
    if (!customer) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Customer "${customerId}" was not found`
      )
    }

    const accountHolders: any[] = Array.isArray(customer.account_holders)
      ? customer.account_holders
      : []

    const accountHolder = accountHolders.find(
      (ah) => ah && ah.provider_id === providerId && !ah.deleted_at
    )
    if (!accountHolder) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Customer "${customerId}" has no account_holder for payment provider "${providerId}"`
      )
    }

    const paymentCustomer: PaymentCustomerDTO = {
      id: customer.id,
      email: customer.email ?? "",
      company_name: customer.company_name ?? null,
      first_name: customer.first_name ?? null,
      last_name: customer.last_name ?? null,
      phone: customer.phone ?? null,
    }
    const paymentAccountHolder: PaymentAccountHolderDTO = {
      data: (accountHolder.data as Record<string, unknown>) ?? {},
    }

    let paymentMethodId = input.payment_method_id?.trim() || ""
    if (!paymentMethodId) {
      const paymentModule = container.resolve(
        Modules.PAYMENT
      ) as IPaymentModuleService
      const methods = await paymentModule.listPaymentMethods({
        provider_id: providerId,
        context: {
          account_holder: paymentAccountHolder,
          customer: paymentCustomer,
        },
      })
      paymentMethodId = methods?.[0]?.id ?? ""
    }

    if (!paymentMethodId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Customer "${customerId}" has no saved payment method for provider "${providerId}"`
      )
    }

    return new StepResponse({
      customer: paymentCustomer,
      account_holder: paymentAccountHolder,
      provider_id: providerId,
      payment_method_id: paymentMethodId,
    })
  }
)
