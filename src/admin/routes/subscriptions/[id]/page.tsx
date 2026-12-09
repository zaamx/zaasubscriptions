import {
  ArrowLeft,
  ArrowUpRightOnBox,
  PencilSquare,
  Spinner,
} from "@medusajs/icons"
import {
  Badge,
  Button,
  Checkbox,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Prompt,
  Select,
  StatusBadge,
  Table,
  Text,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useLocation, useParams } from "react-router-dom"
import {
  formatAmount,
  formatBillingMode,
  formatDate,
  formatItemConfigSummary,
  formatPlanAnchor,
  formatPlanInterval,
  formatPlanPricing,
  getCycleStatusMeta,
  getErrorMessage,
  getRetryStatusMeta,
  getSubscriptionStatusMeta,
} from "../../../lib/formatters"
import { sdk } from "../../../lib/sdk"
import {
  BILLING_MODE_OPTIONS,
  BillingMode,
  GenerateDraftResponse,
  SubscriptionCycle,
  SubscriptionPlanListResponse,
  SubscriptionResponse,
} from "../../../lib/types"

type ConfirmActionType =
  | "pause"
  | "resume"
  | "skip_cycle"
  | "cancel_period_end"
  | "cancel_now"

type PendingAction = ConfirmActionType | "generate_draft"

type ActionPromptConfig = {
  type: ConfirmActionType
  title: string
  description: string
  confirmLabel: string
  variant: "confirmation" | "danger"
}

const ACTION_PROMPTS: Record<ConfirmActionType, ActionPromptConfig> = {
  pause: {
    type: "pause",
    title: "Pause Subscription",
    description:
      "This places the subscription on hold and clears its next scheduled billing date until resumed.",
    confirmLabel: "Pause Subscription",
    variant: "confirmation",
  },
  resume: {
    type: "resume",
    title: "Resume Subscription",
    description:
      "This restores the subscription to active status and recalculates its next billing date.",
    confirmLabel: "Resume Subscription",
    variant: "confirmation",
  },
  skip_cycle: {
    type: "skip_cycle",
    title: "Skip Next Cycle",
    description:
      "This advances the next billing date by one cycle and increments the skipped cycles counter.",
    confirmLabel: "Skip Cycle",
    variant: "confirmation",
  },
  cancel_period_end: {
    type: "cancel_period_end",
    title: "Cancel at Period End",
    description:
      "The subscription will stay in pending cancellation until its next billing date and then expire.",
    confirmLabel: "Schedule Cancellation",
    variant: "confirmation",
  },
  cancel_now: {
    type: "cancel_now",
    title: "Cancel Subscription Now",
    description:
      "This immediately cancels the subscription and cancels any pending payment retries. This cannot be undone.",
    confirmLabel: "Cancel Now",
    variant: "danger",
  },
}

type VariantSummary = {
  id: string
  title?: string | null
  sku?: string | null
  product?: {
    id: string
    title?: string | null
  } | null
}

function getCycleOrderRoute(cycle: SubscriptionCycle): {
  to: string
  label: string
} | null {
  if (!cycle.draft_order_id) {
    return null
  }
  const isConverted =
    cycle.status === "paid" ||
    cycle.status === "payment_authorized" ||
    Boolean(cycle.converted_at)
  return isConverted
    ? {
        to: `/orders/${cycle.draft_order_id}`,
        label: "View Order",
      }
    : {
        to: `/draft-orders/${cycle.draft_order_id}`,
        label: "View Draft Order",
      }
}

const DetailField = ({
  label,
  value,
}: {
  label: string
  value: React.ReactNode
}) => (
  <div className="flex flex-col gap-y-1">
    <Text size="small" leading="compact" className="text-ui-fg-subtle">
      {label}
    </Text>
    <div className="break-all">
      {typeof value === "string" || typeof value === "number" ? (
        <Text size="small" leading="compact" weight="plus">
          {value}
        </Text>
      ) : (
        value
      )}
    </div>
  </div>
)

const TERMINAL_STATUSES = new Set(["canceled", "expired", "failed"])

