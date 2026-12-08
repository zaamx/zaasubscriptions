import {
  ContainerRegistrationKeys,
  Modules,
  OrderStatus,
} from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { SUBSCRIPTION_MODULE } from "../../../modules/subscription"
import type SubscriptionModuleService from "../../../modules/subscription/service"
import {
  BillingAnchorMode,
  BillingMode,
  type BillingModeValue,
  IntervalUnit,
  PlanScope,
  PricingMode,
  StartMode,
  SubscriptionStatus,
} from "../../../modules/subscription/types"
import {
  calculateNextBillingDate,
  type PlanScheduleSpec,
} from "../../../modules/subscription/utils/calendar"
import { getSubscriptionPluginOptions } from "../../../modules/subscription/utils/plugin-options"

export const LEGACY_PLAN_CODE = "legacy_4w_monday"
export const LEGACY_PLAN_NAME = "Legacy 4-Week Monday"
const LEGACY_LINK_TABLE = "public.subscriptionmodule_subscription_customer_customer"
const SUBSCRIPTION_PAGE_SIZE = 500
const QUERY_BATCH_SIZE = 200

const ORDER_QUERY_FIELDS = [
  "id",
  "status",
  "customer_id",
  "region_id",
  "sales_channel_id",
  "currency_code",
  "created_at",
  "shipping_address.*",
  "shipping_methods.shipping_option_id",
]

const V2_ONLY_STATUSES = new Set<string>([
  SubscriptionStatus.PENDING,
  SubscriptionStatus.PENDING_PAYMENT,
  SubscriptionStatus.ON_HOLD,
  SubscriptionStatus.PENDING_CANCEL,
])

export type BackfillLegacySubscriptionsInput = {
  dry_run?: boolean
  default_billing_mode?: BillingModeValue
}

export type LegacyMigrationDetail = {
  subscription_id: string
  outcome: string
  reason?: string
}

export type BackfillLegacySubscriptionsResult = {
  legacy_table_found: boolean
  migrated_ready: number
  migrated_on_hold: number
  skipped_already_migrated: number
  bundles_converted: number
  details: LegacyMigrationDetail[]
}

type LegacyBundleChildInput = {
  variant_id?: unknown
  quantity?: unknown
}

type SubscriptionItemRecord = {
  id: string
  product_id?: string | null
  variant_id: string
  quantity: number
  item_type?: string | null
  item_config?: Record<string, unknown> | null
  metadata?: Record<string, unknown> | string | null
}

type SubscriptionRecord = {
  id: string
  plan_id?: string | null
  plan?: { id?: string | null } | null
  status: string
  customer_id?: string | null
  region_id?: string | null
  sales_channel_id?: string | null
  currency_code?: string | null
  shipping_option_id?: string | null
  shipping_address_snapshot?: Record<string, unknown> | null
  billing_mode?: string | null
  start_mode?: string | null
  start_at?: Date | string | null
  last_cycle_at?: Date | string | null
  next_billing_at?: Date | string | null
  end_at?: Date | string | null
  subscription_date?: Date | string | null
  last_order_date?: Date | string | null
  next_order_date?: Date | string | null
  expiration_date?: Date | string | null
  metadata?: Record<string, unknown> | string | null
  items?: SubscriptionItemRecord[]
}

type OrderRecord = {
  id: string
  status?: string | null
  customer_id?: string | null
  region_id?: string | null
  sales_channel_id?: string | null
  currency_code?: string | null
  created_at?: Date | string | null
  shipping_address?: Record<string, unknown> | null
  shipping_methods?: Array<{ shipping_option_id?: string | null }> | null
}

type ProductVariantRecord = {
  id: string
  product_id?: string | null
}

type PgConnectionLike = {
  raw: (sql: string, bindings?: unknown[]) => Promise<unknown>
}

type QueryLike = {
  graph: (args: {
    entity: string
    fields: string[]
    filters?: Record<string, unknown>
    pagination?: {
      take?: number
      skip?: number
      order?: Record<string, "ASC" | "DESC">
    }
  }) => Promise<{ data?: any[] }>
}

type LinkLike = {
  list?: (
    link: Record<string, Record<string, string>>
  ) => Promise<unknown[]>
  create: (
    link:
      | Record<string, Record<string, string>>
      | Array<Record<string, Record<string, string>>>
  ) => Promise<unknown[]>
}

