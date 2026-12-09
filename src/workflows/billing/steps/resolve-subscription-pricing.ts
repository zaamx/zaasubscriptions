import {
  ContainerRegistrationKeys,
  MedusaError,
  QueryContext,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import {
  type ExpandedDraftOrderItem,
  PricingMode,
  type SubscriptionDTO,
  type SubscriptionItemDTO,
  type SubscriptionPlanDTO,
  type SubscriptionPricingContext,
} from "../../../modules/subscription/types"

export type CleanOrderAddress = {
  first_name?: string | null
  last_name?: string | null
  company?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  country_code?: string | null
  province?: string | null
  postal_code?: string | null
  phone?: string | null
  metadata?: Record<string, unknown> | null
}

export type ResolvePricingContextOutput = {
  currency_code: string
  pricing_context: SubscriptionPricingContext
  customer_email: string | null
  shipping_address?: CleanOrderAddress
  billing_address?: CleanOrderAddress
}

export type ResolvedDraftOrderLineItem = {
  variant_id: string
  quantity: number
  unit_price?: number
  is_tax_inclusive?: boolean
  allow_backorder?: boolean
  title?: string
  subtitle?: string
  thumbnail?: string
  metadata?: Record<string, unknown>
}

export type ResolveSubscriptionPricingInput = {
  subscription: SubscriptionDTO
  plan: SubscriptionPlanDTO
  items: SubscriptionItemDTO[]
  hook_items?: ExpandedDraftOrderItem[] | null
  pricing_context: SubscriptionPricingContext
  currency_code: string
}

const ADDRESS_ALLOWED_KEYS = [
  "first_name",
  "last_name",
  "company",
  "address_1",
  "address_2",
  "city",
  "country_code",
  "province",
  "postal_code",
  "phone",
  "metadata",
] as const

function toCleanOrderAddress(raw: unknown): CleanOrderAddress | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined
  }
  const source = raw as Record<string, unknown>
  const cleaned: Record<string, unknown> = {}
  for (const key of ADDRESS_ALLOWED_KEYS) {
    if (source[key] !== undefined) {
      cleaned[key] = source[key]
    }
  }
  return Object.keys(cleaned).length > 0 ? (cleaned as CleanOrderAddress) : undefined
}

function roundPrice(amount: number): number {
  return Math.round(amount * 100) / 100
}

/**
 * Resolves the target customer's region currency, customer group pricing context,
 * email, and sanitized shipping/billing addresses for Draft Order creation.
 */
export const resolveSubscriptionPricingContextStep = createStep(
  "resolve-subscription-pricing-context",
  async (
    input: { subscription: SubscriptionDTO },
    { container }
  ): Promise<StepResponse<ResolvePricingContextOutput>> => {
    const { subscription } = input
    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    if (!subscription.region_id) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription "${subscription.id}" has no region_id`
      )
    }
    if (!subscription.customer_id) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Subscription "${subscription.id}" has no customer_id`
      )
    }

    const { data: regions } = await query.graph({
      entity: "region",
      fields: ["id", "currency_code"],
      filters: { id: subscription.region_id },
    })
    const region = regions?.[0]
    if (!region) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Region "${subscription.region_id}" was not found`
      )
    }

    const currencyCode = (
      subscription.currency_code || region.currency_code
    ).toLowerCase()

    const { data: customers } = await query.graph({
      entity: "customer",
      fields: [
        "id",
        "email",
        "first_name",
        "last_name",
        "phone",
        "company_name",
        "groups.id",
        "addresses.*",
      ],
      filters: { id: subscription.customer_id },
    })
    const customer = customers?.[0]
    if (!customer) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Customer "${subscription.customer_id}" was not found`
      )
    }

    let groups: Array<{ id: string }> = Array.isArray(customer.groups)
      ? customer.groups
          .filter((g: any) => Boolean(g?.id))
          .map((g: any) => ({ id: g.id }))
      : []

    if (!Array.isArray(customer.groups)) {
      const { data: customerGroups } = await query.graph({
        entity: "customer_group",
        fields: ["id"],
        filters: { customers: { id: customer.id } },
      })
      groups = (customerGroups ?? [])
        .filter((g: any) => Boolean(g?.id))
        .map((g: any) => ({ id: g.id }))
    }

    const addresses: any[] = Array.isArray(customer.addresses)
      ? customer.addresses
      : []

    const matchedShipping = subscription.shipping_address_id
      ? addresses.find((a) => a?.id === subscription.shipping_address_id)
      : undefined
    const shippingAddress = toCleanOrderAddress(
      matchedShipping ?? subscription.shipping_address_snapshot
    )

    const matchedBilling = subscription.billing_address_id
      ? addresses.find((a) => a?.id === subscription.billing_address_id)
      : undefined
    const billingAddress = toCleanOrderAddress(matchedBilling)

    const pricingContext: SubscriptionPricingContext = {
      region_id: region.id,
      currency_code: currencyCode,
      customer_id: customer.id,
      customer: {
        id: customer.id,
        groups,
      },
    }

    return new StepResponse({
      currency_code: currencyCode,
      pricing_context: pricingContext,
      customer_email: customer.email ?? null,
      shipping_address: shippingAddress,
      billing_address: billingAddress,
    })
  }
)

