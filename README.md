# @zaamx/medusa-subscriptions

Plugin de suscripciones recurrentes **100% agnóstico al negocio** para **MedusaJS v2** (`2.14.x`). Permite configurar suscripciones por producto, definir planes reutilizables o exclusivos con anclas de calendario flexibles, generar **Draft Orders limpios desde cero** cada ciclo, cobrar en modo **manual/POS (`draft_manual`)** o **automático off-session (`auto_charge`)**, y extender reglas mediante **Workflow Hooks** y eventos de dominio.

## Características v2.0.0

- **Agnóstico al negocio:** Sin lógica MLM, puntos, CEDIs ni dependencias duras a otros plugins. Todo comportamiento específico vive en Workflow Hooks, Subscribers o `metadata`.
- **Configuración por producto y por variante (`ProductSubscriptionConfig`):** Habilita suscripciones por producto (`is_subscribable`), modo solo suscripción (`subscription_only`), plan por defecto, múltiples planes asignados y mapeo opcional por variante (`variant_plans`, incluyendo exclusión con `[]`).
- **Anclas de calendario y zonas horarias:** Modos `relative`, `fixed_month_day` (1–31 con clamp al fin de mes), `fixed_weekday` (1–7), `fixed_year_date` y `custom_hook`, con `anchor_cutoff_days` e IANA `timezone` (almacenamiento en UTC).
- **1 suscripción por ciclo (`grouping_key`):** Productos con planes o anclas distintas se agrupan automáticamente en suscripciones independientes.
- **Inicio `immediate` o `scheduled`:** Genera el primer Draft Order al momento del alta (`immediate`) o programa la primera facturación para fecha futura (`scheduled`).
- **Draft-First limpio y precios en servidor:** Cada ciclo crea un Draft Order nuevo con precios resueltos en el servidor (`QueryContext` + `pricing_mode`: `catalog`, `catalog_discount` o `fixed_override`), sin clonar órdenes previas ni arrastrar cupones o ajustes manuales. Los endpoints Store rechazan `unit_price` y `override_unit_price`.
- **Facturación dual, Multi-Procesador y Staging Lock:** Soporta `draft_manual` (para cobro en Admin/POS/Self-Service con cualquier procesador) y `auto_charge` (off-session con reintentos dunning configurables vía `Modules.PAYMENT`, adaptadores modulares en `src/providers/payment/` sin dependencia al SDK de Stripe). Incluye **Staging Lock** (`auto_billing_enabled: false` por defecto) para impedir cobros automáticos accidentales en clones de staging/local.
- **Extensible vía Workflow Hooks, Adaptadores de Pago y Eventos:** 6 hooks tipados exportados en `@zaamx/medusa-subscriptions/workflows` (`validateSubscriptionItems`, `expandSubscriptionDraftItems`, `afterSubscriptionDraftCreated`, `beforeSubscriptionDraftConvert`, `resolveNextBillingDate` y `resolveOffSessionPaymentData`) y registro de adaptadores de pago en `@zaamx/medusa-subscriptions/providers/payment` (y `.../stripe`).
- **Medusa Admin UI:** Widget en detalle de producto (`ProductSubscriptionWidget` con soporte de `variant_plans`), catálogo CRUD de planes (`/app/subscriptions/plans`), listado y detalle de suscripciones (`/app/subscriptions`, `/app/subscriptions/:id`).
- **Migración v1 → v2 sin pérdida de datos:** Migraciones aditivas (`Migration20261208000001` y `Migration20261209000001`) + workflow idempotente `migrate-legacy` para convertir suscripciones v1 y sus paquetes legados.

## Compatibilidad y Requisitos

- `@medusajs/medusa` `2.14.2` (MedusaJS v2.14+)
- Node.js `>= 20`
- PostgreSQL
- Worker/Scheduler de Medusa activo en producción (`medusa start` o proceso `medusa worker`) para ejecutar los cron jobs diarios/horarios

## Instalación

> [!IMPORTANT]
> Registra `@zaamx/medusa-subscriptions` en el arreglo **`plugins:`** de `medusa-config.ts`, **no** en `modules:`. Al ser un plugin completo de Medusa v2 (módulo + links + workflows + rutas API + jobs + subscribers + Admin UI), cargarlo en `modules:` omitirá rutas, subscribers, jobs y extensiones de Admin.

```bash
# 1. Instalar o agregar el plugin en el proyecto Medusa host
yarn add @zaamx/medusa-subscriptions
# o en desarrollo local con yalc / Medusa CLI:
npx medusa plugin:add @zaamx/medusa-subscriptions
```

### Registro en `medusa-config.ts`

```ts
import { defineConfig } from "@medusajs/framework/utils"

export default defineConfig({
  // ...
  plugins: [
    {
      resolve: "@zaamx/medusa-subscriptions",
      options: {
        // Staging Lock: desactivado por defecto para proteger entornos clonados
        auto_billing_enabled: process.env.SUBSCRIPTIONS_BILLING_ENABLED === "true",
        allowed_environment: process.env.SUBSCRIPTIONS_ALLOWED_ENV, // ej. "production"

        // Defaults generales
        default_timezone: "UTC",
        default_billing_mode: "draft_manual", // "draft_manual" | "auto_charge"
        default_grace_days: 7,
        max_customer_suspensions: 3,

        // Schedules cron (informativos/referencia en opciones)
        billing_cron: "0 1 * * *",
        expiration_cron: "30 1 * * *",

        // Dunning para auto_charge (horas entre reintentos)
        retry_intervals_hours: [12, 12, 24, 48, 72],
      },
    },
  ],
})
```