type LoggerLike = {
  info?: (message: string) => void
  warn?: (message: string) => void
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeBillingMode(mode?: BillingModeValue | null): BillingMode {
  return mode === BillingMode.AUTO_CHARGE
    ? BillingMode.AUTO_CHARGE
    : BillingMode.DRAFT_MANUAL
}

function parseMetadata(
  raw: Record<string, unknown> | string | null | undefined
): Record<string, unknown> | null {
  if (!raw) {
    return null
  }
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw
  }
  return null
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function extractRawRows<T = Record<string, unknown>>(rawResult: unknown): T[] {
  if (Array.isArray(rawResult)) {
    return rawResult as T[]
  }
  if (
    rawResult &&
    typeof rawResult === "object" &&
    "rows" in rawResult &&
    Array.isArray((rawResult as { rows?: unknown }).rows)
  ) {
    return (rawResult as { rows: T[] }).rows
  }
  return []
}

function getPlanId(sub: SubscriptionRecord): string | null {
  return nonEmptyString(sub.plan_id) ?? nonEmptyString(sub.plan?.id)
}

function isAlreadyMigrated(sub: SubscriptionRecord): boolean {
  const planId = getPlanId(sub)
  if (!planId) {
    return false
  }
  const meta = parseMetadata(sub.metadata)
  if (meta?.legacy_migrated_at) {
    return true
  }
  if (sub.next_billing_at != null || V2_ONLY_STATUSES.has(sub.status)) {
    return true
  }
  return sub.status !== SubscriptionStatus.ACTIVE
}

function resolveOptionalDependency<T>(
  container: { resolve: (key: string) => unknown },
  key: string
): T | null {
  try {
    return container.resolve(key) as T
  } catch {
    return null
  }
}

async function checkLegacyLinkTable(
  pgConnection: PgConnectionLike | null
): Promise<boolean> {
  if (!pgConnection) {
    return false
  }
  const rawResult = await pgConnection.raw(
    `SELECT to_regclass('${LEGACY_LINK_TABLE}') AS tbl`
  )
  const rows = extractRawRows<{ tbl?: string | null }>(rawResult)
  return Boolean(rows[0]?.tbl)
}

async function loadLegacyCustomerLinks(
  pgConnection: PgConnectionLike
): Promise<Map<string, string>> {
  const rawResult = await pgConnection.raw(
    `SELECT subscription_id, customer_id FROM ${LEGACY_LINK_TABLE} WHERE deleted_at IS NULL`
  )
  const rows = extractRawRows<{
    subscription_id?: unknown
    customer_id?: unknown
  }>(rawResult)

  const map = new Map<string, string>()
  for (const row of rows) {
    const subscriptionId = nonEmptyString(row.subscription_id)
    const customerId = nonEmptyString(row.customer_id)
    if (subscriptionId && customerId && !map.has(subscriptionId)) {
      map.set(subscriptionId, customerId)
    }
  }
  return map
}

async function loadAllSubscriptions(
  service: SubscriptionModuleService
): Promise<SubscriptionRecord[]> {
  const all: SubscriptionRecord[] = []
  const seenIds = new Set<string>()
  let skip = 0

  while (true) {
    const batch = (await service.listSubscriptions(
      {},
      {
        relations: ["items"],
        take: SUBSCRIPTION_PAGE_SIZE,
        skip,
        order: { id: "ASC" },
      }
    )) as SubscriptionRecord[]

    if (!Array.isArray(batch) || batch.length === 0) {
      break
    }

    let addedInPage = 0
    for (const sub of batch) {
      if (!seenIds.has(sub.id)) {
        seenIds.add(sub.id)
        all.push(sub)
        addedInPage += 1
      }
    }

    if (batch.length < SUBSCRIPTION_PAGE_SIZE || addedInPage === 0) {
      break
    }
    skip += batch.length
  }

  return all
}

function buildLegacyPlanSpec(
  timezone: string,
  defaultBillingMode: BillingMode
) {
  return {
    name: LEGACY_PLAN_NAME,
    code: LEGACY_PLAN_CODE,
    active: true,
    scope: PlanScope.GLOBAL,
    interval_unit: IntervalUnit.WEEK,
    interval_count: 4,
    duration_cycles: null,
    billing_anchor_mode: BillingAnchorMode.FIXED_WEEKDAY,
    anchor_day: 1,
    anchor_month: null,
    anchor_cutoff_days: 0,
    timezone,
    pricing_mode: PricingMode.CATALOG,
    default_billing_mode: defaultBillingMode,
    metadata: { legacy_default: true },
  }
}

async function resolveLegacyPlan(
  service: SubscriptionModuleService,
  timezone: string,
  defaultBillingMode: BillingMode,
  dryRun: boolean
): Promise<PlanScheduleSpec & { id: string }> {
  const existing = (await service.listSubscriptionPlans({
    code: LEGACY_PLAN_CODE,
  })) as Array<PlanScheduleSpec & { id: string }>

  if (existing.length > 0) {
    return existing[0]
  }

  const planData = buildLegacyPlanSpec(timezone, defaultBillingMode)
  if (dryRun) {
    return { id: `dry_run_${LEGACY_PLAN_CODE}`, ...planData }
  }

  const created = await service.createSubscriptionPlans(planData)
  const plan = Array.isArray(created) ? created[0] : created
  return plan as PlanScheduleSpec & { id: string }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

async function fetchOrdersByIds(
  query: QueryLike | null,
  orderIds: string[]
): Promise<Map<string, OrderRecord>> {
  const byId = new Map<string, OrderRecord>()
  if (!query || orderIds.length === 0) {
    return byId
  }

  for (const chunk of chunkArray(orderIds, QUERY_BATCH_SIZE)) {
    const { data } = await query.graph({
      entity: "order",
      fields: ORDER_QUERY_FIELDS,
      filters: { id: chunk },
      pagination: { take: chunk.length, skip: 0 },
    })

    for (const order of (data ?? []) as OrderRecord[]) {
      if (order?.id) {
        byId.set(order.id, order)
      }
    }
  }

  return byId
}

async function fetchLatestNonCanceledOrderForCustomer(
  query: QueryLike | null,
  customerId: string,
  cache: Map<string, OrderRecord | null>
): Promise<OrderRecord | null> {
  if (cache.has(customerId)) {
    return cache.get(customerId) ?? null
  }
  if (!query) {
    cache.set(customerId, null)
    return null
  }

  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_QUERY_FIELDS,
    filters: {
      customer_id: customerId,
      status: { $ne: OrderStatus.CANCELED },
    },
    pagination: {
      take: 10,
      skip: 0,
      order: { created_at: "DESC" },
    },
  })

  const nonCanceled = ((data ?? []) as OrderRecord[])
    .filter((order) => order.status !== OrderStatus.CANCELED)
    .sort((a, b) => {
      const aTime = toDateOrNull(a.created_at)?.getTime() ?? 0
      const bTime = toDateOrNull(b.created_at)?.getTime() ?? 0
      return bTime - aTime
    })

  const latest = nonCanceled[0] ?? null
  cache.set(customerId, latest)
  return latest
}

