import { Button, Drawer, Heading, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { getErrorMessage } from "../../../../lib/formatters"
import { sdk } from "../../../../lib/sdk"
import {
  SubscriptionPlan,
  SubscriptionPlanPayload,
  SubscriptionPlanResponse,
} from "../../../../lib/types"
import {
  PlanFormErrors,
  PlanFormFields,
  PlanFormState,
  buildPlanPayload,
  planToFormState,
  validatePlanForm,
} from "./plan-form-fields"

type EditPlanDrawerProps = {
  plan: SubscriptionPlan | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const EditPlanDrawer = ({
  plan,
  open,
  onOpenChange,
}: EditPlanDrawerProps) => {
  const [form, setForm] = useState<PlanFormState | null>(null)
  const [errors, setErrors] = useState<PlanFormErrors>({})
  const queryClient = useQueryClient()

  useEffect(() => {
    if (open && plan) {
      setForm(planToFormState(plan))
      setErrors({})
    }
  }, [open, plan])

  const updatePlanMutation = useMutation({
    mutationFn: (payload: SubscriptionPlanPayload) => {
      if (!plan) {
        throw new Error("No plan selected")
      }
      return sdk.client.fetch<SubscriptionPlanResponse>(
        `/admin/subscription-plans/${plan.id}`,
        {
          method: "POST",
          body: payload,
        }
      )
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["subscription-plans"] })
      queryClient.invalidateQueries({
        queryKey: ["subscription-plans-filter-options"],
      })
      queryClient.invalidateQueries({
        queryKey: ["subscription-plans-edit-options"],
      })
      queryClient.invalidateQueries({
        queryKey: ["product-subscription-config"],
      })
      toast.success("Subscription plan updated")
      onOpenChange(false)
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "Failed to update subscription plan"))
    },
  })

  const handleChange = (
    patch: Partial<PlanFormState>,
    clearFields?: (keyof PlanFormState)[]
  ) => {
    setForm((prev) => (prev ? { ...prev, ...patch } : prev))
    if (clearFields?.length) {
      setErrors((prev) => {
        const next = { ...prev }
        for (const field of clearFields) {
          delete next[field]
        }
        return next
      })
    }
  }

  const handleSubmit = () => {
    if (!form) {
      return
    }
    const nextErrors = validatePlanForm(form)
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }
    updatePlanMutation.mutate(buildPlanPayload(form))
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title asChild>
            <Heading level="h2">
              Edit Plan{plan ? `: ${plan.name}` : ""}
            </Heading>
          </Drawer.Title>
          <Drawer.Description className="text-ui-fg-subtle text-sm">
            Update schedule, billing anchor, pricing, or active status.
          </Drawer.Description>
        </Drawer.Header>

        <Drawer.Body className="flex-1 overflow-auto p-6">
          {form && (
            <PlanFormFields
              form={form}
              errors={errors}
              disabled={updatePlanMutation.isPending}
              onChange={handleChange}
            />
          )}
        </Drawer.Body>

        <Drawer.Footer>
          <div className="flex items-center justify-end gap-x-2">
            <Drawer.Close asChild>
              <Button
                size="small"
                variant="secondary"
                disabled={updatePlanMutation.isPending}
              >
                Cancel
              </Button>
            </Drawer.Close>
            <Button
              size="small"
              onClick={handleSubmit}
              isLoading={updatePlanMutation.isPending}
              disabled={updatePlanMutation.isPending || !form}
            >
              Save
            </Button>
          </div>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
