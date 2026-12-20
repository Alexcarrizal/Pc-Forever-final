# 01 — Arquitectura de Pedidos Manuales (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A — Creación manual de pedidos, control de inventario y seguridad transaccional
- **Fecha:** 2026-12-08
- **Estado de base de datos:** Esquema SQL preparado sin ejecutar (0 migraciones aplicadas)

---

## 1. Visión general de la arquitectura

El subsistema de pedidos manuales opera en **cuatro capas con responsabilidades estrictamente separadas** para garantizar consistencia monetaria, control transaccional de inventario y aislamiento absoluto entre datos visibles para el cliente y datos contables administrativos:

1. **Interfaz administrativa (`src/components/admin/OrdersPanel.tsx` y `src/components/admin/ManualOrderDialog.tsx`)**
   - Disponible exclusivamente bajo el panel administrativo autenticado (`/admin`), dentro del menú **Pedidos**.
   - Permite listar pedidos con 5 indicadores reales clicables (`Total`, `Pendientes`, `Pagados`, `Enviados`, `Entregados`), filtrar por búsqueda, estado, canal, forma de pago, envío y rango de fechas.
   - Permite crear pedidos manuales (`Nuevo pedido`), editar pedidos mientras siguen en `pending`, confirmar pagos manualmente con vista previa de impacto en inventario, cancelar pedidos elegibles con vista previa de restauración exacta y avanzar estados logísticos (`shipped`, `delivered`).
   - Prohíbe la eliminación ordinaria de pedidos (no existe botón de borrado destructivo).

2. **Dominio compartido separado por audiencia (`src/lib/order-state.ts`, `src/lib/orders.shared.ts` y `src/lib/orders-admin.shared.ts`)**
   - `src/lib/order-state.ts`: Máquina de estados, etiquetas oficiales, canales de venta, tipos de línea, tipos de movimiento de inventario y eventos de auditoría.
   - `src/lib/orders.shared.ts`: **Módulo público/cliente seguro.** Contiene esquemas Zod, validación de CP de 5 dígitos, rechazo de tarjetas bancarias (PAN/IIN + Luhn) y CVV/CVC, cálculo monetario puro en centavos enteros (`calculateManualOrderTotals`) con `fee = 0`, y tipos serializables. **Nunca importa `@/lib/financing`**, por lo que `src/routes/_authenticated/cuenta.tsx` no arrastra porcentajes internos de comisión al bundle público.
   - `src/lib/orders-admin.shared.ts`: **Módulo exclusivamente administrativo.** Importa `@/lib/financing` para estimación interna de comisión y neto estimado, validación de plazos MSI activos/elegibles (`validateMsiSelectionForOrder`), vistas previas de confirmación/cancelación y generación de `operationKey`.

3. **Funciones de servidor autenticadas (`src/lib/orders.functions.ts`)**
   - Expone 11 funciones TanStack Start (`createServerFn`), todas protegidas por `requireSupabaseAuth` y CSRF activo en `src/start.ts`.
   - `getMyOrders`: Única lectura para clientes autenticados; consulta exclusivamente `public.orders` filtrando por `user_id = auth.uid()` y **nunca** selecciona tablas contables ni administrativas.
   - 10 funciones administrativas (`getAdminOrders`, `getAdminOrderDetail`, `getManualOrderFormOptions`, `createManualOrder`, `updatePendingManualOrder`, `confirmManualOrderPayment`, `cancelManualOrder`, `transitionManualOrderStatus`, `updateOrderOperationalFields` y `updateOrderStatus` legado seguro): todas ejecutan `await assertAdmin(context)` antes de cualquier lectura o mutación.
   - Toda escritura pasa exclusivamente por los **7 RPCs atómicos de PostgreSQL**; se eliminó por completo cualquier `.update()` directo sobre `public.orders`.

4. **Capa transaccional PostgreSQL (`supabase/migrations/20261208000300_manual_orders.sql` y `20261208000400_rls_and_least_privilege.sql`)**
   - 5 tablas especializadas de pedidos dentro del paquete canónico de 17 tablas públicas con RLS habilitado.
   - 7 RPCs `SECURITY DEFINER` con `SET search_path = public, private, pg_catalog, pg_temp` y verificación obligatoria de `private.require_admin_actor()`.
   - Cero permisos directos de `INSERT`, `UPDATE` o `DELETE` para `authenticated` o `anon` sobre las 5 tablas de pedidos.

---

## 2. Modelo de datos de pedidos (5 tablas)

