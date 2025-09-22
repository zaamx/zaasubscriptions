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
- Major logic gap: the semantics of “period” conflate cadence and duration, breaking renewal logic. YEARLY intervals are not handled in date math.
- Several correctness issues (nested array return, double-creation of items, required types vs optional usage) and missing validation/observability.
- No scheduling/job to generate orders from `next_order_date`; order linking is defined but not used.
- Recommend clarifying the contract (cadence vs duration), fixing date math, adjusting APIs and service methods, adding a job/workflow to produce orders, and tightening validation/logging.

### Architecture and exports
- Module is registered with `SUBSCRIPTION_MODULE` and exposes a service via `Module(...)` in `src/modules/zaa-subscriptions/index.ts`.
- Exports are configured to point to built outputs in `.medusa/server` in `package.json`; build/dev scripts use `medusa plugin:build` and `medusa plugin:develop`. Node >= 20, Medusa 2.7.0.

### Data model
- `Subscription` has `status`, `interval`, `period`, `subscription_date`, `last_order_date`, `next_order_date`, `expiration_date`, `metadata`, and a hasMany `items`.
- `SubscriptionItem` references `variant_id`, `title`, `quantity`, `unit_price`, and `metadata`, and belongs to `Subscription`.

```5:17:src/modules/zaa-subscriptions/models/subscription.ts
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

### Migrations
- Initial migration creates `subscription` and `subscription_item`, with indexes and FK; interval check initially allowed monthly/yearly, then follow-up migration adds weekly.
- Good use of partial indexes and FK.

```5:16:src/modules/zaa-subscriptions/migrations/Migration20250129183505.ts
this.addSql(`create table if not exists "subscription" ... "interval" text check ("interval" in ('monthly', 'yearly')) ...`);
...
this.addSql(`alter table if exists "subscription_item" add constraint "subscription_item_subscription_id_foreign" foreign key ("subscription_id") references "subscription" ("id") on update cascade;`);
```

```5:9:src/modules/zaa-subscriptions/migrations/Migration20250329073250.ts
this.addSql(`alter table if exists "subscription" add constraint "subscription_interval_check" check("interval" in ('weekly', 'monthly', 'yearly'));`);
```

### Service layer
- Extends `MedusaService` to leverage generated CRUD.
- Key operations: create subscription with items, update (including items replacement), cancel/expire, compute dates, and record a new order.

Key issues:
- YEARLY not handled in date math; falls back to “month”.

```147:159:src/modules/zaa-subscriptions/service.ts
const nextOrderDate = moment(last_order_date)
  .add(
    period, 
    interval === SubscriptionInterval.WEEKLY ? 
      "week" : "month"
  )
...
return nextOrderDate.isAfter(expirationMomentDate) ? 
  null : nextOrderDate.toDate()
```

```171:176:src/modules/zaa-subscriptions/service.ts
return moment(subscription_date)
  .add(
    period,
    interval === SubscriptionInterval.WEEKLY ?
      "week" : "month"
  ).toDate()
