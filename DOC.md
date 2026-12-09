# @zaamx/medusa-subscriptions — Documentación Técnica (v2.0.0)

Arquitectura técnica del plugin agnóstico de suscripciones para **MedusaJS v2.14.x**.

---

## 1. Principios de Diseño

1. **Core 100% agnóstico:** El módulo `subscription` (`SUBSCRIPTION_MODULE = "subscription"`) no contiene lógica específica de clientes, MLM, bundles ni POS. Si se instala de forma aislada en una tienda Medusa vacía, funciona de extremo a extremo.
2. **Configuración por producto:** Todo `Product` estándar puede habilitarse o deshabilitarse mediante `ProductSubscriptionConfig` (1:1 vía Remote Link) y asociarse a múltiples `SubscriptionPlan` reutilizables (`global`) o exclusivos (`product`).
3. **1 suscripción por ciclo (`grouping_key`):** Al suscribir múltiples ítems en una sola llamada, el workflow agrupa los ítems por `plan_id + cadencia + ancla + start_mode + fecha` y crea una `Subscription` independiente por grupo.
4. **Draft-First limpio:** Cada ciclo genera un **Draft Order nuevo desde cero** (`status: "draft"`, `is_draft_order: true`) mediante `createOrderWorkflow`, sin clonar órdenes previas ni heredar cupones, ajustes manuales ni líneas de crédito.
5. **Precios resueltos en servidor:** El storefront/cliente nunca define `unit_price` ni `override_unit_price`. Cada borrador resuelve el precio vigente para la región y los grupos del cliente (`QueryContext`) y aplica el `pricing_mode` del plan.
6. **Idempotencia y concurrencia segura:** `SubscriptionCycle` tiene un índice único parcial `UQ_subscription_cycle_key` sobre `(subscription_id, cycle_key) WHERE deleted_at IS NULL`, y los cobros off-session envían `idempotency_key` por ciclo e intento (`${cycle_id}-attempt-${attempt_number}`).

---

## 2. Modelo de Datos (`src/modules/subscription/models/`)

### `ProductSubscriptionConfig` (`product_subscription_config`)

| Campo | Tipo | Descripción |
|---|---|---|
| `id` | `text` (PK) | Identificador único |
| `product_id` | `text` (unique) | ID del `Product` de Medusa |
| `is_subscribable` | `boolean` (default `false`) | Habilita compras recurrentes |
| `subscription_only` | `boolean` (default `false`) | Indica si solo admite compra por suscripción |
| `default_plan_id` | `text` (nullable) | Plan preseleccionado (debe pertenecer a `plans`) |
| `variant_plans` | `jsonb` (nullable) | Mapeo opcional `{ [variant_id]: plan_id[] }` que restringe planes por variante (`[]` excluye la variante; variante ausente hereda `plans`). Todo `plan_id` listado debe pertenecer a `plans`. |
| `metadata` | `jsonb` (nullable) | Metadata extensible |
| `plans` | `manyToMany` → `SubscriptionPlan` | Pivote `product_subscription_plan` |

### `SubscriptionPlan` (`subscription_plan`)