async function fetchVariantProductMap(
  query: QueryLike | null,
  variantIds: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (!query || variantIds.length === 0) {
    return map
  }

  for (const chunk of chunkArray(variantIds, QUERY_BATCH_SIZE)) {
    const { data } = await query.graph({
      entity: "product_variant",
      fields: ["id", "product_id"],
      filters: { id: chunk },
      pagination: { take: chunk.length, skip: 0 },
    })

    for (const variant of (data ?? []) as ProductVariantRecord[]) {
      const productId = nonEmptyString(variant?.product_id)
      if (variant?.id && productId) {
        map.set(variant.id, productId)
      }
    }
  }

  return map
}

function buildShippingAddressSnapshot(
  address?: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (!address || typeof address !== "object") {
    return null
  }
  const {
    id: _id,
    created_at: _createdAt,
    updated_at: _updatedAt,
    deleted_at: _deletedAt,
    ...rest
  } = address
  return Object.keys(rest).length > 0 ? rest : null
}

function extractShippingOptionId(order?: OrderRecord | null): string | null {
  const methods = order?.shipping_methods
  if (!Array.isArray(methods)) {
    return null
  }
  for (const method of methods) {
    const optionId = nonEmptyString(method?.shipping_option_id)
    if (optionId) {
      return optionId
    }
  }
  return null
}

function hasBundleChildren(config: Record<string, unknown> | null | undefined): boolean {
  return Array.isArray(config?.bundle_children)
}

type SubscriptionItemPatch = {
  id: string
  item_type: string
  product_id?: string
  item_config?: Record<string, unknown> | null
}

