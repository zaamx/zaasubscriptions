import type { MedusaContainer, OrderDTO } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

export const DRAFT_ORDER_QUERY_FIELDS = [
  "id",
  "status",
  "is_draft_order",
  "currency_code",
  "region_id",
  "customer_id",
  "sales_channel_id",
  "email",
  "total",
  "subtotal",
  "tax_total",
  "discount_total",
  "shipping_total",
  "metadata",
  "items.*",
  "shipping_methods.*",
  "shipping_address.*",
  "billing_address.*",
  "payment_collections.*",
]

/**
 * Fetches an Order / Draft Order by ID via Medusa Query Graph.
 */
export async function fetchOrderById(
  container: MedusaContainer,
  orderId: string
): Promise<OrderDTO | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: DRAFT_ORDER_QUERY_FIELDS,
    filters: { id: orderId },
  })
  return (data?.[0] as OrderDTO | undefined) ?? null
}