| Campo | Tipo | Descripción |
|---|---|---|
| `id` | `text` (PK) | Identificador único |
| `name` | `text` | Nombre visible del plan |
| `code` | `text` (unique) | Slug único del plan |
| `active` | `boolean` (default `true`) | Solo planes activos aceptan nuevas suscripciones |
| `scope` | `enum` | `global` \| `product` |
| `interval_unit` | `enum` | `day` \| `week` \| `month` \| `year` |
| `interval_count` | `integer` (default `1`) | Cantidad de unidades por ciclo |
| `duration_cycles` | `integer` (nullable) | Total de ciclos antes de expirar (`null` = indefinida) |
| `billing_anchor_mode` | `enum` | `relative` \| `fixed_month_day` \| `fixed_weekday` \| `fixed_year_date` \| `custom_hook` |
| `anchor_day` | `integer` (nullable) | `1..31` (`fixed_month_day` / `fixed_year_date`) o `1..7` (`fixed_weekday`, 1=Lunes..7=Domingo) |
| `anchor_month` | `integer` (nullable) | `1..12` (requerido para `fixed_year_date`) |
| `anchor_cutoff_days` | `integer` (default `0`) | Días de corte para saltar al periodo siguiente si la fecha base está cerca del ancla |
| `timezone` | `text` (default `"UTC"`) | Zona horaria IANA usada para aritmética de calendario antes de convertir a UTC |
| `pricing_mode` | `enum` | `catalog` \| `catalog_discount` \| `fixed_override` |
| `discount_pct` | `real` (nullable) | Porcentaje de descuento `0..100` (requerido si `pricing_mode = "catalog_discount"`) |
| `default_billing_mode` | `enum` | `draft_manual` \| `auto_charge` |
| `grace_days` | `integer` (default `7`) | Días de vigencia de un Draft Order antes de omitir el ciclo |
| `max_skipped_cycles` | `integer` (nullable) | Máximo de ciclos omitidos antes de pasar la suscripción a `on_hold` |
| `metadata` | `jsonb` (nullable) | Espacio libre para reglas del proyecto host |

### `Subscription` (`subscription`)

| Campo / Grupo | Detalles |
|---|---|
| Identidad y plan | `id`, `plan_id` (FK nullable → `subscription_plan`), `grouping_key` |
| Estado | `status`: `pending` \| `active` \| `pending_payment` \| `on_hold` \| `pending_cancel` \| `canceled` \| `expired` \| `failed` |
| Contexto limpio | `customer_id`, `created_by_actor_type` (`customer`\|`agent`\|`admin`), `created_by_actor_id`, `region_id`, `sales_channel_id`, `stock_location_id`, `currency_code` |
| Entrega | `shipping_option_id`, `shipping_address_id`, `shipping_address_snapshot`, `billing_address_id` |
| Facturación | `billing_mode` (`draft_manual`\|`auto_charge`), `payment_provider_id`, `payment_method_id` |
| Calendario (UTC) | `start_mode` (`immediate`\|`scheduled`), `start_at`, `trial_end_at`, `last_cycle_at`, `next_billing_at` (idx), `payment_retry_at` (idx), `end_at` (idx), `canceled_at` |
| Contadores | `completed_cycles`, `suspension_count`, `skipped_cycles_count` |
| Columnas v1 (legacy) | `interval`, `period`, `subscription_date`, `last_order_date`, `next_order_date`, `expiration_date` (retenidas como nullable para migración sin pérdida de datos) |

### `SubscriptionItem` (`subscription_item`)

| Campo | Tipo | Descripción |
|---|---|---|
| `id` | `text` (PK) | Identificador único |
| `subscription_id` | `text` (FK) | Suscripción propietaria (`cascade` delete) |
| `product_id` | `text` (nullable) | Resuelto en servidor desde el `variant_id` |
| `variant_id` | `text` | Variante de Medusa |
| `quantity` | `integer` | Cantidad recurrente |
| `item_type` | `text` (default `"standard"`) | Tipo extensible (ej. `"standard"`, `"bundle"`) |
| `item_config` | `jsonb` (nullable) | Configuración validada por hooks (ej. `{ bundle_children: [...] }`) |
| `override_unit_price` | `bigNumber` (nullable) | Precio unitario fijo (solo Admin cuando `pricing_mode = "fixed_override"`) |
| `title`, `unit_price` | `nullable` | Columnas legacy v1 retenidas para retrocompatibilidad |

### `SubscriptionCycle` (`subscription_cycle`)

- Índice único parcial **`UQ_subscription_cycle_key`** en `("subscription_id", "cycle_key") WHERE deleted_at IS NULL`.
- Formato de `cycle_key`: `${subscription_id}:c${cycle_number}:${yyyy-mm-dd}` (o `force_cycle_key` explícito).
- Estados (`CycleStatus`):
  - `creating` → registro adquirido atómicamente antes de crear el borrador
  - `draft_open` → Draft Order creado y pendiente de pago hasta `grace_expires_at`
  - `payment_authorized` → Draft Order convertido con pago autorizado (ej. flujo POS `mark-as-paid` + `convert-to-order`), `next_billing_at` ya avanzado
  - `paid` → Pago capturado (`converted_at`, `paid_at`)
  - `failed` → Reintentos de cobro agotados
  - `skipped` → Ciclo omitido al expirar `grace_days`
  - `canceled` → Orden del ciclo cancelada

