import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import { Modules } from "@medusajs/framework/utils"
import { OrderDTO } from "@medusajs/framework/types"

type StepInput = {
  order: OrderDTO
  shippingOptionId?: string
}

const resolveLocationId = async (
  pgConnection: any,
  shippingOptionId: string | undefined,
  logger: any
): Promise<string | null> => {
  // 1. Intentar resolver desde shipping option → service_zone → fulfillment_set → stock_location
  if (shippingOptionId) {
    const [row] = await pgConnection("stock_location as sl")
      .join("location_fulfillment_set as lfs", "lfs.stock_location_id", "sl.id")
      .join("fulfillment_set as fs", "fs.id", "lfs.fulfillment_set_id")
      .join("service_zone as sz", "sz.fulfillment_set_id", "fs.id")
      .join("shipping_option as so", "so.service_zone_id", "sz.id")
      .where("so.id", shippingOptionId)
      .whereNull("sl.deleted_at")
      .select("sl.id")
      .limit(1)

    if (row?.id) {
      logger.info(`[reserve-inventory] Location resuelta desde shipping option: ${row.id}`)
      return row.id
    }
  }

  // 2. Fallback: primera location disponible
  const [fallback] = await pgConnection("stock_location")
    .whereNull("deleted_at")
    .select("id")
    .orderBy("created_at", "asc")
    .limit(1)

  if (fallback?.id) {
    logger.info(`[reserve-inventory] Location fallback: ${fallback.id}`)
    return fallback.id
  }

  return null
}

export const reserveSubscriptionInventoryStep = createStep<
  StepInput,
  string[] | null,
  string[]
>(
  "reserve-subscription-inventory",
  async ({ order, shippingOptionId }: StepInput, { container }) => {
    const logger = container.resolve("logger")
    const inventoryService = container.resolve(Modules.INVENTORY)
    const pgConnection = container.resolve("__pg_connection__") as any

    logger.info(`[reserve-inventory] Iniciando reservas para orden ${order.id}`)

    // Este step es BEST-EFFORT: nunca debe fallar el workflow.
    // Si hay un error, logea y retorna null — el admin puede allocate manualmente.
    try {
      // 1. Resolver stock location
      const locationId = await resolveLocationId(pgConnection, shippingOptionId, logger)

      if (!locationId) {
        logger.warn(`[reserve-inventory] ⚠️ Sin stock location — saltando reservas (allocate manual)`)
        return new StepResponse(null)
      }

      // 2. Obtener line items — quantity está en order_item (oi), no en order_line_item (oli)
      const lineItems = await pgConnection("order_line_item as oli")
        .join("order_item as oi", "oi.item_id", "oli.id")
        .where("oi.order_id", order.id)
        .whereNull("oli.deleted_at")
        .select("oli.id as line_item_id", "oli.variant_id", "oi.quantity")

      logger.info(`[reserve-inventory] Line items encontrados: ${lineItems.length}`)

      if (!lineItems.length) {
        logger.warn(`[reserve-inventory] ⚠️ Sin line items — saltando reservas`)
        return new StepResponse(null)
      }

      // 3. Obtener inventory_item_id para cada variant
      const variantIds = [...new Set(lineItems.map((i: any) => i.variant_id).filter(Boolean))]

      const inventoryLinks = await pgConnection("product_variant_inventory_item")
        .whereIn("variant_id", variantIds)
        .select("variant_id", "inventory_item_id")

      const inventoryByVariant = Object.fromEntries(
        inventoryLinks.map((r: any) => [r.variant_id, r.inventory_item_id])
      )

      logger.info(`[reserve-inventory] Inventory items mapeados: ${inventoryLinks.length}`)

      // 4. Construir reservation items
      const reservationInputs: any[] = []

      for (const item of lineItems) {
        const inventoryItemId = inventoryByVariant[item.variant_id]

        if (!inventoryItemId) {
          logger.warn(`[reserve-inventory] ⚠️ variant ${item.variant_id} sin inventory item — omitido`)
          continue
        }

        reservationInputs.push({
          inventory_item_id: inventoryItemId,
          location_id: locationId,
          quantity: Number(item.quantity),
          line_item_id: item.line_item_id,
          metadata: { subscription_renewal: true },
        })
      }

      if (!reservationInputs.length) {
        logger.warn(`[reserve-inventory] ⚠️ Ningún item con inventory configurado — allocate manual`)
        return new StepResponse(null)
      }

      // 5. Crear reservas
      const reservations = await inventoryService.createReservationItems(reservationInputs)
      const reservationIds = reservations.map((r) => r.id)

      logger.info(`[reserve-inventory] ✅ ${reservations.length} reservas creadas en location ${locationId}`)

      return new StepResponse(reservationIds, reservationIds)

    } catch (err: any) {
      // Best-effort: logeamos el error pero NO lanzamos para no revertir el workflow
      logger.error(`[reserve-inventory] ⚠️ Error al crear reservas (orden sigue válida, allocate manual): ${err?.message}`)
      return new StepResponse(null)
    }
  },
  async (reservationIds, { container }) => {
    if (!reservationIds?.length) return
    const logger = container.resolve("logger")
    const inventoryService = container.resolve(Modules.INVENTORY)
    logger.warn(`[reserve-inventory] ↩ Compensación: eliminando ${reservationIds.length} reservas`)
    await inventoryService.deleteReservationItems(reservationIds)
  }
)
