# Zaa Subscriptions Plugin — Usage Guide

This document explains how to install, configure, and operate the updated subscription workflow for the HCW store. The plugin creates flexible renewals that rebuild orders from stored subscription items and charge the customer every four weeks, always landing on the first Monday after each four-week block.

## Prerequisites

- Medusa v2.7.0 or later (matching the versions in `package.json`).
- PostgreSQL running and accessible to the Medusa server.
- A payment provider capable of off-session captures (Stripe by default). Each customer must complete a checkout that saves a reusable payment method.

## Installation & Build

1. **Install the plugin package** (local workspace example):

   ```bash
   yarn workspace @zaamx/medusa-subscriptions build
   ```

2. **Register the plugin** in your Medusa app’s `medusa-config.ts`:

   ```ts
   modules: [
     // ... other modules
     {
       resolve: "@zaamx/medusa-subscriptions",
       options: {},
     },
   ]
   ```

3. **Generate & run database migrations** (from the plugin workspace):

   ```bash
   yarn medusa plugin:db:generate
   yarn medusa plugin:db:migrate
   ```

   Then run migrations in the Medusa project:

   ```bash
   yarn medusa db:migrate
   ```

## Core Concepts

- **Cadence**: renewals always happen every four weeks. Each renewal date is aligned to the first Monday following the four-week window.
- **Interval**: keep this field set to `"weekly"`. We persist it for compatibility with the starter schema, but the cadence is fixed to the four-week/Monday rule.
- **Period**: number of renewal cycles you want to run before the subscription expires. For example, `period: 6` means six four-week cycles (roughly 24 weeks) and the subscription will auto-expire after the sixth Monday renewal.
- **Subscription items**: the order blueprint is stored in `subscription_item`. Renewals are re-created from this model, so no previous order cloning is required.
- **Cart linkage**: the subscription is linked to the originating cart, allowing the renewal workflow to reuse addresses, shipping, and payment context.
- **Payment provider**: Stripe is used by default. You can override the provider per subscription using `metadata.payment_provider_id`.

## Creating a Subscription (Store API)

Endpoint: `POST /store/customers/me/subscriptions`

Request requirements:

- Authenticated customer context (use `/auth/customer/emailpass` first).
- `items` array describing the products to renew.
- `metadata.cart_id` referencing the original cart (needed for renewals).
- Optional `metadata.payment_provider_id` to override the default provider.

Example:

```bash
curl -X POST 'http://localhost:9000/store/customers/me/subscriptions' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>' \
  --data-raw '{
    "interval": "weekly",  // required by the schema; cadence stays four-week Mondays
    "period": 6,             // total number of renewal cycles before expiration
    "items": [
      {
        "variant_id": "variant_01JMR4J3JDRR57WDE6GTX3QD8Z",
        "title": "Complex",
        "quantity": 1,
        "unit_price": 200,
        "metadata": {
          "thumbnail": "https://mx.hcwellness.net/wp-content/uploads/2024/07/complexgl.png",
          "description": null
        }
      }
    ],
    "metadata": {
      "cart_id": "cart_01JMX1H886GD04HQ0Q8BK76GA1",
      "payment_provider_id": "pp_stripe_stripe"
    }
  }'
```

Response:

```json
{
  "subscription": {
    "id": "01JMX1H886GD04HQ0Q8BK76GA1",
    "status": "active",
    "interval": "weekly",
    "period": 6,
    "subscription_date": "2025-07-04T14:34:07.518Z",
    "next_order_date": "2025-08-04T05:00:00.000Z",
    "expiration_date": "2025-10-27T05:00:00.000Z",
    "items": [ ... ],
    "metadata": {
      "cart_id": "cart_01JMX1H886GD04HQ0Q8BK76GA1",
      "payment_provider_id": "pp_stripe_stripe"
    }
  }
}
```

## Listing & Retrieving Subscriptions

- `GET /store/customers/me/subscriptions` – returns the authenticated customer with their subscriptions.
- `GET /store/customers/me/subscriptions/:id` – returns a specific subscription (includes items).

```bash
curl 'http://localhost:9000/store/customers/me/subscriptions' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>'
```

```bash
curl 'http://localhost:9000/store/customers/me/subscriptions/01JMX1H886GD04HQ0Q8BK76GA1' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>'
```

## Updating a Subscription

Endpoint: `PUT /store/customers/me/subscriptions/:id`

You can adjust the period, metadata, or replace the item blueprint. Pass only the fields you intend to change.

```bash
curl -X PUT 'http://localhost:9000/store/customers/me/subscriptions/01JMX1H886GD04HQ0Q8BK76GA1' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>' \
  --data-raw '{
    "period": 8,
    "items": [
      {
        "variant_id": "variant_01JMR4J3JDRR57WDE6GTX3QD8Z",
        "title": "Complex",
        "quantity": 2,
        "unit_price": 200
      }
    ],
    "metadata": {
      "cart_id": "cart_01JMX1H886GD04HQ0Q8BK76GA1",
      "note": "Double quantity for future renewals"
    }
  }'
```

Updating the period automatically recalculates `next_order_date` and `expiration_date` using the Monday alignment rule.

## Canceling a Subscription

Endpoint: `DELETE /store/customers/me/subscriptions/:id`

```bash
curl -X DELETE 'http://localhost:9000/store/customers/me/subscriptions/01JMX1H886GD04HQ0Q8BK76GA1' \
  -H 'Authorization: Bearer <customer_token>' \
  -H 'x-publishable-api-key: <publishable_key>'
```

The subscription status will transition to `canceled` and `next_order_date` is cleared.

## Renewal Workflow

Renewals are driven by the `create-subscription-order` workflow which performs the following steps:

