import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_subscription_config",
    fields: [
      "id",
      "product_id",
      "is_subscribable",
      "subscription_only",
      "default_plan_id",
      "metadata",
      "plans.*",
    ],
    filters: { product_id: req.params.id },
  })

  const config = data?.[0] as
    | {
        id: string
        product_id: string
        is_subscribable?: boolean
        subscription_only?: boolean
        default_plan_id?: string | null
        metadata?: Record<string, unknown> | null
        plans?: Array<{
          id: string
          active?: boolean
          deleted_at?: Date | string | null
          [key: string]: unknown
        }>
      }
    | undefined

  if (!config) {
    return res.status(200).json({
      product_subscription_config: null,
      is_subscribable: false,
      subscription_only: false,
      plans: [],
    })
  }

  const activePlans = Array.isArray(config.plans)
    ? config.plans.filter((plan) => plan && plan.active === true && !plan.deleted_at)
    : []

  const defaultPlanId =
    config.default_plan_id &&
    activePlans.some((plan) => plan.id === config.default_plan_id)
      ? config.default_plan_id
      : null

  const sanitizedConfig = {
    ...config,
    default_plan_id: defaultPlanId,
    plans: activePlans,
  }

  return res.status(200).json({
    product_subscription_config: sanitizedConfig,
    is_subscribable: Boolean(config.is_subscribable),
    subscription_only: Boolean(config.subscription_only),
    plans: activePlans,
  })
}
