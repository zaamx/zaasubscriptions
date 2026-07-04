# @zaamx/medusa-subscriptions — Guía de uso

## Prerequisitos

- Medusa v2.7.0 o superior
- PostgreSQL
- Stripe configurado con soporte de pagos off-session (`setup_future_usage`)
- El servidor Medusa debe correr con el **worker activo** para que los cron jobs funcionen

---

## Instalación

```bash
# En el proyecto Medusa principal
npx medusa plugin:add @zaamx/medusa-subscriptions
npx medusa db:migrate
```

Registrar en `medusa-config.ts`:

```ts
modules: [
  {
    resolve: "@zaamx/medusa-subscriptions",
    options: {},
  },
]
```

---

## Conceptos clave

| Concepto | Descripción |
|----------|-------------|
| **Cadencia** | Siempre cada 4 semanas, fecha alineada al lunes siguiente |
| **`interval`** | Requerido por el schema (`"weekly"`), pero el backend ignora su valor. Usa siempre `"weekly"` |
| **`period`** | Número de ciclos antes de expirar. Ej: `6` = 6 renovaciones ≈ 24 semanas |
| **`items`** | Blueprint de productos almacenado en `SubscriptionItem`. Las renovaciones usan estos items, no la orden original |
| **`metadata.order_id`** | ID de la orden original del checkout. El workflow de renovación usa esta orden para reutilizar región, dirección, shipping y moneda |
| **Payment provider** | Stripe por defecto (`pp_stripe_stripe`). Sobreescribir con `metadata.payment_provider_id` |

---

## Endpoints Store

Todos requieren customer autenticado (`Authorization: Bearer <token>` + `x-publishable-api-key`).

### Crear suscripción

`POST /store/customers/me/subscriptions`

```bash
curl -X POST 'http://localhost:9000/store/customers/me/subscriptions' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <key>' \
  -d '{
    "interval": "weekly",
    "period": 6,
    "items": [
      {
        "variant_id": "variant_01JMR4J3JDRR57WDE6GTX3QD8Z",
        "title": "Complex",
        "quantity": 1,
        "unit_price": 200,
        "metadata": {
          "thumbnail": "https://example.com/img.png"
        }
      }
    ],
    "metadata": {
      "order_id": "order_01JMX1H886GD04HQ0Q8BK76GA1"
    }
  }'
```

> `metadata.order_id` es el ID de la orden completada en el checkout. El workflow de renovación usa esa orden como plantilla (región, dirección, shipping, moneda). **Sin este campo, las renovaciones fallarán.**

Respuesta:

```json
{
  "subscription": {
    "id": "01JMX1H886GD04HQ0Q8BK76GA1",
    "status": "active",
    "interval": "weekly",
    "period": 6,
    "subscription_date": "2025-07-04T14:34:07.518Z",
    "next_order_date": "2025-08-04T06:00:00.000Z",
    "expiration_date": "2025-10-27T06:00:00.000Z",
    "items": [...],
    "metadata": { "order_id": "order_01JMX1H886GD04HQ0Q8BK76GA1" }
  }
}
```

---

### Listar suscripciones del customer

`GET /store/customers/me/subscriptions`

```bash
curl 'http://localhost:9000/store/customers/me/subscriptions' \
  -H 'Authorization: Bearer <token>' \
  -H 'x-publishable-api-key: <key>'
```

Respuesta: objeto `customer` con `subscriptions` anidadas.

---

### Obtener suscripción por ID

`GET /store/customers/me/subscriptions/:id`

Solo accesible si la suscripción pertenece al customer autenticado (validación de ownership). Retorna `403` si no.

```bash
curl 'http://localhost:9000/store/customers/me/subscriptions/01JMX...' \
  -H 'Authorization: Bearer <token>' \
  -H 'x-publishable-api-key: <key>'
```

---

### Actualizar suscripción

`PUT /store/customers/me/subscriptions/:id`

Permite cambiar `period`, `metadata` o reemplazar el listado de items (se reemplaza completo, no es patch). Validación de ownership incluida.

```bash
curl -X PUT 'http://localhost:9000/store/customers/me/subscriptions/01JMX...' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -H 'x-publishable-api-key: <key>' \
  -d '{
    "period": 8,
    "items": [
      {
        "variant_id": "variant_01JMR4J3JDRR57WDE6GTX3QD8Z",
        "title": "Complex",
        "quantity": 2,
        "unit_price": 200
      }
    ]
  }'
```

---

### Cancelar suscripción

`DELETE /store/customers/me/subscriptions/:id`

Transiciona a `canceled` y limpia `next_order_date`. Validación de ownership incluida.

```bash
curl -X DELETE 'http://localhost:9000/store/customers/me/subscriptions/01JMX...' \
  -H 'Authorization: Bearer <token>' \
  -H 'x-publishable-api-key: <key>'
```

---

### Renovar manualmente (cliente)

`POST /store/customers/me/subscriptions/:id/renew`

Permite al cliente disparar una renovación inmediata de su suscripción. Valida ownership y ejecuta el workflow completo (cobro + orden + inventario).

```bash
curl -X POST 'http://localhost:9000/store/customers/me/subscriptions/01JMX.../renew' \
  -H 'Authorization: Bearer <token>' \
  -H 'x-publishable-api-key: <key>'
```

Respuesta:

```json
{
  "order": {
    "id": "order_01KRHFRJYWD1...",
    "status": "pending",
    ...
  }
}
```

---

## Endpoints Admin

Requieren admin autenticado (`Authorization: Bearer <admin_token>`).

### Renovar suscripción específica

