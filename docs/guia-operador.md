# Manual del Operador — Suscripciones en Medusa Admin

Guía operativa completa para administrar planes de suscripción, configurar productos (simples, multivariante y paquetes) y operar suscripciones en el día a día desde **Medusa Admin (`/app`)**.

---

## Tabla de contenidos

1. [Conceptos clave](#1-conceptos-clave)
2. [Gestionar planes de suscripción (`/app/subscriptions/plans`)](#2-gestionar-planes-de-suscripción-appsubscriptionsplans)
3. [Configurar productos y variantes (`ProductSubscriptionWidget`)](#3-configurar-productos-y-variantes-productsubscriptionwidget)
4. [Operación diaria de suscripciones (`/app/subscriptions` y `/app/subscriptions/:id`)](#4-operación-diaria-de-suscripciones-appsubscriptions-y-appsubscriptionsid)
5. [Ciclos, reintentos de pago y resolución de incidencias](#5-ciclos-reintentos-de-pago-y-resolución-de-incidencias)
6. [Cobro manual en POS (`draft_manual`)](#6-cobro-manual-en-pos-draft_manual)
7. [Migración desde v1 (`migrate-legacy`)](#7-migración-desde-v1-migrate-legacy)

---

## 1. Conceptos clave

Antes de configurar planes o atender suscripciones, ten presentes estos cinco principios del sistema:

### Planes vs Configuración por producto vs `variant_plans`
- **Plan de suscripción (`SubscriptionPlan`):** Define *cada cuánto* se cobra (`interval_unit`, `interval_count`), *qué día* cae el cobro (`billing_anchor_mode`), *cómo* se calcula el precio (`pricing_mode`), el modo de facturación por defecto (`default_billing_mode`) y las reglas de gracia/omisiones (`grace_days`, `max_skipped_cycles`). Un plan puede ser reutilizable en muchos productos (`scope: "global"`) o etiquetado para un producto específico (`scope: "product"`).
- **Configuración por producto (`ProductSubscriptionConfig`):** Se configura en el detalle de cada producto dentro del widget **Subscriptions**. Decide si el producto admite suscripciones (`Subscribable`), si solo se vende por suscripción (`Subscription Only`), qué planes tiene asignados (`Assigned Plans`) y cuál es su plan sugerido (`Default Plan`).
- **Planes por variante (`variant_plans`):** Es un mapeo opcional dentro del mismo producto que restringe qué subconjunto de los planes del producto aplica a cada variante.
  - Si una variante **no está restringida**, hereda todos los planes asignados al producto.
  - Si una variante **está restringida a ciertos planes** (ej. `["plan_anual"]`), solo se pueden crear suscripciones con esos planes para esa variante.
  - Si una variante **está restringida con 0 planes** (`[]`), esa variante queda excluida (**No suscribible**).

### 1 suscripción por ciclo (`grouping_key`)
Si un cliente se suscribe en una misma operación a dos productos con planes o fechas distintas (por ejemplo, uno con plan *Mensual Día 5* y otro con plan *Cada 30 días*), el sistema agrupa automáticamente por `grouping_key` (plan + cadencia + ancla + zona horaria + modo/fecha de inicio) y crea **una suscripción independiente por cada grupo**. Los productos que comparten exactamente el mismo plan y calendario conviven en una sola suscripción y generan un único Draft Order por ciclo.

### Draft-First limpio (sin clonar órdenes previas)
En cada ciclo, el sistema construye un **Draft Order nuevo desde cero** (`status: "draft"`, `is_draft_order: true`, `metadata.is_subscription = "true"`):
- Nunca clona una orden anterior ni arrastra cupones viejos, notas o ajustes manuales.
- Resuelve el precio vigente en servidor según la región, moneda y grupos de cliente actuales, aplicando el `pricing_mode` del plan.
- Cada ciclo tiene una llave única (`cycle_key`, con formato `<subscription_id>:c<cycle_number>:<yyyy-mm-dd>`) que impide generar borradores duplicados si un cron o un operador ejecuta la acción dos veces.

### `draft_manual` vs `auto_charge`
| Modo | Etiqueta en Admin UI | Cómo funciona |
|---|---|---|
| `draft_manual` | **Draft (Manual)** | Genera el Draft Order con su `PaymentCollection` y pasa la suscripción a **Pending Payment**. Queda pendiente de cobro en Admin, POS o Self-Service hasta `grace_days`. |
| `auto_charge` | **Auto Charge** | Genera el Draft Order, valida reglas previas, intenta cobrar automáticamente *off-session* con la tarjeta guardada del cliente, convierte el Draft Order en Order y captura el pago. Si el cobro falla en procesos automáticos, pasa a **On Hold** y programa reintentos (`payment_retries`). |

### Staging Lock (protección contra cobros automáticos accidentales)
Por seguridad, el plugin arranca con **`auto_billing_enabled: false`** por defecto. Mientras el Staging Lock esté activo:
- Los procesos automáticos (`process-due-subscriptions` y `process-payment-retries`, y también `POST /admin/subscriptions/process-due`) **omiten** cualquier suscripción `auto_charge` (no tocan Stripe ni ningún procesador de pago).
- Las suscripciones en modo `draft_manual` **sí** siguen generando sus Draft Orders normalmente para pruebas en staging/local.
- Para permitir cobros automáticos en producción, el equipo técnico debe activar `auto_billing_enabled: true` (y opcionalmente `allowed_environment: "production"`) en `medusa-config.ts`.

---

## 2. Gestionar planes de suscripción (`/app/subscriptions/plans`)

En la barra lateral de Medusa Admin entra a **Subscription Plans** (o desde **Subscriptions** haz clic en el botón **Manage Plans**).

### Vista de catálogo
- **Filtros:** selector de estado (`All statuses`, `Active only`, `Inactive only`) y búsqueda por nombre o código (`Search by name or code...`).
- **Columnas:** `Plan` (nombre, badge de `code`, badge `Product` si `scope = "product"`, y `timezone`), `Interval` (cadencia y duración), `Anchor` (modo de ancla y días de corte), `Pricing`, `Billing Mode`, `Grace / Skips` y `Status`.
- **Acciones por fila (menú `...`):**
  - **Edit** (también abres el panel haciendo clic en cualquier fila): abre el drawer lateral para editar los parámetros del plan.
  - **Archive / Activate**: cambia el campo `active` del plan. Los planes inactivos (`Inactive`) no pueden usarse para nuevas suscripciones ni aparecen en el Storefront, pero las suscripciones existentes siguen funcionando.
  - **Delete**: eliminación lógica (*soft-delete*). **Bloqueada** si existen suscripciones no terminales (`pending`, `active`, `pending_payment`, `on_hold`, `pending_cancel`) que referencian el plan; en ese caso usa **Archive** en lugar de **Delete**.

### Crear un plan nuevo (`Create Plan`)
Haz clic en **Create Plan** (esquina superior derecha) para abrir el modal **Create Subscription Plan**. Los campos están agrupados en tres secciones:

#### A. General
| Campo | Obligatorio | Descripción |
|---|---|---|
| **Name** | Sí | Nombre visible del plan (ej. `Mensual Día 5`). |
| **Code** | Sí | Identificador único tipo slug (ej. `monthly_day_5`). No puede repetirse con otro plan. |
| **Scope** | No (default `Global`) | `Global` (reutilizable en todo el catálogo) o `Product` (etiquetado como exclusivo de producto). |
| **Active** | No (default encendido) | Si se desactiva, no acepta nuevas suscripciones. |

#### B. Cadence & Billing Anchor
| Campo | Obligatorio | Descripción |
|---|---|---|
| **Interval Unit** | Sí | `Day`, `Week`, `Month` o `Year`. |
| **Interval Count** | Sí (entero `>= 1`) | Cada cuántas unidades se cobra (ej. `1` mes, `4` semanas, `30` días, `6` meses). |
| **Duration Cycles** | No | Número total de ciclos antes de que la suscripción pase a `Expired`. Déjalo vacío (`Unlimited`) para suscripciones indefinidas. |
| **Billing Anchor Mode** | Sí | Cómo se calcula la fecha de cada cobro (ver tabla de modos abajo). |
| **Timezone** | Sí (default `UTC`) | Zona horaria IANA usada para el cálculo de calendario (ej. `America/Mexico_City`, `America/New_York`, `UTC`). Todas las fechas se almacenan internamente en UTC. |
| **Anchor Month** | Solo en `fixed_year_date` | Mes del año (`January (1)` a `December (12)`). |
| **Anchor Day / Anchor Weekday** | Según modo | `1–31` para `fixed_month_day` y `fixed_year_date`; `Monday (1)` a `Sunday (7)` para `fixed_weekday`. |
| **Anchor Cutoff Days** | No (default `0`) | Días de corte previos al ancla para saltar al siguiente periodo (ver explicación abajo). |

##### Modos de anclaje (`Billing Anchor Mode`)

| Modo en API | Etiqueta en Admin UI | Comportamiento exacto | Ejemplo |
|---|---|---|---|
| `relative` | **Relative to start date** | Suma `interval_count × interval_unit` a partir de la fecha base en `timezone`. | Alta el 14 de marzo con cada 1 mes → 14 de abril, 14 de mayo... |
| `fixed_month_day` | **Fixed day of month** | Alinea el cobro al día `anchor_day` (1–31) del mes. **Clamping automático:** si configuras día `31`, en febrero cobrará el `28` (o `29` en bisiesto) y en abril el `30`. Respeta `anchor_cutoff_days`. | `anchor_day = 5`, `anchor_cutoff_days = 2`: si la fecha base es el 1 de mayo (faltan 4 días > 2), cobra el 5 de mayo; si la fecha base es el 4 de mayo (falta 1 día ≤ 2), salta al 5 de junio. |
| `fixed_weekday` | **Fixed day of week** | Alinea al día de la semana ISO (`1 = Lunes` .. `7 = Domingo`). Si el intervalo es en semanas, avanza `interval_count` semanas desde esa ancla; si `daysUntil > anchor_cutoff_days`, usa el próximo día de esa semana. | Plan cada 4 semanas en Lunes (`interval_unit: week`, `interval_count: 4`, `anchor_day: 1`). |
| `fixed_year_date` | **Fixed date of year** | Alinea a una fecha anual fija (`anchor_month` + `anchor_day`, con clamping de fin de mes). Si faltan más días que `anchor_cutoff_days` para esa fecha en el año actual, cobra este año; de lo contrario salta al siguiente periodo anual. | Membresía anual que renueva el 15 de enero (`anchor_month: 1`, `anchor_day: 15`). |
| `custom_hook` | **Custom hook** | Delega el cálculo de la próxima fecha al hook de backend `resolveNextBillingDate`. **Nota operativa:** en planes `custom_hook`, la creación en modo `scheduled` exige enviar explícitamente `start_at`, y la acción **Skip Cycle** está deshabilitada en Admin UI porque el calendario depende del hook externo. | Reglas de calendario corporativo/MLM definidas por el proyecto host. |

#### C. Pricing, Billing & Grace Policy
| Campo | Obligatorio | Descripción |
|---|---|---|
| **Pricing Mode** | Sí | Cómo se resuelve el precio en cada Draft Order:<br>• **Catalog price (`catalog`)**: usa el precio vigente del catálogo (respetando región y grupos de cliente).<br>• **Catalog discount (`catalog_discount`)**: aplica el porcentaje de descuento (`Discount (%)`) sobre el precio vigente del catálogo.<br>• **Fixed override (`fixed_override`)**: permite que un administrador fije un `override_unit_price` por ítem al crear/editar la suscripción vía API Admin (si no se fija override, cae al precio de catálogo). |
| **Discount (%)** | Solo en `catalog_discount` | Porcentaje entre `0` y `100` (admite decimales, ej. `10` o `12.5`). |
| **Default Billing Mode** | Sí | `Draft (Manual)` (`draft_manual`) o `Auto Charge` (`auto_charge`). Es el modo que heredará la suscripción si al crearla no se especifica otro. |
| **Grace Days** | No (default `7`) | Días que un Draft Order generado en modo `draft_manual` permanece abierto antes de que el job `process-expirations-and-grace` lo elimine y marque el ciclo como `Skipped`. |
| **Max Skipped Cycles** | No | Número máximo de ciclos omitidos (ya sea por vencer `grace_days`, cancelación de orden o acción **Skip Cycle**) antes de pasar la suscripción automáticamente a **On Hold**. Déjalo vacío (`Unlimited`) para no pausar automáticamente. |

Haz clic en **Save** para guardar el plan.

---

## 3. Configurar productos y variantes (`ProductSubscriptionWidget`)

Para habilitar suscripciones en un producto, ve a **Products → selecciona el producto** y desplázate hasta el bloque **Subscriptions** (`product.details.after`).

### Vista de resumen del widget
Muestra:
- **Subscribable:** `Enabled` (verde) o `Disabled` (gris).
- **Subscription Only:** `Yes` (morado) o `No` (gris).
- **Default Plan:** nombre y código del plan por defecto (o `None`).
- **Assigned Plans (N):** lista de planes vinculados al producto con resumen de intervalo, ancla, precio y modo de cobro (y badge `Inactive` si algún plan está archivado).
- **Planes por variante (N):** aparece únicamente si configuraste restricciones por variante; muestra cada variante con los badges de sus planes permitidos o el badge naranja **No suscribible** si tiene `[]`.

Haz clic en **Edit** para abrir el drawer **Edit Product Subscriptions** (o **Manage Plans** para ir al catálogo de planes).

### Escenario A: Producto simple (1 variante o todas comparten los mismos planes)
1. Activa el switch **Subscribable**.
2. Deja **Subscription Only** apagado si el producto también puede comprarse de contado (compra única).
3. En **Assigned Plans**, marca las casillas de los planes disponibles para este producto (ej. *Mensual -10%* y *Bimestral*).
4. Opcionalmente elige un **Default Plan** en el selector (debe estar entre los planes marcados arriba; si desmarcas ese plan, el default se limpia automáticamente).
5. Haz clic en **Save**.

### Escenario B: Producto solo suscripción (`subscription_only`)
Útil para membresías, cajas recurrentes o productos exclusivos de autoenvío:
1. Activa **Subscribable**.
2. Activa **Subscription Only**.
3. Asigna al menos un plan activo y selecciona el **Default Plan**.
4. Haz clic en **Save**.

> [!NOTE]
> El Storefront consulta `GET /store/products/:id/subscription-config` y usa `subscription_only: true` para ocultar el botón de compra única y mostrar solo el flujo de suscripción.

### Escenario C: Producto multivariante con `variant_plans`
Supón un producto *"Membresía GoLife"* con cuatro variantes: **Mensual**, **Semestral**, **Anual** y **Kit Único (solo contado)**, y tres planes en catálogo: `plan_mensual`, `plan_semestral` y `plan_anual`.

1. Activa **Subscribable**.
2. En **Assigned Plans**, selecciona **todos** los planes que participarán en alguna variante del producto: `plan_mensual`, `plan_semestral` y `plan_anual`.
   - *Regla importante:* cualquier plan usado en `variant_plans` debe estar incluido primero en **Assigned Plans**. Si luego desmarcas un plan del producto, el widget lo elimina automáticamente de todas las variantes restringidas.
3. Cuando el producto tiene **más de 1 variante**, el switch **Subscribable** está activo y hay al menos 1 plan asignado, aparece la sección **Planes por variante (opcional)**. Haz clic en **Configurar**.
4. Verás cada variante listada con el texto *"Hereda todos los planes del producto"* y un switch **Restringir**:
   - **Variante Mensual:** activa **Restringir** y deja marcado únicamente `plan_mensual`.
   - **Variante Semestral:** activa **Restringir** y deja marcado únicamente `plan_semestral`.
   - **Variante Anual:** activa **Restringir** y deja marcado únicamente `plan_anual`.
   - **Variante Kit Único (excluir de suscripción):** activa **Restringir** y **desmarca todos los planes** (0 planes permitidos). El resumen indicará *"Variante no suscribible (0 planes permitidos)"* y se guardará como `[]`.
5. Si dejas el switch **Restringir** apagado en cualquier variante, esa variante no entra en `variant_plans` y hereda todos los planes del producto.
6. Haz clic en **Save**.

> [!TIP]
> El backend valida `variant_plans` estrictamente al crear o editar suscripciones: si alguien intenta suscribir la variante *Anual* con `plan_mensual` o la variante excluida (`[]`) con cualquier plan, la API rechaza la solicitud con HTTP `400`.

### Escenario D: Productos paquete (`@zaamx/netme-bundle`)
Los productos configurados como paquete en `@zaamx/netme-bundle` se habilitan como suscribibles **exactamente igual** que cualquier otro producto:
1. Abre el producto padre del paquete en **Products** y configura el widget **Subscriptions** (`Subscribable = Enabled`, planes asignados, etc.).
2. Cuando un cliente o agente crea una suscripción de ese paquete, envía `item_type: "bundle"` y `item_config: { bundle_children: [{ variant_id, quantity }, ...] }`.
3. `@zaamx/netme-bundle` engancha automáticamente los hooks `validateSubscriptionItems` y `expandSubscriptionDraftItems`:
   - Al crear o editar la suscripción, valida la selección de productos hijos contra la plantilla viva del paquete.
   - Al generar cada Draft Order del ciclo, expande el ítem padre + sus líneas hijas (con precio `0` en hijos y posibles recargos `surcharge_<SKU>_<currency>`).
4. En el detalle de la suscripción (`/app/subscriptions/:id`), verás el badge `bundle` en la columna **Type** y un resumen en **Item Configuration** (ej. `bundle_children: 3 items`).

---

## 4. Operación diaria de suscripciones (`/app/subscriptions` y `/app/subscriptions/:id`)

### Listado de suscripciones (`/app/subscriptions`)
En la barra lateral abre **Subscriptions**. Puedes:
- **Filtrar por estado** (`All statuses` o cualquiera de los 8 estados).
- **Filtrar por modo de cobro** (`All billing modes`, `Draft (Manual)`, `Auto Charge`).
- **Filtrar por cliente** pegando el `customer_id` en el campo `Filter by customer ID...`.
- Usar **Clear filters** para limpiar los filtros activos.
- Hacer clic en cualquier fila o en el ID de la suscripción para abrir el detalle (`/app/subscriptions/:id`).

> [!NOTE]
> El alta de nuevas suscripciones se realiza desde el **Storefront** (`/store/customers/me/subscriptions`), el **POS Self-Service** (`/store/netme-pos/subscriptions`) o desde **POS Admin / API Admin** (`POST /admin/subscriptions`). La pantalla `/app/subscriptions` está enfocada en consulta, monitoreo y operación del ciclo de vida.

### Estados de una suscripción
| Estado (`status`) | Badge en UI | Color | Significado y qué esperar |
|---|---|---|---|
| `pending` | **Pending** | Azul | Estado inicial transitorio antes de activar o completar el primer ciclo. Permite generar draft o cancelar. |
| `active` | **Active** | Verde | Suscripción vigente. El cron `process-due-subscriptions` (diario `01:00`) generará el siguiente ciclo cuando `next_billing_at <= ahora`. |
| `pending_payment` | **Pending Payment** | Naranja | Existe un Draft Order abierto (`draft_manual`) esperando pago dentro de `grace_days`. Al pagarse y convertirse en orden, vuelve a **Active**. Si expira la gracia, el ciclo pasa a `Skipped` y vuelve a **Active** (o **On Hold** si alcanzó `max_skipped_cycles`). |
| `on_hold` | **On Hold** | Naranja | Pausada manualmente por cliente/operador, detenida por alcanzar `max_skipped_cycles`, o en proceso de reintentos de cobro tras fallar `auto_charge` (en este caso verás fecha en **Canceled / Retry At**). |
| `pending_cancel` | **Pending Cancel** | Morado | Cancelación programada para el final del periodo (`end_at`). No generará más cobros; el cron `process-expirations-and-grace` la pasará a **Canceled** cuando `end_at <= ahora`. Todavía puede reactivarse con **Resume** antes de `end_at`. |
| `canceled` | **Canceled** | Rojo | Estado terminal. Cancelada definitivamente; todos los reintentos pendientes fueron cancelados. No se puede reactivar. |
| `expired` | **Expired** | Gris | Estado terminal. Completó todos sus `duration_cycles` o alcanzó `end_at`. |
| `failed` | **Failed** | Rojo | Estado terminal de cobro automático. Agotó todos los reintentos dunning de `retry_intervals_hours` sin éxito. |

### Qué muestra el detalle (`/app/subscriptions/:id`)
1. **Encabezado:** ID, badge de estado, badge de modo de cobro, fecha de creación, `grouping_key` y botones de acción.
2. **Customer & Context:** enlace directo al cliente (`/customers/:id`), región y moneda, `Sales Channel ID`, `Stock Location ID`, `Shipping Option ID`, `Payment Provider / Method`, `Shipping Address ID` y quién creó la suscripción (`Created By`: `customer`, `agent` o `admin`).
3. **Plan & Schedule:** plan asignado, `Start Mode` y `start_at`, `Next Billing At`, `Last Cycle At`, `End At`, `Canceled / Retry At`, `Completed Cycles` (con `/ duration_cycles` si aplica) y `Suspensions / Skipped`.
4. **Items (N):** tabla con producto/variante (con enlace al producto), `Type` (`standard`, `bundle`, etc.), `Quantity`, `Unit Price` (muestra `Catalog / Plan` o el precio con badge `Override` si usa `fixed_override`) e `Item Configuration`.
5. **Billing Cycles (N):** tabla ordenada del ciclo más reciente al más antiguo con `Cycle #` y `cycle_key`, `Status`, `Scheduled For`, `Grace Expires`, `Converted / Paid` y botón directo **View Draft Order** (`/draft-orders/:id`) o **View Order** (`/orders/:id`).
6. **Payment Retries (N):** aparece cuando hay historial de reintentos dunning (`auto_charge`), mostrando número de intento, estado (`Pending`, `Succeeded`, `Failed`, `Canceled`), fecha programada, fecha ejecutada y código/mensaje de error.

### Acciones del operador en `/app/subscriptions/:id`

Todas las acciones de transición (`Pause`, `Resume`, `Skip Cycle`, `Cancel at Period End`, `Cancel Now`) abren un diálogo de confirmación donde puedes escribir una nota de auditoría opcional (`Reason (optional)`).

| Botón en UI | Cuándo aparece / está habilitado | Qué hace exactamente |
|---|---|---|
| **Generate Draft** | Habilitado en `active`, `pending` o `pending_payment` | Ejecuta `POST /admin/subscriptions/:id/generate-draft` con `trigger: "manual_early"`. Si ya existe un Draft Order para el ciclo actual, devuelve el existente sin duplicar (*"Existing draft order returned for this cycle"*). **Ojo:** si la suscripción está en `auto_charge`, intentar generar draft también disparará el cobro inmediato con la tarjeta guardada. |
| **Pause** | Solo cuando está `active` | Cambia a `on_hold`, limpia `next_billing_at` y `payment_retry_at`, e incrementa `suspension_count`. Los operadores **no** tienen el límite `max_customer_suspensions` que sí aplica a clientes. |
| **Resume** | Cuando está `on_hold` o `pending_cancel` | Devuelve la suscripción a `active`, cancela cualquier `Payment Retry` pendiente y restaura `next_billing_at` (si estaba en `pending_cancel` y `end_at` aún es futuro, usa ese `end_at`; si estaba `on_hold` y su fecha ya venció, recalcula la siguiente fecha según el plan). No se puede reactivar si `end_at` ya pasó. |
| **Skip Cycle** | Cuando está `active` y el plan **no** es `custom_hook` | Avanza `next_billing_at` un ciclo completo e incrementa `skipped_cycles_count`. Si `skipped_cycles_count` alcanza `plan.max_skipped_cycles`, pasa automáticamente la suscripción a `on_hold`. |
| **Cancel at Period End** | Cuando está `active` y `next_billing_at` es futuro | Cambia a `pending_cancel`, fija `end_at = next_billing_at` y limpia `next_billing_at`. La suscripción no volverá a facturar y pasará a `canceled` al vencer el periodo. |
| **Cancel Now** | En cualquier estado excepto `canceled` y `expired` | Cancela inmediatamente (`canceled`), limpia `next_billing_at` y `payment_retry_at`, y cancela todos los reintentos pendientes. **Irreversible.** |

---

## 5. Ciclos, reintentos de pago y resolución de incidencias

### Estados de un ciclo (`Billing Cycles`)
| Estado | Badge | Significado |
|---|---|---|
| `creating` | **Creating** | Ciclo reservado atómicamente mientras se construye el Draft Order. |
| `draft_open` | **Draft Open** | Draft Order creado y pendiente de pago hasta `Grace Expires`. |
| `payment_authorized` | **Payment Authorized** | El Draft Order fue convertido a Order con pago autorizado (por ejemplo, tras `mark-as-paid` en POS). La suscripción ya avanzó a `active` y programó el siguiente ciclo. |
| `paid` | **Paid** | Pago capturado y ciclo completado (`Paid` muestra `paid_at`). |
| `failed` | **Failed** | Se agotaron todos los reintentos automáticos sin poder cobrar. |
| `skipped` | **Skipped** | Expiró `grace_days` sin pago (el Draft Order abierto se eliminó automáticamente). |
| `canceled` | **Canceled** | La orden convertida del ciclo fue cancelada. |

### Cómo funcionan los reintentos automáticos (`payment_retries`)
Cuando una suscripción `auto_charge` falla al intentar cobrar en el cron diario (`01:00`):
1. `handleBillingFailureWorkflow` registra un intento en `Payment Retries` usando los intervalos configurados en `retry_intervals_hours` (por defecto: `[12, 12, 24, 48, 72]` horas — 5 reintentos).
2. La suscripción pasa a **On Hold** con `payment_retry_at` apuntando al próximo intento.
3. El cron horario `process-payment-retries` (`0 * * * *`) reintenta automáticamente en cada fecha programada.
4. Si un reintento logra cobrar, el ciclo pasa a **Paid**, los reintentos pendientes se marcan `Succeeded`/`Canceled` y la suscripción vuelve a **Active**.
5. Si se agotan los 5 intentos sin éxito, la suscripción pasa a **Failed**, el ciclo queda en **Failed** y se emite el evento `subscription.payment_failed_permanently`.

### Cómo resolver una tarjeta declinada o que requiere 3DS (`authentication_required`)
Los cobros `auto_charge` se ejecutan *off-session* con `allow_redirects: "never"`. Si el banco del cliente declina la tarjeta (`card_declined`, `insufficient_funds`, `expired_card`) o exige autenticación 3DS (`authentication_required`), verás el motivo exacto en la columna **Error** de la tabla **Payment Retries**.

**Procedimiento recomendado para el operador:**
1. **Contactar al cliente** para que registre una nueva tarjeta válida (o hacerlo con él en POS/Storefront):
   - En Storefront: el cliente guarda una tarjeta nueva vía `POST /store/customers/me/payment-methods/setup` + confirmación con Stripe Elements (`usage: "off_session"`).
   - En POS Admin: el operador inicia el registro para ese cliente con `POST /admin/netme-pos/customers/:customer_id/payment-methods/setup` y confirma la tarjeta en el componente de Stripe Elements, luego consulta el nuevo `pm_...` con `GET /admin/netme-pos/customers/:customer_id/payment-methods`.
2. **Actualizar el método de pago en la suscripción** vía API Admin:
   ```bash
   curl -X POST 'https://<tu-backend>/admin/subscriptions/<subscription_id>' \
     -H 'Authorization: Bearer <admin_token>' \
     -H 'Content-Type: application/json' \
     -d '{
       "payment_provider_id": "pp_stripe_stripe",
       "payment_method_id": "pm_1NuevoMetodoValido"
     }'
   ```
3. **Retomar el cobro según el estado actual:**
   - **Si sigue en `on_hold` con un retry pendiente:** puedes esperar al próximo cron horario, o bien hacer clic en **Resume** (cancela el retry pendiente y reactiva la suscripción) y luego en **Generate Draft** para cobrar inmediatamente con la nueva tarjeta.
   - **Si prefieres cobrar este ciclo manualmente en caja (sin esperar 3DS off-session):** cambia temporalmente la suscripción a `billing_mode: "draft_manual"` vía `POST /admin/subscriptions/:id`, reactiva con **Resume**, pulsa **Generate Draft**, cobra el Draft Order en POS/Admin y después regresa `billing_mode` a `"auto_charge"`.
   - **Si ya llegó a `failed`:** el estado `failed` es terminal; crea una nueva suscripción para el cliente con la nueva tarjeta registrada.

---

## 6. Cobro manual en POS (`draft_manual`)

Cuando una suscripción usa `draft_manual`, el flujo operativo es:

1. **Generación del Draft Order:** ocurre automáticamente en el cron diario (`01:00`) al llegar `next_billing_at`, al crearse con `start_mode: "immediate"`, o manualmente al pulsar **Generate Draft** en `/app/subscriptions/:id`.
2. **Localizar el borrador:**
   - Desde `/app/subscriptions/:id` → tabla **Billing Cycles** → botón **View Draft Order** (`/app/draft-orders/:id`).
   - O desde el listado estándar **Draft Orders** (`/app/draft-orders`) o el panel de **POS**.
3. **Registrar el pago ANTES de convertir a orden:**
   - En POS Admin: registra el pago en la `PaymentCollection` del Draft Order (efectivo/transferencia vía `POST /admin/netme-pos/payment-collections/:pc_id/mark-as-paid` con `{ "order_id": "<draft_order_id>" }`, o pago con tarjeta creando sesión en `POST /admin/netme-pos/payment-collections/:pc_id/payment-sessions`).
4. **Convertir el Draft Order en Order:**
   - Ejecuta la conversión (`POST /admin/draft-orders/:id/convert-to-order` o desde el botón correspondiente en POS/Admin).
5. **Actualización automática de la suscripción:**
   - El subscriber `order.placed` detecta la conversión:
     - Si el pago está **autorizado** (caso típico de `mark-as-paid`), el ciclo pasa a **Payment Authorized**, la suscripción vuelve a **Active**, `completed_cycles` sube en 1 y `next_billing_at` avanza al siguiente ciclo.
     - Si el pago ya está **capturado**, el ciclo pasa directamente a **Paid**.
   - Cuando el pago autorizado se captura después, el subscriber `payment.captured` promueve el ciclo de **Payment Authorized** a **Paid** y registra `paid_at`.

> [!WARNING]
> Si el Draft Order no se cobra antes de que venza `Grace Expires` (`grace_days`), el cron `process-expirations-and-grace` (`01:30`) eliminará el borrador pendiente, marcará el ciclo como **Skipped** y avanzará la fecha al siguiente ciclo (o pondrá la suscripción en **On Hold** si se alcanza `max_skipped_cycles`).

---

## 7. Migración desde v1 (`migrate-legacy`)

Si tu entorno tenía suscripciones creadas con `@zaamx/medusa-subscriptions` **v1**, sigue este procedimiento seguro:

### Antes de ejecutar el backfill
1. Verifica que `auto_billing_enabled` esté en **`false`** en `medusa-config.ts` durante toda la migración.
2. Al ejecutar `npx medusa db:migrate`, cuando la CLI pregunte en `Syncing links...` si deseas eliminar la tabla legada `subscriptionmodule_subscription_customer_customer`, **NO la marques** (deja todo desmarcado y presiona `Enter`).

### Paso 1: Simulación (`dry_run: true`)
No escribe cambios en base de datos; reporta exactamente qué pasaría con cada suscripción:

```bash
curl -X POST 'https://<tu-backend>/admin/subscriptions/migrate-legacy' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{ "dry_run": true }'
```

Ejemplo de respuesta (`200 OK`):

```json
{
  "legacy_table_found": true,
  "migrated_ready": 42,
  "migrated_on_hold": 3,
  "skipped_already_migrated": 0,
  "bundles_converted": 8,
  "details": [
    { "subscription_id": "sub_01A...", "outcome": "migrated_ready" },
    { "subscription_id": "sub_01B...", "outcome": "migrated_on_hold", "reason": "missing_order_context" },
    { "subscription_id": "sub_01C...", "outcome": "migrated_on_hold", "reason": "no_items" }
  ]
}
```

### Paso 2: Ejecución real (`dry_run: false`)
```bash
curl -X POST 'https://<tu-backend>/admin/subscriptions/migrate-legacy' \
  -H 'Authorization: Bearer <admin_token>' \
  -H 'Content-Type: application/json' \
  -d '{
    "dry_run": false,
    "default_billing_mode": "draft_manual"
  }'
```

La operación es **100% idempotente**: si la ejecutas nuevamente, todas las filas ya migradas aparecerán en `skipped_already_migrated`.

### Qué revisar tras migrar
1. **Plan legacy creado:** verifica en `/app/subscriptions/plans` el plan `Legacy 4-Week Monday` (`code: "legacy_4w_monday"`, cada 4 semanas, lunes fijo). Ajusta su `timezone` o `grace_days` si lo necesitas.
2. **Suscripciones en `on_hold`:** filtra `/app/subscriptions` por estado **On Hold** y revisa las listadas con `reason: "missing_order_context"` (faltó región/canal/dirección porque el cliente no tenía orden previa) o `reason: "no_items"`. Completa sus datos vía `POST /admin/subscriptions/:id` y luego reactívalas con **Resume** (o cancélalas si ya no aplican).
3. **Paquetes convertidos (`bundles_converted`):** abre una o dos suscripciones con paquetes en `/app/subscriptions/:id` y confirma que sus ítems muestren `Type: bundle` y `bundle_children` en **Item Configuration**.
4. **Prueba piloto de un Draft Order:** elige una suscripción migrada en `draft_manual`, haz clic en **Generate Draft** y verifica precios, envío e ítems en el borrador antes de habilitar `auto_billing_enabled: true` en producción.
