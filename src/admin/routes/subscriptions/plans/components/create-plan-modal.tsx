import { Plus } from "@medusajs/icons"
import { Button, FocusModal, Heading, Text, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { getErrorMessage } from "../../../../lib/formatters"
import { sdk } from "../../../../lib/sdk"
import {
  SubscriptionPlanPayload,
  SubscriptionPlanResponse,
} from "../../../../lib/types"
import {
  PlanFormErrors,
  PlanFormFields,
  PlanFormState,
  buildDefaultPlanFormState,
  buildPlanPayload,
  validatePlanForm,
} from "./plan-form-fields"

export const CreatePlanModal = () => {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<PlanFormState>(buildDefaultPlanFormState)
  const [errors, setErrors] = useState<PlanFormErrors>({})
  const queryClient = useQueryClient()

  const createPlanMutation = useMutation({
    mutationFn: (payload: SubscriptionPlanPayload) =>
      sdk.client.fetch<SubscriptionPlanResponse>("/admin/subscription-plans", {
        method: "POST",
        body: payload,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["subscription-plans"] })
      toast.success("Subscription plan created")
      setOpen(false)
      setForm(buildDefaultPlanFormState())
      setErrors({})
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "Failed to create subscription plan"))
    },
  })

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen && !createPlanMutation.isPending) {
      setForm(buildDefaultPlanFormState())
      setErrors({})
    }
  }

  const handleChange = (
    patch: Partial<PlanFormState>,
    clearFields?: (keyof PlanFormState)[]
  ) => {
    setForm((prev) => ({ ...prev, ...patch }))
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
    const nextErrors = validatePlanForm(form)
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }
    createPlanMutation.mutate(buildPlanPayload(form))
  }

  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        <Plus />
        Create Plan
      </Button>

      <FocusModal open={open} onOpenChange={handleOpenChange}>
        <FocusModal.Content>
          <div className="flex h-full flex-col overflow-hidden">
            <FocusModal.Header>
              <div className="flex items-center justify-end gap-x-2">
                <FocusModal.Close asChild>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={createPlanMutation.isPending}
                  >
                    Cancel
                  </Button>
                </FocusModal.Close>
                <Button
                  size="small"
                  onClick={handleSubmit}
                  isLoading={createPlanMutation.isPending}
                  disabled={createPlanMutation.isPending}
                >
                  Save
                </Button>
              </div>
            </FocusModal.Header>

            <FocusModal.Body className="flex-1 overflow-auto px-6 py-8">
              <div className="mx-auto flex w-full max-w-[720px] flex-col gap-y-6">
                <div className="flex flex-col gap-y-1">
                  <FocusModal.Title asChild>
                    <Heading level="h1">Create Subscription Plan</Heading>
                  </FocusModal.Title>
                  <FocusModal.Description asChild>
                    <Text
                      size="small"
                      leading="compact"
                      className="text-ui-fg-subtle"
                    >
                      Define billing cadence, calendar anchors, pricing, and
                      grace policies.
                    </Text>
                  </FocusModal.Description>
                </div>

                <PlanFormFields
                  form={form}
                  errors={errors}
                  disabled={createPlanMutation.isPending}
                  onChange={handleChange}
                />
              </div>
            </FocusModal.Body>
          </div>
        </FocusModal.Content>
      </FocusModal>
    </>
  )
}
