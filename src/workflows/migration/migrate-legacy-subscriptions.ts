import {
  WorkflowResponse,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import {
  BillingMode,
  type BillingModeValue,
} from "../../modules/subscription/types"
import {
  type BackfillLegacySubscriptionsResult,
  type LegacyMigrationDetail,
  backfillLegacySubscriptionsStep,
} from "./steps/backfill-legacy-subscriptions"

export type MigrateLegacySubscriptionsInput = {
  dry_run?: boolean
  default_billing_mode?: BillingModeValue
}

export type MigrateLegacySubscriptionsResult = BackfillLegacySubscriptionsResult

export type { LegacyMigrationDetail }

export const migrateLegacySubscriptionsWorkflow = createWorkflow(
  "migrate-legacy-subscriptions",
  function (input: MigrateLegacySubscriptionsInput) {
    const normalizedInput = transform({ input }, function (data) {
      return {
        dry_run: data.input?.dry_run === true,
        default_billing_mode:
          data.input?.default_billing_mode ?? BillingMode.DRAFT_MANUAL,
      }
    })

    const result = backfillLegacySubscriptionsStep(normalizedInput)

    return new WorkflowResponse(result)
  }
)

export default migrateLegacySubscriptionsWorkflow