/**
 * Applies server-side customer group pricing via `QueryContext` and the plan's
 * `pricing_mode` (`catalog` | `catalog_discount` | `fixed_override`), honoring
 * any items expanded by `expandSubscriptionDraftItems`.
 */
export const resolveSubscriptionPricingStep = createStep(
  "resolve-subscription-pricing",
  async (
    input: ResolveSubscriptionPricingInput,
    { container }
  ): Promise<StepResponse<ResolvedDraftOrderLineItem[]>> => {
    const { plan, items, hook_items, pricing_context } = input
    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    let linesToPrice: ExpandedDraftOrderItem[]
    if (hook_items === undefined || hook_items === null) {
      linesToPrice = items.map((item) => ({
        variant_id: item.variant_id,
        quantity: item.quantity,
        subscription_item_id: item.id,
        metadata: item.metadata ?? undefined,
      }))
    } else if (Array.isArray(hook_items)) {
      if (hook_items.length === 0) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "expandSubscriptionDraftItems hook returned an empty items list"
        )
      }
      linesToPrice = hook_items
    } else {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "expandSubscriptionDraftItems hook must return an array of items or void"
      )
    }

    const variantIds = [
      ...new Set(linesToPrice.map((line) => line.variant_id).filter(Boolean)),
    ]
    if (variantIds.length === 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "No variant_id values present in subscription draft items"
      )
    }

    const { data: products } = await query.graph({
      entity: "product",
      fields: [
        "id",
        "title",
        "variants.id",
        "variants.title",
        "variants.sku",
        "variants.calculated_price.*",
      ],
      filters: { variants: { id: variantIds } },
      context: {
        variants: { calculated_price: QueryContext(pricing_context) },
      },
    })

    const variantById = new Map<string, any>()
    for (const product of products ?? []) {
      for (const variant of product?.variants ?? []) {
        if (variant?.id) {
          variantById.set(variant.id, variant)
        }
      }
    }

    const missingVariants = variantIds.filter((id) => !variantById.has(id))
    if (missingVariants.length > 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Variants not found when resolving subscription pricing: ${missingVariants.join(", ")}`
      )
    }

    const itemById = new Map<string, SubscriptionItemDTO>(
      items.map((item) => [item.id, item])
    )

    const resolvedLines: ResolvedDraftOrderLineItem[] = linesToPrice.map((line) => {
      const variant = variantById.get(line.variant_id)
      const calculatedPrice = variant?.calculated_price

      const resolved: ResolvedDraftOrderLineItem = {
        variant_id: line.variant_id,
        quantity: line.quantity,
      }

      if (line.allow_backorder !== undefined) {
        resolved.allow_backorder = line.allow_backorder
      }
      if (line.title !== undefined) {
        resolved.title = line.title
      }
      if (line.subtitle !== undefined) {
        resolved.subtitle = line.subtitle
      }
      if (line.thumbnail !== undefined) {
        resolved.thumbnail = line.thumbnail
      }
      if (line.metadata && Object.keys(line.metadata).length > 0) {
        resolved.metadata = { ...line.metadata }
      }

      // Preserve explicit hook-supplied prices (e.g., unit_price: 0 on expanded child lines)
      if (line.unit_price !== undefined && line.unit_price !== null) {
        resolved.unit_price = Number(line.unit_price)
        if (typeof line.is_tax_inclusive === "boolean") {
          resolved.is_tax_inclusive = line.is_tax_inclusive
        } else if (
          typeof calculatedPrice?.is_calculated_price_tax_inclusive === "boolean"
        ) {
          resolved.is_tax_inclusive =
            calculatedPrice.is_calculated_price_tax_inclusive
        } else {
          resolved.is_tax_inclusive = false
        }
        return resolved
      }

      const matchingSubItem = line.subscription_item_id
        ? itemById.get(line.subscription_item_id)
        : items.find((i) => i.variant_id === line.variant_id)

      const baseAmount = calculatedPrice?.calculated_amount
      const isTaxInclusive = calculatedPrice?.is_calculated_price_tax_inclusive

      if (
        plan.pricing_mode === PricingMode.FIXED_OVERRIDE &&
        matchingSubItem?.override_unit_price !== undefined &&
        matchingSubItem?.override_unit_price !== null
      ) {
        resolved.unit_price = Number(matchingSubItem.override_unit_price)
      } else if (plan.pricing_mode === PricingMode.CATALOG_DISCOUNT) {
        if (typeof baseAmount !== "number" || !Number.isFinite(baseAmount)) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            `Variant "${line.variant_id}" has no calculated price for catalog_discount`
          )
        }
        const pct = typeof plan.discount_pct === "number" ? plan.discount_pct : 0
        resolved.unit_price = roundPrice(baseAmount * (1 - pct / 100))
      } else if (typeof baseAmount === "number" && Number.isFinite(baseAmount)) {
        // Populate both price-list and base catalog prices with `is_tax_inclusive`
        // so all lines take Medusa createOrderWorkflow's pre-priced path consistently
        // (avoids Medusa v2.14.2 core bug when mixing pre-priced bundle children with
        // unpriced parent/catalog lines in the same order).
        resolved.unit_price = Number(baseAmount)
      }

      if (resolved.unit_price !== undefined) {
        resolved.is_tax_inclusive =
          typeof isTaxInclusive === "boolean" ? isTaxInclusive : false
      }

      return resolved
    })

    return new StepResponse(resolvedLines)
  }
)