### `SubscriptionPaymentRetry` (`subscription_payment_retry`)

Registra intentos dunning para `auto_charge`: `attempt_number`, `status` (`pending` | `succeeded` | `failed` | `canceled`), `scheduled_for`, `attempted_at`, `error_code`, `error_message`, `subscription_id`, `cycle_id`.

### Module Links (`src/links/`)

| Archivo | Tabla pivote | Relación |
|---|---|---|
| `product-subscription-config.ts` | `product_subscription_config_link` | `Product` ↔ `ProductSubscriptionConfig` (1:1) |
| `subscription-customer.ts` | `subscription_customer` | `Subscription` (`isList: true`) ↔ `Customer` |
| `subscription-order.ts` | `subscription_order` | `Subscription` ↔ `Order` (`isList: true`, columna extra `cycle_id`) |

---

## 3. Calendario y Modos de Inicio (`src/modules/subscription/utils/calendar.ts`)

### Modos de ancla (`billing_anchor_mode`)
- `relative`: suma `interval_count` × `interval_unit` en `plan.timezone` y convierte a UTC.
- `fixed_month_day`: alinea al día `anchor_day` del mes (si el mes tiene menos días, ajusta al último día del mes; respeta `anchor_cutoff_days`).
- `fixed_weekday`: alinea al día de la semana ISO (`1` = Lunes .. `7` = Domingo) con `anchor_cutoff_days`.
- `fixed_year_date`: alinea a `anchor_month` + `anchor_day` del año con `anchor_cutoff_days`.
- `custom_hook`: delega el cálculo al hook `resolveNextBillingDate`.

### Modos de inicio (`start_mode`)
- `immediate`: `start_at = now`. Calcula `next_billing_at` para el ciclo 2 y ejecuta `generateSubscriptionDraftWorkflow` inmediatamente para crear el Draft Order del ciclo 1 (`status` pasa a `pending_payment` si es `draft_manual`, o a `active` si es `auto_charge`).
- `scheduled`: si se pasa `start_at`, se usa esa fecha; si no, se calcula la siguiente fecha de ancla. La suscripción queda `active` con `next_billing_at = start_at` y **no** genera borrador hoy.

---

## 4. Workflows y Máquina de Estados (`src/workflows/index.ts`)

### Planes y Configuración por Producto
- `createSubscriptionPlanWorkflow` — valida unicidad de `code`, anclas, timezone y `discount_pct`.
- `updateSubscriptionPlanWorkflow` — valida merge de campos con rollback snapshot.
- `deleteSubscriptionPlanWorkflow` — soft-delete bloqueado si existen suscripciones no terminales (`pending`, `active`, `pending_payment`, `on_hold`, `pending_cancel`).
- `upsertProductSubscriptionConfigWorkflow` — crea/actualiza `ProductSubscriptionConfig`, sincroniza relación `manyToMany` con `plans` y enlaza con `Product`.

### Suscripciones y Ciclo de Vida
- `createSubscriptionsWorkflow` — valida productos (`is_subscribable`), planes asignados/activos, política de precios por actor, ejecuta hook `validateSubscriptionItems`, agrupa por `grouping_key`, crea suscripciones + items + links `subscription_customer` y, si `start_mode === "immediate"`, dispara los Draft Orders del ciclo 1 con compensación total ante fallos.
- `updateSubscriptionWorkflow` — valida ownership (si es actor `customer`), actualiza campos/dirección/envío/plan/items, ejecuta `validateSubscriptionItems` y recalcula `grouping_key`/`next_billing_at`/`end_at` si cambió el plan.
- `transitionSubscriptionStatusWorkflow` — acciones:
  - `pause`: `active → on_hold` (aplica `max_customer_suspensions` cuando el actor es `customer`).
  - `resume`: `on_hold | pending_cancel → active` (recalcula `next_billing_at` si venció y cancela retries pendientes).
  - `cancel`: inmediato (`→ canceled`) o diferido (`cancel_at_period_end: true` → `pending_cancel` con `end_at = next_billing_at`).
  - `skip_cycle`: avanza `next_billing_at` un ciclo y aumenta `skipped_cycles_count`; si alcanza `max_skipped_cycles`, mueve a `on_hold`.