function toDateTimeLocalValue(value: string | null | undefined): string {
  if (!value) {
    return ""
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ""
  }
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fromDateTimeLocalValue(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  const date = new Date(trimmed)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return date.toISOString()
}

const SubscriptionDetailPage = () => {
  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const backTo =
    (location.state as { returnTo?: string } | null)?.returnTo ||
    "/subscriptions"
  const queryClient = useQueryClient()
  const [confirmAction, setConfirmAction] = useState<ConfirmActionType | null>(
    null
  )
  const [reason, setReason] = useState("")
  const [resumeClearEndAt, setResumeClearEndAt] = useState(false)
  const [resumeNextBillingInput, setResumeNextBillingInput] = useState("")
  const [activeAction, setActiveAction] = useState<PendingAction | null>(null)

  const [editDrawerOpen, setEditDrawerOpen] = useState(false)
  const [editPlanId, setEditPlanId] = useState("")
  const [editBillingMode, setEditBillingMode] = useState<BillingMode>("draft_manual")
  const [editNextBillingInput, setEditNextBillingInput] = useState("")
  const [editEndAtInput, setEditEndAtInput] = useState("")
  const [editFormError, setEditFormError] = useState<string | null>(null)

  const { data, isLoading, isError, error } = useQuery<SubscriptionResponse>({
    queryKey: ["subscription", id],
    queryFn: () => sdk.client.fetch(`/admin/subscriptions/${id}`),
    enabled: !!id,
  })

  const { data: plansData } = useQuery<SubscriptionPlanListResponse>({
    queryKey: ["subscription-plans-edit-options"],
    queryFn: () =>
      sdk.client.fetch("/admin/subscription-plans", {
        query: { limit: 100, offset: 0 },
      }),
    enabled: editDrawerOpen,
    staleTime: 60_000,
  })

  const subscription = data?.subscription

  const { data: customerData } = useQuery({
    queryKey: ["customer", subscription?.customer_id],
    queryFn: () =>
      sdk.admin.customer.retrieve(subscription!.customer_id!, {
        fields: "id,email,first_name,last_name",
      }),
    enabled: !!subscription?.customer_id,
  })

  const { data: regionData } = useQuery({
    queryKey: ["region", subscription?.region_id],
    queryFn: () => sdk.admin.region.retrieve(subscription!.region_id!),
    enabled: !!subscription?.region_id,
  })

  const items = subscription?.items ?? []
  const variantIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of items) {
      if (item.variant_id) {
        ids.add(item.variant_id)
      }
    }
    return Array.from(ids)
  }, [items])

  const { data: variantsData } = useQuery({
    queryKey: ["subscription-detail-variants", variantIds],
    queryFn: () =>
      sdk.admin.productVariant.list({
        id: variantIds,
        limit: variantIds.length,
        fields: "id,title,sku,product.id,product.title",
      }),
    enabled: variantIds.length > 0,
  })

  const variantMap = useMemo(() => {
    const map = new Map<string, VariantSummary>()
    for (const v of variantsData?.variants ?? []) {
      map.set(v.id, v as VariantSummary)
    }
    return map
  }, [variantsData?.variants])

  const sortedCycles = useMemo(() => {
    const list = [...(subscription?.cycles ?? [])]
    list.sort((a, b) => {
      if (b.cycle_number !== a.cycle_number) {
        return b.cycle_number - a.cycle_number
      }
      return (
        new Date(b.scheduled_for).getTime() - new Date(a.scheduled_for).getTime()
      )
    })
    return list
  }, [subscription?.cycles])

  const sortedRetries = useMemo(() => {
    const list = [...(subscription?.payment_retries ?? [])]
    list.sort((a, b) => b.attempt_number - a.attempt_number)
    return list
  }, [subscription?.payment_retries])

  const generateDraftMutation = useMutation({
    mutationFn: () => {
      setActiveAction("generate_draft")
      return sdk.client.fetch<GenerateDraftResponse>(
        `/admin/subscriptions/${id}/generate-draft`,
        {
          method: "POST",
          body: { trigger: "manual_early" },
        }
      )
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["subscription", id] })
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] })
      toast.success(
        res.already_existed
          ? "Existing draft order returned for this cycle"
          : "Draft order generated"
      )
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, "Failed to generate draft order"))
    },
    onSettled: () => {
      setActiveAction(null)
    },
  })

  const transitionMutation = useMutation({
    mutationFn: ({
      action,
      actionReason,
      clearEndAt,
      nextBillingAt,
    }: {
      action: ConfirmActionType
      actionReason: string
      clearEndAt?: boolean
      nextBillingAt?: string | null
    }) => {
      setActiveAction(action)
      const trimmedReason = actionReason.trim()
      const reasonPayload = trimmedReason ? { reason: trimmedReason } : {}

      switch (action) {
        case "pause":
          return sdk.client.fetch<SubscriptionResponse>(
            `/admin/subscriptions/${id}/pause`,
            { method: "POST", body: reasonPayload }
          )
        case "resume":
          return sdk.client.fetch<SubscriptionResponse>(
            `/admin/subscriptions/${id}/resume`,
            {
              method: "POST",
              body: {
                ...reasonPayload,
                ...(clearEndAt ? { clear_end_at: true } : {}),
                ...(nextBillingAt ? { next_billing_at: nextBillingAt } : {}),
              },
            }
          )
        case "skip_cycle":
          return sdk.client.fetch<SubscriptionResponse>(
            `/admin/subscriptions/${id}/skip-cycle`,
            { method: "POST", body: reasonPayload }
          )
        case "cancel_period_end":
          return sdk.client.fetch<SubscriptionResponse>(
            `/admin/subscriptions/${id}/cancel`,
            {
              method: "POST",
              body: { cancel_at_period_end: true, ...reasonPayload },
            }
          )
        case "cancel_now":
          return sdk.client.fetch<SubscriptionResponse>(
            `/admin/subscriptions/${id}/cancel`,
            {
              method: "POST",
              body: { cancel_at_period_end: false, ...reasonPayload },
            }
          )
      }
    },
    onSuccess: (_res, variables) => {
      queryClient.invalidateQueries({ queryKey: ["subscription", id] })
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] })
      const messages: Record<ConfirmActionType, string> = {
        pause: "Subscription paused",
        resume: "Subscription resumed",
        skip_cycle: "Cycle skipped",
        cancel_period_end: "Subscription scheduled to cancel at period end",
        cancel_now: "Subscription canceled",
      }
      toast.success(messages[variables.action])
      setConfirmAction(null)
      setReason("")
      setResumeClearEndAt(false)
      setResumeNextBillingInput("")
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, "Failed to update subscription"))
    },
    onSettled: () => {
      setActiveAction(null)
    },
  })

  const updateScheduleMutation = useMutation({
    mutationFn: (payload: {
      plan_id?: string
      billing_mode?: BillingMode
      next_billing_at?: string | null
      end_at?: string | null
    }) =>
      sdk.client.fetch<SubscriptionResponse>(`/admin/subscriptions/${id}`, {
        method: "POST",
        body: payload,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["subscription", id] })
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] })
      toast.success("Subscription schedule updated")
      setEditDrawerOpen(false)
      setEditFormError(null)
    },
    onError: (err) => {
      const msg = getErrorMessage(err, "Failed to update schedule")
      setEditFormError(msg)
      toast.error(msg)
    },
  })

  const availablePlans = useMemo(() => {
    const map = new Map<string, { id: string; name: string; code: string }>()
    if (subscription?.plan?.id) {
      map.set(subscription.plan.id, {
        id: subscription.plan.id,
        name: subscription.plan.name,
        code: subscription.plan.code,
      })
    }
    for (const p of plansData?.subscription_plans ?? []) {
      if (p.active || p.id === subscription?.plan?.id) {
        map.set(p.id, { id: p.id, name: p.name, code: p.code })
      }
    }
    return Array.from(map.values())
  }, [plansData?.subscription_plans, subscription?.plan])

  const isMutating =
    generateDraftMutation.isPending ||
    transitionMutation.isPending ||
    updateScheduleMutation.isPending

  if (isLoading) {
    return (
      <Container className="flex items-center justify-center py-16">
        <Spinner className="animate-spin text-ui-fg-subtle" />
      </Container>
    )
  }

  if (isError || !subscription) {
    return (
      <Container className="flex flex-col gap-y-4 p-6">
        <div className="flex items-center gap-x-2">
          <Button asChild size="small" variant="secondary">
            <Link to={backTo}>
              <ArrowLeft />
              Back to Subscriptions
            </Link>
          </Button>
        </div>
        <Text size="small" className="text-ui-fg-error">
          {getErrorMessage(error, "Subscription not found")}
        </Text>
      </Container>
    )
  }

  const statusMeta = getSubscriptionStatusMeta(subscription.status)
  const canGenerateDraft =
    subscription.status === "active" ||
    subscription.status === "pending" ||
    subscription.status === "pending_payment"
  const canPause = subscription.status === "active"
  const canResume =
    subscription.status === "on_hold" ||
    subscription.status === "pending_cancel"
  const canSkipCycle =
    subscription.status === "active" &&
    subscription.plan?.billing_anchor_mode !== "custom_hook"
  const canCancelAtPeriodEnd =
    subscription.status === "active" &&
    Boolean(subscription.next_billing_at) &&
    new Date(subscription.next_billing_at!).getTime() > Date.now()
  const canCancelNow =
    subscription.status !== "canceled" && subscription.status !== "expired"
  const canEditSchedule = !TERMINAL_STATUSES.has(subscription.status)
  const hasExpiredEndAt = Boolean(
    subscription.end_at &&
      !Number.isNaN(new Date(subscription.end_at).getTime()) &&
      new Date(subscription.end_at).getTime() <= Date.now()
  )
  const hasPastDueNextBilling = Boolean(
    subscription.status === "active" &&
      subscription.next_billing_at &&
      !Number.isNaN(new Date(subscription.next_billing_at).getTime()) &&
      new Date(subscription.next_billing_at).getTime() <= Date.now()
  )

  const openEditDrawer = () => {
    setEditPlanId(subscription.plan_id ?? subscription.plan?.id ?? "")
    setEditBillingMode(subscription.billing_mode)
    setEditNextBillingInput(toDateTimeLocalValue(subscription.next_billing_at))
    setEditEndAtInput(toDateTimeLocalValue(subscription.end_at))
    setEditFormError(null)
    setEditDrawerOpen(true)
  }

  const handleSaveSchedule = () => {
    setEditFormError(null)
    const nextBillingIso = editNextBillingInput.trim()
      ? fromDateTimeLocalValue(editNextBillingInput)
      : null
    if (editNextBillingInput.trim() && !nextBillingIso) {
      setEditFormError("Invalid Next Billing date")
      return
    }
    const endAtIso = editEndAtInput.trim()
      ? fromDateTimeLocalValue(editEndAtInput)
      : null
    if (editEndAtInput.trim() && !endAtIso) {
      setEditFormError("Invalid End At date")
      return
    }

    const currentPlanId = subscription.plan_id ?? subscription.plan?.id ?? ""
    const payload: {
      plan_id?: string
      billing_mode?: BillingMode
      next_billing_at?: string | null
      end_at?: string | null
    } = {
      billing_mode: editBillingMode,
      next_billing_at: nextBillingIso,
      end_at: endAtIso,
    }
    if (editPlanId && editPlanId !== currentPlanId) {
      payload.plan_id = editPlanId
    }

    updateScheduleMutation.mutate(payload)
  }

  const customer = customerData?.customer
  const customerName = customer
    ? [customer.first_name, customer.last_name].filter(Boolean).join(" ").trim()
    : ""

  const promptConfig = confirmAction ? ACTION_PROMPTS[confirmAction] : null

  return (
    <div className="flex flex-col gap-y-3">
      {/* Header & Actions */}
      <Container className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild size="small" variant="secondary">
            <Link to={backTo}>
              <ArrowLeft />
              Subscriptions
            </Link>
          </Button>

          <div className="flex flex-col gap-y-1">
            <div className="flex flex-wrap items-center gap-x-2">
              <Heading level="h2">{subscription.id}</Heading>
              <StatusBadge color={statusMeta.color}>
                {statusMeta.label}
              </StatusBadge>
              <Badge size="2xsmall" color="grey">
                {formatBillingMode(subscription.billing_mode)}
              </Badge>
            </div>
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              Created {formatDate(subscription.created_at, true)}
              {subscription.grouping_key
                ? ` · Key: ${subscription.grouping_key}`
                : ""}
            </Text>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="small"
            variant="secondary"
            disabled={!canGenerateDraft || isMutating}
            isLoading={activeAction === "generate_draft"}
            onClick={() => generateDraftMutation.mutate()}
          >
            Generate Draft
          </Button>

          {canPause && (
            <Button
              size="small"
              variant="secondary"
              disabled={isMutating}
              isLoading={activeAction === "pause"}
              onClick={() => {
                setReason("")
                setConfirmAction("pause")
              }}
            >
              Pause
            </Button>
          )}

          {canResume && (
            <Button
              size="small"
              variant="secondary"
              disabled={isMutating}
              isLoading={activeAction === "resume"}
              onClick={() => {
                setReason("")
                setResumeClearEndAt(hasExpiredEndAt)
                setResumeNextBillingInput("")
                setConfirmAction("resume")
              }}
            >
              Resume
            </Button>
          )}

          {canSkipCycle && (
            <Button
              size="small"
              variant="secondary"
              disabled={isMutating}
              isLoading={activeAction === "skip_cycle"}
              onClick={() => {
                setReason("")
                setConfirmAction("skip_cycle")
              }}
            >
              Skip Cycle
            </Button>
          )}

          {canCancelAtPeriodEnd && (
            <Button
              size="small"
              variant="secondary"
              disabled={isMutating}
              isLoading={activeAction === "cancel_period_end"}
              onClick={() => {
                setReason("")
                setConfirmAction("cancel_period_end")
              }}
            >
              Cancel at Period End
            </Button>
          )}

          {canCancelNow && (
            <Button
              size="small"
              variant="danger"
              disabled={isMutating}
              isLoading={activeAction === "cancel_now"}
              onClick={() => {
                setReason("")
                setConfirmAction("cancel_now")
              }}
            >
              Cancel Now
            </Button>
          )}
        </div>
      </Container>

      {/* Customer & Schedule Details */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Container className="divide-y p-0">
          <div className="px-6 py-4">
            <Heading level="h2">Customer & Context</Heading>
          </div>
          <div className="grid grid-cols-1 gap-4 px-6 py-4 sm:grid-cols-2">
            <DetailField
              label="Customer"
              value={
                subscription.customer_id ? (
                  <div className="flex flex-col gap-y-0.5">
                    <Link
                      to={`/customers/${subscription.customer_id}`}
                      className="text-ui-fg-interactive inline-flex items-center gap-x-1 hover:underline"
                    >
                      <Text size="small" leading="compact" weight="plus">
                        {customerName ||
                          customer?.email ||
                          subscription.customer_id}
                      </Text>
                      <ArrowUpRightOnBox className="size-3.5" />
                    </Link>
                    {(customerName || customer?.email) && (
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {customer?.email && customerName
                          ? `${customer.email} · ${subscription.customer_id}`
                          : subscription.customer_id}
                      </Text>
                    )}
                  </div>
                ) : (
                  "-"
                )
              }
            />

            <DetailField
              label="Region & Currency"
              value={
                regionData?.region
                  ? `${regionData.region.name} (${(subscription.currency_code || regionData.region.currency_code || "").toUpperCase()})`
                  : subscription.currency_code
                    ? `${subscription.currency_code.toUpperCase()} (${subscription.region_id || "-"})`
                    : subscription.region_id || "-"
              }
            />

            <DetailField
              label="Sales Channel ID"
              value={subscription.sales_channel_id || "-"}
            />

            <DetailField
              label="Stock Location ID"
              value={subscription.stock_location_id || "-"}
            />

            <DetailField
              label="Shipping Option ID"
              value={subscription.shipping_option_id || "-"}
            />

            <DetailField
              label="Payment Provider / Method"
              value={
                subscription.payment_provider_id ||
                subscription.payment_method_id
                  ? [
                      subscription.payment_provider_id,
                      subscription.payment_method_id,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "-"
              }
            />

            <DetailField
              label="Shipping Address ID"
              value={subscription.shipping_address_id || "-"}
            />

            <DetailField
              label="Created By"
              value={
                subscription.created_by_actor_type
                  ? `${subscription.created_by_actor_type}${subscription.created_by_actor_id ? ` (${subscription.created_by_actor_id})` : ""}`
                  : "-"
              }
            />
          </div>
        </Container>

        <Container className="divide-y p-0">
          <div className="flex items-center justify-between px-6 py-4">
            <Heading level="h2">Plan & Schedule</Heading>
            <div className="flex items-center gap-x-2">
              {canEditSchedule && (
                <Button
                  size="small"
                  variant="secondary"
                  disabled={isMutating}
                  onClick={openEditDrawer}
                >
                  <PencilSquare />
                  Edit Schedule
                </Button>
              )}
              <Button asChild size="small" variant="transparent">
                <Link to="/subscriptions/plans">View Plans</Link>
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 px-6 py-4 sm:grid-cols-2">
            <DetailField
              label="Plan"
              value={
                subscription.plan ? (
                  <div className="flex flex-col gap-y-0.5">
                    <div className="flex items-center gap-x-2">
                      <Text size="small" leading="compact" weight="plus">
                        {subscription.plan.name}
                      </Text>
                      <Badge size="2xsmall" color="grey">
                        {subscription.plan.code}
                      </Badge>
                    </div>
                    <Text
                      size="small"
                      leading="compact"
                      className="text-ui-fg-subtle"
                    >
                      {formatPlanInterval(subscription.plan)} ·{" "}
                      {formatPlanAnchor(subscription.plan)} ·{" "}
                      {formatPlanPricing(subscription.plan)}
                    </Text>
                  </div>
                ) : (
                  subscription.plan_id || "-"
                )
              }
            />

            <DetailField
              label="Start Mode"
              value={`${subscription.start_mode} (${formatDate(subscription.start_at, true)})`}
            />

            <DetailField
              label="Next Billing At"
              value={
                <div className="flex flex-wrap items-center gap-x-2">
                  <Text size="small" leading="compact" weight="plus">
                    {formatDate(subscription.next_billing_at, true)}
                  </Text>
                  {hasPastDueNextBilling && (
                    <Badge size="2xsmall" color="orange">
                      Past due
                    </Badge>
                  )}
                </div>
              }
            />

            <DetailField
              label="Last Cycle At"
              value={formatDate(subscription.last_cycle_at, true)}
            />

            <DetailField
              label="End At"
              value={
                <div className="flex flex-wrap items-center gap-x-2">
                  <Text size="small" leading="compact" weight="plus">
                    {formatDate(subscription.end_at, true)}
                  </Text>
                  {hasExpiredEndAt &&
                    subscription.status !== "expired" &&
                    subscription.status !== "canceled" && (
                      <Badge size="2xsmall" color="red">
                        Expired date
                      </Badge>
                    )}
                </div>
              }
            />

            <DetailField
              label="Canceled / Retry At"
              value={
                subscription.canceled_at
                  ? `Canceled: ${formatDate(subscription.canceled_at, true)}`
                  : subscription.payment_retry_at
                    ? `Retry: ${formatDate(subscription.payment_retry_at, true)}`
                    : "-"
              }
            />

            <DetailField
              label="Completed Cycles"
              value={
                subscription.plan?.duration_cycles
                  ? `${subscription.completed_cycles ?? 0} / ${subscription.plan.duration_cycles}`
                  : String(subscription.completed_cycles ?? 0)
              }
            />

            <DetailField
              label="Suspensions / Skipped"
              value={`${subscription.suspension_count ?? 0} paused · ${subscription.skipped_cycles_count ?? 0} skipped`}
            />
          </div>
        </Container>
      </div>

      {/* Subscription Items */}
      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Items ({items.length})</Heading>
        </div>
        {items.length === 0 ? (
          <div className="px-6 py-6">
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              No items attached to this subscription.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Product / Variant</Table.HeaderCell>
                <Table.HeaderCell>Type</Table.HeaderCell>
                <Table.HeaderCell>Quantity</Table.HeaderCell>
                <Table.HeaderCell>Unit Price</Table.HeaderCell>
                <Table.HeaderCell>Item Configuration</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {items.map((item) => {
                const variant = variantMap.get(item.variant_id)
                const resolvedProductId =
                  item.product_id || variant?.product?.id || null
                const displayName =
                  variant?.product?.title && variant?.title
                    ? `${variant.product.title} — ${variant.title}`
                    : variant?.title || item.title || item.variant_id
                const configSummary = formatItemConfigSummary(item.item_config)
                const hasOverride =
                  item.override_unit_price !== null &&
                  item.override_unit_price !== undefined
                const priceDisplay = hasOverride
                  ? formatAmount(
                      item.override_unit_price,
                      subscription.currency_code
                    )
                  : item.unit_price !== null && item.unit_price !== undefined
                    ? formatAmount(item.unit_price, subscription.currency_code)
                    : "Catalog / Plan"

                return (
                  <Table.Row key={item.id}>
                    <Table.Cell>
                      <div className="flex flex-col gap-y-0.5 py-1">
                        {resolvedProductId ? (
                          <Link
                            to={`/products/${resolvedProductId}`}
                            className="text-ui-fg-interactive inline-flex items-center gap-x-1 hover:underline"
                          >
                            <Text size="small" leading="compact" weight="plus">
                              {displayName}
                            </Text>
                            <ArrowUpRightOnBox className="size-3.5" />
                          </Link>
                        ) : (
                          <Text size="small" leading="compact" weight="plus">
                            {displayName}
                          </Text>
                        )}
                        <Text
                          size="small"
                          leading="compact"
                          className="text-ui-fg-subtle"
                        >
                          Variant: {item.variant_id}
                          {variant?.sku ? ` · SKU: ${variant.sku}` : ""}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Badge size="2xsmall" color="grey">
                        {item.item_type || "standard"}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" leading="compact">
                        {item.quantity}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-x-2">
                        <Text size="small" leading="compact">
                          {priceDisplay}
                        </Text>
                        {hasOverride && (
                          <Badge size="2xsmall" color="blue">
                            Override
                          </Badge>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {configSummary || "-"}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        )}
      </Container>

      {/* Billing Cycles History */}
      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Billing Cycles ({sortedCycles.length})</Heading>
        </div>
        {sortedCycles.length === 0 ? (
          <div className="px-6 py-6">
            <Text size="small" leading="compact" className="text-ui-fg-subtle">
              No billing cycles generated yet.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Cycle</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Scheduled For</Table.HeaderCell>
                <Table.HeaderCell>Grace Expires</Table.HeaderCell>
                <Table.HeaderCell>Converted / Paid</Table.HeaderCell>
                <Table.HeaderCell>Draft Order / Order</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {sortedCycles.map((cycle) => {
                const cycleMeta = getCycleStatusMeta(cycle.status)
                const orderLink = getCycleOrderRoute(cycle)
                return (
                  <Table.Row key={cycle.id}>
                    <Table.Cell>
                      <div className="flex flex-col gap-y-0.5 py-1">
                        <Text size="small" leading="compact" weight="plus">
                          Cycle #{cycle.cycle_number}
                        </Text>
                        <Text
                          size="small"
                          leading="compact"
                          className="text-ui-fg-subtle"
                        >
                          {cycle.cycle_key}
                        </Text>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge color={cycleMeta.color}>
                        {cycleMeta.label}
                      </StatusBadge>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" leading="compact">
                        {formatDate(cycle.scheduled_for, true)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {formatDate(cycle.grace_expires_at, true)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {formatDate(cycle.paid_at ?? cycle.converted_at, true)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      {orderLink ? (
                        <div className="flex items-center gap-x-2">
                          <Button asChild size="small" variant="secondary">
                            <Link to={orderLink.to}>
                              {orderLink.label}
                              <ArrowUpRightOnBox />
                            </Link>
                          </Button>
                          <Text
                            size="small"
                            leading="compact"
                            className="text-ui-fg-subtle"
                          >
                            {cycle.draft_order_id}
                          </Text>
                        </div>
                      ) : (
                        <Text
                          size="small"
                          leading="compact"
                          className="text-ui-fg-subtle"
                        >
                          -
                        </Text>
                      )}
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        )}
      </Container>

      {/* Payment Retries */}
      {sortedRetries.length > 0 && (
        <Container className="divide-y p-0">
          <div className="px-6 py-4">
            <Heading level="h2">
              Payment Retries ({sortedRetries.length})
            </Heading>
          </div>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Attempt</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Scheduled For</Table.HeaderCell>
                <Table.HeaderCell>Attempted At</Table.HeaderCell>
                <Table.HeaderCell>Error</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {sortedRetries.map((retry) => {
                const retryMeta = getRetryStatusMeta(retry.status)
                const errorText = [retry.error_code, retry.error_message]
                  .filter(Boolean)
                  .join(": ")
                return (
                  <Table.Row key={retry.id}>
                    <Table.Cell>
                      <Text size="small" leading="compact" weight="plus">
                        #{retry.attempt_number}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusBadge color={retryMeta.color}>
                        {retryMeta.label}
                      </StatusBadge>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" leading="compact">
                        {formatDate(retry.scheduled_for, true)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {formatDate(retry.attempted_at, true)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text
                        size="small"
                        leading="compact"
                        className="text-ui-fg-subtle"
                      >
                        {errorText || "-"}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        </Container>
      )}

      {/* Transition Confirmation Prompt */}
      <Prompt
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !transitionMutation.isPending) {
            setConfirmAction(null)
            setReason("")
            setResumeClearEndAt(false)
            setResumeNextBillingInput("")
          }
        }}
        variant={promptConfig?.variant ?? "confirmation"}
      >
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>{promptConfig?.title ?? ""}</Prompt.Title>
            <Prompt.Description>
              {promptConfig?.description ?? ""}
            </Prompt.Description>
          </Prompt.Header>

          <div className="flex flex-col gap-y-4 px-6 pt-4">
            {confirmAction === "resume" && hasExpiredEndAt && (
              <div className="flex flex-col gap-y-2 rounded-lg border border-ui-border-error bg-ui-bg-subtle p-3">
                <Text size="small" leading="compact" className="text-ui-fg-error">
                  End At ({formatDate(subscription.end_at, true)}) has already
                  passed. Clear the expired End At date to allow resuming.
                </Text>
                <div className="flex items-center gap-x-2">
                  <Checkbox
                    id="resume-clear-end-at"
                    checked={resumeClearEndAt}
                    disabled={transitionMutation.isPending}
                    onCheckedChange={(checked) =>
                      setResumeClearEndAt(checked === true)
                    }
                  />
                  <Label htmlFor="resume-clear-end-at" size="small">
                    Clear expired End At date and resume
                  </Label>
                </div>
              </div>
            )}

            {confirmAction === "resume" && (
              <div className="flex flex-col gap-y-1.5">
                <Label htmlFor="resume-next-billing" weight="plus">
                  Custom Next Billing At (optional)
                </Label>
                <Input
                  id="resume-next-billing"
                  type="datetime-local"
                  value={resumeNextBillingInput}
                  disabled={transitionMutation.isPending}
                  onChange={(e) => setResumeNextBillingInput(e.target.value)}
                />
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Leave blank to recalculate automatically from the plan
                  starting now.
                </Text>
              </div>
            )}

            <div className="flex flex-col gap-y-2">
              <Label htmlFor="transition-reason" weight="plus">
                Reason (optional)
              </Label>
              <Input
                id="transition-reason"
                placeholder="Optional audit note..."
                value={reason}
                disabled={transitionMutation.isPending}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          </div>

          <Prompt.Footer>
            <Prompt.Cancel disabled={transitionMutation.isPending}>
              Cancel
            </Prompt.Cancel>
            <Prompt.Action
              disabled={transitionMutation.isPending}
              onClick={(e) => {
                e.preventDefault()
                if (confirmAction) {
                  const customNextIso =
                    confirmAction === "resume" && resumeNextBillingInput.trim()
                      ? fromDateTimeLocalValue(resumeNextBillingInput)
                      : undefined
                  transitionMutation.mutate({
                    action: confirmAction,
                    actionReason: reason,
                    clearEndAt:
                      confirmAction === "resume" ? resumeClearEndAt : undefined,
                    nextBillingAt: customNextIso ?? undefined,
                  })
                }
              }}
            >
              {transitionMutation.isPending
                ? "Processing..."
                : promptConfig?.confirmLabel ?? "Confirm"}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>

      {/* Edit Schedule & Billing Drawer */}
      <Drawer
        open={editDrawerOpen}
        onOpenChange={(open) => {
          if (!updateScheduleMutation.isPending) {
            setEditDrawerOpen(open)
            if (!open) {
              setEditFormError(null)
            }
          }
        }}
      >
        <Drawer.Content>
          <Drawer.Header>
            <Drawer.Title>Edit Schedule & Billing</Drawer.Title>
          </Drawer.Header>

          <Drawer.Body className="flex-1 overflow-auto p-6">
            <div className="flex flex-col gap-y-5">
              {editFormError && (
                <Text size="small" className="text-ui-fg-error">
                  {editFormError}
                </Text>
              )}

              <div className="flex flex-col gap-y-2">
                <Label htmlFor="edit-next-billing" weight="plus">
                  Next Billing At
                </Label>
                <div className="flex items-center gap-x-2">
                  <div className="flex-1">
                    <Input
                      id="edit-next-billing"
                      type="datetime-local"
                      value={editNextBillingInput}
                      disabled={updateScheduleMutation.isPending}
                      onChange={(e) => setEditNextBillingInput(e.target.value)}
                    />
                  </div>
                  {editNextBillingInput && (
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={updateScheduleMutation.isPending}
                      onClick={() => setEditNextBillingInput("")}
                    >
                      Clear
                    </Button>
                  )}
                </div>
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Reschedule the exact date and time for the next billing cycle
                  (shown in your browser local timezone).
                </Text>
              </div>

              <div className="flex flex-col gap-y-2">
                <Label htmlFor="edit-end-at" weight="plus">
                  End At (Expiration Date)
                </Label>
                <div className="flex items-center gap-x-2">
                  <div className="flex-1">
                    <Input
                      id="edit-end-at"
                      type="datetime-local"
                      value={editEndAtInput}
                      disabled={updateScheduleMutation.isPending}
                      onChange={(e) => setEditEndAtInput(e.target.value)}
                    />
                  </div>
                  {editEndAtInput && (
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={updateScheduleMutation.isPending}
                      onClick={() => setEditEndAtInput("")}
                    >
                      Clear
                    </Button>
                  )}
                </div>
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Leave empty for no expiration date. Clear an expired End At
                  date if you need to resume a legacy subscription.
                </Text>
              </div>

              <div className="flex flex-col gap-y-2">
                <Label htmlFor="edit-billing-mode" weight="plus">
                  Billing Mode
                </Label>
                <Select
                  value={editBillingMode}
                  disabled={updateScheduleMutation.isPending}
                  onValueChange={(value) =>
                    setEditBillingMode(value as BillingMode)
                  }
                >
                  <Select.Trigger id="edit-billing-mode">
                    <Select.Value placeholder="Select billing mode" />
                  </Select.Trigger>
                  <Select.Content>
                    {BILLING_MODE_OPTIONS.map((opt) => (
                      <Select.Item key={opt.value} value={opt.value}>
                        {opt.label}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
              </div>

              {availablePlans.length > 0 && (
                <div className="flex flex-col gap-y-2">
                  <Label htmlFor="edit-plan-id" weight="plus">
                    Subscription Plan
                  </Label>
                  <Select
                    value={editPlanId}
                    disabled={updateScheduleMutation.isPending}
                    onValueChange={setEditPlanId}
                  >
                    <Select.Trigger id="edit-plan-id">
                      <Select.Value placeholder="Select plan" />
                    </Select.Trigger>
                    <Select.Content>
                      {availablePlans.map((plan) => (
                        <Select.Item key={plan.id} value={plan.id}>
                          {plan.name} ({plan.code})
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                  <Text
                    size="small"
                    leading="compact"
                    className="text-ui-fg-subtle"
                  >
                    Changing plan validates item eligibility against the target
                    plan. Explicit dates above will override auto-calculated
                    dates.
                  </Text>
                </div>
              )}
            </div>
          </Drawer.Body>

          <Drawer.Footer>
            <div className="flex items-center justify-end gap-x-2">
              <Drawer.Close asChild>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={updateScheduleMutation.isPending}
                >
                  Cancel
                </Button>
              </Drawer.Close>
              <Button
                size="small"
                isLoading={updateScheduleMutation.isPending}
                disabled={updateScheduleMutation.isPending}
                onClick={handleSaveSchedule}
              >
                Save Schedule
              </Button>
            </div>
          </Drawer.Footer>
        </Drawer.Content>
      </Drawer>
    </div>
  )
}

export default SubscriptionDetailPage