`POST /admin/subscriptions/:id/renew`

Renueva cualquier suscripción sin validar ownership. Útil para procesar manualmente las del backlog.

```bash
curl -X POST 'http://localhost:9000/admin/subscriptions/01JMX.../renew' \
  -H 'Authorization: Bearer <admin_token>'
```

Respuesta:

```json
{
  "order": { "id": "order_01KRH...", ... }
}
```

---

### Procesar renovaciones del día

`POST /admin/subscriptions/process-daily`

Busca todas las suscripciones activas con `next_order_date = hoy` y ejecuta el workflow de renovación para cada una. Equivalente manual al cron job de las 01:00 AM.

```bash
curl -X POST 'http://localhost:9000/admin/subscriptions/process-daily' \
  -H 'Authorization: Bearer <admin_token>'
```

Respuesta:

```json
{
  "processed": 28,
  "succeeded": 26,
  "failed_count": 2,
  "failed": [
    {
      "subscription_id": "01KNJ...",
      "error": "No saved payment method found for provider pp_stripe_stripe"
    }
  ]
}
```

---

## Flujo de renovación automática (cron)

```
01:00 AM UTC — create-subscription-orders
  → Busca activas con next_order_date = hoy
  → Para cada una ejecuta create-subscription-order workflow:
      1. Lee subscription + items de la BD
      2. Lee orden original (metadata.order_id) → región, dirección, shipping
      3. Resuelve account_holder del customer (JOIN en customer_account_holder)
      4. Obtiene el payment method guardado en Stripe
      5. Crea payment collection + sesión off-session
      6. Autoriza el cobro
      7. Crea la orden de renovación
      8. Vincula orden ↔ payment_collection y subscription ↔ order
      9. Captura el pago
     10. Crea reservas de inventario (best-effort)
     11. Avanza last_order_date y next_order_date
  → Si falla: reintenta hasta 5 veces, 1 día de espera entre reintentos

01:30 AM UTC — expire-subscriptions
  → Busca activas con expiration_date = hoy
  → Las marca como expired
```

---

## Configuración del worker (producción)

Los cron jobs requieren que el proceso worker esté activo:

```bash
# Opción 1: API + scheduler en el mismo proceso
medusa start

# Opción 2: Procesos separados
medusa develop          # API
medusa worker           # worker + scheduler en proceso aparte
```

En Railway, Render, ECS u otras plataformas: crear un segundo proceso/servicio con el comando `medusa worker`.

---

## Integración en el storefront

### Requisitos previos del checkout

Para que la renovación funcione, el cliente debe:

1. Completar un checkout con Stripe donde el pago tenga `setup_future_usage: "off_session"`. Esto guarda el método de pago para cobros futuros sin intervención del usuario.
2. La orden resultante debe pasarse como `metadata.order_id` al crear la suscripción.

### Ejemplo de creación de suscripción post-checkout

```javascript
// Después de completar el checkout y obtener el order_id
async function createSubscription({ orderId, items, token, publishableKey }) {
  const response = await fetch('/store/customers/me/subscriptions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      'x-publishable-api-key': publishableKey,
    },
    body: JSON.stringify({
      interval: 'weekly',
      period: 6,
      items: items.map(item => ({
        variant_id: item.variant_id,
        title: item.title,
        quantity: item.quantity,
        unit_price: item.unit_price,
        metadata: item.metadata ?? null,
      })),
      metadata: {
        order_id: orderId,  // REQUERIDO para renovaciones
      },
    }),
  })
  return response.json()
}
```

### Actualizar items (reemplaza el array completo)

```javascript
async function updateSubscriptionItems(subscriptionId, newItems, token, publishableKey) {
  const response = await fetch(
    `/store/customers/me/subscriptions/${subscriptionId}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'x-publishable-api-key': publishableKey,
      },
      body: JSON.stringify({ items: newItems }),
    }
  )
  return response.json()
}
```

---

## Errores comunes

| Error | Causa | Solución |
|-------|-------|----------|
| `[workflow:2] Subscription has no original order reference in metadata.order_id` | La suscripción se creó sin `metadata.order_id` | Pasar `order_id` al crear la suscripción |
| `[workflow:3] Orden original no encontrada en BD` | El `order_id` en metadata no existe | Verificar que la orden existe en la BD |
| `[workflow:5] Customer no tiene account_holder` | El cliente no completó un checkout con Stripe off-session | El cliente debe comprar primero con `setup_future_usage: "off_session"` |
| `No saved payment method found for provider pp_stripe_stripe` | El cliente no tiene tarjeta guardada en Stripe | Verificar que el customer tiene un `account_holder` con payment methods en Stripe |
| `Subscription does not belong to this customer` | Intento de acceso a suscripción ajena | Error de autorización — 403 |
| `⚠️ Error al crear reservas` (log warning) | Fallo en reservas de inventario | La orden se crea igual. El admin puede hacer allocate manual desde el dashboard |

---

## Notas para el equipo de frontend

1. **`order_id` en metadata es obligatorio** para que funcionen las renovaciones. El campo `cart_id` que existía antes ya no se usa.
2. El `unit_price` de los `items` es el precio que se cobrará en cada renovación. Si los precios cambian, actualizar la suscripción con `PUT`.
3. Las direcciones de envío de las renovaciones vienen de la orden original. Si el cliente cambia su dirección en el perfil, no afecta las renovaciones activas.
4. El `period` es el número de renovaciones, no semanas. `period: 6` = 6 lunes = aproximadamente 6 meses.
5. La cancelación con `DELETE` es inmediata e irreversible desde el API.
