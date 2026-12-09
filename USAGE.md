# @zaamx/medusa-subscriptions — Guía de Uso (v2.0.0)

Guía práctica de configuración, endpoints Admin/Store, Admin UI, extensión mediante hooks y migración desde v1.

---

## 1. Requisitos e Instalación

- MedusaJS `2.14.2` o superior
- Node.js `>= 20` y PostgreSQL
- Worker/Scheduler activo (`medusa start` o `medusa worker`) para cron jobs

```bash
# Instalar o vincular en el proyecto Medusa host
yarn add @zaamx/medusa-subscriptions
npx medusa db:migrate
```

Registrar el plugin en `medusa-config.ts` dentro de **`plugins:`** (nunca en `modules:`):

```ts
import { defineConfig } from "@medusajs/framework/utils"

export default defineConfig({
  plugins: [
    {
      resolve: "@zaamx/medusa-subscriptions",
      options: {
        auto_billing_enabled: process.env.SUBSCRIPTIONS_BILLING_ENABLED === "true",
        allowed_environment: process.env.SUBSCRIPTIONS_ALLOWED_ENV,
        default_timezone: "UTC",
        default_billing_mode: "draft_manual",
        default_grace_days: 7,
        max_customer_suspensions: 3,
        retry_intervals_hours: [12, 12, 24, 48, 72],
      },
    },
  ],
})
```

### Opciones de configuración y valores por defecto

| Opción | Default | Descripción |
|---|---|---|
| `auto_billing_enabled` | `false` | Habilita cobros off-session automáticos en cron/reintentos (Staging Lock) |
| `allowed_environment` | `undefined` | Si se define (ej. `"production"`), exige que `APP_ENV` o `NODE_ENV` coincida |
| `default_timezone` | `"UTC"` | Zona horaria IANA por defecto para planes y backfill |
| `default_billing_mode` | `"draft_manual"` | Modo por defecto (`"draft_manual"` \| `"auto_charge"`) |
| `default_grace_days` | `7` | Días de gracia si un plan no especifica valor distinto |
| `max_customer_suspensions` | `3` | Máximo de pausas (`pause`) permitidas al cliente (los admins no tienen límite) |
| `billing_cron` | `"0 1 * * *"` | Opción informativa/de referencia; Medusa registra el `config.schedule` estático del job (`"0 1 * * *"`) al arrancar |
| `expiration_cron` | `"30 1 * * *"` | Opción informativa/de referencia; Medusa registra el `config.schedule` estático del job (`"30 1 * * *"`) al arrancar |
| `retry_intervals_hours` | `[12, 12, 24, 48, 72]` | Intervalos dunning en horas antes de marcar `failed` |

---

## 2. Interfaz de Administración (Admin UI)

El plugin inyecta automáticamente en el panel de Medusa Admin (`/app`):

1. **Product Details Widget (`product.details.after`):** En la vista de cualquier producto permite activar `Subscribable`, marcar `Subscription Only`, seleccionar los planes permitidos, definir el `Default Plan` y, en productos con múltiples variantes, restringir **Planes por variante** (`variant_plans`, o excluir una variante dejándola con 0 planes).
2. **Subscription Plans (`/app/subscriptions/plans`):** CRUD completo para crear, editar, activar/archivar o eliminar planes (`interval_unit`, `interval_count`, `duration_cycles`, `billing_anchor_mode`, `anchor_day`, `anchor_month`, `anchor_cutoff_days`, `timezone`, `pricing_mode`, `discount_pct`, `default_billing_mode`, `grace_days`, `max_skipped_cycles`).
3. **Subscriptions List (`/app/subscriptions`) y Detail (`/app/subscriptions/:id`):** Filtros por `status`, `billing_mode`, `customer_id`; detalle con contexto, items, historial de ciclos (con enlace directo al Draft Order o Order convertido), historial de reintentos y acciones: `Generate Draft`, `Pause`, `Resume`, `Skip Cycle`, `Cancel at Period End` y `Cancel Now`.

> Para el manual paso a paso de operación diaria, consulta [docs/guia-operador.md](./docs/guia-operador.md).

---

## 3. Endpoints Admin (`/admin/*`)

Requieren autenticación de administrador (`Authorization: Bearer <admin_token>`).

### Planes de suscripción

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/admin/subscription-plans` | Listar planes (soporta `q`, `active`, `scope`, `interval_unit`, `pricing_mode`, `limit`, `offset`) |
| `POST` | `/admin/subscription-plans` | Crear plan |
| `GET` | `/admin/subscription-plans/:id` | Obtener detalle de plan |
| `POST` | `/admin/subscription-plans/:id` | Actualizar plan |
| `DELETE` | `/admin/subscription-plans/:id` | Soft-delete (bloqueado si tiene suscripciones no terminales) |

Ejemplo — crear plan mensual con día fijo y plan con 10% de descuento:

```bash
# Plan relativo cada 30 días con 10% de descuento
curl -X POST 'http://localhost:9000/admin/subscription-plans' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Mensual (+30 días) -10%",
    "code": "monthly_30d_10pct",
    "interval_unit": "day",
    "interval_count": 30,
    "billing_anchor_mode": "relative",
    "pricing_mode": "catalog_discount",
    "discount_pct": 10,
    "default_billing_mode": "draft_manual",
    "grace_days": 7,
    "timezone": "America/Mexico_City"
  }'

