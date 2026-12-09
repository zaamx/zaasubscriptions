import { MedusaError, Modules } from "@medusajs/framework/utils"
import {
  WorkflowResponse,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import {
  createRemoteLinkStep,
  useQueryGraphStep,
} from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import {
  type UpsertProductSubscriptionConfigInput,
  upsertProductSubscriptionConfigStep,
} from "./steps/plan-steps"

export type { UpsertProductSubscriptionConfigInput }

export const upsertProductSubscriptionConfigWorkflow = createWorkflow(
  "upsert-product-subscription-config",
  function (input: UpsertProductSubscriptionConfigInput) {
    const productQuery = useQueryGraphStep({
      entity: "product",
      fields: ["id", "variants.id"],
      filters: {
        id: input.product_id,
      },
      options: {
        throwIfKeyNotFound: true,
        isList: true,
      },
    })

    const upsertInput = transform(
      { input, productQuery },
      function (data) {
        const products = data.productQuery?.data
        if (!Array.isArray(products) || products.length === 0) {
          throw new MedusaError(
            MedusaError.Types.NOT_FOUND,
            `Product with id "${data.input.product_id}" was not found`
          )
        }
        const product = products[0] as {
          id: string
          variants?: Array<{ id?: string | null }>
        }
        const validVariantIds = Array.isArray(product?.variants)
          ? product.variants
              .map((variant) => variant?.id)
              .filter(
                (id): id is string => typeof id === "string" && id.length > 0
              )
          : data.input.valid_variant_ids

        return {
          ...data.input,
          ...(validVariantIds !== undefined
            ? { valid_variant_ids: validVariantIds }
            : {}),
        }
      }
    )

    const upsertResult = upsertProductSubscriptionConfigStep(upsertInput)

    when(
      "create-product-subscription-config-link",
      upsertResult,
      function (result) {
        return result.created === true
      }
    ).then(function () {
      const linkData = transform({ input, upsertResult }, function (data) {
        return [
          {
            [Modules.PRODUCT]: {
              product_id: data.input.product_id,
            },
            [SUBSCRIPTION_MODULE]: {
              product_subscription_config_id: data.upsertResult.config.id,
            },
          },
        ]
      })

      createRemoteLinkStep(linkData)
    })

    const config = transform({ upsertResult }, function (data) {
      return data.upsertResult.config
    })

    return new WorkflowResponse(config)
  }
)

export default upsertProductSubscriptionConfigWorkflow
