import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowPath, Calendar } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  DataTable,
  DataTablePaginationState,
  DataTableSortingState,
  Heading,
  Input,
  Select,
  StatusBadge,
  Text,
  createDataTableColumnHelper,
  useDataTable,
} from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import {
  formatBillingMode,
  formatDate,
  formatPlanInterval,
  getErrorMessage,
  getSubscriptionStatusMeta,
} from "../../lib/formatters"
import { sdk } from "../../lib/sdk"
import {
  BILLING_MODE_OPTIONS,
  BillingMode,
  SUBSCRIPTION_STATUS_OPTIONS,
  Subscription,
  SubscriptionListResponse,
  SubscriptionPlanListResponse,
  SubscriptionStatus,
} from "../../lib/types"

const ALL_FILTER = "__all__"
const DEFAULT_PAGE_SIZE = 20
const DEFAULT_SORT: DataTableSortingState = { id: "created_at", desc: true }

type ScheduleFilter = "all" | "past_due" | "upcoming" | "expired_end"

const SCHEDULE_FILTER_OPTIONS: Array<{ value: ScheduleFilter; label: string }> = [
  { value: "all", label: "All schedules" },
  { value: "past_due", label: "Past due (Next billing ≤ now)" },
  { value: "upcoming", label: "Upcoming (Next billing > now)" },
  { value: "expired_end", label: "Expired end date (End at ≤ now)" },
]

const SORTABLE_FIELDS = new Set([
  "created_at",
  "next_billing_at",
  "end_at",
  "status",
  "completed_cycles",
])

const columnHelper = createDataTableColumnHelper<Subscription>()

type CustomerSummary = {
  id: string
  email?: string | null
  first_name?: string | null
  last_name?: string | null
}

function parseOrderParam(orderParam: string | null): DataTableSortingState {
  if (!orderParam) {
    return DEFAULT_SORT
  }
  const desc = orderParam.startsWith("-")
  const field = desc ? orderParam.slice(1) : orderParam
  if (!SORTABLE_FIELDS.has(field)) {
    return DEFAULT_SORT
  }
  return { id: field, desc }
}

function serializeOrderParam(sorting: DataTableSortingState | null): string {
  const effective = sorting && SORTABLE_FIELDS.has(sorting.id) ? sorting : DEFAULT_SORT
  return effective.desc ? `-${effective.id}` : effective.id
}

