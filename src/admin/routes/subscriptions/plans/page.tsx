import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  ArchiveBox,
  ArrowLeft,
  Calendar,
  EllipsisHorizontal,
  PencilSquare,
  Trash,
} from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  DataTable,
  DataTablePaginationState,
  DropdownMenu,
  Heading,
  IconButton,
  Select,
  StatusBadge,
  Text,
  createDataTableColumnHelper,
  toast,
  useDataTable,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import {
  formatBillingMode,
  formatPlanAnchor,
  formatPlanInterval,
  formatPlanPricing,
  getErrorMessage,
} from "../../../lib/formatters"
import { sdk } from "../../../lib/sdk"
import {
  SubscriptionPlan,
  SubscriptionPlanListResponse,
  SubscriptionPlanResponse,
} from "../../../lib/types"
import { CreatePlanModal } from "./components/create-plan-modal"
import { DeletePlanPrompt } from "./components/delete-plan-prompt"
import { EditPlanDrawer } from "./components/edit-plan-drawer"

const columnHelper = createDataTableColumnHelper<SubscriptionPlan>()

const ACTIVE_FILTER_ALL = "__all__"

const SubscriptionPlansPage = () => {
  const [searchValue, setSearchValue] = useState("")
  const [activeFilter, setActiveFilter] = useState<string>(ACTIVE_FILTER_ALL)
  const [pagination, setPagination] = useState<DataTablePaginationState>({
    pageIndex: 0,
    pageSize: 20,
  })
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null)
  const [editDrawerOpen, setEditDrawerOpen] = useState(false)
  const [deletingPlan, setDeletingPlan] = useState<SubscriptionPlan | null>(
    null
  )
  const [deletePromptOpen, setDeletePromptOpen] = useState(false)
  const queryClient = useQueryClient()

  const limit = pagination.pageSize
  const offset = pagination.pageIndex * limit
  const activeQueryParam =
    activeFilter === "active"
      ? true
      : activeFilter === "inactive"
        ? false
        : undefined

  const { data, isLoading, isError, error } =
    useQuery<SubscriptionPlanListResponse>({
      queryKey: ["subscription-plans", limit, offset, searchValue, activeFilter],
      queryFn: () =>
        sdk.client.fetch("/admin/subscription-plans", {
          query: {
            limit,
            offset,
            q: searchValue.trim() || undefined,
            active: activeQueryParam,
          },
        }),
      placeholderData: (prev) => prev,
    })

  const toggleActiveMutation = useMutation({
    mutationFn: (plan: SubscriptionPlan) =>
      sdk.client.fetch<SubscriptionPlanResponse>(
        `/admin/subscription-plans/${plan.id}`,
        {
          method: "POST",
          body: { active: !plan.active },
        }
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["subscription-plans"] })
      queryClient.invalidateQueries({
        queryKey: ["product-subscription-config"],
      })
      toast.success(
        res.subscription_plan.active
          ? "Subscription plan activated"
          : "Subscription plan archived"
      )
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, "Failed to update plan status"))
    },
  })

  const columns = useMemo(
    () => [
      columnHelper.accessor("name", {
        header: "Plan",
        cell: ({ row }) => {
          const plan = row.original
          return (
            <div className="flex flex-col gap-y-1 py-1">
              <div className="flex items-center gap-x-2">
                <Text size="small" leading="compact" weight="plus">
                  {plan.name}
                </Text>
                <Badge size="2xsmall" color="grey">
                  {plan.code}
                </Badge>
                {plan.scope === "product" && (
                  <Badge size="2xsmall" color="purple">
                    Product
                  </Badge>
                )}
              </div>
              <Text
                size="small"
                leading="compact"
                className="text-ui-fg-subtle"
              >
                {plan.timezone || "UTC"}
              </Text>
            </div>
          )
        },
      }),
      columnHelper.display({
        id: "interval",
        header: "Interval",
        cell: ({ row }) => {
          const plan = row.original
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact">
                {formatPlanInterval(plan)}
              </Text>
              <Text
                size="small"
                leading="compact"
                className="text-ui-fg-subtle"
              >
                {plan.duration_cycles
                  ? `${plan.duration_cycles} cycles`
                  : "Unlimited"}
              </Text>
            </div>
          )
        },
      }),
      columnHelper.display({
        id: "anchor",
        header: "Anchor",
        cell: ({ row }) => {
          const plan = row.original
          return (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" leading="compact">
                {formatPlanAnchor(plan)}
              </Text>
              {plan.anchor_cutoff_days > 0 && (
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  {plan.anchor_cutoff_days}d cutoff
                </Text>
              )}
            </div>
          )
        },
      }),
      columnHelper.display({
        id: "pricing",
        header: "Pricing",
        cell: ({ row }) => (
          <Text size="small" leading="compact">
            {formatPlanPricing(row.original)}
          </Text>
        ),
      }),
      columnHelper.accessor("default_billing_mode", {
        header: "Billing Mode",
        cell: ({ getValue }) => (
          <Badge size="2xsmall" color="grey">
            {formatBillingMode(getValue())}
          </Badge>
        ),
      }),
      columnHelper.display({
        id: "policy",
        header: "Grace / Skips",
        cell: ({ row }) => {
          const plan = row.original
          return (
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              {plan.grace_days}d grace ·{" "}
              {plan.max_skipped_cycles
                ? `max ${plan.max_skipped_cycles} skips`
                : "unlimited skips"}
            </Text>
          )
        },
      }),
      columnHelper.accessor("active", {
        header: "Status",
        cell: ({ getValue }) => (
          <StatusBadge color={getValue() ? "green" : "grey"}>
            {getValue() ? "Active" : "Inactive"}
          </StatusBadge>
        ),
      }),
      columnHelper.display({
        id: "actions",
        cell: ({ row }) => {
          const plan = row.original
          return (
            <div
              className="flex justify-end"
              onClick={(e) => e.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenu.Trigger asChild>
                  <IconButton
                    size="small"
                    variant="transparent"
                    disabled={toggleActiveMutation.isPending}
                  >
                    <EllipsisHorizontal />
                  </IconButton>
                </DropdownMenu.Trigger>
                <DropdownMenu.Content>
                  <DropdownMenu.Item
                    className="gap-x-2"
                    onClick={() => {
                      setEditingPlan(plan)
                      setEditDrawerOpen(true)
                    }}
                  >
                    <PencilSquare className="text-ui-fg-subtle" />
                    Edit
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="gap-x-2"
                    disabled={toggleActiveMutation.isPending}
                    onClick={() => toggleActiveMutation.mutate(plan)}
                  >
                    <ArchiveBox className="text-ui-fg-subtle" />
                    {plan.active ? "Archive" : "Activate"}
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    className="gap-x-2"
                    onClick={() => {
                      setDeletingPlan(plan)
                      setDeletePromptOpen(true)
                    }}
                  >
                    <Trash className="text-ui-fg-subtle" />
                    Delete
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu>
            </div>
          )
        },
      }),
    ],
    [toggleActiveMutation]
  )

  const table = useDataTable({
    data: data?.subscription_plans ?? [],
    columns,
    getRowId: (plan) => plan.id,
    rowCount: data?.count ?? 0,
    isLoading,
    search: {
      state: searchValue,
      onSearchChange: (val) => {
        setSearchValue(val)
        setPagination((prev) => ({ ...prev, pageIndex: 0 }))
      },
    },
    pagination: {
      state: pagination,
      onPaginationChange: setPagination,
    },
    onRowClick: (_event, rowOrPlan) => {
      const resolvedPlan =
        rowOrPlan && typeof rowOrPlan === "object" && "original" in rowOrPlan
          ? (rowOrPlan as unknown as { original: SubscriptionPlan }).original
          : rowOrPlan
      if (resolvedPlan) {
        setEditingPlan(resolvedPlan)
        setEditDrawerOpen(true)
      }
    },
  })

  return (
    <Container className="flex flex-col items-stretch overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ui-border-base px-6 py-4">
        <div className="flex items-center gap-x-3">
          <Button asChild size="small" variant="secondary">
            <Link to="/subscriptions">
              <ArrowLeft />
              Subscriptions
            </Link>
          </Button>
          <div className="flex flex-col gap-y-0.5">
            <Heading level="h2">Subscription Plans</Heading>
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              Configure recurring intervals, billing anchors, pricing rules, and
              grace periods.
            </Text>
          </div>
        </div>

        <CreatePlanModal />
      </div>

      {isError && (
        <div className="border-b border-ui-border-base px-6 py-3">
          <Text size="small" className="text-ui-fg-error">
            {getErrorMessage(error, "Failed to load subscription plans")}
          </Text>
        </div>
      )}

      <DataTable instance={table}>
        <DataTable.Toolbar className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-x-2">
            <div className="w-40">
              <Select
                size="small"
                value={activeFilter}
                onValueChange={(value) => {
                  setActiveFilter(value)
                  setPagination((prev) => ({ ...prev, pageIndex: 0 }))
                }}
              >
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={ACTIVE_FILTER_ALL}>All statuses</Select.Item>
                  <Select.Item value="active">Active only</Select.Item>
                  <Select.Item value="inactive">Inactive only</Select.Item>
                </Select.Content>
              </Select>
            </div>
          </div>

          <DataTable.Search placeholder="Search by name or code..." />
        </DataTable.Toolbar>

        <DataTable.Table />
        <DataTable.Pagination />
      </DataTable>

      <EditPlanDrawer
        plan={editingPlan}
        open={editDrawerOpen}
        onOpenChange={setEditDrawerOpen}
      />

      <DeletePlanPrompt
        plan={deletingPlan}
        open={deletePromptOpen}
        onOpenChange={setDeletePromptOpen}
      />
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Subscription Plans",
  icon: Calendar,
})

export default SubscriptionPlansPage
