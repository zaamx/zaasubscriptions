# @zaamx/medusa-subscriptions — Documentación técnica

Plugin de suscripciones recurrentes para Medusa v2. Gestiona el ciclo de vida completo: creación, renovación automática (cobro off-session con Stripe), reservas de inventario y expiración.

---

## Reglas de negocio

1. Cada suscripción renueva cada **4 semanas exactas**.
2. La fecha de renovación siempre se alinea al **primer lunes** después de completar el ciclo de 4 semanas.
3. El campo `interval` (weekly/monthly/yearly) está en el schema por compatibilidad pero **no afecta el cálculo**. La cadencia es fija: 4 semanas + lunes.
4. El `period` define cuántos ciclos dura la suscripción antes de expirar. Ejemplo: `period: 6` = 6 renovaciones (≈ 24 semanas).
5. El contenido de las órdenes de renovación se toma del modelo `SubscriptionItem`, **no** de la orden original. Esto permite modificar los items sin afectar el historial.
6. El contexto de la renovación (región, dirección, shipping, moneda) se toma de la **orden original** referenciada en `metadata.order_id`.
7. El cobro usa el método de pago guardado del cliente en Stripe (`account_holder`), sin intervención del usuario.

---

## Modelo de datos

### `Subscription`

```ts
const Subscription = model.define("subscription", {
  id: model.id().primaryKey(),
  status: model.enum(SubscriptionStatus).default(SubscriptionStatus.ACTIVE),
  interval: model.enum(SubscriptionInterval),  // weekly | monthly | yearly (solo schema)
  period: model.number(),                        // número de ciclos antes de expirar
  subscription_date: model.dateTime(),           // fecha de creación
  last_order_date: model.dateTime(),             // fecha del último cobro
  next_order_date: model.dateTime().index().nullable(), // próxima renovación
  expiration_date: model.dateTime().index(),     // fin de la suscripción
  metadata: model.json().nullable(),             // { order_id, payment_provider_id, ... }
  items: model.hasMany(() => SubscriptionItem)
})
```

### `SubscriptionItem`

```ts
const SubscriptionItem = model.define("subscription_item", {
  id: model.id().primaryKey(),
  variant_id: model.text(),
  title: model.text(),
  quantity: model.number(),
  unit_price: model.number(),
  metadata: model.json().nullable(),
  subscription: model.belongsTo(() => Subscription, { mappedBy: "items" })
})
```

### Links de módulo

| Link | Tipo | Uso |
|------|------|-----|
| `subscription → customer` | N:1 (isList) | Un customer puede tener varias suscripciones |
| `subscription → order` | 1:N | Cada renovación crea una orden vinculada |

> **Nota:** El link `subscription → cart` existe en el schema pero ya no se usa en el flujo de renovación. Se conserva por retrocompatibilidad.

### Status posibles

| Valor | Significado |
|-------|-------------|
| `active` | Suscripción vigente, renovación pendiente |
| `canceled` | Cancelada por el cliente o por error |
| `expired` | Ciclo de renovaciones completado |
| `failed` | Reservado (no se asigna automáticamente aún) |

---

## Lógica de fechas (`service.ts`)

```
RENEWAL_INTERVAL_WEEKS = 4

getNextOrderDate(last_order_date, expiration_date):
  base = last_order_date + 4 semanas
  nextMonday = alinear al siguiente lunes
  si nextMonday > expiration_date → null (ya no renueva)
  sino → nextMonday

getExpirationDate(subscription_date, period):
  base = subscription_date + (period × 4 semanas)
  → alinear al siguiente lunes
```

---

## Arquitectura — Workflows

### `create-subscription`

Crea la suscripción y sus items. Vincula el customer al subscription via `createRemoteLinkStep`.

**Input:** `{ customer_id, subscription_data: CreateSubscriptionData }`

**Pasos:**
1. `createSubscriptionStep` → crea Subscription + SubscriptionItems, prepara links
2. `createRemoteLinkStep` → registra `subscription → customer`

### `create-subscription-order` (renovación)

Orquesta el cobro y creación de la orden de renovación.

**Input:** `{ subscription_id: string }`

**Pasos en orden:**