- `expireSubscriptionWorkflow` — expira `active → expired` o finaliza `pending_cancel → canceled` cuando `end_at <= now`.

### Facturación Draft-First y Eventos (`src/workflows/billing/`)
1. `generateSubscriptionDraftWorkflow`:
   - `acquireSubscriptionCycleStep`: aplica Staging Lock en triggers `scheduled`/`retry` para `auto_charge`; adquiere o reutiliza fila idempotente en `subscription_cycle`.
   - `resolveSubscriptionPricingContextStep`: resuelve moneda de región, `customer.groups`, email y direcciones sanitizadas.
   - Hook `expandSubscriptionDraftItems`: permite expandir ítems especiales (ej. `item_type: "bundle"`).
   - `resolveSubscriptionPricingStep`: consulta precios vía `QueryContext` y aplica `catalog`, `catalog_discount` o `fixed_override`.
   - `createCleanDraftOrderStep`: crea Draft Order nuevo con `createOrderWorkflow` (`status: "draft"`, `is_draft_order: true`, `metadata.is_subscription = "true"`).
   - `createPaymentCollectionsStep` + `createRemoteLinkStep`: enlaza `order ↔ payment_collection` y `subscription ↔ order` (con `cycle_id`).
   - Hook `afterSubscriptionDraftCreated`: permite que plugins externos (ej. `netme-pos`) creen enlaces o metadata adicional.
   - Si `billing_mode === "auto_charge"`: Hook `beforeSubscriptionDraftConvert` (si lanza `MedusaError`, aborta antes de tocar pagos o convertir el borrador) → `resolveCustomerPaymentMethodStep` → `buildOffSessionPaymentSessionPayload` (`src/providers/payment/`) → Hook `resolveOffSessionPaymentData` (prioridad máxima si retorna objeto/payload) → `chargeAndConvertDraftStep` (crea sesión *off-session* con `idempotency_key`, autoriza, convierte Draft Order con `convertDraftOrderWorkflow` y captura si no fue auto-capturado, con compensación de reembolso/cancelación).
   - `finalizeCycleStateStep`:
     - `draft_manual`: ciclo → `draft_open` (con `grace_expires_at`), suscripción → `pending_payment`, emite `subscription.draft_created`.
     - `auto_charge`: ciclo → `paid`, incrementa `completed_cycles`, avanza `next_billing_at` (o expira si completó `duration_cycles`/`end_at`), resuelve retries pendientes y emite `subscription.draft_created` + `subscription.cycle_paid`.
2. `generateCustomerSubscriptionDraftWorkflow`: valida ownership antes de delegar en `generateSubscriptionDraftWorkflow`.
3. `convertSubscriptionDraftWorkflow`: carga el ciclo/suscripción/Draft Order, ejecuta el hook `beforeSubscriptionDraftConvert` y delega la conversión en `convertDraftOrderWorkflow.runAsStep` para que flujos manuales/POS compartan la misma guarda que `auto_charge`.
4. `handleDraftOrderConvertedWorkflow`: disparado por subscriber de `order.placed`; si el pago está `captured`/`completed` marca ciclo `paid`; si está `authorized` marca `payment_authorized` y avanza `next_billing_at` + `completed_cycles` para evitar regeneración duplicada.
5. `handlePaymentCapturedWorkflow`: disparado por subscriber de `payment.captured`; promueve `payment_authorized → paid` (o completa `draft_open` si se capturó directamente tras conversión).
6. `handleCycleOrderCanceledWorkflow`: disparado por subscriber de `order.canceled`; marca el ciclo `canceled`, revierte `completed_cycles` si aplicaba, incrementa `skipped_cycles_count` y evalúa `max_skipped_cycles`.
7. `expireGraceCycleWorkflow`: cuando un ciclo `draft_open` supera `grace_expires_at`, marca el ciclo `skipped`, elimina el Draft Order pendiente, incrementa `skipped_cycles_count` y avanza `next_billing_at` (o mueve a `on_hold` si alcanzó `max_skipped_cycles`).
8. `handleBillingFailureWorkflow`: registra reintento según `retry_intervals_hours` (`subscription → on_hold`, crea `SubscriptionPaymentRetry`) o marca fallo permanente (`subscription → failed`, `cycle → failed`, emite `subscription.payment_failed_permanently`).

