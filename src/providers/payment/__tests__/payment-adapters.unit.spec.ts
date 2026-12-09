import {
  type OffSessionPaymentDataContext,
  type SubscriptionPaymentAdapter,
  buildOffSessionPaymentSessionPayload,
  clearCustomSubscriptionPaymentAdapters,
  defaultPaymentAdapter,
  listSubscriptionPaymentAdapters,
  normalizeOffSessionHookResult,
  registerSubscriptionPaymentAdapter,
  resolveSubscriptionPaymentAdapter,
  stripePaymentAdapter,
  unregisterSubscriptionPaymentAdapter,
} from "../index"

function makeContext(
  overrides: Partial<OffSessionPaymentDataContext> = {}
): OffSessionPaymentDataContext {
  return {
    provider_id: "pp_stripe_stripe",
    payment_method_id: "pm_card_visa",
    amount: 115,
    currency_code: "usd",
    order_id: "order_draft_1",
    payment_collection_id: "paycol_1",
    subscription_id: "sub_1",
    cycle_id: "cycle_1",
    attempt_number: 0,
    idempotency_key: "cycle_1-attempt-0",
    customer: {
      id: "cust_1",
      email: "alice@example.com",
      company_name: null,
      first_name: "Alice",
      last_name: "Smith",
      phone: "555-0100",
    },
    account_holder: {
      data: { id: "cus_stripe_123" },
    },
    ...overrides,
  }
}