# Plan mensual día 5 fijo
curl -X POST 'http://localhost:9000/admin/subscription-plans' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Mensual Día 5",
    "code": "monthly_day_5",
    "interval_unit": "month",
    "interval_count": 1,
    "billing_anchor_mode": "fixed_month_day",
    "anchor_day": 5,
    "anchor_cutoff_days": 2,
    "pricing_mode": "catalog",
    "default_billing_mode": "draft_manual"
  }'
```

### Configuración por producto

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/admin/products/:id/subscription-config` | Consultar configuración, planes asignados y `variant_plans` del producto |
| `POST` | `/admin/products/:id/subscription-config` | Crear o actualizar `is_subscribable`, `subscription_only`, `plan_ids`, `default_plan_id` y `variant_plans` opcional |

```bash
curl -X POST 'http://localhost:9000/admin/products/prod_01.../subscription-config' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "is_subscribable": true,
    "subscription_only": false,
    "plan_ids": ["plan_01A...", "plan_01B..."],
    "default_plan_id": "plan_01A...",
    "variant_plans": {
      "variant_01M...": ["plan_01A..."],
      "variant_01A...": ["plan_01B..."],
      "variant_01U...": []
    }
  }'
```
*(Omitir una variante de `variant_plans` hace que herede todos los `plan_ids`; asignar `[]` la excluye de suscripciones; todo `plan_id` en `variant_plans` debe estar incluido en `plan_ids`.)*

