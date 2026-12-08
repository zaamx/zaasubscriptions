import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowPath, Calendar } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  DataTable,
  DataTablePaginationState,
  Heading,
  Input,
  Select,
  StatusBadge,
  Text,
  createDataTableColumnHelper,
  useDataTable,
} from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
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
  SubscriptionStatus,
} from "../../lib/types"

const ALL_FILTER = "__all__"

const columnHelper = createDataTableColumnHelper<Subscription>()

type CustomerSummary = {
  id: string
  email?: string | null
  first_name?: string | null
  last_name?: string | null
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
  const [statusFilter, setStatusFilter] = useState<string>(ALL_FILTER)
  const [billingModeFilter, setBillingModeFilter] =
    useState<string>(ALL_FILTER)
  const [customerIdFilter, setCustomerIdFilter] = useState<string>("")
  const [pagination, setPagination] = useState<DataTablePaginationState>({
    pageIndex: 0,
    pageSize: 20,
  })

  const limit = pagination.pageSize
  const offset = pagination.pageIndex * limit
  const trimmedCustomerId = customerIdFilter.trim()

  const { data, isLoading, isError, error } = useQuery<SubscriptionListResponse>(
    {
      queryKey: [
        "subscriptions",
        limit,
        offset,
        statusFilter,
        billingModeFilter,
        trimmedCustomerId,
      ],
      queryFn: () =>
        sdk.client.fetch("/admin/subscriptions", {
          query: {
            limit,
            offset,
            status:
              statusFilter !== ALL_FILTER
                ? (statusFilter as SubscriptionStatus)
                : undefined,
            billing_mode:
              billingModeFilter !== ALL_FILTER
                ? (billingModeFilter as BillingMode)
                : undefined,
            customer_id: trimmedCustomerId || undefined,
          },
        }),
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
      columnHelper.display({
        id: "cycles",
        header: "Cycles",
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
        cell: ({ getValue }) => (
          <Text size="small" leading="compact">
            {formatDate(getValue())}
          </Text>
        ),
      }),
      columnHelper.accessor("created_at", {
        header: "Created",
        cell: ({ getValue }) => (
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            {formatDate(getValue())}
          </Text>
        ),
      }),
    ],
    [customerMap]
  )

  const table = useDataTable({
    data: subscriptions,
    columns,
    getRowId: (sub) => sub.id,
    rowCount: data?.count ?? 0,
    isLoading,
    pagination: {
      state: pagination,
      onPaginationChange: setPagination,
    },
    onRowClick: (_event, sub) => {
      navigate(`/subscriptions/${sub.id}`)
    },
  })

  const hasActiveFilters =
    statusFilter !== ALL_FILTER ||
    billingModeFilter !== ALL_FILTER ||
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
            <div className="w-44">
              <Select
                size="small"
                value={statusFilter}
                onValueChange={(value) => {
                  setStatusFilter(value)
                  setPagination((prev) => ({ ...prev, pageIndex: 0 }))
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

            <div className="w-44">
              <Select
                size="small"
                value={billingModeFilter}
                onValueChange={(value) => {
                  setBillingModeFilter(value)
                  setPagination((prev) => ({ ...prev, pageIndex: 0 }))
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
              <Input
                size="small"
                placeholder="Filter by customer ID..."
                value={customerIdFilter}
                onChange={(e) => {
                  setCustomerIdFilter(e.target.value)
                  setPagination((prev) => ({ ...prev, pageIndex: 0 }))
                }}
              />
            </div>

            {hasActiveFilters && (
              <Button
                size="small"
                variant="transparent"
                onClick={() => {
                  setStatusFilter(ALL_FILTER)
                  setBillingModeFilter(ALL_FILTER)
                  setCustomerIdFilter("")
                  setPagination((prev) => ({ ...prev, pageIndex: 0 }))
                }}
              >
                Clear filters
              </Button>
            )}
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