describe("Subscription Payment Provider Adapters", () => {
  afterEach(() => {
    clearCustomSubscriptionPaymentAdapters()
  })

  describe("stripePaymentAdapter", () => {
    it("matches standard and multi-account Stripe provider IDs case-insensitively", () => {
      expect(stripePaymentAdapter.id).toBe("stripe")
      expect(stripePaymentAdapter.matches("pp_stripe_stripe")).toBe(true)
      expect(stripePaymentAdapter.matches("pp_stripe_stripe-mx")).toBe(true)
      expect(stripePaymentAdapter.matches("stripe")).toBe(true)
      expect(stripePaymentAdapter.matches("pp_stripe")).toBe(true)
      expect(stripePaymentAdapter.matches("  PP_STRIPE_US  ")).toBe(true)

      expect(stripePaymentAdapter.matches("pp_paypal_paypal")).toBe(false)
      expect(stripePaymentAdapter.matches("pp_conekta_default")).toBe(false)
      expect(stripePaymentAdapter.matches("pp_mercadopago_mx")).toBe(false)
      expect(stripePaymentAdapter.matches("")).toBe(false)
    })

    it("builds exact Stripe off-session manual-capture payload without redirects", () => {
      const ctx = makeContext({
        provider_id: "pp_stripe_stripe-mx",
        payment_method_id: "pm_mx_123",
        subscription_id: "sub_mx_1",
        cycle_id: "cycle_mx_9",
        idempotency_key: "cycle_mx_9-attempt-2",
      })

      const resolved = buildOffSessionPaymentSessionPayload(ctx)
      expect(resolved.adapter_id).toBe("stripe")
      expect(resolved.data).toEqual({
        off_session: true,
        confirm: true,
        capture_method: "manual",
        automatic_payment_methods: {
          enabled: true,
          allow_redirects: "never",
        },
        payment_method: "pm_mx_123",
        idempotency_key: "cycle_mx_9-attempt-2",
        metadata: {
          idempotency_key: "cycle_mx_9-attempt-2",
          subscription_id: "sub_mx_1",
          subscription_cycle_id: "cycle_mx_9",
        },
      })
      expect(resolved.context).toBeUndefined()
      expect(resolved.authorize_context).toBeUndefined()
    })
  })

  describe("defaultPaymentAdapter", () => {
    it("handles unknown providers without leaking Stripe-specific keys", () => {
      const ctx = makeContext({
        provider_id: "pp_conekta_default",
        payment_method_id: "src_conekta_99",
        subscription_id: "sub_conekta_1",
        cycle_id: "cycle_conekta_1",
        idempotency_key: "cycle_conekta_1-attempt-0",
      })

      const adapter = resolveSubscriptionPaymentAdapter("pp_conekta_default")
      expect(adapter).toBe(defaultPaymentAdapter)

      const resolved = buildOffSessionPaymentSessionPayload(ctx)
      expect(resolved.adapter_id).toBe("default")
      expect(resolved.data).toEqual({
        off_session: true,
        confirm: true,
        payment_method: "src_conekta_99",
        idempotency_key: "cycle_conekta_1-attempt-0",
        metadata: {
          idempotency_key: "cycle_conekta_1-attempt-0",
          subscription_id: "sub_conekta_1",
          subscription_cycle_id: "cycle_conekta_1",
        },
      })
      expect(resolved.data.capture_method).toBeUndefined()
      expect(resolved.data.automatic_payment_methods).toBeUndefined()
    })
  })

  describe("Adapter Registry & Multi-Provider Coexistence", () => {
    it("supports multiple external payment adapters coexisting simultaneously", () => {
      const mpAdapter: SubscriptionPaymentAdapter = {
        id: "mercadopago-mx",
        matches: (id) => id.toLowerCase().startsWith("pp_mercadopago"),
        buildOffSessionSessionPayload: (ctx) => ({
          data: {
            token: ctx.payment_method_id,
            installments: 1,
            external_reference: ctx.cycle_id,
          },
          context: {
            mp_site_id: "MLM",
          },
        }),
      }

      const paypalAdapter: SubscriptionPaymentAdapter = {
        id: "paypal",
        matches: (id) => id.toLowerCase().startsWith("pp_paypal"),
        buildOffSessionSessionPayload: (ctx) => ({
          vault_id: ctx.payment_method_id,
          intent: "AUTHORIZE",
          custom_id: ctx.cycle_id,
        }),
      }

      registerSubscriptionPaymentAdapter(mpAdapter)
      registerSubscriptionPaymentAdapter(paypalAdapter)

      expect(listSubscriptionPaymentAdapters().map((a) => a.id)).toEqual([
        "paypal",
        "mercadopago-mx",
        "stripe",
        "default",
      ])

      const mpPayload = buildOffSessionPaymentSessionPayload(
        makeContext({
          provider_id: "pp_mercadopago_mx",
          payment_method_id: "mp_card_tok_1",
        })
      )
      expect(mpPayload).toEqual({
        adapter_id: "mercadopago-mx",
        data: {
          token: "mp_card_tok_1",
          installments: 1,
          external_reference: "cycle_1",
        },
        context: {
          mp_site_id: "MLM",
        },
      })

      const paypalPayload = buildOffSessionPaymentSessionPayload(
        makeContext({
          provider_id: "pp_paypal_paypal",
          payment_method_id: "vault_pp_88",
        })
      )
      expect(paypalPayload).toEqual({
        adapter_id: "paypal",
        data: {
          vault_id: "vault_pp_88",
          intent: "AUTHORIZE",
          custom_id: "cycle_1",
        },
      })

      // Built-in Stripe adapter still works alongside custom adapters
      const stripePayload = buildOffSessionPaymentSessionPayload(
        makeContext({ provider_id: "pp_stripe_stripe" })
      )
      expect(stripePayload.adapter_id).toBe("stripe")
      expect(stripePayload.data.capture_method).toBe("manual")
    })

    it("gives custom registered adapters precedence over built-in stripe adapter and restores on unregister/clear", () => {
      const customStripeOverride: SubscriptionPaymentAdapter = {
        id: "custom-stripe-override",
        matches: (id) => id.startsWith("pp_stripe_"),
        buildOffSessionSessionPayload: (ctx) => ({
          data: {
            off_session: true,
            confirm: true,
            capture_method: "automatic",
            payment_method: ctx.payment_method_id,
          },
          authorize_context: {
            custom_auth_flag: true,
          },
        }),
      }

      registerSubscriptionPaymentAdapter(customStripeOverride)

      const overridden = buildOffSessionPaymentSessionPayload(
        makeContext({ provider_id: "pp_stripe_stripe" })
      )
      expect(overridden.adapter_id).toBe("custom-stripe-override")
      expect(overridden.data.capture_method).toBe("automatic")
      expect(overridden.authorize_context).toEqual({ custom_auth_flag: true })

      // Re-registering with the same id replaces the previous entry without duplicates
      registerSubscriptionPaymentAdapter({
        ...customStripeOverride,
        buildOffSessionSessionPayload: (ctx) => ({
          off_session: true,
          payment_method: ctx.payment_method_id,
          statement_descriptor: "CUSTOM_CO",
        }),
      })
      expect(
        listSubscriptionPaymentAdapters().filter(
          (a) => a.id === "custom-stripe-override"
        )
      ).toHaveLength(1)
      expect(
        buildOffSessionPaymentSessionPayload(
          makeContext({ provider_id: "pp_stripe_stripe" })
        ).data.statement_descriptor
      ).toBe("CUSTOM_CO")

      expect(
        unregisterSubscriptionPaymentAdapter("custom-stripe-override")
      ).toBe(true)
      expect(
        unregisterSubscriptionPaymentAdapter("custom-stripe-override")
      ).toBe(false)

      const restored = buildOffSessionPaymentSessionPayload(
        makeContext({ provider_id: "pp_stripe_stripe" })
      )
      expect(restored.adapter_id).toBe("stripe")
      expect(restored.data.capture_method).toBe("manual")
    })

    it("validates adapter shape on registerSubscriptionPaymentAdapter", () => {
      expect(() =>
        registerSubscriptionPaymentAdapter({
          id: "   ",
          matches: () => true,
          buildOffSessionSessionPayload: () => ({}),
        })
      ).toThrow(/non-empty string/)

      expect(() =>
        registerSubscriptionPaymentAdapter({
          id: "bad-matches",
          matches: null as any,
          buildOffSessionSessionPayload: () => ({}),
        })
      ).toThrow(/matches/)

      expect(() =>
        registerSubscriptionPaymentAdapter({
          id: "bad-builder",
          matches: () => true,
          buildOffSessionSessionPayload: undefined as any,
        })
      ).toThrow(/buildOffSessionSessionPayload/)
    })
  })

  describe("normalizeOffSessionHookResult", () => {
    it("normalizes structured { data, context, authorize_context } payloads", () => {
      expect(
        normalizeOffSessionHookResult({
          data: { token: "tok_123", installments: 1 },
          context: { extra_session: "yes" },
          authorize_context: { extra_auth: "yes" },
        })
      ).toEqual({
        data: { token: "tok_123", installments: 1 },
        context: { extra_session: "yes" },
        authorize_context: { extra_auth: "yes" },
      })

      expect(
        normalizeOffSessionHookResult({
          data: { token: "tok_only" },
        })
      ).toEqual({
        data: { token: "tok_only" },
      })
    })

    it("treats plain flat records (including records with extra keys alongside `data`) as `{ data: raw }`", () => {
      expect(
        normalizeOffSessionHookResult({
          token: "mp_tok_1",
          installments: 1,
        })
      ).toEqual({
        data: {
          token: "mp_tok_1",
          installments: 1,
        },
      })

      expect(
        normalizeOffSessionHookResult({
          data: { nested: true },
          extra_provider_key: "keep-flat",
        })
      ).toEqual({
        data: {
          data: { nested: true },
          extra_provider_key: "keep-flat",
        },
      })
    })

    it("returns null for undefined, null, arrays, primitives, and non-plain objects", () => {
      expect(normalizeOffSessionHookResult(undefined)).toBeNull()
      expect(normalizeOffSessionHookResult(null)).toBeNull()
      expect(normalizeOffSessionHookResult(["a", "b"])).toBeNull()
      expect(normalizeOffSessionHookResult("string")).toBeNull()
      expect(normalizeOffSessionHookResult(42)).toBeNull()
      expect(normalizeOffSessionHookResult(true)).toBeNull()
      expect(normalizeOffSessionHookResult(new Date())).toBeNull()
    })
  })
})