| Tabla | Visibilidad RLS | Propósito principal |
|---|---|---|
| `public.orders` | Admin lee todo; cliente autenticado sólo lee filas donde `user_id IS NOT NULL AND auth.uid() = user_id` | Encabezado comercial del pedido, totales en MXN, envío, forma de pago, `payment_confirmed_at`, `cancelled_at` y resumen `items` JSONB sincronizado |
| `public.order_items` | Admin lee todo; cliente autenticado sólo lee líneas de sus pedidos vinculados | Líneas normalizadas (`product`, `service`, `assembly`, `manual`) con snapshot de nombre, SKU, modo de inventario, bandera `requires_sourcing` y precios en centavos exactos |
| `public.order_admin_accounting` | **Exclusiva de administradores** | Aislamiento estricto de `discount_reason`, `admin_notes`, porcentajes e importe de comisión interna, `estimated_net_amount`, actores (`created_by`, `paid_by`, `cancelled_by`), `cancellation_reason` y `creation_operation_key` |
| `public.order_inventory_movements` | **Exclusiva de administradores (inmutable / append-only)** | Bitácora exacta de cada deducción (`sale_deduction`), solicitud sobre pedido (`backorder_sourcing`) y restauración (`cancellation_restoration`) vinculada por `reversed_movement_id` |
| `public.order_events` | **Exclusiva de administradores (inmutable / append-only)** | Historial cronológico de creación, edición, confirmación de pago, cancelación, transiciones logísticas y cambios operativos |

### Justificación del aislamiento de `order_admin_accounting`

En la arquitectura de PCForeverMX, el cliente propietario puede consultar sus pedidos vinculados desde `/cuenta`. Si los porcentajes internos de comisión, el neto estimado, los motivos de descuento o las notas privadas vivieran en columnas de `public.orders`, una consulta `SELECT` del cliente con RLS a nivel de fila podría leer esas columnas. Separarlos físicamente en `public.order_admin_accounting` (con política RLS únicamente para administradores) elimina de raíz ese riesgo de filtración de datos comerciales privados.

---

## 3. Vinculación de clientes (Invitado vs Registrado)

- **Cliente invitado (predeterminado):** `user_id = NULL`. Requiere únicamente `customer_name` y `customer_phone` (mínimo 8 dígitos). `customer_email` es completamente opcional (`NULL` cuando no se captura). **Nunca** se generan correos ficticios, nunca se crea una cuenta en `auth.users` y nunca se vincula automáticamente por coincidencia de correo o teléfono.
- **Cliente registrado:** El administrador selecciona explícitamente una cuenta existente provista por el RPC `list_admin_registered_customers()`. El servidor verifica la existencia real en `auth.users` y `public.profiles` antes de asignar `user_id`.

---

## 4. Tipos de líneas soportadas y cálculo monetario

| Tipo (`item_type`) | Origen | Precio unitario | Impacto en inventario |
|---|---|---|---|
| `product` | Catálogo real (`public.products`) | Snapshot del precio vigente o precio validado (> $0) | Según `inventory_mode` (`tracked`, `backorder`, `untracked`) al confirmar pago |
| `service` | Plantilla de `public.services` o servicio personalizado | >= $0 | Sin impacto en inventario |
| `assembly` | Cotización de `public.assembly_quotes` (usando `folio` y `project_name`) o ensamble manual | Total de la cotización o monto manual (> $0) | Sin descuento automático de componentes individuales |
| `manual` | Concepto libre (accesorio especial, adaptación, envío especial, etc.) | >= $0 | Sin impacto en inventario |

### Reglas monetarias

- Todos los cálculos de subtotal, descuento de línea, descuento administrativo, costo de envío y total operan en **centavos enteros** en servidor (`src/lib/money.ts`) y con `NUMERIC(12,2)` / `ROUND(..., 2)` en PostgreSQL.
- **Política comercial conservada:** `fee = 0` siempre. PCForeverMX absorbe las comisiones de enlace manual (`clip_link` / `clip_msi`) y nunca las traslada como recargo al cliente.
- **Envío gratis vs envío pendiente:**
  - `shipping_cost = 0` y `shipping_cost_pending = false`: envío gratis / incluido (total definitivo).
  - `shipping_cost = 0` y `shipping_cost_pending = true`: envío pendiente por cotizar (el pedido se marca explícitamente como **total provisional**).
  - Para `recoger_tienda`, el costo de envío se fuerza a `$0` y `shipping_cost_pending = false`.
- **Comisión interna y neto estimado:** Sólo aplican a `clip_link` y `clip_msi`, usando los porcentajes vigentes en `public.site_settings` (`financing_config`), sin alterar ninguna tasa comercial.
