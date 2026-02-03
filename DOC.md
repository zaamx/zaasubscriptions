SUBSCRIPTIONS:

1. A USER CAN HAVE MULTIPLE SUBSCRIPTIONS
2. THE CONTENT OF THE SUBSCRIPTIONS ORDER ITS FROM A CUSTOM MODEL THAT CONTAINS THE DATA AS THIS [{"idx":1,"id":"01JMX1H88YPJ2RGHNVRFVF4N5C","variant_id":"variant_01JMR4J3JDRR57WDE6GTX3QD8Z","title":"Complex","quantity":1,"unit_price":200,"metadata":"{\"thumbnail\": \"https://mx.hcwellness.net/wp-content/uploads/2024/07/complexgl.png\", \"description\": null}","subscription_id":"01JMX1H886GD04HQ0Q8BK76GA1","created_at":"2025-02-24 22:34:07.518+00","updated_at":"2025-02-24 22:34:07.518+00","deleted_at":null}]
3. WHE DONT USE A PREVIOUS ORDER FOR THE CONTENT OF THE NEW SUBSCRIPTION ORDER INSTEAD WE USE THE DESCRIBED ITEM ABOVE TO MAKE IT FLEXIBLE AND DONT DEPENDANT OF A PREVIOUS ORDER.
4. ALL THE SUSCRIPTIONS IN THE SYSTEM MUST RENEWAL THE FIRST MONDAY AFTER COMPLETE A 4 FULL WEEKS AFTER THE SUBSCRIPTION CREATION.
4.1 EXAMPLE THE SUBSCRIPTION ITS CREATED IN JULY 4, 2025. THE FIRST RENEWAL ITS ON THE MONDAY OF THE 4 WEEK AFTER THE SUBSCRIPTION CREATION
IN THIS CASE ITS ON THE MONDAY 4 AGO, 2025
4.2 THE SECOND RENEWAL PERDIOD MUST THE MONDAY 1 SEP 2025, AND THE NEXT ONE 29 SEP , AND THE NEXT ON OCT 27 2025

### Executive summary

- The plugin establishes a clean foundation: a `Subscription` model with `SubscriptionItem`s, customer linkage, basic CRUD, and a workflow to create subscriptions.
- **Implemented Logic**: The system enforces a specific renewal cadence: active subscriptions renew every 4 weeks, with the charge date aligned to the first Monday following the 4-week cycle.
- **Status**: The code fully implements the "4-week Monday" rule. Other interval types (monthly/yearly) in the schema are present for compatibility but are overridden by this logic.

### Architecture and exports

- Module is registered with `SUBSCRIPTION_MODULE` and exposes a service via `Module(...)` in `src/modules/zaa-subscriptions/index.ts`.
- Exports are configured to point to built outputs in `.medusa/server` in `package.json`.

### Data model

- `Subscription` has `status`, `interval`, `period`, `subscription_date`, `last_order_date`, `next_order_date`, `expiration_date`, `metadata`, and a hasMany `items`.
- `SubscriptionItem` references `variant_id`, `title`, `quantity`, `unit_price`, and `metadata`, and belongs to `Subscription`.

```ts
const Subscription = model.define("subscription", {
  id: model.id().primaryKey(),
  status: model.enum(SubscriptionStatus)
    .default(SubscriptionStatus.ACTIVE),
  interval: model.enum(SubscriptionInterval),
  period: model.number(),
  subscription_date: model.dateTime(),
  last_order_date: model.dateTime(),
  next_order_date: model.dateTime().index().nullable(),
  expiration_date: model.dateTime().index(),
  metadata: model.json().nullable(),
  items: model.hasMany(() => SubscriptionItem)
})
```

### Service layer

- Extends `MedusaService` to leverage generated CRUD.
- Key operations: create subscription with items, update, cancel/expire, compute dates, and record a new order.

#### Date Calculation Logic

The core logic resides in `getNextOrderDate` and `getExpirationDate` within `src/modules/zaa-subscriptions/service.ts`.

- **Next Order Date**: Adds 4 weeks to the `last_order_date` and then aligns forward to the next Monday.
- **Expiration Date**: Calculated based on the `period` (number of cycles) * 4 weeks, aligned to the next Monday.

### API routes (Store)

- `POST /store/customers/me/subscriptions`: creates subscription via workflow; links to customer.
- `GET /store/customers/me/subscriptions`: returns `customer` with `subscriptions.*` via query graph.
- `GET/PUT/DELETE /store/customers/me/subscriptions/:id`: read, update, cancel.

### Workflow

- `create-subscription` workflow invokes a step to create subscriptions and defines remote links.
- `create-subscription-order` workflow handles the renewal process: re-authorizes payment, creates a new order from `SubscriptionItems`, and advances the subscription dates.

### Jobs

- `create-subscription-orders`: Runs daily at 01:00 AM. Finds subscriptions where `next_order_date` is today and runs the renewal workflow.
- `expire-subscription-orders`: Runs daily at 01:30 AM. Marks subscriptions as `expired` if `expiration_date` is reached.

### Usage Notes

- **Interval Field**: The `interval` field (weekly/monthly/yearly) is required by the schema but **ignored** for date calculation purposes. The 4-week logic is hardcoded.
- **Period Field**: Defines the *duration* of the subscription in terms of cycles (e.g., `period: 6` means 6 cycles of 4 weeks).