### Suscripciones y operaciones

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/admin/subscriptions` | Listar suscripciones (filtros: `status`, `customer_id`, `plan_id`, `billing_mode`, `region_id`, `sales_channel_id`) |
| `POST` | `/admin/subscriptions` | Crear suscripción(es) agrupadas por ciclo (permite `override_unit_price` si el plan usa `fixed_override`) |
| `GET` | `/admin/subscriptions/:id` | Detalle completo con `plan`, `items`, `cycles` y `payment_retries` |
| `POST` | `/admin/subscriptions/:id` | Actualizar `items`, `plan_id`, dirección, envío, `billing_mode` o `metadata` |
| `POST` | `/admin/subscriptions/:id/pause` | Pausar (`{ "reason"?: string }`) |
| `POST` | `/admin/subscriptions/:id/resume` | Reanudar (`{ "reason"?: string }`) |
| `POST` | `/admin/subscriptions/:id/skip-cycle` | Saltar próximo ciclo (`{ "reason"?: string }`) |
| `POST` | `/admin/subscriptions/:id/cancel` | Cancelar (`{ "cancel_at_period_end"?: boolean, "reason"?: string }`) |
| `POST` | `/admin/subscriptions/:id/generate-draft` | Generar Draft Order del ciclo actual (`{ "trigger"?: "scheduled"\|"immediate"\|"manual_early"\|"retry", "force_cycle_key"?: string }`) |
| `POST` | `/admin/subscriptions/process-due` | Ejecutar lote de suscripciones vencidas (`{ "now"?: string, "page_size"?: number }`) |
| `POST` | `/admin/subscriptions/migrate-legacy` | Backfill v1 → v2 (`{ "dry_run"?: boolean, "default_billing_mode"?: "draft_manual"\|"auto_charge" }`) |

---

## 4. Endpoints Store (`/store/*`)

Requieren `x-publishable-api-key`. Los endpoints bajo `/store/customers/me/subscriptions*` requieren además sesión/JWT de customer (`Authorization: Bearer <customer_token>`).

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/store/products/:id/subscription-config` | Público con publishable key. Retorna `is_subscribable`, `subscription_only`, únicamente los planes activos y `variant_plans` filtrado a planes activos |
| `GET` | `/store/customers/me/subscriptions` | Lista las suscripciones del cliente autenticado |
| `POST` | `/store/customers/me/subscriptions` | Crea una suscripción por cada `grouping_key` distinto. Rechaza con HTTP `400` cualquier campo no permitido como `unit_price`, `override_unit_price`, `status` o `customer_id` |
| `GET` | `/store/customers/me/subscriptions/:id` | Detalle de suscripción propia (`404` si pertenece a otro cliente) |
| `POST` | `/store/customers/me/subscriptions/:id` | Actualiza campos permitidos (`items`, `plan_id`, `region_id`, direcciones, `shipping_option_id`, `billing_mode`, `payment_provider_id`, `payment_method_id`, `metadata`) validando ownership |
| `DELETE` | `/store/customers/me/subscriptions/:id` | Cancela suscripción (admite `cancel_at_period_end` y `reason` en body o query) |
| `POST` | `/store/customers/me/subscriptions/:id/pause` | Pausa suscripción (sujeto a `max_customer_suspensions`) |
| `POST` | `/store/customers/me/subscriptions/:id/resume` | Reanuda suscripción |
| `POST` | `/store/customers/me/subscriptions/:id/skip-cycle` | Omite el siguiente ciclo |
| `POST` | `/store/customers/me/subscriptions/:id/generate-draft` | Genera bajo demanda el borrador limpio del ciclo actual (`manual_early`) |

Ejemplo Store — crear suscripción con inicio inmediato y dos planes distintos (genera 2 suscripciones y 2 Draft Orders):

```bash
curl -X POST 'http://localhost:9000/store/customers/me/subscriptions' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>' \
  -d '{
    "region_id": "reg_01...",
    "shipping_option_id": "so_01...",
    "shipping_address_id": "cuaddr_01...",
    "billing_mode": "draft_manual",
    "start_mode": "immediate",
    "items": [
      {
        "variant_id": "variant_01A...",
        "quantity": 1,
        "plan_id": "plan_monthly_30d"
      },
      {
        "variant_id": "variant_01B...",
        "quantity": 2,
        "plan_id": "plan_monthly_day5"
      }
    ]
  }'
```

---

## 5. Flujo Draft-First con POS / Checkout

1. Al generarse un ciclo en modo `draft_manual`, se crea un **Draft Order** (`is_draft_order: true`, `status: "draft"`) con su `PaymentCollection` asociada y `metadata.is_subscription = "true"`.
2. El borrador aparece automáticamente en `GET /admin/draft-orders` (y en el POS self-service si `@zaamx/netme-pos` registra el hook `afterSubscriptionDraftCreated`).
3. Cuando el operador cobra en caja o storefront y ejecuta `POST /admin/draft-orders/:id/convert-to-order` (o `convertSubscriptionDraftWorkflow` para ejecutar también el hook `beforeSubscriptionDraftConvert`):
   - El subscriber de `order.placed` (`draft-order-converted`) inspecciona los pagos:
     - Si el pago está **autorizado** (por ejemplo, tras `mark-as-paid` / `authorizePaymentCollectionWorkflow`), marca el ciclo como `payment_authorized`, devuelve la suscripción a `active`, incrementa `completed_cycles` y avanza `next_billing_at` para evitar regenerar un segundo borrador.
     - Si el pago ya está **capturado**, marca el ciclo como `paid` y completa los mismos contadores.
4. Al capturarse posteriormente un pago autorizado, el subscriber de `payment.captured` (`payment-captured`) promueve el ciclo de `payment_authorized` a `paid` registrando `paid_at`.

---

## 6. Extensión desde Plugins Hermanos o Proyecto Host

Importa los workflows desde `@zaamx/medusa-subscriptions/workflows` en `src/workflows/hooks/*.ts` del plugin o proyecto host:

```ts
import {
  createSubscriptionsWorkflow,
  updateSubscriptionWorkflow,
  generateSubscriptionDraftWorkflow,
  convertSubscriptionDraftWorkflow,
  handleDraftOrderConvertedWorkflow,
  handlePaymentCapturedWorkflow,
  handleCycleOrderCanceledWorkflow,
  expireGraceCycleWorkflow,
} from "@zaamx/medusa-subscriptions/workflows"

// 1. Validar ítems especiales (ej. netme-bundle)
createSubscriptionsWorkflow.hooks.validateSubscriptionItems(async (payload, { container }) => {
  // validar payload.items (ej. item.item_type === "bundle")
})
updateSubscriptionWorkflow.hooks.validateSubscriptionItems(async (payload, { container }) => {
  // validar al editar items
})

// 2. Expandir ítems en líneas de Draft Order
generateSubscriptionDraftWorkflow.hooks.expandSubscriptionDraftItems(async (payload, { container }) => {
  // retornar array de líneas si hay ítems especiales, o undefined para flujo estándar
})

// 3. Vincular Draft Orders creados a módulos externos (ej. link de atribución en POS)
generateSubscriptionDraftWorkflow.hooks.afterSubscriptionDraftCreated(async ({ subscription, cycle, draft_order }, { container }) => {
  // crear remote link o notificación
})

// 4. Validar reglas antes de cobrar y/o convertir el Draft Order en Order
const validateBeforeConvert = async ({ subscription, cycle, draft_order }, { container }) => {
  // lanzar MedusaError para bloquear cobro automático o conversión manual
}
generateSubscriptionDraftWorkflow.hooks.beforeSubscriptionDraftConvert(validateBeforeConvert)
convertSubscriptionDraftWorkflow.hooks.beforeSubscriptionDraftConvert(validateBeforeConvert)

// 5. Resolver calendario custom (cuando plan.billing_anchor_mode === "custom_hook")
const resolveCustomDate = async ({ subscription, plan, base_date }, { container }) => {
  return nextDateUtc
}
generateSubscriptionDraftWorkflow.hooks.resolveNextBillingDate(resolveCustomDate)
handleDraftOrderConvertedWorkflow.hooks.resolveNextBillingDate(resolveCustomDate)
handlePaymentCapturedWorkflow.hooks.resolveNextBillingDate(resolveCustomDate)
handleCycleOrderCanceledWorkflow.hooks.resolveNextBillingDate(resolveCustomDate)
expireGraceCycleWorkflow.hooks.resolveNextBillingDate(resolveCustomDate)

// 6. Personalizar payload off-session por encima de los adaptadores de pago (rama auto_charge)
generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData(async (payload, { container }) => {
  // payload incluye adapter_id, default_data, provider_id, payment_method_id, subscription, cycle, draft_order
  return {
    data: {
      ...payload.default_data,
      description: `Suscripción ${payload.subscription.id} — Ciclo #${payload.cycle.cycle_number}`,
    },
  }
})
```

Para registrar un adaptador reutilizable por procesador de pagos (ej. MercadoPago, Conekta, PayPal) importa `registerSubscriptionPaymentAdapter` desde `@zaamx/medusa-subscriptions/providers/payment` (y el adaptador built-in de Stripe en `@zaamx/medusa-subscriptions/providers/payment/stripe`). Consulta [docs/procesadores-de-pago.md](./docs/procesadores-de-pago.md) para ver los contratos completos y ejemplos.

---

## 7. Procedimiento de Backfill v1 → v2 (`migrate-legacy`)

Para entornos que ya tenían `@zaamx/medusa-subscriptions` v1 en producción:

1. Actualizar el plugin a v2.0.0 en `medusa-config.ts` (bajo `plugins:`, dejando `auto_billing_enabled: false` durante la validación).
2. Ejecutar `npx medusa db:migrate`. Cuando pregunte por eliminar tablas de links antiguos (`subscriptionmodule_subscription_customer_customer`, etc.), **no seleccionar ninguna** y presionar `Enter`.
3. Ejecutar primero en modo simulación (`dry_run: true`):

```bash
curl -X POST 'http://localhost:9000/admin/subscriptions/migrate-legacy' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{ "dry_run": true }'
```

4. Revisar el conteo devuelto (`migrated_ready`, `migrated_on_hold`, `bundles_converted`, `details`).
5. Ejecutar el backfill real (`dry_run: false`):

```bash
curl -X POST 'http://localhost:9000/admin/subscriptions/migrate-legacy' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{ "dry_run": false, "default_billing_mode": "draft_manual" }'
```

Qué realiza el backfill de forma **idempotente**:
- Crea (si no existe) el plan `legacy_4w_monday` (`week`, `4`, `fixed_weekday`, `anchor_day: 1`).
- Resuelve `customer_id` desde `public.subscriptionmodule_subscription_customer_customer` y crea los links en `subscription_customer`.
- Resuelve contexto de orden (`region_id`, `sales_channel_id`, `currency_code`, `shipping_option_id`, `shipping_address_snapshot`) usando `metadata.order_id` o la última orden no cancelada del cliente.
- Resuelve `product_id` en los items y convierte bundles v1 (`metadata.is_bundle === true` + `metadata.bundle_items`) a `item_type: "bundle"` + `item_config: { bundle_children }`.
- Las suscripciones activas con datos completos quedan `active` con `next_billing_at` calculado; las activas sin items (`no_items`) o sin contexto de orden (`missing_order_context`) pasan de forma segura a `on_hold`.
- Una segunda ejecución de `migrate-legacy` omite todas las filas migradas (`skipped_already_migrated`) sin generar duplicados.

---

## 8. Guías especializadas

- [docs/guia-operador.md](./docs/guia-operador.md) — Manual operativo paso a paso para operadores/administradores en Medusa Admin (`/app`)
- [docs/integracion-frontend.md](./docs/integracion-frontend.md) — Guía de integración para Storefront, POS Self-Service (`@zaamx/netme-pos`) y POS Admin con ejemplos JSON y tabla de errores HTTP
- [docs/procesadores-de-pago.md](./docs/procesadores-de-pago.md) — Arquitectura multi-procesador, adaptadores en `src/providers/payment/` y personalización *off-session*
- [DOC.md](./DOC.md) — Arquitectura técnica, modelos DML, máquina de estados, hooks, eventos, jobs y migraciones