function convertItemsForMigration(
  items: SubscriptionItemRecord[],
  variantProductMap: Map<string, string>
): {
  updates: SubscriptionItemPatch[]
  bundlesConverted: number
} {
  const updates: SubscriptionItemPatch[] = []
  let bundlesConverted = 0

  for (const item of items) {
    const itemMeta = parseMetadata(item.metadata)
    const resolvedProductId =
      nonEmptyString(item.product_id) ??
      nonEmptyString(itemMeta?.product_id) ??
      variantProductMap.get(item.variant_id) ??
      null

    const isLegacyBundle =
      itemMeta?.is_bundle === true && Array.isArray(itemMeta.bundle_items)

    let nextItemType = nonEmptyString(item.item_type) ?? "standard"
    let nextItemConfig = item.item_config ?? null
    let convertedBundleNow = false

    if (isLegacyBundle) {
      const bundleChildren = (itemMeta.bundle_items as LegacyBundleChildInput[])
        .map((child) => {
          const variantId = nonEmptyString(child?.variant_id)
          if (!variantId) {
            return null
          }
          const rawQty = child?.quantity
          const quantity =
            typeof rawQty === "number" && Number.isFinite(rawQty) && rawQty > 0
              ? rawQty
              : 1
          return { variant_id: variantId, quantity }
        })
        .filter(
          (child): child is { variant_id: string; quantity: number } =>
            child !== null
        )

      if (item.item_type !== "bundle" || !hasBundleChildren(item.item_config)) {
        convertedBundleNow = true
        bundlesConverted += 1
      }

      nextItemType = "bundle"
      nextItemConfig = { bundle_children: bundleChildren }
    }

    const productChanged =
      resolvedProductId !== null && resolvedProductId !== item.product_id
    const typeChanged = nextItemType !== item.item_type

    if (productChanged || typeChanged || convertedBundleNow) {
      const patch: SubscriptionItemPatch = {
        id: item.id,
        item_type: nextItemType,
      }
      if (resolvedProductId !== null) {
        patch.product_id = resolvedProductId
      }
      if (isLegacyBundle) {
        patch.item_config = nextItemConfig
      }
      updates.push(patch)
    }
  }

  return { updates, bundlesConverted }
}

async function ensureSubscriptionCustomerLink(
  link: LinkLike | null,
  subscriptionId: string,
  customerId: string,
  logger: LoggerLike | null
): Promise<void> {
  if (!link) {
    return
  }

  const linkDefinition = {
    [SUBSCRIPTION_MODULE]: { subscription_id: subscriptionId },
    [Modules.CUSTOMER]: { customer_id: customerId },
  }

  if (typeof link.list === "function") {
    const existing = await link.list(linkDefinition)
    if (Array.isArray(existing) && existing.length > 0) {
      return
    }
  }

  try {
    await link.create([linkDefinition])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.toLowerCase().includes("multiple links")) {
      logger?.warn?.(
        `[backfill-legacy-subscriptions] Skipping link creation for ${subscriptionId}: existing customer link conflict (${message})`
      )
      return
    }
    throw error
  }
}

function collectPendingLookups(subscriptions: SubscriptionRecord[]) {
  const orderIds = new Set<string>()
  const variantIdsNeedingProduct = new Set<string>()

  for (const sub of subscriptions) {
    const meta = parseMetadata(sub.metadata)
    const orderId = nonEmptyString(meta?.order_id)
    if (orderId) {
      orderIds.add(orderId)
    }
    for (const item of sub.items ?? []) {
      const itemMeta = parseMetadata(item.metadata)
      const hasProductId =
        nonEmptyString(item.product_id) !== null ||
        nonEmptyString(itemMeta?.product_id) !== null
      if (!hasProductId && nonEmptyString(item.variant_id)) {
        variantIdsNeedingProduct.add(item.variant_id)
      }
    }
  }

  return {
    orderIds: Array.from(orderIds),
    variantIdsNeedingProduct: Array.from(variantIdsNeedingProduct),
  }
}

function determineIncompleteReason(
  items: SubscriptionItemRecord[],
  customerId: string | null,
  regionId: string | null,
  currencyCode: string | null
): string | null {
  if (items.length === 0) {
    return "no_items"
  }
  if (!customerId) {
    return "missing_customer_id"
  }
  if (!regionId || !currencyCode) {
    return "missing_order_context"
  }
  return null
}

/**
 * Idempotently backfills legacy v1 subscriptions, customer links, item product IDs,
 * and legacy bundle configurations into the v2 subscription schema.
 */
