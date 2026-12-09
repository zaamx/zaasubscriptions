# Guía de Integración Frontend — Suscripciones

Guía práctica lista para equipos de UI que integran suscripciones en los **3 frontends** del ecosistema:

- **A. Storefront** (consumidor final comprando y autogestionando sus propias suscripciones)
- **B. POS Self-Service** (agente/socio comprando para sí mismo o para un cliente autorizado vía `@zaamx/netme-pos`)
- **C. POS Admin / Backoffice** (operador de caja o backoffice vía `/admin/subscriptions*`)

> [!NOTE]
> Todos los endpoints exitosos de `@zaamx/medusa-subscriptions` y los endpoints de suscripciones y métodos de pago de `@zaamx/netme-pos` responden **HTTP `200 OK`** (incluyendo `POST` de creación y `DELETE` de cancelación).

---

## Tabla de contenidos

1. [Resumen comparativo de los 3 frontends](#1-resumen-comparativo-de-los-3-frontends)
2. [A. Storefront (Consumidor Final)](#2-a-storefront-consumidor-final)
3. [B. POS Self-Service (`@zaamx/netme-pos`)](#3-b-pos-self-service-zaamxnetme-pos)
4. [C. POS Admin / Backoffice (`/admin/*`)](#4-c-pos-admin--backoffice-admin)
5. [Tabla consolidada de errores HTTP (`400`, `401`, `404`, `409`)](#5-tabla-consolidada-de-errores-http-400-401-404-409)

---

## 1. Resumen comparativo de los 3 frontends

| Capacidad | A. Storefront | B. POS Self-Service | C. POS Admin |
|---|---|---|---|
| **Prefijo de rutas** | `/store/products/:id/subscription-config`<br>`/store/customers/me/subscriptions*` | `/store/netme-pos/subscriptions*` | `/admin/subscriptions*`<br>`/admin/subscription-plans*`<br>`/admin/products/:id/subscription-config` |
| **Autenticación** | `x-publishable-api-key` + sesión/JWT de `customer` | `x-publishable-api-key` + sesión/JWT de `customer` (agente) | Sesión/JWT de `user` (Admin) |
| **Cliente destino (`customer_id`)** | Siempre el propio cliente autenticado (`actor_id`). Enviar `customer_id` da `400`. | Cualquier `customer_id` permitido por `ensureAgentCanActForWorkflow` (sí mismo o red autorizada). | Cualquier `customer_id`. |
| **`sales_channel_id`** | Resuelto en servidor desde el publishable key o canal default de la tienda. | Opcional; si se envía, validado contra el publishable key. | Obligatorio en `POST /admin/subscriptions`. |
| **Precios en servidor / `override_unit_price`** | Prohibido (`400` estricto). Precios siempre resueltos en servidor. | Prohibido (`400` estricto). Precios siempre resueltos en servidor. | Permitido solo si el plan usa `pricing_mode: "fixed_override"`. |
| **Registro de tarjeta `off_session`** | `/store/customers/me/payment-methods*` | `/store/netme-pos/customers/:customer_id/payment-methods*` | `/admin/netme-pos/customers/:customer_id/payment-methods*` |
| **Cobro `draft_manual`** | Checkout / POS | Flujo POS Self-Service (Draft Order vinculado automáticamente en `mlm_agent_draft_order`) | Flujo POS Admin / Medusa Admin Draft Orders |

---

## 2. A. Storefront (Consumidor Final)

### 2.1. Headers y autenticación

| Endpoint | Headers requeridos |
|---|---|
| `GET /store/products/:id/subscription-config` | `x-publishable-api-key: <pk_...>` (público, no requiere login) |
| `/store/customers/me/subscriptions*` | `x-publishable-api-key: <pk_...>` + `Authorization: Bearer <customer_jwt>` **o** cookie de sesión (`credentials: "include"`) |
| `/store/customers/me/payment-methods*` | `x-publishable-api-key: <pk_...>` + `Authorization: Bearer <customer_jwt>` **o** cookie de sesión |

### 2.2. Consultar planes de un producto y aplicar `variant_plans`

#### Request
```http
GET /store/products/prod_01J.../subscription-config
x-publishable-api-key: pk_...
```

#### Response (`200 OK`) — producto habilitado con `variant_plans`
```json
{
  "product_subscription_config": {
    "id": "pscfg_01J...",
    "product_id": "prod_01J...",
    "is_subscribable": true,
    "subscription_only": false,
    "default_plan_id": "splan_monthly",
    "variant_plans": {
      "variant_mensual": ["splan_monthly"],
      "variant_anual": ["splan_annual"],
      "variant_kit_unico": []
    },
    "metadata": null,
    "plans": [
      {
        "id": "splan_monthly",
        "name": "Mensual -10%",
        "code": "monthly_10",
        "active": true,
        "scope": "global",
        "interval_unit": "month",
        "interval_count": 1,
        "duration_cycles": null,
        "billing_anchor_mode": "relative",
        "anchor_day": null,
        "anchor_month": null,
        "anchor_cutoff_days": 0,
        "timezone": "America/Mexico_City",
        "pricing_mode": "catalog_discount",
        "discount_pct": 10,
        "default_billing_mode": "auto_charge",
        "grace_days": 7,
        "max_skipped_cycles": 3
      },
      {
        "id": "splan_annual",
        "name": "Anual",
        "code": "annual_catalog",
        "active": true,
        "scope": "global",
        "interval_unit": "year",
        "interval_count": 1,
        "duration_cycles": null,
        "billing_anchor_mode": "relative",
        "anchor_day": null,
        "anchor_month": null,
        "anchor_cutoff_days": 0,
        "timezone": "America/Mexico_City",
        "pricing_mode": "catalog",
        "discount_pct": null,
        "default_billing_mode": "auto_charge",
        "grace_days": 7,
        "max_skipped_cycles": null
      }
    ]
  },
  "is_subscribable": true,
  "subscription_only": false,
  "plans": [/* mismos planes activos */]
}
```

> [!NOTE]
> El servidor filtra automáticamente cualquier plan inactivo o eliminado, tanto de `plans` como de `default_plan_id` y de cada arreglo dentro de `variant_plans`. Si el producto nunca se configuró, devuelve `{ "product_subscription_config": null, "is_subscribable": false, "subscription_only": false, "plans": [] }`.

#### Regla exacta para el selector de variante / plan en UI

```ts
type SubscriptionPlan = {
  id: string
  name: string
  code: string
  interval_unit: "day" | "week" | "month" | "year"
  interval_count: number
  pricing_mode: "catalog" | "catalog_discount" | "fixed_override"
  discount_pct: number | null
  default_billing_mode: "draft_manual" | "auto_charge"
}

type ProductSubscriptionConfigResponse = {
  is_subscribable: boolean
  subscription_only: boolean
  plans: SubscriptionPlan[]
  product_subscription_config: {
    default_plan_id: string | null
    variant_plans?: Record<string, string[]> | null
  } | null
}

/**
 * Resuelve los planes visibles y el plan preseleccionado para la variante activa.
 * - Si `variant_plans` contiene `variantId`:
 *   - Si es `[]` → la variante NO es suscribible (ocultar selector de suscripción).
 *   - Si tiene IDs → mostrar únicamente esos planes.
 * - Si `variant_plans` es null o NO contiene `variantId` → heredar `plans` del producto.
 */
export function resolvePlansForVariant(
  response: ProductSubscriptionConfigResponse,
  variantId: string
): {
  canSubscribe: boolean
  subscriptionOnly: boolean
  plans: SubscriptionPlan[]
  defaultPlanId: string | null
} {
  if (!response.is_subscribable || !response.plans.length) {
    return {
      canSubscribe: false,
      subscriptionOnly: false,
      plans: [],
      defaultPlanId: null,
    }
  }

  const cfg = response.product_subscription_config
  const variantPlans = cfg?.variant_plans ?? null

  let allowedPlans = response.plans
  if (
    variantPlans &&
    Object.prototype.hasOwnProperty.call(variantPlans, variantId)
  ) {
    const allowedIds = new Set(variantPlans[variantId] ?? [])
    allowedPlans = response.plans.filter((plan) => allowedIds.has(plan.id))
  }

  if (allowedPlans.length === 0) {
    return {
      canSubscribe: false,
      subscriptionOnly: false,
      plans: [],
      defaultPlanId: null,
    }
  }

  const defaultPlanId =
    cfg?.default_plan_id &&
    allowedPlans.some((p) => p.id === cfg.default_plan_id)
      ? cfg.default_plan_id
      : allowedPlans[0].id

  return {
    canSubscribe: true,
    subscriptionOnly: response.subscription_only,
    plans: allowedPlans,
    defaultPlanId,
  }
}
```

### 2.3. Registrar y listar tarjeta `off_session` (para `auto_charge`)

Si la suscripción se cobrará con `billing_mode: "auto_charge"`, el cliente necesita una tarjeta guardada asociada a su `account_holder` en el procesador (por defecto `pp_stripe_stripe`). Los endpoints los provee `@zaamx/netme-pos`:

#### 1) Listar tarjetas ya guardadas
```http
GET /store/customers/me/payment-methods?provider_id=pp_stripe_stripe
x-publishable-api-key: pk_...
Authorization: Bearer <customer_jwt>
```

Respuesta (`200 OK`):
```json
{
  "payment_methods": [
    {
      "id": "pm_1QZ...",
      "provider_id": "pp_stripe_stripe",
      "type": "card",
      "card": {
        "brand": "visa",
        "last4": "4242",
        "exp_month": 12,
        "exp_year": 2029
      },
      "created": 1733750000,
      "data": { /* objeto raw del proveedor */ }
    }
  ],
  "account_holder": {
    "id": "acch_01J...",
    "provider_id": "pp_stripe_stripe",
    "external_id": "cus_R..."
  },
  "provider_id": "pp_stripe_stripe",
  "customer_id": "cus_01J..."
}
```

#### 2) Iniciar SetupIntent para registrar una tarjeta nueva
```http
POST /store/customers/me/payment-methods/setup
x-publishable-api-key: pk_...
Authorization: Bearer <customer_jwt>
Content-Type: application/json

{
  "provider_id": "pp_stripe_stripe",
  "data": {
    "usage": "off_session",
    "payment_method_types": ["card"]
  }
}
```

Respuesta (`200 OK`):
```json
{
  "setup_intent": {
    "id": "seti_1QZ...",
    "client_secret": "seti_1QZ..._secret_...",
    "status": "requires_payment_method",
    "data": { /* SetupIntent completo */ }
  },
  "account_holder": {
    "id": "acch_01J...",
    "provider_id": "pp_stripe_stripe",
    "external_id": "cus_R..."
  },
  "provider_id": "pp_stripe_stripe",
  "customer_id": "cus_01J..."
}
```

#### 3) Confirmar en el navegador con Stripe Elements (`stripe.confirmSetup`)
```ts
const { setupIntent, error } = await stripe.confirmSetup({
  elements,
  clientSecret: setupRes.setup_intent.client_secret,
  redirect: "if_required",
  confirmParams: {
    return_url: `${window.location.origin}/account/subscriptions`,
  },
})

if (error) {
  throw new Error(error.message)
}

// ID listo para enviar en `payment_method_id` al crear o actualizar la suscripción
const paymentMethodId =
  typeof setupIntent.payment_method === "string"
    ? setupIntent.payment_method
    : setupIntent.payment_method?.id
```

### 2.4. Crear suscripción (`POST /store/customers/me/subscriptions`)

#### Ejemplo 1: Producto simple con inicio inmediato (`start_mode: "immediate"`) y `auto_charge`
```json
{
  "region_id": "reg_01J...",
  "shipping_option_id": "so_01J...",
  "shipping_address_id": "cuaddr_01J...",
  "billing_mode": "auto_charge",
  "payment_provider_id": "pp_stripe_stripe",
  "payment_method_id": "pm_1QZ...",
  "start_mode": "immediate",
  "items": [
    {
      "variant_id": "variant_01A...",
      "quantity": 1,
      "plan_id": "splan_monthly"
    }
  ]
}
```

#### Ejemplo 2: Múltiples ítems con agrupación automática por ciclo + `shipping_address_snapshot`
Si envías dos ítems con `plan_id` distintos en una sola llamada, el backend los agrupa por `grouping_key` y crea **2 suscripciones independientes** (y 2 Draft Orders si `start_mode: "immediate"`):

```json
{
  "region_id": "reg_01J...",
  "shipping_option_id": "so_01J...",
  "shipping_address_snapshot": {
    "first_name": "Ana",
    "last_name": "López",
    "address_1": "Av. Reforma 222",
    "city": "Ciudad de México",
    "province": "CDMX",
    "postal_code": "06600",
    "country_code": "mx",
    "phone": "+525512345678"
  },
  "billing_mode": "draft_manual",
  "start_mode": "immediate",
  "items": [
    {
      "variant_id": "variant_01A...",
      "quantity": 1,
      "plan_id": "splan_monthly_30d"
    },
    {
      "variant_id": "variant_01B...",
      "quantity": 2,
      "plan_id": "splan_monthly_day5"
    }
  ]
}
```

#### Ejemplo 3: Producto paquete (`@zaamx/netme-bundle`) con inicio programado (`start_mode: "scheduled"`)
```json
{
  "region_id": "reg_01J...",
  "shipping_option_id": "so_01J...",
  "shipping_address_id": "cuaddr_01J...",
  "billing_mode": "auto_charge",
  "payment_provider_id": "pp_stripe_stripe",
  "payment_method_id": "pm_1QZ...",
  "start_mode": "scheduled",
  "start_at": "2027-01-05T06:00:00.000Z",
  "items": [
    {
      "variant_id": "variant_paquete_bienestar",
      "quantity": 1,
      "plan_id": "splan_monthly_day5",
      "item_type": "bundle",
      "item_config": {
        "bundle_children": [
          { "variant_id": "variant_hijo_1", "quantity": 2 },
          { "variant_id": "variant_hijo_2", "quantity": 1 }
        ]
      }
    }
  ]
}
```

> [!TIP]
> En `start_mode: "scheduled"`:
> - Si omites `start_at`, el servidor calcula la próxima fecha según el ancla del plan (salvo en planes `custom_hook`, donde `start_at` es obligatorio).
> - La suscripción nace en `status: "active"` con `next_billing_at = start_at` y **`draft_orders: []`** (no cobra hoy).

#### Respuesta (`200 OK`) de `POST /store/customers/me/subscriptions`
```json
{
  "subscriptions": [
    {
      "id": "sub_01J...",
      "plan_id": "splan_monthly",
      "grouping_key": "splan_monthly|month|1|inf|relative|none|none|0|America/Mexico_City|immediate|auto",
      "status": "active",
      "customer_id": "cus_01J...",
      "region_id": "reg_01J...",
      "sales_channel_id": "sc_01J...",
      "currency_code": "mxn",
      "billing_mode": "auto_charge",
      "payment_provider_id": "pp_stripe_stripe",
      "payment_method_id": "pm_1QZ...",
      "start_mode": "immediate",
      "start_at": "2026-12-09T15:00:00.000Z",
      "next_billing_at": "2027-01-09T15:00:00.000Z",
      "completed_cycles": 1,
      "suspension_count": 0,
      "skipped_cycles_count": 0,
      "items": [
        {
          "id": "subitem_01J...",
          "product_id": "prod_01J...",
          "variant_id": "variant_01A...",
          "quantity": 1,
          "item_type": "standard",
          "item_config": null
        }
      ]
    }
  ],
  "draft_orders": [
    {
      "id": "order_01J...",
      "status": "pending",
      "is_draft_order": false,
      "currency_code": "mxn",
      "total": 450
    }
  ]
}
```
*(En modo `draft_manual` + `immediate`, la suscripción queda en `status: "pending_payment"` y `draft_orders[0]` tiene `status: "draft"`, `is_draft_order: true`.)*

### 2.5. Autogestión en "Mis Suscripciones"

| Acción UI | Método y Ruta | Body / Query | Respuesta (`200 OK`) |
|---|---|---|---|
| **Listar mis suscripciones** | `GET /store/customers/me/subscriptions` | Query opcional: `status`, `plan_id`, `billing_mode`, `id`, `limit`, `offset`, `order`, `fields` | `{ subscriptions, count, offset, limit }` (incluye `plan.*`, `items.*`) |
| **Ver detalle e historial de ciclos** | `GET /store/customers/me/subscriptions/:id` | Query opcional: `fields` | `{ subscription }` (incluye `plan.*`, `items.*`, `cycles.*`) |
| **Editar envío, tarjeta, plan o ítems** | `POST /store/customers/me/subscriptions/:id` | Campos permitidos: `plan_id`, `items`, `region_id`, `shipping_option_id`, `shipping_address_id`, `shipping_address_snapshot`, `billing_address_id`, `billing_mode`, `payment_provider_id`, `payment_method_id`, `metadata` | `{ subscription }` |
| **Pausar** | `POST /store/customers/me/subscriptions/:id/pause` | `{ "reason"?: string }` | `{ subscription }` (`status: "on_hold"`). Sujeto al límite `max_customer_suspensions` (default `3`). |
| **Reactivar** | `POST /store/customers/me/subscriptions/:id/resume` | `{ "reason"?: string }` | `{ subscription }` (`status: "active"`). Solo desde `on_hold` o `pending_cancel`. |
| **Saltar próximo ciclo** | `POST /store/customers/me/subscriptions/:id/skip-cycle` | `{ "reason"?: string }` | `{ subscription }` (avanza `next_billing_at` o pasa a `on_hold` si alcanza `max_skipped_cycles`). |
| **Generar draft anticipado** | `POST /store/customers/me/subscriptions/:id/generate-draft` | `{}` (cuerpo vacío estricto) | `{ cycle, draft_order, already_existed }` (usa `trigger: "manual_early"`). |
| **Cancelar** | `DELETE /store/customers/me/subscriptions/:id` | Body **o** query params: `cancel_at_period_end` (`boolean`), `reason` (`string`) | `{ subscription }` (`pending_cancel` si `cancel_at_period_end: true` y `next_billing_at` futuro; si no, `canceled`). |

Ejemplo de cancelación al final del periodo (vía query string, ideal para clientes HTTP que no envían body en `DELETE`):
```http
DELETE /store/customers/me/subscriptions/sub_01J...?cancel_at_period_end=true&reason=Demasiado+inventario
x-publishable-api-key: pk_...
Authorization: Bearer <customer_jwt>
```

### 2.6. Restricciones de seguridad del Storefront

Los validadores Zod de `/store/customers/me/subscriptions*` usan `.strict()` en todos los objetos:
- **Campos prohibidos (`400 Bad Request`):** `unit_price`, `override_unit_price`, `customer_id`, `status`, `created_by_actor_type`, `created_by_actor_id`, `sales_channel_id`, `stock_location_id`, `next_billing_at`, `end_at`, `completed_cycles`, `suspension_count`.
- **Aislamiento por cliente:** `GET`, `POST`, `DELETE` y acciones en `/store/customers/me/subscriptions/:id*` filtran por `customer_id = req.auth_context.actor_id`. Intentar acceder a una suscripción ajena devuelve **`404 Not Found`** (nunca filtra su existencia).
- **Sin sesión válida:** devuelve **`401 Unauthorized`**.

---

## 3. B. POS Self-Service (`@zaamx/netme-pos`)

El POS Self-Service permite que un agente/socio autenticado (con sesión de `customer` + `x-publishable-api-key` de su canal POS) cree y gestione suscripciones **para sí mismo o para un cliente de su red**.

### 3.1. Diferencias clave frente al Storefront
1. **`customer_id` explícito:** `POST /store/netme-pos/subscriptions` exige `customer_id` y ejecuta `ensureAgentCanActForWorkflow` para verificar que el agente autenticado puede operar por ese cliente.
2. **Atribución de actor:** registra `created_by_actor_type: "agent"` y `created_by_actor_id: <agent_customer_id>`.
3. **Alcance de canal e inventario:** acepta `sales_channel_id` (opcional; si se omite usa el canal del publishable key) y `stock_location_id` (opcional), ambos validados contra el scope del publishable key.
4. **Vinculación automática de Draft Orders en POS:** `@zaamx/netme-pos` registra el hook `afterSubscriptionDraftCreated`, que enlaza automáticamente cada Draft Order generado por suscripción con el agente creador en **`mlm_agent_draft_order`**. Gracias a esto, el borrador aparece inmediatamente en `/store/netme-pos/draft-orders` y pasa la guarda `assertAgentDraftOrder` para cobrarse en POS.
5. **Precios estrictos en servidor:** al igual que el Storefront, los endpoints POS Self-Service rechazan `unit_price`, `override_unit_price` y campos privilegiados con HTTP `400`.

### 3.2. Flujo completo paso a paso

#### Paso 1: Elegir cliente destino
Obtén el `customer_id` del socio/cliente atendido (puede ser el mismo agente o un miembro autorizado de su red) y consulta los planes del producto con `GET /store/products/:id/subscription-config` (aplicando la misma función `resolvePlansForVariant` de la sección 2.2).

#### Paso 2 (opcional, solo para `auto_charge`): Listar o registrar tarjeta del cliente destino
```http
# Listar tarjetas del cliente destino
GET /store/netme-pos/customers/cus_01TARGET.../payment-methods?provider_id=pp_stripe_stripe
x-publishable-api-key: pk_pos_...
Authorization: Bearer <agent_customer_jwt>

# Crear SetupIntent off_session para el cliente destino
POST /store/netme-pos/customers/cus_01TARGET.../payment-methods/setup
x-publishable-api-key: pk_pos_...
Authorization: Bearer <agent_customer_jwt>
Content-Type: application/json

{
  "provider_id": "pp_stripe_stripe",
  "data": { "usage": "off_session", "payment_method_types": ["card"] }
}
```
Confirma el `setup_intent.client_secret` con Stripe Elements (`stripe.confirmSetup`) igual que en Storefront y guarda el `payment_method_id` resultante.

#### Paso 3: Crear la suscripción (`POST /store/netme-pos/subscriptions`)
```http
POST /store/netme-pos/subscriptions
x-publishable-api-key: pk_pos_...
Authorization: Bearer <agent_customer_jwt>
Content-Type: application/json

{
  "customer_id": "cus_01TARGET...",
  "region_id": "reg_01J...",
  "stock_location_id": "sloc_01J...",
  "shipping_option_id": "so_01J...",
  "shipping_address_id": "cuaddr_01J...",
  "billing_mode": "draft_manual",
  "start_mode": "immediate",
  "items": [
    {
      "variant_id": "variant_01A...",
      "quantity": 1,
      "plan_id": "splan_monthly"
    }
  ]
}
```

Respuesta (`200 OK`):
```json
{
  "subscriptions": [
    {
      "id": "sub_01J...",
      "status": "pending_payment",
      "customer_id": "cus_01TARGET...",
      "created_by_actor_type": "agent",
      "created_by_actor_id": "cus_01AGENT...",
      "billing_mode": "draft_manual"
    }
  ],
  "draft_orders": [
    {
      "id": "order_01DRAFT...",
      "status": "draft",
      "is_draft_order": true,
      "payment_collections": [{ "id": "pay_col_01J..." }]
    }
  ]
}
```

#### Paso 4: Si es `draft_manual`, cobrar el Draft Order resultante en POS Self-Service
> [!IMPORTANT]
> Liquida/autoriza el pago en la `PaymentCollection` **ANTES** de llamar a `convert-to-order`. Convertir el Draft Order no cobra automáticamente.

1. Obtén el `payment_collection_id` del Draft Order (`GET /store/netme-pos/draft-orders/:id`).
2. **Opción A — Pago en caja/efectivo (`mark-as-paid`):**
   ```http
   POST /store/netme-pos/payment-collections/pay_col_01J.../mark-as-paid
   x-publishable-api-key: pk_pos_...
   Authorization: Bearer <agent_customer_jwt>
   Content-Type: application/json

   { "order_id": "order_01DRAFT..." }
   ```
   **Opción B — Pago con tarjeta/sesión de pago:**
   ```http
   POST /store/netme-pos/payment-collections/pay_col_01J.../payment-sessions
   x-publishable-api-key: pk_pos_...
   Authorization: Bearer <agent_customer_jwt>
   Content-Type: application/json

   { "provider_id": "pp_stripe_stripe" }
   ```
   *(Y completa la confirmación con el proveedor en el frontend antes de convertir.)*
3. **Convertir el Draft Order en Order:**
   ```http
   POST /store/netme-pos/draft-orders/order_01DRAFT.../convert-to-order
   x-publishable-api-key: pk_pos_...
   Authorization: Bearer <agent_customer_jwt>
   ```
   Al completarse la conversión, el evento `order.placed` actualiza automáticamente el ciclo (`payment_authorized` o `paid`), regresa la suscripción a `active` y avanza `next_billing_at`.

#### Paso 5: Consultar, editar y generar borradores desde POS Self-Service

| Operación | Método y Ruta | Notas |
|---|---|---|
| **Listar suscripciones** | `GET /store/netme-pos/subscriptions` | Si envías `customer_id=...`, valida `ensureAgentCanActForWorkflow` para ese cliente. Si **no** envías `customer_id`, devuelve las suscripciones con `created_by_actor_id = actorId`. Filtros: `id`, `customer_id`, `plan_id`, `status`, `billing_mode`, `region_id`, `limit`, `offset`. |
| **Ver detalle** | `GET /store/netme-pos/subscriptions/:id` | Valida que el agente pueda actuar por el cliente de la suscripción. |
| **Actualizar suscripción** | `POST /store/netme-pos/subscriptions/:id` | Permite actualizar `plan_id`, `items`, `region_id`, `sales_channel_id`, `stock_location_id`, `shipping_option_id`, `shipping_address_id`, `shipping_address_snapshot`, `billing_address_id`, `billing_mode`, `payment_provider_id`, `payment_method_id`, `metadata`. |
| **Generar Draft anticipado** | `POST /store/netme-pos/subscriptions/:id/generate-draft` | Body `{}`. Usa `trigger: "manual_early"` y vincula el borrador resultante en `mlm_agent_draft_order`. Devuelve `{ cycle, draft_order, already_existed }`. |

> [!NOTE]
> Las transiciones de pausa/reanudación/omisión/cancelación se realizan desde `/store/customers/me/subscriptions/:id/*` (por el propio titular) o desde `/admin/subscriptions/:id/*` (por un operador Admin).

---

## 4. C. POS Admin / Backoffice (`/admin/*`)

Diseñado para cajas atendidas por personal interno y herramientas de backoffice.

### 4.1. Autenticación
Usa la autenticación estándar de Medusa Admin:
- `Authorization: Bearer <admin_jwt>`, o
- Cookie de sesión de Admin (`credentials: "include"`), o
- API key secreta de Admin (`Authorization: Basic <base64(sk_...:)>`).

### 4.2. Crear suscripción para cualquier cliente (incluyendo `fixed_override`)

A diferencia del Storefront y POS Self-Service, `POST /admin/subscriptions`:
- Requiere explícitamente `customer_id`, `region_id` y `sales_channel_id`.
- Acepta `override_unit_price` por ítem **únicamente cuando el plan tiene `pricing_mode: "fixed_override"`**.

```http
POST /admin/subscriptions
Authorization: Bearer <admin_jwt>
Content-Type: application/json

{
  "customer_id": "cus_01J...",
  "region_id": "reg_01J...",
  "sales_channel_id": "sc_01J...",
  "stock_location_id": "sloc_01J...",
  "shipping_option_id": "so_01J...",
  "shipping_address_id": "cuaddr_01J...",
  "billing_mode": "draft_manual",
  "start_mode": "immediate",
  "items": [
    {
      "variant_id": "variant_01A...",
      "quantity": 1,
      "plan_id": "splan_fixed_vip",
      "override_unit_price": 399
    }
  ],
  "metadata": {
    "origin": "pos_admin_caja_1"
  }
}
```

Respuesta (`200 OK`): `{ "subscriptions": [...], "draft_orders": [...] }`.

### 4.3. Cobrar en POS Admin (`draft_manual`) o registrar tarjeta para `auto_charge`

#### Flujo `draft_manual` en POS Admin
1. **Generar Draft bajo demanda** (si no se generó con `start_mode: "immediate"`):
   ```http
   POST /admin/subscriptions/sub_01J.../generate-draft
   Authorization: Bearer <admin_jwt>
   Content-Type: application/json

   {
     "trigger": "manual_early"
   }
   ```
   *(Acepta `trigger`: `"scheduled" | "immediate" | "manual_early" | "retry"` y `force_cycle_key` opcional para forzar una llave de ciclo específica. Responde `{ cycle, draft_order, already_existed }`.)*
2. **Cobrar la `PaymentCollection` del Draft Order:**
   - Efectivo / transferencia / terminal externa:
     `POST /admin/netme-pos/payment-collections/:pc_id/mark-as-paid` con `{ "order_id": "<draft_order_id>" }`.
   - Sesión de pago en línea:
     `POST /admin/netme-pos/payment-collections/:pc_id/payment-sessions` con `{ "provider_id": "pp_stripe_stripe" }`.
3. **Convertir a orden:**
   `POST /admin/draft-orders/:draft_order_id/convert-to-order` (estándar de Medusa Admin).

#### Flujo `auto_charge` con registro de tarjeta desde POS Admin
1. `GET /admin/netme-pos/customers/:customer_id/payment-methods?provider_id=pp_stripe_stripe` — verifica tarjetas existentes.
2. `POST /admin/netme-pos/customers/:customer_id/payment-methods/setup` — crea `account_holder` (si no existía) y retorna `setup_intent.client_secret`.
3. Confirma con Stripe Elements en tu UI de caja y guarda el `pm_...` en `POST /admin/subscriptions` o `POST /admin/subscriptions/:id` (`billing_mode: "auto_charge"`, `payment_provider_id: "pp_stripe_stripe"`, `payment_method_id: "pm_..."`).

### 4.4. Operaciones del ciclo de vida y ejecución manual de lote vencido

| Operación | Método y Ruta | Body |
|---|---|---|
| Listar suscripciones | `GET /admin/subscriptions` | Query: `id`, `customer_id`, `plan_id`, `status`, `billing_mode`, `region_id`, `sales_channel_id`, `limit`, `offset` |
| Detalle (incluye `cycles.*` y `payment_retries.*`) | `GET /admin/subscriptions/:id` | Query opcional: `fields` |
| Actualizar suscripción | `POST /admin/subscriptions/:id` | `plan_id`, `items`, `region_id`, `sales_channel_id`, `stock_location_id`, `shipping_option_id`, `shipping_address_id`, `shipping_address_snapshot`, `billing_address_id`, `billing_mode`, `payment_provider_id`, `payment_method_id`, `metadata` |
| Pausar / Reanudar / Saltar ciclo | `POST /admin/subscriptions/:id/{pause\|resume\|skip-cycle}` | `{ "reason"?: string }` |
| Cancelar | `POST /admin/subscriptions/:id/cancel` | `{ "cancel_at_period_end"?: boolean, "reason"?: string }` |
| **Procesar lote vencido manualmente** | `POST /admin/subscriptions/process-due` | `{ "now"?: "2027-01-05T08:00:00.000Z", "page_size"?: 20 }` (`page_size` entre `1` y `200`) |

Ejemplo de respuesta (`200 OK`) de `POST /admin/subscriptions/process-due`:
```json
{
  "processed": 15,
  "succeeded": 12,
  "skipped_staging_lock": 2,
  "failed_count": 1,
  "failed": [
    {
      "subscription_id": "sub_01ERR...",
      "error": "Customer \"cus_01...\" has no saved payment method for provider \"pp_stripe_stripe\""
    }
  ]
}
```
*(Si `auto_billing_enabled` es `false`, las suscripciones `auto_charge` vencidas se contabilizan en `skipped_staging_lock` sin cobrarse.)*

---

## 5. Tabla consolidada de errores HTTP (`400`, `401`, `404`, `409`)

| Código HTTP | Tipo de error Medusa | Causas frecuentes en los 3 frontends | Cómo manejarlo en UI |
|---|---|---|---|
| **`400 Bad Request`** | `invalid_data` / `not_allowed` | • Campo no permitido en body `.strict()` (ej. `unit_price`, `override_unit_price` o `customer_id` en Storefront/POS Self-Service).<br>• Producto con `is_subscribable: false`, plan no asignado/inactivo, o variante bloqueada por `variant_plans` (`[]` o plan no incluido).<br>• `override_unit_price` enviado por Admin en un plan que no es `fixed_override`.<br>• Transición inválida de estado (ej. pausar una suscripción `canceled` o `pending_payment`; superar `max_customer_suspensions`; `skip-cycle` en plan `custom_hook`; cancelar dos veces).<br>• `auto_charge` sin `payment_provider_id`, sin `account_holder` o sin tarjeta guardada.<br>• Staging Lock activo al ejecutar `generate-draft` con `trigger: "scheduled"` o `"retry"` en `auto_charge`.<br>• Eliminar un plan referenciado por suscripciones no terminales.<br>• Falla de validación de paquete en `validateSubscriptionItems` (ej. falta `item_config.bundle_children`). | Mostrar el mensaje de error legible (`response.message`), corregir los datos o refrescar el estado actual de la suscripción/producto. |
| **`401 Unauthorized`** | `unauthorized` | • Token JWT expirado/ausente o cookie de sesión no enviada en `/store/customers/me/*`, `/store/netme-pos/*` o `/admin/*`.<br>• `x-publishable-api-key` faltante o inválida en rutas `/store/*`. | Redirigir a login o renovar sesión y reintentar. |
| **`404 Not Found`** | `not_found` | • Suscripción o plan inexistente.<br>• En Storefront: intento de consultar, editar, pausar, cancelar o generar draft de una suscripción que pertenece a otro cliente.<br>• En POS Self-Service: cliente destino o Draft Order no encontrado o fuera del alcance del agente.<br>• Cliente o `draft_order_id` referenciado inexistente. | Mostrar pantalla/aviso de recurso no encontrado y recargar la lista del usuario. |
| **`409 Conflict`** | `conflict` | • Concurrencia al adquirir un ciclo (`Subscription cycle "<cycle_key>" is already in progress` o `already exists in status "..."`). | Esperar brevemente y hacer `GET` de la suscripción para obtener el Draft Order o ciclo ya creado (no reintentar en bucle infinito). |