---

## 5. Workflow Hooks y Eventos de Dominio

### Hooks exportados (`@zaamx/medusa-subscriptions/workflows`)

| Hook | Workflows donde se expone | Input payload | Propósito |
|---|---|---|---|
| `validateSubscriptionItems` | `createSubscriptionsWorkflow`, `updateSubscriptionWorkflow` | `{ items, plan, plans, plans_by_id, customer_id, region_id, metadata }` | Validar ítems personalizados (ej. selección de hijos en `netme-bundle`) o reglas de negocio del host. Lanzar `MedusaError` para rechazar. |
| `expandSubscriptionDraftItems` | `generateSubscriptionDraftWorkflow` | `{ items, subscription, plan, currency_code, pricing_context }` | Transformar ítems (`item_type !== "standard"`) en líneas de Draft Order (`ExpandedDraftOrderItem[]`). Si se devuelve array vacío lanza error; retornar `undefined`/`void` usa expansión estándar. |
| `afterSubscriptionDraftCreated` | `generateSubscriptionDraftWorkflow` | `{ subscription, cycle, draft_order }` | Enlazar el Draft Order recién creado con módulos externos (ej. link de atribución en POS) o notificaciones. |
| `beforeSubscriptionDraftConvert` | `generateSubscriptionDraftWorkflow` (rama `auto_charge`), `convertSubscriptionDraftWorkflow` | `{ subscription, cycle, draft_order }` | Validar reglas previas (stock, elegibilidad, etc.) antes de autorizar/capturar el pago y convertir el Draft Order en Order. Lanzar `MedusaError` aborta el cobro y la conversión. |
| `resolveNextBillingDate` | `generateSubscriptionDraftWorkflow`, `handleDraftOrderConvertedWorkflow`, `handlePaymentCapturedWorkflow`, `handleCycleOrderCanceledWorkflow`, `expireGraceCycleWorkflow` | `{ subscription, plan, base_date }` | Calcular y retornar la próxima fecha (`Date` o ISO string) cuando `plan.billing_anchor_mode === "custom_hook"`. |
| `resolveOffSessionPaymentData` | `generateSubscriptionDraftWorkflow` (rama `auto_charge`) | `{ subscription, cycle, draft_order, provider_id, payment_method_id, amount, currency_code, attempt_number, idempotency_key, customer, account_holder, adapter_id, default_data }` | Personalizar o reemplazar el payload (`{ data, context?, authorize_context? }` u objeto plano para `data`) enviado a `createPaymentSession` / `authorizePaymentSession` con precedencia sobre los adaptadores registrados. |

> [!TIP]
> Cuando `billing_anchor_mode === "custom_hook"`, registra tu handler de `resolveNextBillingDate` en **los 5 workflows** listados arriba para cubrir creación de borrador, conversión POS/checkout, captura diferida, cancelación de orden y expiración de gracia.

### Eventos emitidos (`SubscriptionWorkflowEvents`)

- `subscription.created`
- `subscription.draft_created`
- `subscription.cycle_paid`
- `subscription.cycle_authorized`
- `subscription.cycle_skipped`
- `subscription.cycle_canceled`
- `subscription.status_changed`
- `subscription.expired`
- `subscription.payment_failed_permanently`

---

## 6. Subscribers y Scheduled Jobs

### Subscribers (`src/subscribers/`)

| Archivo | Evento | Acción |
|---|---|---|
| `draft-order-converted.ts` | `order.placed` (`OrderWorkflowEvents.PLACED`) | Ejecuta `handleDraftOrderConvertedWorkflow` si existe un ciclo `draft_open` asociado |
| `payment-captured.ts` | `payment.captured` (`PaymentEvents.CAPTURED`) | Ejecuta `handlePaymentCapturedWorkflow` para promover ciclos a `paid` |
| `order-canceled.ts` | `order.canceled` (`OrderWorkflowEvents.CANCELED`) | Ejecuta `handleCycleOrderCanceledWorkflow` |