export const backfillLegacySubscriptionsStep = createStep(
  "backfill-legacy-subscriptions",
  async (
    input: BackfillLegacySubscriptionsInput,
    { container }
  ): Promise<StepResponse<BackfillLegacySubscriptionsResult>> => {
    const dryRun = input?.dry_run === true
    const subscriptionModuleService = container.resolve(
      SUBSCRIPTION_MODULE
    ) as SubscriptionModuleService
    const pgConnection = resolveOptionalDependency<PgConnectionLike>(
      container,
      ContainerRegistrationKeys.PG_CONNECTION
    )
    const query = resolveOptionalDependency<QueryLike>(
      container,
      ContainerRegistrationKeys.QUERY
    )
    const link = resolveOptionalDependency<LinkLike>(
      container,
      ContainerRegistrationKeys.LINK
    )
    const logger = resolveOptionalDependency<LoggerLike>(
      container,
      ContainerRegistrationKeys.LOGGER
    )

    const pluginOptions = getSubscriptionPluginOptions(container)
    const defaultBillingMode = normalizeBillingMode(
      input?.default_billing_mode ?? pluginOptions.default_billing_mode
    )

    const legacyTableFound = await checkLegacyLinkTable(pgConnection)
    const subscriptions = await loadAllSubscriptions(subscriptionModuleService)
    const hasUnassignedLegacySubscriptions = subscriptions.some(
      (sub) => getPlanId(sub) === null
    )

    if (!legacyTableFound && !hasUnassignedLegacySubscriptions) {
      return new StepResponse({
        legacy_table_found: false,
        migrated_ready: 0,
        migrated_on_hold: 0,
        skipped_already_migrated: 0,
        bundles_converted: 0,
        details: [],
      })
    }

    const legacyCustomerBySubId =
      legacyTableFound && pgConnection
        ? await loadLegacyCustomerLinks(pgConnection)
        : new Map<string, string>()

    const unmigrated = subscriptions.filter((sub) => !isAlreadyMigrated(sub))

    if (unmigrated.length === 0) {
      return new StepResponse({
        legacy_table_found: legacyTableFound,
        migrated_ready: 0,
        migrated_on_hold: 0,
        skipped_already_migrated: subscriptions.length,
        bundles_converted: 0,
        details: subscriptions.map((sub) => ({
          subscription_id: sub.id,
          outcome: "skipped_already_migrated",
          reason: "already_migrated",
        })),
      })
    }

    const legacyPlan = await resolveLegacyPlan(
      subscriptionModuleService,
      pluginOptions.default_timezone,
      defaultBillingMode,
      dryRun
    )

    const { orderIds, variantIdsNeedingProduct } =
      collectPendingLookups(unmigrated)
    const [ordersById, variantProductMap] = await Promise.all([
      fetchOrdersByIds(query, orderIds),
      fetchVariantProductMap(query, variantIdsNeedingProduct),
    ])
    const latestOrderByCustomerId = new Map<string, OrderRecord | null>()

    let migratedReady = 0
    let migratedOnHold = 0
    let skippedAlreadyMigrated = 0
    let bundlesConverted = 0
    const details: LegacyMigrationDetail[] = []
    const now = new Date()
    const nowIso = now.toISOString()

    for (const sub of subscriptions) {
      if (isAlreadyMigrated(sub)) {
        skippedAlreadyMigrated += 1
        details.push({
          subscription_id: sub.id,
          outcome: "skipped_already_migrated",
          reason: "already_migrated",
        })
        continue
      }

      const existingMeta = parseMetadata(sub.metadata) ?? {}
      const metaOrderId = nonEmptyString(existingMeta.order_id)
      const orderFromMeta = metaOrderId ? ordersById.get(metaOrderId) ?? null : null

      const customerId =
        nonEmptyString(sub.customer_id) ??
        legacyCustomerBySubId.get(sub.id) ??
        nonEmptyString(orderFromMeta?.customer_id) ??
        nonEmptyString(existingMeta.customer_id) ??
        null

      const sourceOrder =
        orderFromMeta ??
        (customerId
          ? await fetchLatestNonCanceledOrderForCustomer(
              query,
              customerId,
              latestOrderByCustomerId
            )
          : null)

      const regionId =
        nonEmptyString(sub.region_id) ??
        nonEmptyString(sourceOrder?.region_id) ??
        null
      const salesChannelId =
        nonEmptyString(sub.sales_channel_id) ??
        nonEmptyString(sourceOrder?.sales_channel_id) ??
        null
      const currencyCode =
        nonEmptyString(sub.currency_code) ??
        nonEmptyString(sourceOrder?.currency_code) ??
        null
      const shippingOptionId =
        nonEmptyString(sub.shipping_option_id) ??
        extractShippingOptionId(sourceOrder) ??
        null
      const shippingAddressSnapshot =
        sub.shipping_address_snapshot ??
        buildShippingAddressSnapshot(sourceOrder?.shipping_address)

      const items = sub.items ?? []
      const itemConversion = convertItemsForMigration(items, variantProductMap)
      bundlesConverted += itemConversion.bundlesConverted

      if (!dryRun && itemConversion.updates.length > 0) {
        await subscriptionModuleService.updateSubscriptionItems(
          itemConversion.updates
        )
      }

      if (!dryRun && customerId) {
        await ensureSubscriptionCustomerLink(link, sub.id, customerId, logger)
      }

      const startAt = toDateOrNull(sub.start_at) ?? toDateOrNull(sub.subscription_date)
      const lastCycleAt =
        toDateOrNull(sub.last_cycle_at) ?? toDateOrNull(sub.last_order_date)
      const endAt = toDateOrNull(sub.end_at) ?? toDateOrNull(sub.expiration_date)

      let targetStatus = sub.status
      let nextBillingAt: Date | null = null
      let nextMetadata: Record<string, unknown>

      if (sub.status === SubscriptionStatus.ACTIVE) {
        const incompleteReason = determineIncompleteReason(
          items,
          customerId,
          regionId,
          currencyCode
        )

        if (incompleteReason) {
          targetStatus = SubscriptionStatus.ON_HOLD
          nextBillingAt = null
          nextMetadata = {
            ...existingMeta,
            legacy_migrated_at: nowIso,
            legacy_migration_status: "incomplete_data",
            legacy_migration_reason: incompleteReason,
          }
          migratedOnHold += 1
          details.push({
            subscription_id: sub.id,
            outcome: "migrated_on_hold",
            reason: incompleteReason,
          })
        } else {
          targetStatus = SubscriptionStatus.ACTIVE
          nextBillingAt =
            toDateOrNull(sub.next_billing_at) ??
            toDateOrNull(sub.next_order_date) ??
            calculateNextBillingDate({
              baseDate: lastCycleAt ?? startAt ?? now,
              plan: legacyPlan,
            })
          nextMetadata = {
            ...existingMeta,
            legacy_migrated_at: nowIso,
            legacy_migration_status: "ready",
          }
          migratedReady += 1
          details.push({
            subscription_id: sub.id,
            outcome: "migrated_ready",
          })
        }
      } else {
        nextMetadata = {
          ...existingMeta,
          legacy_migrated_at: nowIso,
          legacy_migration_status: "migrated_inactive",
        }
        details.push({
          subscription_id: sub.id,
          outcome: "migrated_inactive",
          reason: `status_${sub.status}`,
        })
      }

      if (!dryRun) {
        await subscriptionModuleService.updateSubscriptions({
          id: sub.id,
          plan_id: legacyPlan.id,
          status: targetStatus as SubscriptionStatus,
          billing_mode: defaultBillingMode,
          start_mode: (nonEmptyString(sub.start_mode) ?? StartMode.IMMEDIATE) as StartMode,
          customer_id: customerId,
          region_id: regionId,
          sales_channel_id: salesChannelId,
          currency_code: currencyCode,
          shipping_option_id: shippingOptionId,
          shipping_address_snapshot: shippingAddressSnapshot,
          start_at: startAt,
          last_cycle_at: lastCycleAt,
          next_billing_at: nextBillingAt,
          end_at: endAt,
          metadata: nextMetadata,
        })
      }
    }

    const result: BackfillLegacySubscriptionsResult = {
      legacy_table_found: legacyTableFound,
      migrated_ready: migratedReady,
      migrated_on_hold: migratedOnHold,
      skipped_already_migrated: skippedAlreadyMigrated,
      bundles_converted: bundlesConverted,
      details,
    }

    logger?.info?.(
      `[backfill-legacy-subscriptions] dry_run=${dryRun} ready=${migratedReady} on_hold=${migratedOnHold} skipped=${skippedAlreadyMigrated} bundles=${bundlesConverted}`
    )

    return new StepResponse(result)
  }
)