| # | Step | Qué hace |
|---|------|----------|
| 1 | `useQueryGraphStep` | Fetch subscription con items |
| 2 | `transform` | Extrae `order_id` de `metadata` |
| 3 | `useQueryGraphStep` (fetch-original-order) | Fetch orden original con direcciones y shipping |
| 4 | `getCustomerAccountHolderStep` | JOIN en `customer_account_holder` → `account_holder` con Stripe Customer ID |
| 5 | `createPaymentCollectionsStep` | Nueva payment collection (items + shipping del orden original) |
| 6 | `getPaymentMethodStep` | `listPaymentMethods` con `{ data: { id: stripeCustomerId } }` |
| 7 | `createPaymentSessionsWorkflow` | Sesión off-session con el payment method guardado |
| 8 | `authorizePaymentSessionStep` | Autoriza el cobro en Stripe |
| 9 | `createSubscriptionOrderStep` | Crea orden usando datos de la orden original como plantilla |
| 10 | `createRemoteLinkStep` | Links: `order ↔ payment_collection`, `subscription ↔ order` |
| 11 | `capturePaymentStep` | Captura el pago |
| 12 | `reserveSubscriptionInventoryStep` | Reservas de inventario (best-effort, no revierte el workflow) |
| 13 | `updateSubscriptionStep` | Avanza `last_order_date` y `next_order_date` |

**Compensación (rollback):**
- Si la orden falla → se cancela
- Si el payment session falla → se revierte la payment collection
- Si las reservas de inventario fallan → se loguea pero **no revierte** (best-effort)

### `renew-subscription` (renovación con validación de ownership)

Wrapper para renovación desde el storefront. Valida que la suscripción pertenece al customer autenticado antes de ejecutar `create-subscription-order`.

**Input:** `{ subscription_id, customer_id }`

**Pasos:**
1. `validateSubscriptionOwnershipStep` → verifica el link `subscription → customer`
2. `runCreateSubscriptionOrderStep` → ejecuta `create-subscription-order`

---

## API Routes

### Store (requieren customer autenticado)

| Método | Ruta | Workflow / Acción |
|--------|------|-------------------|
| `POST` | `/store/customers/me/subscriptions` | `create-subscription` |
| `GET` | `/store/customers/me/subscriptions` | `query.graph` customer con subscriptions |
| `GET` | `/store/customers/me/subscriptions/:id` | `getSubscription` + ownership check |
| `PUT` | `/store/customers/me/subscriptions/:id` | `updateSubscription` + ownership check |
| `DELETE` | `/store/customers/me/subscriptions/:id` | `cancelSubscriptions` + ownership check |
| `POST` | `/store/customers/me/subscriptions/:id/renew` | `renew-subscription` (valida ownership) |

### Admin (requieren admin autenticado)

| Método | Ruta | Qué hace |
|--------|------|----------|
| `POST` | `/admin/subscriptions/:id/renew` | Renueva cualquier suscripción |
| `POST` | `/admin/subscriptions/process-daily` | Procesa todas las renovaciones del día actual |

---

## Jobs (cron)

| Job | Schedule | Qué hace |
|-----|----------|----------|
| `create-subscription-orders` | `0 1 * * *` (01:00 AM UTC) | Busca activas con `next_order_date = hoy`, ejecuta renovación. Hasta 5 reintentos con 1 día de espera entre cada uno |
| `expire-subscriptions` | `30 1 * * *` (01:30 AM UTC) | Marca como `expired` las que tienen `expiration_date = hoy` |

> Los jobs solo corren si el servidor Medusa tiene el **worker activo**.
> Con `medusa start` el scheduler está habilitado por defecto.
> En deployments separados usar `medusa worker`.

---

## Resolución del account_holder

El `account_holder` es un link cross-módulo (Payment module ↔ Customer module). `query.graph({ entity: "customer" })` falla porque el `CustomerModuleService` lo trata como relación ORM y no lo tiene.

**Solución implementada:** JOIN directo con Knex en las tablas del link:

```sql
SELECT ah.id, ah.provider_id, ah.data
FROM account_holder ah
JOIN customer_account_holder cah ON cah.account_holder_id = ah.id
WHERE cah.customer_id = $1
  AND cah.deleted_at IS NULL
  AND ah.deleted_at IS NULL
LIMIT 1
```

El `ah.data.id` es el Stripe Customer ID (`cus_xxx`) que se pasa a `listPaymentMethods`.

---

## Reservas de inventario

El step `reserveSubscriptionInventoryStep` es **best-effort**:

1. Resuelve el `stock_location` siguiendo la cadena: `shipping_option → service_zone → fulfillment_set → stock_location`
2. Si no encuentra location por shipping_option, usa la primera location disponible
3. Crea reservas vía `IInventoryService.createReservationItems`
4. Si cualquier paso falla, loguea un warning pero **no revierte el workflow** — la orden sigue válida y el admin puede allocate manualmente

---

## Migraciones

| Migración | Cambio |
|-----------|--------|
| `Migration20250129183505` | Crea tablas `subscription` y `subscription_item` |
| `Migration20250329073250` | Agrega `weekly` al enum de `interval` |
