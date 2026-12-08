import { Prompt, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { getErrorMessage } from "../../../../lib/formatters"
import { sdk } from "../../../../lib/sdk"
import {
  DeleteSubscriptionPlanResponse,
  SubscriptionPlan,
} from "../../../../lib/types"

type DeletePlanPromptProps = {
  plan: SubscriptionPlan | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const DeletePlanPrompt = ({
  plan,
  open,
  onOpenChange,
}: DeletePlanPromptProps) => {
  const queryClient = useQueryClient()

  const deletePlanMutation = useMutation({
    mutationFn: () => {
      if (!plan) {
        throw new Error("No plan selected")
      }
      return sdk.client.fetch<DeleteSubscriptionPlanResponse>(
        `/admin/subscription-plans/${plan.id}`,
        {
          method: "DELETE",
        }
      )
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["subscription-plans"] })
      queryClient.invalidateQueries({
        queryKey: ["product-subscription-config"],
      })
      toast.success("Subscription plan deleted")
      onOpenChange(false)
    },
    onError: (error) => {
      toast.error(
        getErrorMessage(
          error,
          "Unable to delete plan. Deactivate it in Edit instead if active subscriptions reference it."
        )
      )
    },
  })

  return (
    <Prompt open={open} onOpenChange={onOpenChange} variant="danger">
      <Prompt.Content>
        <Prompt.Header>
          <Prompt.Title>Delete Subscription Plan</Prompt.Title>
          <Prompt.Description>
            Are you sure you want to delete &ldquo;{plan?.name ?? ""}&rdquo; (
            {plan?.code ?? ""})? Plans referenced by non-terminal subscriptions
            cannot be deleted and should be set inactive instead.
          </Prompt.Description>
        </Prompt.Header>
        <Prompt.Footer>
          <Prompt.Cancel disabled={deletePlanMutation.isPending}>
            Cancel
          </Prompt.Cancel>
          <Prompt.Action
            disabled={deletePlanMutation.isPending}
            onClick={(e) => {
              e.preventDefault()
              deletePlanMutation.mutate()
            }}
          >
            {deletePlanMutation.isPending ? "Deleting..." : "Delete"}
          </Prompt.Action>
        </Prompt.Footer>
      </Prompt.Content>
    </Prompt>
  )
}
