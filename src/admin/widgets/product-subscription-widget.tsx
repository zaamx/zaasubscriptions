import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { DetailWidgetProps, HttpTypes } from "@medusajs/framework/types"
import { PencilSquare, Spinner } from "@medusajs/icons"
import {
  Badge,
  Button,
  Checkbox,
  Container,
  Drawer,
  Heading,
  Label,
  Select,
  StatusBadge,
  Switch,
  Text,
  toast,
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
} from "../lib/formatters"
import { sdk } from "../lib/sdk"
import {
  ProductSubscriptionConfigPayload,
  ProductSubscriptionConfigResponse,
  SubscriptionPlan,
  SubscriptionPlanListResponse,
} from "../lib/types"

const NONE_PLAN_VALUE = "__none__"

const ProductSubscriptionWidget = ({
  data: product,
}: DetailWidgetProps<HttpTypes.AdminProduct>) => {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [isSubscribable, setIsSubscribable] = useState(false)
  const [subscriptionOnly, setSubscriptionOnly] = useState(false)
  const [selectedPlanIds, setSelectedPlanIds] = useState<string[]>([])
  const [defaultPlanId, setDefaultPlanId] = useState<string>("")
  const [variantPlansDraft, setVariantPlansDraft] = useState<
    Record<string, string[]>
  >({})
  const [variantPlansOpen, setVariantPlansOpen] = useState(false)
  const queryClient = useQueryClient()

  // Display query: loads immediately on mount without UI state gate
  const {
    data: configData,
    isLoading: isConfigLoading,
    isError: isConfigError,
    error: configError,
  } = useQuery<ProductSubscriptionConfigResponse>({
    queryKey: ["product-subscription-config", product.id],
    queryFn: () =>
      sdk.client.fetch(`/admin/products/${product.id}/subscription-config`),
  })

  // Drawer query: loads available plans only when the edit drawer is opened
  const { data: plansData, isLoading: isPlansLoading } =
    useQuery<SubscriptionPlanListResponse>({
      queryKey: ["subscription-plans", "product-config-selector"],
      queryFn: () =>
        sdk.client.fetch("/admin/subscription-plans", {
          query: { limit: 100, offset: 0 },
        }),
      enabled: drawerOpen,
    })

  const config = configData?.product_subscription_config ?? null
  const assignedPlans = config?.plans ?? []
  const productVariants = useMemo(
    () => (Array.isArray(product.variants) ? product.variants : []),
    [product.variants]
  )
  const variantById = useMemo(() => {
    const map = new Map<string, HttpTypes.AdminProductVariant>()
    for (const variant of productVariants) {
      map.set(variant.id, variant)
    }
    return map
  }, [productVariants])
  const planById = useMemo(() => {
    const map = new Map<string, SubscriptionPlan>()
    for (const plan of assignedPlans) {
      map.set(plan.id, plan)
    }
    return map
  }, [assignedPlans])
  const configuredVariantPlanEntries = useMemo(() => {
    if (
      !config?.variant_plans ||
      typeof config.variant_plans !== "object" ||
      Array.isArray(config.variant_plans)
    ) {
      return []
    }
    return Object.entries(config.variant_plans).filter(([, planIds]) =>
      Array.isArray(planIds)
    )
  }, [config?.variant_plans])

  const availablePlans = useMemo(() => {
    const map = new Map<string, SubscriptionPlan>()
    for (const plan of plansData?.subscription_plans ?? []) {
      map.set(plan.id, plan)
    }
    for (const plan of assignedPlans) {
      if (!map.has(plan.id)) {
        map.set(plan.id, plan)
      }
    }
    return Array.from(map.values())
  }, [plansData?.subscription_plans, assignedPlans])

  const selectedPlans = useMemo(
    () => availablePlans.filter((plan) => selectedPlanIds.includes(plan.id)),
    [availablePlans, selectedPlanIds]
  )

  const defaultPlan = useMemo(
    () =>
      assignedPlans.find((plan) => plan.id === config?.default_plan_id) ?? null,
    [assignedPlans, config?.default_plan_id]
  )

  const saveConfigMutation = useMutation({
    mutationFn: (payload: ProductSubscriptionConfigPayload) =>
      sdk.client.fetch<ProductSubscriptionConfigResponse>(
        `/admin/products/${product.id}/subscription-config`,
        {
          method: "POST",
          body: payload,
        }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["product-subscription-config", product.id],
      })
      queryClient.invalidateQueries({ queryKey: ["product", product.id] })
      toast.success("Product subscription settings updated")
      setDrawerOpen(false)
    },
    onError: (error) => {
      toast.error(
        getErrorMessage(error, "Failed to update product subscription settings")
      )
    },
  })

  const handleOpenDrawer = () => {
    const initialPlanIds = assignedPlans.map((plan) => plan.id)
    const initialDefault =
      config?.default_plan_id &&
      initialPlanIds.includes(config.default_plan_id)
        ? config.default_plan_id
        : ""
    const initialVariantPlans: Record<string, string[]> = {}
    if (
      config?.variant_plans &&
      typeof config.variant_plans === "object" &&
      !Array.isArray(config.variant_plans)
    ) {
      for (const [variantId, planIds] of Object.entries(config.variant_plans)) {
        if (Array.isArray(planIds)) {
          initialVariantPlans[variantId] = planIds.filter((id) =>
            initialPlanIds.includes(id)
          )
        }
      }
    }

    setIsSubscribable(Boolean(config?.is_subscribable))
    setSubscriptionOnly(Boolean(config?.subscription_only))
    setSelectedPlanIds(initialPlanIds)
    setDefaultPlanId(initialDefault)
    setVariantPlansDraft(initialVariantPlans)
    setVariantPlansOpen(Object.keys(initialVariantPlans).length > 0)
    setDrawerOpen(true)
  }

  const handleTogglePlan = (planId: string) => {
    setSelectedPlanIds((prev) => {
      const exists = prev.includes(planId)
      const next = exists
        ? prev.filter((id) => id !== planId)
        : [...prev, planId]
      if (exists && defaultPlanId === planId) {
        setDefaultPlanId("")
      }
      if (exists) {
        setVariantPlansDraft((current) => {
          const updated: Record<string, string[]> = {}
          for (const [variantId, allowed] of Object.entries(current)) {
            updated[variantId] = allowed.filter((id) => id !== planId)
          }
          return updated
        })
      }
      return next
    })
  }

  const handleToggleVariantRestriction = (
    variantId: string,
    restricted: boolean
  ) => {
    setVariantPlansDraft((current) => {
      if (!restricted) {
        const { [variantId]: _removed, ...rest } = current
        return rest
      }
      return {
        ...current,
        [variantId]: [...selectedPlanIds],
      }
    })
  }

  const handleToggleVariantPlan = (variantId: string, planId: string) => {
    setVariantPlansDraft((current) => {
      const existing = current[variantId] ?? []
      const exists = existing.includes(planId)
      return {
        ...current,
        [variantId]: exists
          ? existing.filter((id) => id !== planId)
          : [...existing, planId],
      }
    })
  }

  const handleSave = () => {
    if (defaultPlanId && !selectedPlanIds.includes(defaultPlanId)) {
      toast.error("Default plan must be one of the assigned plans")
      return
    }

    const cleanedVariantPlans: Record<string, string[]> = {}
    for (const [variantId, planIds] of Object.entries(variantPlansDraft)) {
      if (productVariants.length > 0 && !variantById.has(variantId)) {
        continue
      }
      cleanedVariantPlans[variantId] = planIds.filter((id) =>
        selectedPlanIds.includes(id)
      )
    }

    saveConfigMutation.mutate({
      is_subscribable: isSubscribable,
      subscription_only: subscriptionOnly,
      plan_ids: selectedPlanIds,
      default_plan_id: defaultPlanId || null,
      variant_plans:
        Object.keys(cleanedVariantPlans).length > 0
          ? cleanedVariantPlans
          : null,
    })
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex flex-col gap-y-1">
          <Heading level="h2">Subscriptions</Heading>
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Configure whether this product supports recurring subscriptions and
            which plans apply.
          </Text>
        </div>
        <div className="flex items-center gap-x-2">
          <Button asChild size="small" variant="transparent">
            <Link to="/subscriptions/plans">Manage Plans</Link>
          </Button>
          <Button
            size="small"
            variant="secondary"
            onClick={handleOpenDrawer}
            disabled={isConfigLoading}
          >
            <PencilSquare />
            Edit
          </Button>
        </div>
      </div>

      <div className="px-6 py-4">
        {isConfigLoading ? (
          <div className="flex items-center justify-center py-6">
            <Spinner className="animate-spin text-ui-fg-subtle" />
          </div>
        ) : isConfigError ? (
          <Text size="small" leading="compact" className="text-ui-fg-error">
            {getErrorMessage(
              configError,
              "Unable to load product subscription configuration"
            )}
          </Text>
        ) : (
          <div className="flex flex-col gap-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-y-1">
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Subscribable
                </Text>
                <div>
                  <StatusBadge
                    color={config?.is_subscribable ? "green" : "grey"}
                  >
                    {config?.is_subscribable ? "Enabled" : "Disabled"}
                  </StatusBadge>
                </div>
              </div>

              <div className="flex flex-col gap-y-1">
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Subscription Only
                </Text>
                <div>
                  <StatusBadge
                    color={config?.subscription_only ? "purple" : "grey"}
                  >
                    {config?.subscription_only ? "Yes" : "No"}
                  </StatusBadge>
                </div>
              </div>

              <div className="flex flex-col gap-y-1">
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  Default Plan
                </Text>
                <Text size="small" leading="compact" weight="plus">
                  {defaultPlan
                    ? `${defaultPlan.name} (${defaultPlan.code})`
                    : config?.default_plan_id || "None"}
                </Text>
              </div>
            </div>

            <div className="flex flex-col gap-y-2 border-t border-ui-border-base pt-4">
              <Text size="small" leading="compact" weight="plus">
                Assigned Plans ({assignedPlans.length})
              </Text>

              {assignedPlans.length === 0 ? (
                <Text
                  size="small"
                  leading="compact"
                  className="text-ui-fg-subtle"
                >
                  No subscription plans assigned.
                </Text>
              ) : (
                <div className="flex flex-col gap-2">
                  {assignedPlans.map((plan) => (
                    <div
                      key={plan.id}
                      className="bg-ui-bg-component shadow-elevation-card-rest flex items-center justify-between gap-3 rounded-md px-4 py-2"
                    >
                      <div className="flex flex-col gap-y-0.5">
                        <div className="flex items-center gap-x-2">
                          <Text size="small" leading="compact" weight="plus">
                            {plan.name}
                          </Text>
                          <Badge size="2xsmall" color="grey">
                            {plan.code}
                          </Badge>
                          {config?.default_plan_id === plan.id && (
                            <Badge size="2xsmall" color="blue">
                              Default
                            </Badge>
                          )}
                          {!plan.active && (
                            <Badge size="2xsmall" color="orange">
                              Inactive
                            </Badge>
                          )}
                        </div>
                        <Text
                          size="small"
                          leading="compact"
                          className="text-ui-fg-subtle"
                        >
                          {formatPlanInterval(plan)} · {formatPlanAnchor(plan)} ·{" "}
                          {formatPlanPricing(plan)} ·{" "}
                          {formatBillingMode(plan.default_billing_mode)}
                        </Text>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {configuredVariantPlanEntries.length > 0 && (
              <div className="flex flex-col gap-y-2 border-t border-ui-border-base pt-4">
                <Text size="small" leading="compact" weight="plus">
                  Planes por variante ({configuredVariantPlanEntries.length})
                </Text>
                <div className="flex flex-col gap-2">
                  {configuredVariantPlanEntries.map(([variantId, planIds]) => {
                    const variant = variantById.get(variantId)
                    return (
                      <div
                        key={variantId}
                        className="bg-ui-bg-component shadow-elevation-card-rest flex flex-wrap items-center justify-between gap-2 rounded-md px-4 py-2"
                      >
                        <div className="flex items-center gap-x-2">
                          <Text size="small" leading="compact" weight="plus">
                            {variant?.title || variantId}
                          </Text>
                          {variant?.sku && (
                            <Badge size="2xsmall" color="grey">
                              {variant.sku}
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {planIds.length === 0 ? (
                            <Badge size="2xsmall" color="orange">
                              No suscribible
                            </Badge>
                          ) : (
                            planIds.map((planId) => {
                              const plan = planById.get(planId)
                              return (
                                <Badge key={planId} size="2xsmall" color="blue">
                                  {plan ? `${plan.name} (${plan.code})` : planId}
                                </Badge>
                              )
                            })
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <Drawer open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Drawer.Content>
          <Drawer.Header>
            <Drawer.Title asChild>
              <Heading level="h2">Edit Product Subscriptions</Heading>
            </Drawer.Title>
            <Drawer.Description className="text-ui-fg-subtle text-sm">
              Control subscription availability and allowed billing plans for
              this product.
            </Drawer.Description>
          </Drawer.Header>

          <Drawer.Body className="flex-1 overflow-auto p-6">
            <div className="flex flex-col gap-y-6">
              <div className="bg-ui-bg-subtle flex items-center justify-between gap-4 rounded-md border border-ui-border-base px-4 py-3">
                <div className="flex flex-col gap-y-1">
                  <Label htmlFor="subscribable-switch" weight="plus">
                    Subscribable
                  </Label>
                  <Text
                    size="small"
                    leading="compact"
                    className="text-ui-fg-subtle"
                  >
                    Allow customers to subscribe to this product.
                  </Text>
                </div>
                <Switch
                  id="subscribable-switch"
                  checked={isSubscribable}
                  onCheckedChange={setIsSubscribable}
                  disabled={saveConfigMutation.isPending}
                />
              </div>

              <div className="bg-ui-bg-subtle flex items-center justify-between gap-4 rounded-md border border-ui-border-base px-4 py-3">
                <div className="flex flex-col gap-y-1">
                  <Label htmlFor="subscription-only-switch" weight="plus">
                    Subscription Only
                  </Label>
                  <Text
                    size="small"
                    leading="compact"
                    className="text-ui-fg-subtle"
                  >
                    Restrict this product to subscription purchases only.
                  </Text>
                </div>
                <Switch
                  id="subscription-only-switch"
                  checked={subscriptionOnly}
                  onCheckedChange={setSubscriptionOnly}
                  disabled={saveConfigMutation.isPending}
                />
              </div>

              <div className="flex flex-col gap-y-2">
                <Label weight="plus">Default Plan</Label>
                <Select
                  value={defaultPlanId || NONE_PLAN_VALUE}
                  onValueChange={(value) =>
                    setDefaultPlanId(value === NONE_PLAN_VALUE ? "" : value)
                  }
                  disabled={
                    saveConfigMutation.isPending || selectedPlans.length === 0
                  }
                >
                  <Select.Trigger>
                    <Select.Value placeholder="Select a default plan" />
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value={NONE_PLAN_VALUE}>
                      No default plan
                    </Select.Item>
                    {selectedPlans.map((plan) => (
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
                  Must be one of the assigned plans selected below.
                </Text>
              </div>

              <div className="flex flex-col gap-y-2">
                <Text size="small" leading="compact" weight="plus">
                  Assigned Plans ({selectedPlanIds.length} selected)
                </Text>

                {isPlansLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <Spinner className="animate-spin text-ui-fg-subtle" />
                  </div>
                ) : availablePlans.length === 0 ? (
                  <Text
                    size="small"
                    leading="compact"
                    className="text-ui-fg-subtle"
                  >
                    No subscription plans exist yet. Create a plan first from
                    Subscription Plans.
                  </Text>
                ) : (
                  <div className="flex flex-col gap-2">
                    {availablePlans.map((plan) => {
                      const checked = selectedPlanIds.includes(plan.id)
                      return (
                        <label
                          key={plan.id}
                          className="bg-ui-bg-component hover:bg-ui-bg-component-hover flex cursor-pointer items-start gap-3 rounded-md border border-ui-border-base px-4 py-3 transition-colors"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => handleTogglePlan(plan.id)}
                            disabled={saveConfigMutation.isPending}
                          />
                          <div className="flex flex-1 flex-col gap-y-1">
                            <div className="flex items-center gap-x-2">
                              <Text
                                size="small"
                                leading="compact"
                                weight="plus"
                              >
                                {plan.name}
                              </Text>
                              <Badge size="2xsmall" color="grey">
                                {plan.code}
                              </Badge>
                              {!plan.active && (
                                <Badge size="2xsmall" color="orange">
                                  Inactive
                                </Badge>
                              )}
                            </div>
                            <Text
                              size="small"
                              leading="compact"
                              className="text-ui-fg-subtle"
                            >
                              {formatPlanInterval(plan)} ·{" "}
                              {formatPlanAnchor(plan)} ·{" "}
                              {formatPlanPricing(plan)}
                            </Text>
                          </div>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>

              {isSubscribable &&
                selectedPlans.length > 0 &&
                (productVariants.length > 1 ||
                  Object.keys(variantPlansDraft).length > 0) && (
                  <div className="flex flex-col gap-y-3 rounded-md border border-ui-border-base p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex flex-col gap-y-1">
                        <div className="flex items-center gap-x-2">
                          <Text size="small" leading="compact" weight="plus">
                            Planes por variante (opcional)
                          </Text>
                          {Object.keys(variantPlansDraft).length > 0 && (
                            <Badge size="2xsmall" color="blue">
                              {Object.keys(variantPlansDraft).length} restringida
                              {Object.keys(variantPlansDraft).length === 1
                                ? ""
                                : "s"}
                            </Badge>
                          )}
                        </div>
                        <Text
                          size="small"
                          leading="compact"
                          className="text-ui-fg-subtle"
                        >
                          Por defecto cada variante hereda todos los planes del
                          producto. Restringe planes solo donde sea necesario.
                        </Text>
                      </div>
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        aria-expanded={variantPlansOpen}
                        onClick={() => setVariantPlansOpen((open) => !open)}
                        disabled={saveConfigMutation.isPending}
                      >
                        {variantPlansOpen ? "Ocultar" : "Configurar"}
                      </Button>
                    </div>

                    {variantPlansOpen && (
                      <div className="flex flex-col gap-y-2 border-t border-ui-border-base pt-3">
                        {productVariants.map((variant) => {
                          const isRestricted = Object.prototype.hasOwnProperty.call(
                            variantPlansDraft,
                            variant.id
                          )
                          const allowedPlanIds = isRestricted
                            ? variantPlansDraft[variant.id] ?? []
                            : []

                          return (
                            <div
                              key={variant.id}
                              className="bg-ui-bg-subtle flex flex-col gap-y-2 rounded-md border border-ui-border-base px-3 py-2.5"
                            >
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex flex-col gap-y-0.5">
                                  <div className="flex items-center gap-x-2">
                                    <Text
                                      size="small"
                                      leading="compact"
                                      weight="plus"
                                    >
                                      {variant.title || variant.id}
                                    </Text>
                                    {variant.sku && (
                                      <Badge size="2xsmall" color="grey">
                                        {variant.sku}
                                      </Badge>
                                    )}
                                  </div>
                                  <Text
                                    size="small"
                                    leading="compact"
                                    className="text-ui-fg-subtle"
                                  >
                                    {isRestricted
                                      ? allowedPlanIds.length === 0
                                        ? "Variante no suscribible (0 planes permitidos)"
                                        : `${allowedPlanIds.length} plan${
                                            allowedPlanIds.length === 1
                                              ? ""
                                              : "es"
                                          } permitido${
                                            allowedPlanIds.length === 1
                                              ? ""
                                              : "s"
                                          }`
                                      : "Hereda todos los planes del producto"}
                                  </Text>
                                </div>
                                <div className="flex items-center gap-x-2">
                                  <Label
                                    htmlFor={`restrict-variant-${variant.id}`}
                                    size="small"
                                    className="text-ui-fg-subtle"
                                  >
                                    Restringir
                                  </Label>
                                  <Switch
                                    id={`restrict-variant-${variant.id}`}
                                    checked={isRestricted}
                                    onCheckedChange={(checked) =>
                                      handleToggleVariantRestriction(
                                        variant.id,
                                        checked
                                      )
                                    }
                                    disabled={saveConfigMutation.isPending}
                                  />
                                </div>
                              </div>

                              {isRestricted && (
                                <div className="flex flex-wrap gap-2 border-t border-ui-border-base pt-2">
                                  {selectedPlans.map((plan) => {
                                    const planChecked =
                                      allowedPlanIds.includes(plan.id)
                                    return (
                                      <label
                                        key={`${variant.id}-${plan.id}`}
                                        className="bg-ui-bg-component hover:bg-ui-bg-component-hover flex cursor-pointer items-center gap-2 rounded-md border border-ui-border-base px-2.5 py-1.5 transition-colors"
                                      >
                                        <Checkbox
                                          checked={planChecked}
                                          onCheckedChange={() =>
                                            handleToggleVariantPlan(
                                              variant.id,
                                              plan.id
                                            )
                                          }
                                          disabled={saveConfigMutation.isPending}
                                        />
                                        <Text size="small" leading="compact">
                                          {plan.name}
                                        </Text>
                                        <Badge size="2xsmall" color="grey">
                                          {plan.code}
                                        </Badge>
                                      </label>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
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
                  disabled={saveConfigMutation.isPending}
                >
                  Cancel
                </Button>
              </Drawer.Close>
              <Button
                size="small"
                onClick={handleSave}
                isLoading={saveConfigMutation.isPending}
                disabled={saveConfigMutation.isPending}
              >
                Save
              </Button>
            </div>
          </Drawer.Footer>
        </Drawer.Content>
      </Drawer>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.after",
})

export default ProductSubscriptionWidget