```

- Nested array bug in `recordNewSubscriptionOrder`: returns `SubscriptionData[][]`.

```94:106:src/modules/zaa-subscriptions/service.ts
const updated = await this.updateSubscriptions({
  id,
  last_order_date: orderDate,
  next_order_date: this.getNextOrderDate({ ... })
})
return [updated]
```

- `replaceSubscriptionItems` creates items, then calls `updateSubscription` which deletes and re-creates items, causing duplicates/race and needing error-contains "already exists" fallback.

```270:295:src/modules/zaa-subscriptions/service.ts
await this.removeSubscriptionItems(subscriptionId)
const subscriptionItems = await Promise.all(
  items.map(async (item) => {
    return await this.createSubscriptionItem({ ... })
  })
)
return await this.updateSubscription(subscriptionId, {
  items: subscriptionItems
})
```

```214:231:src/modules/zaa-subscriptions/service.ts
if (data.items) {
  try {
    await this.removeSubscriptionItems(id)
    const subscriptionItems = await Promise.all(
      data.items.map(async (item) => {
        return await this.createSubscriptionItem({ ... })
      })
    )
    ...
```

- `removeSubscriptionItems` calls `updateSubscriptions` to set `items: []`; updating relational field this way may be ineffective/unnecessary after deletions.

- Console logging in service methods.

### Types and API contract
- `SubscriptionInterval` has WEEKLY, MONTHLY, YEARLY.
- `CreateSubscriptionData.items` is required by type, but service supports creating a subscription without items (treats items as optional).

```36:49:src/modules/zaa-subscriptions/types/index.ts
export type CreateSubscriptionData = {
  interval: SubscriptionInterval
  period: number
  status?: SubscriptionStatus
  subscription_date?: Date
  last_order_date?: Date
  next_order_date?: Date
  expiration_date?: Date
  items: CreateSubscriptionItemData[]
  metadata?: Record<string, unknown>
}
```

- No input validation schemas on API routes; bodies are typed but unchecked at runtime.

### API routes (Store)
- `POST /store/customers/me/subscriptions`: creates subscription via workflow; links to customer.
- `GET /store/customers/me/subscriptions`: returns `customer` with `subscriptions.*` via query graph.

```21:31:src/api/store/customers/me/subscriptions/route.ts
const { result } = await createSubscriptionWorkflow(req.scope).run({
  input: {
    customer_id,
    subscription_data: body
  }
})
res.json(result)
```

```40:51:src/api/store/customers/me/subscriptions/route.ts
const { data: [customer] } = await query.graph({
  entity: "customer",
  fields: [
    "subscriptions.*",
  ],
  filters: {
    id: [customer_id],
  },
})
res.json(customer)
```

- `GET/PUT/DELETE /store/customers/me/subscriptions/:id`: read, update, cancel. `PUT` accepts a very heavy shape for items (including nested subscription object fields), but the service ignores most of it.

### Workflow
- `create-subscription` workflow invokes a step to create subscriptions and defines remote links; currently only customer link is produced; order/cart linkage commented out.
- Compensation cancels the created subscription on failure.

```18:31:src/workflows/create-subscription/index.ts
const { subscription, linkDefs } = createSubscriptionStep({ ... })
createRemoteLinkStep(linkDefs)
return new WorkflowResponse({
  subscription: subscription
})
```

### Links
- Customer to Subscription: customer has many subscriptions.

```8:14:src/links/subscription-customer.ts
export default defineLink(
  {
    linkable: SubscriptionModule.linkable.subscription,
    isList: true
  },
  CustomerModule.linkable.customer
)
```

- Subscription to Orders: subscription has many orders (not yet used in flows).

### Admin, jobs, subscribers
- `src/admin/` exists but no UI; `jobs/` and `subscribers/` are empty; no scheduling to process `next_order_date`.

### Design concerns
- The meaning of `period` is ambiguous and conflated:
  - It’s used for both cadence (how often to bill) and duration (when to expire).
  - As implemented, a subscription created with `period = 1` and `interval = monthly` will expire after 1 month and set next order in 1 month — resulting in at most one renewal.
  - Expected: separate fields, e.g. `cadence_interval` + `cadence_count` (every N weeks/months/years), and either `end_date`, `total_cycles`, or open-ended.

### Security/validation
- Store routes require auth; customer id taken from `auth_context`.
- No input validation/serialization; no guards on who can update/cancel a subscription beyond route scoping.
- No rate limiting or idempotency keys on create.

### Observability
- Console logs instead of a structured logger.
- No metrics, no error codes, no OpenAPI docs.

### Performance
- Reasonable indexes on `next_order_date`, `expiration_date`, and `subscription_item.subscription_id`.
- No pagination on list endpoint; the GET returns the whole customer object; consider returning a typed list of subscriptions with pagination.

### Quick wins (high priority)
- Fix YEARLY handling in date helpers.
- Correct nested array return in `recordNewSubscriptionOrder`.
- Remove double-creation in `replaceSubscriptionItems` or adapt `updateSubscription` to accept final desired items list without re-creating.
- Make `CreateSubscriptionData.items` optional to match behavior, or enforce presence and simplify code paths.
- Replace console logs with framework logger; remove noisy logs from routes/services.
- Add basic runtime validation (e.g., zod/validation middleware) for POST/PUT.
- Tighten `PUT` request DTO to only needed fields (do not accept nested subscription objects in items).

### Near-term improvements
- Redesign contract:
  - Split cadence from duration: `interval` in {week, month, year}, `interval_count` number (every N intervals).
  - Optional: `end_date`, or `total_cycles`, or leave open-ended; compute `expiration_date` server-side.
  - Track `cycles_completed` to know progress.
- Update date helpers accordingly:
  - `getNextOrderDate` should add one cadence (i.e., `interval_count` units) from `last_order_date`.
  - `getExpirationDate` should derive from `start_date` + duration (or `end_date`).
- Implement a scheduler (job/cron or Medusa workflow runner) to:
  - Find subscriptions with `next_order_date <= now` and `status = active` and not expired.
  - Create carts/orders, attempt charge, link order to subscription, update `last_order_date`/`next_order_date`, transition to `failed` when payment fails.
- Use the defined subscription→order link in the order creation flow.
- Add admin endpoints to list/search/update subscriptions; optional admin UI.

### Longer-term
- Pause/resume/skip-next operations; proration rules.
- Multi-currency considerations (prices are integers but no currency field).
- Idempotency on creation and order-generation jobs.
- Tests: unit (date math, status transitions) and integration (API/workflows/migrations).
- Update `README.md` from starter to real documentation with setup, API, examples.

### Concrete code issues to address
- YEARLY ignored:

```147:154:src/modules/zaa-subscriptions/service.ts
.add(
  period, 
  interval === SubscriptionInterval.WEEKLY ? 
    "week" : "month"
)
```

```173:175:src/modules/zaa-subscriptions/service.ts
.add(
  period,
  interval === SubscriptionInterval.WEEKLY ?
    "week" : "month"
)
```

- Nested array return:

```103:106:src/modules/zaa-subscriptions/service.ts
})
return [updated]
```

- Double creation of items path:

```270:294:src/modules/zaa-subscriptions/service.ts
const subscriptionItems = await Promise.all(
  items.map(async (item) => {
    return await this.createSubscriptionItem({ ... })
  })
)
return await this.updateSubscription(subscriptionId, {
  items: subscriptionItems
})
```

- Type vs behavior mismatch (items required in type but optional in service):

```36:46:src/modules/zaa-subscriptions/types/index.ts
export type CreateSubscriptionData = {
  ...
  items: CreateSubscriptionItemData[]
  ...
}
```

### Prioritized recommendations
- Critical:
  - Add YEARLY support in date helpers; clarify cadence/duration and refactor fields.
  - Fix `recordNewSubscriptionOrder` to return the updated subscription (not nested array).
  - Remove duplicate item creation; make `updateSubscription` accept DTOs and create/delete in one place.
  - Add input validation for POST/PUT; reduce accepted payload shape.
- Important:
  - Implement a job/workflow for recurring order generation using `next_order_date`.
  - Create and persist subscription→order links within the order creation flow.
  - Replace console logs with the Medusa logger; add basic metrics.
- Helpful:
  - Update README with install/config/usage; document API.
  - Add admin list/view endpoints (and optional UI).
  - Add tests for date math and status transitions.

- Optional:
  - Replace `moment` with `date-fns` or `luxon` for lighter footprint.

- Debts/gaps:
  - Implement status FAILED transitions on payment failure.
  - Add pause/resume/skip mechanics.
  - Consider pagination/filters for list endpoints.

- Compatibility:
  - Keep migrations aligned with `SubscriptionInterval` enum (now includes weekly/monthly/yearly).

- Security:
  - Ensure store routes are strictly scoped to the authenticated customer; consider resource-based checks in `PUT/DELETE` (current routes imply `me`, but explicit guard is safer).
  - Add idempotency keys for `POST`.

- Observability:
  - Adopt structured logs and error codes; consider OpenAPI schema for routes.

- Docs:
  - Replace starter README and add example requests/responses.

In sum, the core scaffolding is solid, but you should clarify the subscription lifecycle semantics, fix the highlighted bugs, add validation and a recurring processing flow, and tighten the API contract.

### Implementation highlights (current)
- Renewal cadence now snaps to the first Monday after each four-week cycle. `next_order_date` is aligned automatically using the subscription start date and stops once the configured number of cycles has elapsed.
- Subscriptions persist their item blueprint in `subscription_item`; renewals consume these records rather than cloning the original order/cart items.
- A dedicated `create-subscription-order` workflow rebuilds payment collections, authorizes payment (Stripe by default, override with `metadata.payment_provider_id`), creates the order with subscription items, links the order to both the payment collection and subscription, then advances the subscription schedule.
- Scheduled jobs (`create-subscription-orders` at 01:00 and `expire-subscriptions` at 01:30) drive renewals and expiration processing; they page through due subscriptions to avoid long-running transactions.
- Metadata and line-item payloads tolerate serialized JSON (strings are parsed before persistence and reuse).
