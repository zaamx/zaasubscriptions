import type { LinkDefinition, OrderDTO } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import {
  WorkflowResponse,
  createHook,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import {
  createPaymentCollectionsStep,
  createRemoteLinkStep,
  emitEventStep,
} from "@medusajs/medusa/core-flows"
import { SUBSCRIPTION_MODULE } from "../../modules/subscription"
import {
  type AfterSubscriptionDraftCreatedHookInput,
  type BeforeSubscriptionDraftConvertHookInput,
  BillingAnchorMode,
  BillingMode,
  type ExpandSubscriptionDraftItemsHookInput,
  type ExpandedDraftOrderItem,
  type ResolveNextBillingDateHookInput,
  type ResolveOffSessionPaymentDataHookInput,
  type SubscriptionCycleDTO,
  SubscriptionWorkflowEvents,
} from "../../modules/subscription/types"
import {
  type OffSessionPaymentSessionPayload,
  buildOffSessionPaymentSessionPayload,
  normalizeOffSessionHookResult,
} from "../../providers/payment"
import {
  type BillingTrigger,
  acquireSubscriptionCycleStep,
} from "./steps/acquire-subscription-cycle"
import { chargeAndConvertDraftStep } from "./steps/charge-and-convert-draft"
import { createCleanDraftOrderStep } from "./steps/create-clean-draft-order"
import { finalizeCycleStateStep } from "./steps/finalize-cycle-state"
import { resolveCustomerPaymentMethodStep } from "./steps/resolve-customer-payment-method"
import {
  resolveSubscriptionPricingContextStep,
  resolveSubscriptionPricingStep,
} from "./steps/resolve-subscription-pricing"

export type GenerateSubscriptionDraftInput = {
  subscription_id: string
  trigger: BillingTrigger
  force_cycle_key?: string
}

export type GenerateSubscriptionDraftOutput = {
  cycle: SubscriptionCycleDTO
  draft_order: OrderDTO
  already_existed: boolean
}

export const generateSubscriptionDraftWorkflow = createWorkflow(
  "generate-subscription-draft",
  function (input: GenerateSubscriptionDraftInput) {
    const acquired = acquireSubscriptionCycleStep(input)

    const pricingCtx = when(
      "draft-resolve-pricing-context",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      return resolveSubscriptionPricingContextStep({
        subscription: acquired.subscription,
      })
    })

    const expandHookBox = when(
      "draft-expand-items-hook",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const expandHookInput = transform(
        { acquired, pricingCtx },
        ({ acquired, pricingCtx }): ExpandSubscriptionDraftItemsHookInput => ({
          items: acquired.items,
          subscription: acquired.subscription,
          plan: acquired.plan,
          currency_code: pricingCtx!.currency_code,
          pricing_context: pricingCtx!.pricing_context,
        })
      )
      const expandSubscriptionDraftItems = createHook<
        "expandSubscriptionDraftItems",
        ExpandSubscriptionDraftItemsHookInput,
        ExpandedDraftOrderItem[] | undefined | void
      >("expandSubscriptionDraftItems", expandHookInput)

      return {
        result: expandSubscriptionDraftItems.getResult(),
        hooks: [expandSubscriptionDraftItems] as const,
      }
    })

    const pricedItems = when(
      "draft-resolve-pricing",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const pricingInput = transform(
        { acquired, pricingCtx, expandHookBox },
        ({ acquired, pricingCtx, expandHookBox }) => ({
          subscription: acquired.subscription,
          plan: acquired.plan,
          items: acquired.items,
          hook_items: (expandHookBox?.result ?? null) as
            | ExpandedDraftOrderItem[]
            | null,
          pricing_context: pricingCtx!.pricing_context,
          currency_code: pricingCtx!.currency_code,
        })
      )
      return resolveSubscriptionPricingStep(pricingInput)
    })

    const draftResult = when(
      "draft-create-clean-order",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const createOrderInput = transform(
        { acquired, pricingCtx, pricedItems },
        ({ acquired, pricingCtx, pricedItems }) => ({
          subscription: acquired.subscription,
          plan: acquired.plan,
          cycle: acquired.cycle,
          billing_mode: acquired.effective_billing_mode,
          currency_code: pricingCtx!.currency_code,
          customer_email: pricingCtx!.customer_email,
          shipping_address: pricingCtx!.shipping_address,
          billing_address: pricingCtx!.billing_address,
          items: pricedItems!,
        })
      )
      return createCleanDraftOrderStep(createOrderInput)
    })

    const paymentCollections = when(
      "draft-create-payment-collection",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const pcInput = transform({ draftResult }, ({ draftResult }) => [
        {
          currency_code: draftResult!.currency_code,
          amount: draftResult!.amount,
        },
      ])
      const createdPaymentCollections = createPaymentCollectionsStep(pcInput)

      const linksInput = transform(
        { acquired, draftResult, createdPaymentCollections },
        ({ acquired, draftResult, createdPaymentCollections }): LinkDefinition[] => [
          {
            [Modules.ORDER]: { order_id: draftResult!.draft_order.id },
            [Modules.PAYMENT]: {
              payment_collection_id: createdPaymentCollections[0].id,
            },
          },
          {
            [SUBSCRIPTION_MODULE]: {
              subscription_id: acquired.subscription.id,
            },
            [Modules.ORDER]: { order_id: draftResult!.draft_order.id },
            data: { cycle_id: acquired.cycle.id },
          },
        ]
      )
      createRemoteLinkStep(linksInput)

      return createdPaymentCollections
    })

    const afterDraftHookBox = when(
      "draft-after-created-hook",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const afterHookInput = transform(
        { acquired, draftResult },
        ({ acquired, draftResult }): AfterSubscriptionDraftCreatedHookInput => ({
          subscription: acquired.subscription,
          cycle: acquired.cycle,
          draft_order: draftResult!.draft_order,
        })
      )
      const afterSubscriptionDraftCreated = createHook<
        "afterSubscriptionDraftCreated",
        AfterSubscriptionDraftCreatedHookInput,
        unknown
      >("afterSubscriptionDraftCreated", afterHookInput)

      return {
        result: afterSubscriptionDraftCreated.getResult(),
        hooks: [afterSubscriptionDraftCreated] as const,
      }
    })

    const resolveDateHookBox = when(
      "draft-resolve-next-billing-date-hook",
      { acquired },
      ({ acquired }) =>
        !acquired.already_existed &&
        acquired.plan.billing_anchor_mode === BillingAnchorMode.CUSTOM_HOOK
    ).then(() => {
      const resolveDateInput = transform(
        { acquired },
        ({ acquired }): ResolveNextBillingDateHookInput => ({
          subscription: acquired.subscription,
          plan: acquired.plan,
          base_date: new Date(acquired.cycle.scheduled_for),
        })
      )
      const resolveNextBillingDate = createHook<
        "resolveNextBillingDate",
        ResolveNextBillingDateHookInput,
        Date | string | undefined | void
      >("resolveNextBillingDate", resolveDateInput)

      return {
        result: resolveNextBillingDate.getResult(),
        hooks: [resolveNextBillingDate] as const,
      }
    })

    const autoChargeBox = when(
      "draft-auto-charge",
      { acquired },
      ({ acquired }) =>
        !acquired.already_existed &&
        acquired.effective_billing_mode === BillingMode.AUTO_CHARGE
    ).then(() => {
      const beforeConvertInput = transform(
        { acquired, draftResult, paymentCollections, afterDraftHookBox },
        ({
          acquired,
          draftResult,
        }): BeforeSubscriptionDraftConvertHookInput => ({
          subscription: acquired.subscription,
          cycle: acquired.cycle,
          draft_order: draftResult!.draft_order,
        })
      )
      const beforeSubscriptionDraftConvert = createHook<
        "beforeSubscriptionDraftConvert",
        BeforeSubscriptionDraftConvertHookInput,
        unknown
      >("beforeSubscriptionDraftConvert", beforeConvertInput)

      const paymentMethodInput = transform(
        {
          acquired,
          beforeConvertResult: beforeSubscriptionDraftConvert.getResult(),
        },
        ({ acquired }) => ({
          customer_id: acquired.subscription.customer_id,
          payment_provider_id: acquired.subscription.payment_provider_id,
          payment_method_id: acquired.subscription.payment_method_id,
        })
      )
      const paymentMethod = resolveCustomerPaymentMethodStep(paymentMethodInput)

      const defaultPaymentPayload = transform(
        {
          acquired,
          draftResult,
          paymentCollections,
          paymentMethod,
        },
        ({ acquired, draftResult, paymentCollections, paymentMethod }) => {
          const cycleMeta = acquired.cycle.metadata as Record<
            string,
            unknown
          > | null
          const attemptNumber =
            typeof cycleMeta?.retry_attempt === "number"
              ? cycleMeta.retry_attempt
              : 0
          const idempotencyKey = `${acquired.cycle.id}-attempt-${attemptNumber}`
          const resolved = buildOffSessionPaymentSessionPayload({
            provider_id: paymentMethod.provider_id,
            payment_method_id: paymentMethod.payment_method_id,
            amount: draftResult!.amount,
            currency_code: draftResult!.currency_code,
            order_id: draftResult!.draft_order.id,
            payment_collection_id: paymentCollections![0].id,
            subscription_id: acquired.subscription.id,
            cycle_id: acquired.cycle.id,
            attempt_number: attemptNumber,
            idempotency_key: idempotencyKey,
            customer: paymentMethod.customer,
            account_holder: paymentMethod.account_holder,
            subscription: acquired.subscription,
            cycle: acquired.cycle,
            draft_order: draftResult!.draft_order,
          })
          return {
            attempt_number: attemptNumber,
            idempotency_key: idempotencyKey,
            resolved,
          }
        }
      )

      const resolvePaymentDataInput = transform(
        {
          acquired,
          draftResult,
          paymentMethod,
          defaultPaymentPayload,
        },
        ({
          acquired,
          draftResult,
          paymentMethod,
          defaultPaymentPayload,
        }): ResolveOffSessionPaymentDataHookInput => ({
          subscription: acquired.subscription,
          cycle: acquired.cycle,
          draft_order: draftResult!.draft_order,
          provider_id: paymentMethod.provider_id,
          payment_method_id: paymentMethod.payment_method_id,
          amount: draftResult!.amount,
          currency_code: draftResult!.currency_code,
          attempt_number: defaultPaymentPayload.attempt_number,
          idempotency_key: defaultPaymentPayload.idempotency_key,
          customer: paymentMethod.customer,
          account_holder: paymentMethod.account_holder,
          adapter_id: defaultPaymentPayload.resolved.adapter_id,
          default_data: defaultPaymentPayload.resolved.data,
        })
      )

      const resolveOffSessionPaymentData = createHook<
        "resolveOffSessionPaymentData",
        ResolveOffSessionPaymentDataHookInput,
        OffSessionPaymentSessionPayload | Record<string, unknown> | undefined | void
      >("resolveOffSessionPaymentData", resolvePaymentDataInput)

      const chargeInput = transform(
        {
          acquired,
          draftResult,
          paymentCollections,
          paymentMethod,
          defaultPaymentPayload,
          hookResult: resolveOffSessionPaymentData.getResult(),
          beforeConvertResult: beforeSubscriptionDraftConvert.getResult(),
        },
        ({
          acquired,
          draftResult,
          paymentCollections,
          paymentMethod,
          defaultPaymentPayload,
          hookResult,
        }) => {
          const effectivePayload =
            normalizeOffSessionHookResult(hookResult) ??
            defaultPaymentPayload.resolved

          return {
            order_id: draftResult!.draft_order.id,
            payment_collection_id: paymentCollections![0].id,
            currency_code: draftResult!.currency_code,
            amount: draftResult!.amount,
            cycle_id: acquired.cycle.id,
            attempt_number: defaultPaymentPayload.attempt_number,
            subscription_id: acquired.subscription.id,
            provider_id: paymentMethod.provider_id,
            payment_method_id: paymentMethod.payment_method_id,
            customer: paymentMethod.customer,
            account_holder: paymentMethod.account_holder,
            session_data: effectivePayload.data,
            extra_session_context: effectivePayload.context ?? null,
            extra_authorize_context: effectivePayload.authorize_context ?? null,
          }
        }
      )
      return {
        result: chargeAndConvertDraftStep(chargeInput),
        hooks: [
          beforeSubscriptionDraftConvert,
          resolveOffSessionPaymentData,
        ] as const,
      }
    })

    const finalized = when(
      "draft-finalize-cycle",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const finalizeInput = transform(
        { acquired, draftResult, autoChargeBox, resolveDateHookBox },
        ({ acquired, draftResult, autoChargeBox, resolveDateHookBox }) => ({
          subscription: acquired.subscription,
          plan: acquired.plan,
          cycle: acquired.cycle,
          draft_order:
            autoChargeBox?.result?.order ?? draftResult!.draft_order,
          billing_mode: acquired.effective_billing_mode,
          plugin_options: acquired.plugin_options,
          custom_next_billing_date:
            (resolveDateHookBox?.result as Date | string | undefined) ?? null,
          paid_at: autoChargeBox?.result?.captured_at ?? null,
        })
      )
      return finalizeCycleStateStep(finalizeInput)
    })

    when(
      "draft-emit-created-event",
      { acquired },
      ({ acquired }) => !acquired.already_existed
    ).then(() => {
      const createdEventData = transform(
        { acquired, finalized },
        ({ acquired, finalized }) => ({
          subscription_id: finalized!.subscription.id,
          cycle_id: finalized!.cycle.id,
          draft_order_id: finalized!.draft_order.id,
          billing_mode: acquired.effective_billing_mode,
        })
      )
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.DRAFT_CREATED,
        data: createdEventData,
      })
    })

    when(
      "draft-emit-paid-event",
      { acquired },
      ({ acquired }) =>
        !acquired.already_existed &&
        acquired.effective_billing_mode === BillingMode.AUTO_CHARGE
    ).then(() => {
      const paidEventData = transform(
        { finalized, autoChargeBox },
        ({ finalized, autoChargeBox }) => ({
          subscription_id: finalized!.subscription.id,
          cycle_id: finalized!.cycle.id,
          order_id: finalized!.draft_order.id,
          payment_id: autoChargeBox?.result?.payment_id ?? null,
        })
      )
      emitEventStep({
        eventName: SubscriptionWorkflowEvents.CYCLE_PAID,
        data: paidEventData,
      }).config({ name: "emit-cycle-paid-event" })
    })

    const output = transform(
      { acquired, finalized },
      ({ acquired, finalized }): GenerateSubscriptionDraftOutput => {
        if (acquired.already_existed) {
          return {
            cycle: acquired.cycle,
            draft_order: acquired.existing_draft_order!,
            already_existed: true,
          }
        }
        return {
          cycle: finalized!.cycle,
          draft_order: finalized!.draft_order,
          already_existed: false,
        }
      }
    )

    return new WorkflowResponse(output, {
      hooks: [
        expandHookBox.hooks[0],
        afterDraftHookBox.hooks[0],
        resolveDateHookBox.hooks[0],
        autoChargeBox.hooks[0],
        autoChargeBox.hooks[1],
      ] as const,
    })
  }
)

export default generateSubscriptionDraftWorkflow