### Scheduled Jobs (`src/jobs/`)

Todos los jobs usan paginación por cursor (`id > lastId`, orden `id ASC`) para no omitir registros al mutar estados durante el recorrido:

| Job | Schedule | Qué hace |
|---|---|---|
| `process-due-subscriptions.ts` | `0 1 * * *` | Procesa suscripciones `active` con `next_billing_at <= now`. Respeta Staging Lock para `auto_charge` y delega fallos a `handleBillingFailureWorkflow`. |
| `process-expirations-and-grace.ts` | `30 1 * * *` | Fase 1: expira `active`/`pending_cancel` con `end_at <= now`. Fase 2: omite ciclos `draft_open` con `grace_expires_at <= now` vía `expireGraceCycleWorkflow`. |
| `process-payment-retries.ts` | `0 * * * *` | Reintenta suscripciones `on_hold` con `payment_retry_at <= now` (respetando Staging Lock). |

---

## 7. Staging Lock (`src/modules/subscription/utils/plugin-options.ts`)

`assertAutoBillingAllowed(options)` bloquea ejecuciones automáticas (`trigger: "scheduled" | "retry"`) cuando `billing_mode === "auto_charge"` si:
- `auto_billing_enabled !== true` (`reason: "auto_billing_disabled"`), o
- `allowed_environment` está configurado y no coincide exactamente con `process.env.APP_ENV ?? process.env.NODE_ENV` (`reason: "environment_mismatch"`).

---

## 8. Migraciones (`src/modules/subscription/migrations/`)

| Migración | Descripción |
|---|---|
| `Migration20250129183505` | Crea tablas base v1 `subscription` y `subscription_item` |
| `Migration20250329073250` | Agrega `weekly` al enum `interval` v1 |
| `Migration20261208000001` | Crea `product_subscription_config`, `subscription_plan`, `product_subscription_plan`, `subscription_cycle` (con `UQ_subscription_cycle_key`), `subscription_payment_retry`; actualiza aditivamente `subscription` y `subscription_item` preservando todas las filas v1 |
| `Migration20261209000001` | Agrega la columna aditiva `variant_plans jsonb NULL` en `product_subscription_config` para mapeo opcional de planes por variante |

---

## 9. Adaptadores Modulares de Pago (`src/providers/payment/`)

El core no importa ningún SDK de procesador de pagos y opera exclusivamente contra `Modules.PAYMENT`. Para cobros `auto_charge` *off-session*, el payload de sesión se resuelve en este orden de prioridad:

1. Hook `generateSubscriptionDraftWorkflow.hooks.resolveOffSessionPaymentData`
2. Adaptadores personalizados registrados vía `registerSubscriptionPaymentAdapter` (`@zaamx/medusa-subscriptions/providers/payment`), en orden LIFO
3. Adaptador built-in `stripePaymentAdapter` (`@zaamx/medusa-subscriptions/providers/payment/stripe`, coincide con `stripe`, `pp_stripe`, `pp_stripe_*`)
4. Adaptador genérico `defaultPaymentAdapter` (`@zaamx/medusa-subscriptions/providers/payment/default`)

Consulta los contratos completos, requisitos de `AbstractPaymentProvider` y ejemplos en [docs/procesadores-de-pago.md](./docs/procesadores-de-pago.md).

---

## 10. Guías complementarias

- [docs/guia-operador.md](./docs/guia-operador.md) — Manual operativo en Medusa Admin (`/app`)
- [docs/integracion-frontend.md](./docs/integracion-frontend.md) — Integración Storefront, POS Self-Service y POS Admin
- [docs/procesadores-de-pago.md](./docs/procesadores-de-pago.md) — Arquitectura multi-procesador y adaptadores de pago
- [USAGE.md](./USAGE.md) — Guía rápida de configuración, endpoints y backfill v1 → v2
