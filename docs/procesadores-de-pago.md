# Arquitectura Multi-Procesador de Pagos (`auto_charge` y `draft_manual`)

`@zaamx/medusa-subscriptions` está diseñado para ser **100% agnóstico al procesador de pagos**. El núcleo del plugin **no importa el SDK de Stripe ni de ningún otro PSP**: toda operación de pago se ejecuta exclusivamente a través del módulo estándar **`Modules.PAYMENT`** (`IPaymentModuleService` / `AbstractPaymentProvider`) de **MedusaJS v2**, complementado con un registro liviano de adaptadores de payload para cobros *off-session*.

---

## Tabla de contenidos

1. [`draft_manual` vs `auto_charge` por procesador](#1-draft_manual-vs-auto_charge-por-procesador)
2. [Estructura modular `src/providers/payment/`](#2-estructura-modular-srcproviderspayment)
3. [Orden exacto de prioridad al resolver el payload *off-session*](#3-orden-exacto-de-prioridad-al-resolver-el-payload-off-session)
4. [Flujo interno de `auto_charge` y compensación](#4-flujo-interno-de-auto_charge-y-compensación)
5. [Requisitos de un `AbstractPaymentProvider` en Medusa v2 para `auto_charge`](#5-requisitos-de-un-abstractpaymentprovider-en-medusa-v2-para-auto_charge)
6. [Ejemplo A: Registrar un adaptador desde un plugin de pago (MercadoPago / Conekta / PayPal)](#6-ejemplo-a-registrar-un-adaptador-desde-un-plugin-de-pago-mercadopago--conekta--paypal)
7. [Ejemplo B: Personalizar cobros vía el Workflow Hook `resolveOffSessionPaymentData`](#7-ejemplo-b-personalizar-cobros-vía-el-workflow-hook-resolveoffsessionpaymentdata)

---

## 1. `draft_manual` vs `auto_charge` por procesador

| Modo de facturación | ¿Qué procesadores funcionan? | Requisitos del proveedor |
|---|---|---|
| **`draft_manual`** | **Cualquier procesador** configurado en Medusa (efectivo/manual `pp_system_default`, Stripe, MercadoPago, Conekta, PayPal, terminal POS, transferencia, etc.). | Ningún requisito especial de suscripciones. El ciclo crea un Draft Order con su `PaymentCollection` estándar y el pago se completa en el flujo habitual de POS/Admin/Checkout. |
| **`auto_charge`** | Cualquier `AbstractPaymentProvider` de Medusa v2 que soporte clientes guardados (`account_holder`), métodos de pago reutilizables y cobros *off-session* sin interacción del usuario. | Implementar los métodos de `AbstractPaymentProvider` listados en la [sección 5](#5-requisitos-de-un-abstractpaymentprovider-en-medusa-v2-para-auto_charge) y, si el PSP necesita campos específicos en `session.data`, registrar un adaptador o hook. |

---

## 2. Estructura modular `src/providers/payment/`

```text
src/providers/payment/
├── types.ts          # Contratos TypeScript (OffSessionPaymentDataContext, SubscriptionPaymentAdapter, etc.)
├── index.ts          # Registro extensible + resolución + normalización de resultados
├── stripe/
│   └── index.ts      # Adaptador built-in para @medusajs/payment-stripe (cero SDK de Stripe)
└── default/
    └── index.ts      # Adaptador fallback genérico para cualquier otro provider_id
```

### Subpaths exportados en `package.json`

| Import path | Qué exporta |
|---|---|
| `@zaamx/medusa-subscriptions/providers/payment` | `registerSubscriptionPaymentAdapter`, `unregisterSubscriptionPaymentAdapter`, `clearCustomSubscriptionPaymentAdapters`, `listSubscriptionPaymentAdapters`, `resolveSubscriptionPaymentAdapter`, `normalizeOffSessionHookResult`, `buildOffSessionPaymentSessionPayload`, `stripePaymentAdapter`, `defaultPaymentAdapter` y todos los tipos de `types.ts`. |
| `@zaamx/medusa-subscriptions/providers/payment/stripe` | `stripePaymentAdapter` (export nombrado y `default`). |
| `@zaamx/medusa-subscriptions/providers/payment/default` | `defaultPaymentAdapter` (export nombrado y `default`). |

### Contratos de tipos (`types.ts`)

```ts
export type OffSessionPaymentDataContext = {
  provider_id: string
  payment_method_id: string
  amount: number
  currency_code: string
  order_id: string
  payment_collection_id: string
  subscription_id: string
  cycle_id: string
  attempt_number: number
  idempotency_key: string
  customer: PaymentCustomerDTO
  account_holder: PaymentAccountHolderDTO
  subscription?: SubscriptionDTO | null
  cycle?: SubscriptionCycleDTO | null
  draft_order?: OrderDTO | null
}

export type OffSessionPaymentSessionPayload = {
  /** Campos enviados en `paymentModule.createPaymentSession(..., { data })` */
  data: Record<string, unknown>
  /** Campos adicionales mezclados en `createPaymentSession(..., { context })` */
  context?: Record<string, unknown>
  /** Campos adicionales mezclados en `authorizePaymentSession(session.id, context)` */
  authorize_context?: Record<string, unknown>
}

export type SubscriptionPaymentAdapter = {
  id: string
  matches: (providerId: string) => boolean
  buildOffSessionSessionPayload: (
    ctx: OffSessionPaymentDataContext
  ) => OffSessionPaymentSessionPayload | Record<string, unknown>
}
```

### Payloads de los adaptadores incluidos

1. **`stripePaymentAdapter` (`id: "stripe"`):**
   - Hace match cuando `providerId` (en minúsculas) es `"stripe"`, `"pp_stripe"` o empieza con `"pp_stripe_"` (por ejemplo `pp_stripe_stripe`).
   - Emite `data` con:
     ```json
     {
       "off_session": true,
       "confirm": true,
       "capture_method": "manual",
       "automatic_payment_methods": {
         "enabled": true,
         "allow_redirects": "never"
       },
       "payment_method": "<payment_method_id>",
       "idempotency_key": "<cycle_id>-attempt-<attempt_number>",
       "metadata": {
         "idempotency_key": "<cycle_id>-attempt-<attempt_number>",
         "subscription_id": "<subscription_id>",
         "subscription_cycle_id": "<cycle_id>"
       }
     }
     ```
     *(Usar `capture_method: "manual"` + `allow_redirects: "never"` permite autorizar sin redirecciones, convertir el Draft Order primero y capturar solo si la conversión fue exitosa.)*

2. **`defaultPaymentAdapter` (`id: "default"`):**
   - Hace match con cualquier `provider_id` cuando ningún adaptador personalizado o built-in coincidió.
   - Emite `data` genérico sin opciones específicas de Stripe:
     ```json
     {
       "off_session": true,
       "confirm": true,
       "payment_method": "<payment_method_id>",
       "idempotency_key": "<cycle_id>-attempt-<attempt_number>",
       "metadata": {
         "idempotency_key": "<cycle_id>-attempt-<attempt_number>",
         "subscription_id": "<subscription_id>",
         "subscription_cycle_id": "<cycle_id>"
       }
     }
     ```

---

## 3. Orden exacto de prioridad al resolver el payload *off-session*

Durante `generateSubscriptionDraftWorkflow` (rama `auto_charge`), el payload enviado a `paymentModule.createPaymentSession` y `paymentModule.authorizePaymentSession` se resuelve estrictamente en este orden de precedencia (de mayor a menor):

1. **Workflow Hook `generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData`** *(máxima prioridad)*
   - Se ejecuta después de calcular el payload del adaptador y recibe `adapter_id` y `default_data` en su input.
   - Si retorna un objeto estructurado `{ data, context?, authorize_context? }` (cuyas llaves estén únicamente en ese conjunto y `data` sea un objeto plano), se usa tal cual.
   - Si retorna cualquier otro objeto plano (sin envolver en `{ data }`), `normalizeOffSessionHookResult` lo envuelve automáticamente como `{ data: resultado }`.
   - Si retorna `undefined`, `null` o no hay handler registrado, se usa el payload calculado por el adaptador ganador en los niveles 2–4.
2. **Adaptadores registrados con `registerSubscriptionPaymentAdapter(adapter)`**
   - Evaluados en orden **LIFO** (el último adaptador registrado tiene mayor prioridad sobre los anteriores y sobre los built-in).
   - Re-registrar un adaptador con un `id` existente lo reemplaza y lo mueve a la primera posición.
   - Puedes remover un adaptador personalizado con `unregisterSubscriptionPaymentAdapter(id)` (los built-in y el default no se pueden eliminar).
3. **Adaptador built-in `stripePaymentAdapter`** (`id: "stripe"`)
   - Coincide con `stripe`, `pp_stripe` y `pp_stripe_*`.
4. **Adaptador fallback `defaultPaymentAdapter`** (`id: "default"`)
   - Coincide siempre con cualquier otro `provider_id`.

---

## 4. Flujo interno de `auto_charge` y compensación

Cuando `generateSubscriptionDraftWorkflow` ejecuta un ciclo en modo `auto_charge`:

1. **`beforeSubscriptionDraftConvert` hook:** valida reglas de negocio (ej. stock) antes de tocar el módulo de pagos.
2. **`resolveCustomerPaymentMethodStep`:**
   - Consulta el cliente y sus `account_holders` vía `query.graph` (sin SQL crudo) filtrando estrictamente por `provider_id === subscription.payment_provider_id` (soporta clientes multi-procesador).
   - Si la suscripción ya tiene `payment_method_id`, lo usa directamente; si está vacío, llama a `paymentModule.listPaymentMethods({ provider_id, context: { account_holder, customer } })` y toma el primero (`methods[0].id`).
3. **Construcción del payload:** calcula `idempotency_key = "${cycle.id}-attempt-${attempt_number}"`, resuelve el adaptador vía `buildOffSessionPaymentSessionPayload(...)` y ejecuta el hook `resolveOffSessionPaymentData`.
4. **`chargeAndConvertDraftStep`:**
   - Si `amount <= 0`, convierte el Draft Order directamente sin crear sesión de pago.
   - Si `amount > 0`:
     1. Llama a `paymentModule.createPaymentSession(payment_collection_id, { provider_id, currency_code, amount, data: sessionData, context: { ...extraSessionContext, idempotency_key, customer, account_holder }, metadata })`.
     2. Llama a `paymentModule.authorizePaymentSession(session.id, { ...extraAuthorizeContext, idempotency_key: "${idempotency_key}:auth", customer, account_holder })`. Si falla, elimina la sesión.
     3. Inspecciona si el proveedor ya auto-capturó (`payment.captured_at` o `payment.captures.length > 0`).
     4. Ejecuta `convertDraftOrderWorkflow` **antes** de la captura manual. Si la conversión falla, reembolsa (`refundPayment`) si ya había sido capturado o cancela (`cancelPayment`) si solo estaba autorizado.
     5. Si aún no estaba capturado, llama a `paymentModule.capturePayment({ payment_id, amount })`. Si la captura falla, revierte la orden a Draft Order y cancela el pago.
     6. La compensación del step revierte el Draft Order y cancela/reembolsa el pago si un step posterior del workflow llegara a fallar.

---

## 5. Requisitos de un `AbstractPaymentProvider` en Medusa v2 para `auto_charge`

Para que un procesador de pagos (propio o de terceros) funcione en modo `auto_charge` con `@zaamx/medusa-subscriptions` y el registro de tarjetas de `@zaamx/netme-pos`, su implementación de `AbstractPaymentProvider` debe cumplir con:

| Método de `AbstractPaymentProvider` | Cuándo se invoca | Requisito para `auto_charge` |
|---|---|---|
| `createAccountHolder({ context })` | Al registrar la primera tarjeta del cliente (`setupCustomerPaymentMethodWorkflow`). | Crear (o reutilizar) el cliente en el PSP externo (ej. `customer` de Stripe/MercadoPago/Conekta) y devolver `{ id: externalCustomerId, data }`. Medusa enlaza el `AccountHolder` al `Customer`. |
| `savePaymentMethod({ context, data })` | En `POST /*/payment-methods/setup` (vía `paymentModule.createPaymentMethods`). | Crear el intento/token de guardado *off-session* (ej. `SetupIntent` o flujo de tokenización de tarjeta) y devolver `{ id, data: { id, client_secret, status, ... } }`. |
| `listPaymentMethods({ context })` | En `GET /*/payment-methods` y como fallback en `resolveCustomerPaymentMethodStep` cuando la suscripción no fija `payment_method_id`. | Devolver las tarjetas/métodos guardados del `context.account_holder` con `{ id, data }` (idealmente incluyendo `data.type` y `data.card: { brand, last4, exp_month, exp_year }`). |
| `initiatePayment({ amount, currency_code, context, data })` | En `chargeAndConvertDraftStep` (`createPaymentSession`). | Aceptar el cobro *off-session* usando `data` (resuelto por tu adaptador o hook), `context.account_holder`, `context.customer` y `context.idempotency_key`, sin requerir interacción del usuario ni redirecciones. |
| `authorizePayment(input)` | En `chargeAndConvertDraftStep` (`authorizePaymentSession`). | Confirmar/autorizar el cargo *off-session*. Puede devolver estado `"authorized"` (captura manual posterior) o `"captured"` (si tu PSP cobra en un solo paso; `chargeAndConvertDraftStep` detecta `captured_at`/`captures` y evita doble captura). |
| `capturePayment(input)` | Si `authorizePayment` devolvió `"authorized"`. | Capturar los fondos autorizados después de que `convertDraftOrderWorkflow` convirtió el Draft Order. |
| `cancelPayment(input)` | Compensación si falla la conversión o la captura (cuando el pago estaba solo autorizado). | Liberar/anular la autorización pendiente en el PSP. |
| `refundPayment(input)` | Compensación si falla la conversión después de un pago auto-capturado. | Reembolsar el monto cobrado en el PSP. |

---

## 6. Ejemplo A: Registrar un adaptador desde un plugin de pago (MercadoPago / Conekta / PayPal)

Si mantienes un plugin de pago propio (por ejemplo `medusa-payment-mercadopago`, `medusa-payment-conekta` o `medusa-payment-paypal`), registra tu adaptador al iniciar Medusa en un loader (ej. `src/loaders/register-subscription-payment-adapter.ts`).

Puedes cargarlo opcionalmente con `require` para no obligar a que el proyecto host tenga `@zaamx/medusa-subscriptions` instalado, o importarlo directamente si ya es dependencia del proyecto:

```ts
// src/loaders/register-subscription-payment-adapter.ts
import {
  registerSubscriptionPaymentAdapter,
  type OffSessionPaymentDataContext,
  type OffSessionPaymentSessionPayload,
  type SubscriptionPaymentAdapter,
} from "@zaamx/medusa-subscriptions/providers/payment"

const mercadopagoSubscriptionAdapter: SubscriptionPaymentAdapter = {
  id: "mercadopago",
  matches(providerId: string): boolean {
    const normalized = providerId.trim().toLowerCase()
    return (
      normalized === "mercadopago" ||
      normalized === "pp_mercadopago" ||
      normalized.startsWith("pp_mercadopago_")
    )
  },
  buildOffSessionSessionPayload(
    ctx: OffSessionPaymentDataContext
  ): OffSessionPaymentSessionPayload {
    const mpCustomerId =
      typeof ctx.account_holder.data?.id === "string"
        ? ctx.account_holder.data.id
        : undefined

    return {
      // Enviado en paymentModule.createPaymentSession(..., { data })
      data: {
        payment_method_id: ctx.payment_method_id,
        card_id: ctx.payment_method_id,
        payer: {
          type: "customer",
          id: mpCustomerId,
          email: ctx.customer.email,
        },
        capture: false, // captura manual después de convertDraftOrderWorkflow
        external_reference: ctx.order_id,
        idempotency_key: ctx.idempotency_key,
        metadata: {
          subscription_id: ctx.subscription_id,
          subscription_cycle_id: ctx.cycle_id,
          attempt_number: ctx.attempt_number,
        },
      },
      // Opcional: campos extra en createPaymentSession(..., { context })
      context: {
        off_session_channel: "subscriptions",
      },
      // Opcional: campos extra en authorizePaymentSession(session.id, context)
      authorize_context: {
        x_idempotency_key: `${ctx.idempotency_key}:mp-auth`,
      },
    }
  },
}

export default async function registerSubscriptionAdapterLoader(): Promise<void> {
  registerSubscriptionPaymentAdapter(mercadopagoSubscriptionAdapter)
}
```

> [!TIP]
> Si necesitas sobrescribir el comportamiento built-in de Stripe para una instancia específica (por ejemplo, cambiar `capture_method` o añadir `statement_descriptor` solo para un `provider_id` concreto), basta con registrar un adaptador propio con `registerSubscriptionPaymentAdapter`: al tener prioridad sobre `stripePaymentAdapter`, tu adaptador se ejecutará primero.

---

## 7. Ejemplo B: Personalizar cobros vía el Workflow Hook `resolveOffSessionPaymentData`

Cuando las reglas dependen de datos de negocio del proyecto host (por ejemplo, agregar `statement_descriptor` según la marca/país de la suscripción, inyectar `transfer_data` para Stripe Connect, o ajustar parámetros solo para ciertas suscripciones sin reemplazar el adaptador global), usa el workflow hook **`generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData`** en `src/workflows/hooks/subscription-payment-data.ts`:

```ts
// src/workflows/hooks/subscription-payment-data.ts
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { generateSubscriptionDraftWorkflow } from "@zaamx/medusa-subscriptions/workflows"

generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData(
  async (payload, { container }) => {
    // Ejemplo 1: enriquecer el payload de Stripe manteniendo `default_data`
    if (payload.adapter_id === "stripe") {
      return new StepResponse({
        data: {
          ...payload.default_data,
          statement_descriptor_suffix: "SUSCRIPCION",
          description: `Ciclo #${payload.cycle.cycle_number} — Suscripción ${payload.subscription.id}`,
        },
        // Opcional: también puedes pasar `context` y `authorize_context`
        authorize_context: {
          subscription_id: payload.subscription.id,
        },
      })
    }

    // Ejemplo 2: proveedor personalizado (ej. Conekta) resuelto solo vía hook
    if (payload.provider_id.startsWith("pp_conekta_")) {
      return new StepResponse({
        data: {
          payment_source_id: payload.payment_method_id,
          off_session: true,
          pre_authorize: true,
          reference_id: payload.cycle.id,
          idempotency_key: payload.idempotency_key,
          metadata: {
            subscription_id: payload.subscription.id,
            subscription_cycle_id: payload.cycle.id,
          },
        },
      })
    }

    // Retornar undefined conserva el payload resuelto por el adaptador (o defaultPaymentAdapter)
    return new StepResponse(undefined)
  }
)
```

### Campos disponibles en el `payload` del hook (`ResolveOffSessionPaymentDataHookInput`)

| Campo | Tipo | Descripción |
|---|---|---|
| `subscription` | `SubscriptionDTO` | Suscripción completa que se está facturando |
| `cycle` | `SubscriptionCycleDTO` | Ciclo actual (`id`, `cycle_number`, `cycle_key`, `scheduled_for`) |
| `draft_order` | `OrderDTO` | Draft Order recién creado para este ciclo |
| `provider_id` | `string` | ID del proveedor en Medusa (ej. `pp_stripe_stripe`) |
| `payment_method_id` | `string` | ID del método de pago guardado resuelto |
| `amount` | `number` | Monto total del Draft Order |
| `currency_code` | `string` | Moneda en minúsculas (ej. `mxn`, `usd`) |
| `attempt_number` | `number` | Número de intento (`0` en primer intento, `1+` en reintentos) |
| `idempotency_key` | `string` | Llave determinista `${cycle.id}-attempt-${attempt_number}` |
| `customer` | `PaymentCustomerDTO` | Datos del cliente (`id`, `email`, `first_name`, `last_name`, `phone`, `company_name`) |
| `account_holder` | `PaymentAccountHolderDTO` | `account_holder` del cliente para ese `provider_id` (`{ data }`) |
| `adapter_id` | `string` | ID del adaptador que generó `default_data` (ej. `"stripe"`, `"default"`, o tu adaptador custom) |
| `default_data` | `Record<string, unknown>` | Objeto `data` ya generado por el adaptador ganador (listo para extender con `...payload.default_data`) |
