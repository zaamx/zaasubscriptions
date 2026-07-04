# Análisis y Plan de Mejoras — netme-subscriptions para GoLife

**Fecha:** 2026-07-04 · **Versión analizada:** `@zaamx/medusa-subscriptions` 0.0.5 ("container
concept", no instalado). **Objetivo:** suscripciones de productos (autoenvío) para GoLife, con
planes flexibles, amarre a productos y compatibilidad con su realidad de cobro en efectivo.

**Caso de negocio y datos:** `dbGoLife/supabase/docs/analitica/retencion-suscripciones.md`
(complemento del análisis de crecimiento). Regla de gobernanza: las reglas GoLife viven en
`dbGoLife/supabase/docs/` — este plugin se sincroniza con ellas.

---

## 1. Qué es hoy (fortalezas)

- **Modelo:** `Subscription` (status/interval/period/fechas) + `SubscriptionItem` (snapshot de
  variant/qty/precio — editable sin tocar el historial ✓). Links a customer y order.
- **Renovación completa con Stripe off-session:** account_holder → payment method guardado →
  authorize → orden (plantilla = orden original) → capture → reservas de inventario
  (best-effort) → avanza fechas. Workflows con compensación bien hechos.
- **Jobs diarios** (01:00 renovaciones con 5 reintentos, 01:30 expiraciones), rutas store con
  ownership validado y rutas admin (`process-daily`, `renew`).
- Buena documentación técnica (DOC.md/USAGE.md).

## 2. Brechas vs lo que GoLife necesita

| # | Brecha | Detalle |
|---|---|---|
| G1 | **Planes NO flexibles** | La cadencia está fija: `RENEWAL_INTERVAL_WEEKS = 4` + alineación al lunes (service.ts). `interval` (weekly/monthly/yearly) y `period` existen en el schema pero NO afectan el cálculo. No se pueden crear planes de 1 mes, 2 meses, etc. |
| G2 | **Sin catálogo de planes ni amarre a productos** | `SubscriptionItem` se arma manual desde el front; no hay entidad "plan", ni definición de qué productos/kits son suscribibles, ni validación en carrito (contrastar con netme-bundle: link módulo↔producto + hook de carrito + admin UI). |
| G3 | **Cobro = solo Stripe off-session** | GoLife factura mayormente en efectivo (MX 55% efectivo / 30% terminal; PE 82% y BO ~100% efectivo; CO el más bancarizado). El cobro automático con tarjeta guardada es inviable como única vía. |
| G4 | **Cero integración MLM** | (a) La orden de renovación **NO setea `metadata.is_subscription`** — y `medusa_to_netme` lee exactamente `o.metadata->>'is_subscription'` → el autoenvío no se reflejaría en `netme_orders` ni en reportes; (b) el ancla "próximo lunes" no corresponde a la **ventana mensual GoLife** (la calificación es por mes de corte — renovar tarde en la ventana arriesga el mes); (c) no hay noción de **objetivo QV** del plan (100 para calificar / 200 para PV al grupal). |
| G5 | **Operación incompleta** | Sin flujo de pago pendiente/dunning para efectivo; `failed` sin uso; sin pausa/skip; sin notificaciones; admin UI mínima; el precio del item es snapshot (sin refresco ante cambios de lista). |

## 3. Plan de mejoras propuesto

### E1 — Modelo de PLANES flexibles (núcleo)
Nueva entidad `SubscriptionPlan`:
```ts
{
  name, active,
  interval_unit: "week" | "month" | "golife_month",  // golife_month = ventana de corte del plan
  interval_count: number,          // 1, 2, 3… (cada N unidades)
  duration_cycles: number | null,  // null = indefinida
  anchor: "period_start" | "fixed_weekday" | "none", // GoLife: period_start
  grace_days: number,              // ventana de pago pendiente antes de skip
  discount_pct?: number,           // incentivo de campaña
  qv_target?: number               // 100 (calificación) | 200 (PV al grupal)
}
```
`Subscription.plan_id` + reescritura de `getNextOrderDate/getExpirationDate` leyendo del plan.
**Ancla GoLife (`golife_month` + `period_start`):** renovar en los **primeros días de la ventana
mensual** (los períodos viven en `netme_periods` de la misma BD) — asegura la calificación
temprana del socio, que es la palanca #1 del análisis de crecimiento (regla del mes 2).

### E2 — Amarre a productos (patrón netme-bundle)
- Link módulo `plan ↔ product` (o categoría "suscribible") + admin UI para configurarlo, igual
  que bundle configura sus hijos.
- Kits sugeridos por objetivo (ver §5.1 del análisis de crecimiento): **Kit Calificación**
  (≥100 QV, ej. Basic Nutrition Pack o 2×Nutrek), **Kit PV 200** (Family Pack), consumibles de
  hábito (Coffee Life/Nutrek/Prodairy).
- Hook/validación de carrito para crear la suscripción desde una compra normal ("convierte esta
  orden en autoenvío"), reutilizando el patrón de hooks de netme-bundle.

### E3 — Cobro flexible por método (la pieza GoLife: efectivo)
Redefinir la renovación como **pedido programado + cobro según método**:
1. El job crea la orden de renovación con **payment collection PENDIENTE** (no captura).
2. Notifica al socio y a su CEDI (WhatsApp/telefonía IA/push — conecta con el add-on de IA).
3. El cobro se completa como hoy en el POS (efectivo/terminal, `pp_system_default` +
   `payment_option`) o automático donde haya tarjeta (Stripe/MercadoPago, ya montados).
4. Estados nuevos: `pending_payment` → (pagó) `active` · (no pagó en `grace_days`) `skipped`
   ese ciclo → siguiente ciclo normal; N ciclos saltados → `canceled`.
5. **Dunning de efectivo = recordatorios, no reintentos de tarjeta** (los 5 reintentos actuales
   solo aplican al camino con tarjeta).

### E4 — Integración NetMe/MLM (obligatoria antes de instalar)
- La orden de renovación DEBE llevar `metadata.is_subscription = 'true'` (y conservar
  `week_period` fuera) → así fluye a `netme_orders.is_subscription`, a los reportes de
  actividad (columna "Autoenvío") y al análisis de retención.
- Exponer el `qv_target` del plan y validar que el kit lo cumple al crear/editar items.
- ⚠️ Las renovaciones NO deben pagarse con puntos de lealtad si el objetivo es calificar
  (los ítems `pay-loyalty` no generan CV/QV — regla del plan).

### E5 — Operación y medición
- Pausa / skip-un-ciclo / reanudar (el modelo de items editables ya lo facilita).
- Refresco opcional de precio de lista al renovar (flag por plan: snapshot vs precio vigente).
- Admin UI: catálogo de planes, suscripciones por estado, cola de pendientes de cobro por CEDI.
- Métricas por cohorte (suscrito vs no): recompra m2, calificación, permanencia — el KPI que
  justifica las campañas (ver doc de retención).

### Fases sugeridas
- **F1:** E1 (planes + ancla GoLife) + E4 (is_subscription/QV) — deja el plugin instalable.
- **F2:** E3 (pedido pendiente + cobro en CEDI) + E2 (amarre a productos/kits).
- **F3:** E5 (notificaciones vía add-on IA, admin UI completa, métricas para campañas).

## 4. Por qué vale la pena (resumen del caso)

GoLife pierde ~80% de cada generación de nuevos en el mes 2 (recompra 20–23%, bajo el baseline
ecommerce de 25–30%); el autoenvío hoy es ~0% de las órdenes. Los benchmarks de suscripción en
consumibles (retención media 67% anual, churn mensual 4–8%, Chewy Autoship = 82% del revenue)
indican que es la palanca de retención más grande disponible. Datos completos y escenarios:
`dbGoLife/supabase/docs/analitica/retencion-suscripciones.md`.