function parsePositiveInt(value: string | null, fallback: number): number {
  if (!value) {
    return fallback
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function isPastDate(value: string | null | undefined): boolean {
  if (!value) {
    return false
  }
  const ts = new Date(value).getTime()
  return !Number.isNaN(ts) && ts <= Date.now()
}

function formatCustomerDisplay(
  customerId: string | null,
  customerMap: Map<string, CustomerSummary>
): { primary: string; secondary?: string } {
  if (!customerId) {
    return { primary: "-" }
  }
  const customer = customerMap.get(customerId)
  if (!customer) {
    return { primary: customerId }
  }
  const fullName = [customer.first_name, customer.last_name]
    .filter(Boolean)
    .join(" ")
    .trim()
  if (fullName) {
    return {
      primary: fullName,
      secondary: customer.email || customerId,
    }
  }
  if (customer.email) {
    return { primary: customer.email, secondary: customerId }
  }
  return { primary: customerId }
}

const SubscriptionsListPage = () => {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()

  const statusFilter = searchParams.get("status") || ALL_FILTER
  const billingModeFilter = searchParams.get("billing_mode") || ALL_FILTER
  const planIdFilter = searchParams.get("plan_id") || ALL_FILTER
  const scheduleParam = searchParams.get("schedule")
  const scheduleFilter: ScheduleFilter =
    scheduleParam === "past_due" ||
    scheduleParam === "upcoming" ||
    scheduleParam === "expired_end"
      ? scheduleParam
      : "all"
  const customerIdFromUrl = searchParams.get("customer_id") || ""
  const sorting = useMemo(
    () => parseOrderParam(searchParams.get("order")),
    [searchParams]
  )
  const orderString = useMemo(() => serializeOrderParam(sorting), [sorting])

  const pageNumber = parsePositiveInt(searchParams.get("page"), 1)
  const pageSize = parsePositiveInt(searchParams.get("limit"), DEFAULT_PAGE_SIZE)
  const pagination: DataTablePaginationState = useMemo(
    () => ({
      pageIndex: Math.max(0, pageNumber - 1),
      pageSize,
    }),
    [pageNumber, pageSize]
  )

  const [customerInput, setCustomerInput] = useState(customerIdFromUrl)

  useEffect(() => {
    setCustomerInput(customerIdFromUrl)
  }, [customerIdFromUrl])

  const updateUrlParams = useCallback(
    (
      updater: (next: URLSearchParams) => void,
      options: { resetPage?: boolean } = {}
    ) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          updater(next)
          if (options.resetPage) {
            next.delete("page")
          }
          return next
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )

  useEffect(() => {
    const trimmed = customerInput.trim()
    if (trimmed === customerIdFromUrl) {
      return
    }
    const timer = window.setTimeout(() => {
      updateUrlParams(
        (next) => {
          if (trimmed) {
            next.set("customer_id", trimmed)
          } else {
            next.delete("customer_id")
          }
        },
        { resetPage: true }
      )
    }, 300)
    return () => window.clearTimeout(timer)
  }, [customerInput, customerIdFromUrl, updateUrlParams])

  const { data: plansData } = useQuery<SubscriptionPlanListResponse>({
    queryKey: ["subscription-plans-filter-options"],
    queryFn: () =>
      sdk.client.fetch("/admin/subscription-plans", {
        query: { limit: 100, offset: 0 },
      }),
    staleTime: 60_000,
  })

  const planOptions = plansData?.subscription_plans ?? []

  const limit = pagination.pageSize
  const offset = pagination.pageIndex * limit
  const trimmedCustomerId = customerIdFromUrl.trim()

  const returnTo = useMemo(
    () => `/subscriptions${location.search}`,
    [location.search]
  )

  const { data, isLoading, isError, error } = useQuery<SubscriptionListResponse>(
    {
      queryKey: [
        "subscriptions",
        limit,
        offset,
        statusFilter,
        billingModeFilter,
        planIdFilter,
        scheduleFilter,
        trimmedCustomerId,
        orderString,
      ],
      queryFn: () => {
        const nowIso = new Date().toISOString()
        const query: Record<string, unknown> = {
          limit,
          offset,
          order: orderString,
          status:
            statusFilter !== ALL_FILTER
              ? (statusFilter as SubscriptionStatus)
              : undefined,
          billing_mode:
            billingModeFilter !== ALL_FILTER
              ? (billingModeFilter as BillingMode)
              : undefined,
          plan_id: planIdFilter !== ALL_FILTER ? planIdFilter : undefined,
          customer_id: trimmedCustomerId || undefined,
        }

        if (scheduleFilter === "past_due") {
          query.next_billing_at = { $lte: nowIso }
        } else if (scheduleFilter === "upcoming") {
          query.next_billing_at = { $gt: nowIso }
        } else if (scheduleFilter === "expired_end") {
          query.end_at = { $lte: nowIso }
        }

        return sdk.client.fetch("/admin/subscriptions", { query })
      },
      placeholderData: (prev) => prev,
    }
  )

  const subscriptions = data?.subscriptions ?? []

  const customerIds = useMemo(() => {
    const ids = new Set<string>()
    for (const sub of subscriptions) {
      if (sub.customer_id) {
        ids.add(sub.customer_id)
      }
    }
    return Array.from(ids)
  }, [subscriptions])

  const { data: customersData } = useQuery({
    queryKey: ["subscription-customers-lookup", customerIds],
    queryFn: () =>
      sdk.admin.customer.list({
        id: customerIds,
        limit: customerIds.length,
        fields: "id,email,first_name,last_name",
      }),
    enabled: customerIds.length > 0,
  })

  const customerMap = useMemo(() => {
    const map = new Map<string, CustomerSummary>()
    for (const c of customersData?.customers ?? []) {
      map.set(c.id, c)
    }
    return map
  }, [customersData?.customers])

  const columns = useMemo(
    () => [
      columnHelper.accessor("id", {
        header: "Subscription",
        cell: ({ row }) => {
          const sub = row.original
          return (
            <div className="flex flex-col gap-y-0.5 py-1">
              <Link
                to={`/subscriptions/${sub.id}`}
                state={{ returnTo }}
                onClick={(e) => e.stopPropagation()}
                className="text-ui-fg-interactive hover:underline"
              >
                <Text size="small" leading="compact" weight="plus">
                  {sub.id}
                </Text>
              </Link>
              <Text
                size="small"
                leading="compact"
                className="text-ui-fg-subtle"
              >
                {sub.items?.length ?? 0} item
                {(sub.items?.length ?? 0) === 1 ? "" : "s"}
                {sub.currency_code
                  ? ` · ${sub.currency_code.toUpperCase()}`
                  : ""}
              </Text>
            </div>
          )
        },
      }),
      columnHelper.display({
        id: "customer",
        header: "Customer",
        cell: ({ row }) => {
          const info = formatCustomerDisplay(
            row.original.customer_id,
            customerMap
          )
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact" weight="plus">
                {info.primary}
              </Text>
              {info.secondary && (
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  {info.secondary}
                </Text>
              )}
            </div>
          )
        },
      }),
      columnHelper.display({
        id: "plan",
        header: "Plan",
        cell: ({ row }) => {
          const sub = row.original
          if (!sub.plan) {
            return (
              <Text size="small" leading="compact" className="text-ui-fg-subtle">
                {sub.plan_id || "-"}
              </Text>
            )
          }
          return (
            <div className="flex flex-col gap-y-0.5">
              <div className="flex items-center gap-x-2">
                <Text size="small" leading="compact" weight="plus">
                  {sub.plan.name}
                </Text>
                <Badge size="2xsmall" color="grey">
                  {sub.plan.code}
                </Badge>
              </div>
              <Text
                size="small"
                leading="compact"
                className="text-ui-fg-subtle"
              >
                {formatPlanInterval(sub.plan)}
              </Text>
            </div>
          )
        },
      }),
      columnHelper.accessor("status", {
        header: "Status",
        enableSorting: true,
        sortLabel: "Status",
        sortAscLabel: "A–Z",
        sortDescLabel: "Z–A",
        cell: ({ getValue }) => {
          const meta = getSubscriptionStatusMeta(getValue())
          return <StatusBadge color={meta.color}>{meta.label}</StatusBadge>
        },
      }),
      columnHelper.accessor("billing_mode", {
        header: "Billing Mode",
        cell: ({ getValue }) => (
          <Badge size="2xsmall" color="grey">
            {formatBillingMode(getValue())}
          </Badge>
        ),
      }),
      columnHelper.accessor("completed_cycles", {
        header: "Cycles",
        enableSorting: true,
        sortLabel: "Completed Cycles",
        sortAscLabel: "Lowest first",
        sortDescLabel: "Highest first",
        cell: ({ row }) => {
          const sub = row.original
          const duration = sub.plan?.duration_cycles
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact">
                {duration
                  ? `${sub.completed_cycles ?? 0} / ${duration}`
                  : `${sub.completed_cycles ?? 0}`}
              </Text>
              {(sub.skipped_cycles_count ?? 0) > 0 && (
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  {sub.skipped_cycles_count} skipped
                </Text>
              )}
            </div>
          )
        },
      }),
      columnHelper.accessor("next_billing_at", {
        header: "Next Billing",
        enableSorting: true,
        sortLabel: "Next Billing",
        sortAscLabel: "Earliest first",
        sortDescLabel: "Latest first",
        cell: ({ row }) => {
          const sub = row.original
          const pastDue =
            sub.status === "active" && isPastDate(sub.next_billing_at)
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact">
                {formatDate(sub.next_billing_at)}
              </Text>
              {pastDue && (
                <div>
                  <Badge size="2xsmall" color="orange">
                    Past due
                  </Badge>
                </div>
              )}
            </div>
          )
        },
      }),
      columnHelper.accessor("end_at", {
        header: "End At",
        enableSorting: true,
        sortLabel: "End At",
        sortAscLabel: "Earliest first",
        sortDescLabel: "Latest first",
        cell: ({ row }) => {
          const sub = row.original
          const expiredEnd = isPastDate(sub.end_at)
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact" className="text-ui-fg-subtle">
                {formatDate(sub.end_at)}
              </Text>
              {expiredEnd &&
                sub.status !== "expired" &&
                sub.status !== "canceled" && (
                  <div>
                    <Badge size="2xsmall" color="red">
                      Expired date
                    </Badge>
                  </div>
                )}
            </div>
          )
        },
      }),
      columnHelper.accessor("created_at", {
        header: "Created",
        enableSorting: true,
        sortLabel: "Created At",
        sortAscLabel: "Oldest first",
        sortDescLabel: "Newest first",
        cell: ({ getValue }) => (
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            {formatDate(getValue())}
          </Text>
        ),
      }),
    ],
    [customerMap, returnTo]
  )

  const handlePaginationChange = useCallback(
    (nextPagination: DataTablePaginationState) => {
      updateUrlParams((next) => {
        const nextPage = nextPagination.pageIndex + 1
        if (nextPage > 1) {
          next.set("page", String(nextPage))
        } else {
          next.delete("page")
        }
        if (nextPagination.pageSize !== DEFAULT_PAGE_SIZE) {
          next.set("limit", String(nextPagination.pageSize))
        } else {
          next.delete("limit")
        }
      })
    },
    [updateUrlParams]
  )

  const handleSortingChange = useCallback(
    (nextSorting: DataTableSortingState) => {
      const nextOrder = serializeOrderParam(nextSorting)
      updateUrlParams(
        (next) => {
          if (nextOrder === serializeOrderParam(DEFAULT_SORT)) {
            next.delete("order")
          } else {
            next.set("order", nextOrder)
          }
        },
        { resetPage: true }
      )
    },
    [updateUrlParams]
  )

  const table = useDataTable({
    data: subscriptions,
    columns,
    getRowId: (sub) => sub.id,
    rowCount: data?.count ?? 0,
    isLoading,
    autoResetPageIndex: false,
    pagination: {
      state: pagination,
      onPaginationChange: handlePaginationChange,
    },
    sorting: {
      state: sorting,
      onSortingChange: handleSortingChange,
    },
    onRowClick: (_event, rowOrSub) => {
      const resolvedSub =
        rowOrSub && typeof rowOrSub === "object" && "original" in rowOrSub
          ? (rowOrSub as unknown as { original: Subscription }).original
          : rowOrSub
      if (resolvedSub?.id) {
        navigate(`/subscriptions/${resolvedSub.id}`, { state: { returnTo } })
      }
    },
  })

  const hasActiveFilters =
    statusFilter !== ALL_FILTER ||
    billingModeFilter !== ALL_FILTER ||
    planIdFilter !== ALL_FILTER ||
    scheduleFilter !== "all" ||
    trimmedCustomerId.length > 0

  return (
    <Container className="flex flex-col items-stretch overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ui-border-base px-6 py-4">
        <div className="flex flex-col gap-y-0.5">
          <Heading level="h2">Subscriptions</Heading>
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Monitor recurring subscriptions, billing schedules, and generated
            orders.
          </Text>
        </div>

        <Button asChild size="small" variant="secondary">
          <Link to="/subscriptions/plans">
            <Calendar />
            Manage Plans
          </Link>
        </Button>
      </div>

      {isError && (
        <div className="border-b border-ui-border-base px-6 py-3">
          <Text size="small" className="text-ui-fg-error">
            {getErrorMessage(error, "Failed to load subscriptions")}
          </Text>
        </div>
      )}

      <DataTable instance={table}>
        <DataTable.Toolbar className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <Select
                size="small"
                value={statusFilter}
                onValueChange={(value) => {
                  updateUrlParams(
                    (next) => {
                      if (value === ALL_FILTER) {
                        next.delete("status")
                      } else {
                        next.set("status", value)
                      }
                    },
                    { resetPage: true }
                  )
                }}
              >
                <Select.Trigger>
                  <Select.Value placeholder="All statuses" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL_FILTER}>All statuses</Select.Item>
                  {SUBSCRIPTION_STATUS_OPTIONS.map((opt) => (
                    <Select.Item key={opt.value} value={opt.value}>
                      {opt.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="w-48">
              <Select
                size="small"
                value={planIdFilter}
                onValueChange={(value) => {
                  updateUrlParams(
                    (next) => {
                      if (value === ALL_FILTER) {
                        next.delete("plan_id")
                      } else {
                        next.set("plan_id", value)
                      }
                    },
                    { resetPage: true }
                  )
                }}
              >
                <Select.Trigger>
                  <Select.Value placeholder="All plans" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL_FILTER}>All plans</Select.Item>
                  {planOptions.map((plan) => (
                    <Select.Item key={plan.id} value={plan.id}>
                      {plan.name} ({plan.code})
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="w-44">
              <Select
                size="small"
                value={billingModeFilter}
                onValueChange={(value) => {
                  updateUrlParams(
                    (next) => {
                      if (value === ALL_FILTER) {
                        next.delete("billing_mode")
                      } else {
                        next.set("billing_mode", value)
                      }
                    },
                    { resetPage: true }
                  )
                }}
              >
                <Select.Trigger>
                  <Select.Value placeholder="All billing modes" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ALL_FILTER}>
                    All billing modes
                  </Select.Item>
                  {BILLING_MODE_OPTIONS.map((opt) => (
                    <Select.Item key={opt.value} value={opt.value}>
                      {opt.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="w-56">
              <Select
                size="small"
                value={scheduleFilter}
                onValueChange={(value) => {
                  updateUrlParams(
                    (next) => {
                      if (value === "all") {
                        next.delete("schedule")
                      } else {
                        next.set("schedule", value)
                      }
                    },
                    { resetPage: true }
                  )
                }}
              >
                <Select.Trigger>
                  <Select.Value placeholder="All schedules" />
                </Select.Trigger>
                <Select.Content>
                  {SCHEDULE_FILTER_OPTIONS.map((opt) => (
                    <Select.Item key={opt.value} value={opt.value}>
                      {opt.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="w-52">
              <Input
                size="small"
                placeholder="Filter by customer ID..."
                value={customerInput}
                onChange={(e) => setCustomerInput(e.target.value)}
              />
            </div>

            {hasActiveFilters && (
              <Button
                size="small"
                variant="transparent"
                onClick={() => {
                  setCustomerInput("")
                  updateUrlParams(
                    (next) => {
                      next.delete("status")
                      next.delete("plan_id")
                      next.delete("billing_mode")
                      next.delete("schedule")
                      next.delete("customer_id")
                    },
                    { resetPage: true }
                  )
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <DataTable.SortingMenu tooltip="Sort by" />
          </div>
        </DataTable.Toolbar>

        <DataTable.Table />
        <DataTable.Pagination />
      </DataTable>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Subscriptions",
  icon: ArrowPath,
})

export default SubscriptionsListPage