1. Loads the subscription, linked cart, customer, and saved blueprint items.
2. Rebuilds a payment collection and payment session (default Stripe provider).
3. Creates an order using the stored items and shipping configuration.
4. Links the new order to both the payment collection and the subscription.
5. Captures the payment and advances `last_order_date` / `next_order_date`.

### Triggering Renewals Automatically

Two scheduled jobs are provided under `src/jobs`:

- `create-subscription-orders.ts` — runs daily at 01:00, finds active subscriptions with `next_order_date` today, and executes the workflow.
- `expire-subscription-orders.ts` — runs daily at 01:30, marks subscriptions whose `expiration_date` is today as `expired`.

To enable the jobs, register them in your Medusa project’s job loader (e.g., `src/jobs/index.ts`):

```ts
import createSubscriptionOrdersJob, { config as createOrdersConfig } from "@zaamx/medusa-subscriptions/src/jobs/create-subscription-orders"
import expireSubscriptionOrdersJob, { config as expireOrdersConfig } from "@zaamx/medusa-subscriptions/src/jobs/expire-subscription-orders"

export default [
  {
    handler: createSubscriptionOrdersJob,
    config: createOrdersConfig,
  },
  {
    handler: expireSubscriptionOrdersJob,
    config: expireOrdersConfig,
  },
]
```

Ensure your Medusa instance runs the scheduler (`medusa start` enables scheduled jobs by default). For local testing, you can invoke the workflow manually:

```ts
const { result } = await createSubscriptionOrderWorkflow(scope).run({
  input: { subscription },
})
```

## Payment Provider Notes

- Stripe provider ID is `pp_stripe_stripe`. If you use another provider, update `metadata.payment_provider_id` on the subscription or change the default in `create-subscription-order/index.ts`.
- Customers must have a saved payment method charged off-session. The storefront should capture a payment intent with `setup_future_usage` so the plugin can retrieve the method later.

## Error Handling & Troubleshooting

- **No cart link**: Creation requires `metadata.cart_id`; without it, the renewal workflow will throw `Subscription is not linked to a source cart`.
- **Missing payment method**: Ensure the customer has an account holder with at least one saved payment method; otherwise, the workflow raises `No saved payment method found`.
- **Metadata parsing**: Item `metadata` can be JSON or JSON strings. Invalid JSON falls back to `{ raw: <value> }` for observability.

## Summary

With the plugin configured, subscriptions renew every four weeks on Mondays, re-using the exact item blueprint defined at creation time. Keep the cart linkage and payment method context intact, schedule the provided jobs, and the workflow will handle the rest.

# Storefront Integration Guide: ZaaSubscriptions

This guide details how to integrate the subscription functionality into your storefront using the Medusa JS SDK or standard fetch requests.

## Prerequisites

- **Authenticated Customer**: All subscription endpoints require an authenticated customer session (`Authorization: Bearer <token>`).
- **Completed Cart**: Subscriptions are typically created *after* a successful partial checkout or by linking to an existing cart that contains the shipping/billing details.

## 1. Creating a Subscription

To create a subscription, you must POST to `/store/customers/me/subscriptions`.

### Payload Requirements

- **items**: Array of items to subscribe to.
- **interval**: Must be passed (e.g., `'weekly'`) to satisfy schema, though the backend enforces the 4-week Monday rule.
- **period**: Number of cycles (duration).
- **metadata.cart_id**: **CRITICAL**. You must link the subscription to the `cart_id` used for the initial transaction. The system clones address and shipping info from this cart.
- **metadata.payment_provider_id**: (Optional) e.g., `pp_stripe_stripe`.

### Example (Medusa JS SDK v2 / Custom Fetch)

```javascript
import Medusa from "@medusajs/medusa-js"
const medusa = new Medusa({ baseUrl: BACKEND_URL, maxRetries: 3 })

async function createSubscription(cartId, items, token) {
  const { auth_token } = await medusa.auth.authenticate() // Or get token from state

  const response = await fetch(`${BACKEND_URL}/store/customers/me/subscriptions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token || auth_token}`,
    },
    body: JSON.stringify({
      interval: "weekly", // Required by schema, overridden by logic
      period: 6, // 6 cycles of 4 weeks
      items: items.map(item => ({
        variant_id: item.variant_id,
        title: item.title,
        quantity: item.quantity,
        unit_price: item.unit_price,
        metadata: item.metadata
      })),
      metadata: {
        cart_id: cartId, // REQUIRED for renewal orders
        payment_provider_id: "pp_stripe_stripe"
      }
    })
  })

  return await response.json()
}
```

## 2. Updating Subscription Items

Users can change the items in their subscription (e.g., upgrade quantity, swap products) using the `PUT` endpoint.

### How it works

The `PUT` request replaces the **entire** list of items. You cannot "patch" (add one item) without sending the existing ones.

### Endpoint

`PUT /store/customers/me/subscriptions/:id`

### Example Code

```javascript
async function updateSubscriptionItems(subscriptionId, newItemsArray, token) {
  const response = await fetch(`${BACKEND_URL}/store/customers/me/subscriptions/${subscriptionId}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
    },
    body: JSON.stringify({
      items: newItemsArray // This array REPLACES the old one entirely
    })
  })

  return await response.json()
}
```

## 3. Important Notes for Frontend Devs

1. **Address Updates**: Changing a usage-address in the customer profile **does NOT** automatically update the subscription. The subscription is locked to the address in the linked `cart_id`.
2. **Pricing**: The `unit_price` sent in the `items` array is what will be charged. If you want to support price updates, you must fetch the fresh price from the backend before calling update.
3. **Validation**: Ensure `metadata` on items is serializable JSON.