### Migraciones

```bash
npx medusa db:migrate
```

> [!WARNING]
> Si estás actualizando desde `@zaamx/medusa-subscriptions` **v1** con datos existentes, `npx medusa db:migrate` mostrará en el paso `Syncing links...` la opción de eliminar la tabla antigua `subscriptionmodule_subscription_customer_customer`. **No la elimines** antes de ejecutar el backfill `POST /admin/subscriptions/migrate-legacy` (deja las casillas sin marcar y presiona `Enter`).

## Desarrollo local y pruebas

```bash
# Dentro de netme-subscriptions
yarn test:unit
npx tsc --noEmit
npx tsc -p src/admin/tsconfig.json --noEmit
yarn build

# Publicar localmente e instalar en un proyecto host
npx medusa plugin:build
npx medusa plugin:publish

# En el proyecto Medusa host:
npx medusa plugin:add @zaamx/medusa-subscriptions
npx medusa db:migrate
```

## Publicar nueva versión (npm)

```bash
# Actualizar version en package.json primero
npx medusa plugin:build
npm publish --access public
```

## Workflow Hooks expuestos (`@zaamx/medusa-subscriptions/workflows`)

1. `validateSubscriptionItems` (`createSubscriptionsWorkflow`, `updateSubscriptionWorkflow`) — valida ítems personalizados o reglas de negocio al crear/actualizar suscripciones.
2. `expandSubscriptionDraftItems` (`generateSubscriptionDraftWorkflow`) — expande ítems especiales en líneas del Draft Order antes de resolver precios.
3. `afterSubscriptionDraftCreated` (`generateSubscriptionDraftWorkflow`) — ejecuta acciones post-creación sobre el Draft Order recién generado (ej. links de atribución o notificaciones).
4. `beforeSubscriptionDraftConvert` (`generateSubscriptionDraftWorkflow` en modo `auto_charge` antes de autorizar/capturar pago y convertir, y `convertSubscriptionDraftWorkflow` antes de `convertDraftOrderWorkflow`) — bloquea la conversión lanzando `MedusaError` si alguna regla de stock o negocio no se cumple.
5. `resolveNextBillingDate` (`generateSubscriptionDraftWorkflow`, `handleDraftOrderConvertedWorkflow`, `handlePaymentCapturedWorkflow`, `handleCycleOrderCanceledWorkflow`, `expireGraceCycleWorkflow`) — calcula la siguiente fecha de cobro cuando `billing_anchor_mode === "custom_hook"`.
6. `resolveOffSessionPaymentData` (`generateSubscriptionDraftWorkflow` en rama `auto_charge`) — permite personalizar o sobrescribir el payload `{ data, context?, authorize_context? }` enviado a `createPaymentSession` y `authorizePaymentSession` por encima de los adaptadores de pago registrados.

## Adaptadores de pago (`@zaamx/medusa-subscriptions/providers/payment`)

- `@zaamx/medusa-subscriptions/providers/payment`: registro extensible (`registerSubscriptionPaymentAdapter`, `unregisterSubscriptionPaymentAdapter`, `listSubscriptionPaymentAdapters`, `resolveSubscriptionPaymentAdapter`, `buildOffSessionPaymentSessionPayload`).
- `@zaamx/medusa-subscriptions/providers/payment/stripe`: adaptador built-in `stripePaymentAdapter` para `@medusajs/payment-stripe` (sin dependencia al SDK de Stripe).
- `@zaamx/medusa-subscriptions/providers/payment/default`: adaptador genérico fallback `defaultPaymentAdapter`.

## Documentación

- [docs/guia-operador.md](./docs/guia-operador.md) — Manual operativo completo para administradores en Medusa Admin (`/app`): planes, productos/variantes (`variant_plans`), operación diaria, incidencias de pago, cobro manual POS y migración v1 → v2
- [docs/integracion-frontend.md](./docs/integracion-frontend.md) — Guía práctica de integración para los 3 frontends: Storefront, POS Self-Service (`@zaamx/netme-pos`) y POS Admin, con ejemplos JSON y tabla de errores HTTP
- [docs/procesadores-de-pago.md](./docs/procesadores-de-pago.md) — Arquitectura multi-procesador (`Modules.PAYMENT`), adaptadores en `src/providers/payment/`, orden de prioridad y ejemplos con `registerSubscriptionPaymentAdapter` y `resolveOffSessionPaymentData`
- [DOC.md](./DOC.md) — Arquitectura técnica, modelos DML, máquina de estados, hooks, eventos, jobs y migraciones
- [USAGE.md](./USAGE.md) — Guía de uso paso a paso, opciones de configuración, API Admin/Store, Admin UI y backfill
