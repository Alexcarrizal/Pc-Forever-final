# 05 — Cambios SQL, Estrategia A e Integridad SHA-256 (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A
- **Estado de ejecución:** **0 migraciones ejecutadas.** Todo el paquete permanece listo para instalación futura autorizada en una base de datos Supabase nueva.

---

## 1. Estrategia SQL seleccionada: Estrategia A (6 migraciones canónicas limpias)

Debido a que ninguna migración ha sido aplicada todavía en la nueva base de datos Supabase de PCForeverMX, se adoptó la **Estrategia A**: actualizar de forma controlada el paquete canónico de **6 migraciones** (`20261208000100` a `20261208000600`) en lugar de apilar parches incrementales que contradigan definiciones previas.

Ventajas verificadas:
- Instalación limpia y reproducible en exactamente 6 archivos ordenados.
- Sin columnas ni políticas intermedias descartadas.
- Compatibilidad total con `docs/etapa-4c3c/04-verificacion-previa.sql` y `docs/etapa-4c3c/05-verificacion-posterior.sql`.
- Las 26 migraciones históricas en `docs/archive/` permanecen completamente intactas.

---

## 2. Resumen exacto de cambios por archivo SQL

### 2.1 Bloque 1 — `supabase/migrations/20261208000600_authorized_initial_seed.sql`
- Se eliminaron **exclusivamente** las dos cláusulas obsoletas correspondientes a `tarjetas-de-video` y `gamer` en la asociación inicial de márgenes de categorías.
- **No se asignaron nuevos márgenes** (el propietario los configurará posteriormente desde administración).
- Se conservaron intactos:
  - 12 categorías autorizadas.
  - 12 marcas autorizadas.
  - 20 grupos de márgenes autorizados.
  - 9 servicios plantilla autorizados.
  - 0 productos, 0 clientes, 0 pedidos y 0 usuarios de demostración.

### 2.2 `supabase/migrations/20261208000300_manual_orders.sql`
- Secuencia `public.orders_number_seq` para folios secuenciales `PCF-000001`, `PCF-000002`, etc.
- Tabla `public.orders` (29 columnas): ampliada con `sales_channel`, `discount_amount`, `shipping_cost`, `shipping_cost_pending`, `shipping_postal_code` (regex 5 dígitos), `shipping_references`, `shipping_carrier`, `tracking_number`, `payment_reference`, `payment_confirmed_at`, `cancelled_at` y `customer_email` opcional (`NULL` permitido para invitados).
- 4 nuevas tablas especializadas (elevando el esquema público de 13 a **17 tablas públicas** y **0 tablas en `private`**):
  1. `public.order_items` (19 columnas)
  2. `public.order_admin_accounting` (15 columnas, exclusiva de administración)
  3. `public.order_inventory_movements` (16 columnas, inmutable / append-only)
  4. `public.order_events` (10 columnas, inmutable / append-only)
- Triggers de integridad e inmutabilidad:
  - `private.block_immutable_order_audit_mutation()` en `order_inventory_movements` y `order_events` (prohíbe `UPDATE`/`DELETE`).
  - `private.validate_order_integrity()` en `orders` (coherencia de totales, `fee = 0`, CP, MSI).
- 3 funciones auxiliares en esquema `private`:
  - `private.require_admin_actor()`
  - `private.compute_order_internal_commission(...)`
  - `private.validate_and_prepare_order_lines(...)` (verifica productos reales, servicios y cotizaciones de `assembly_quotes` usando `folio` y `project_name`).
- 7 RPCs públicos `SECURITY DEFINER` con `SET search_path = public, private, pg_catalog, pg_temp`:
  1. `public.list_admin_registered_customers()`
  2. `public.create_manual_order_atomic(p_payload jsonb, p_operation_key text)`
  3. `public.update_pending_manual_order_atomic(p_order_id uuid, p_payload jsonb)`
  4. `public.confirm_manual_order_payment_atomic(p_order_id uuid, p_operation_key text, p_payment_reference text, p_admin_notes text)`
  5. `public.cancel_manual_order_atomic(p_order_id uuid, p_operation_key text, p_reason text)`
  6. `public.transition_manual_order_status_atomic(p_order_id uuid, p_to_status text, p_operation_key text, p_shipping_carrier text, p_tracking_number text, p_notes text)`
  7. `public.update_order_operational_fields_atomic(p_order_id uuid, p_shipping_carrier text, p_tracking_number text, p_payment_reference text, p_notes text, p_admin_notes text)`

### 2.3 `supabase/migrations/20261208000400_rls_and_least_privilege.sql`
- RLS habilitado en las **17 tablas públicas** (`0` en `private`).
- Política `SELECT` de administrador en `public.profiles` para listado verificado de clientes registrados.
- Política `SELECT` para clientes en `public.orders` y `public.order_items` con guarda estricta `user_id IS NOT NULL AND auth.uid() = user_id`.
- Políticas `SELECT` exclusivas de administrador en `order_admin_accounting`, `order_inventory_movements` y `order_events`.
- **Cero políticas** `INSERT`, `UPDATE` o `DELETE` para `authenticated` o `anon` en las 5 tablas de pedidos.
- `REVOKE ALL` explícito + `GRANT EXECUTE` mínimo en las 7 funciones nuevas y las 5 de precios existentes (12 RPCs públicos en total).

### 2.4 Sincronización de tipos y verificación posterior
- `src/integrations/supabase/types.ts`: sincronizado estáticamente con las 17 tablas públicas y los 12 RPCs públicos (5 de precios + 7 de pedidos manuales).
- `docs/etapa-4c3c/01-inventario-sql-definitivo.md`, `03-orden-instalacion.md`, `05-verificacion-posterior.sql` (100 % `SELECT` de sólo lectura) y `06-auditoria-rls.md` actualizados para reflejar las 17 tablas y los 7 RPCs.

---

## 3. Huellas SHA-256 verificadas del paquete SQL (8 archivos)

| # | Archivo | SHA-256 |
|---|---|---|
| 1 | `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | `ad80183e55c1ae180dfc0825de92f01a8d67d55e5aca78c03cbe71d825a0e2f5` |
| 2 | `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | `b997bdbe1b5ce785894b33ff63ac8f7f04d1f81191f0ba7427d976af1ad53ce` |
| 3 | `supabase/migrations/20261208000300_manual_orders.sql` | `059b671c4fa055af72436dbf8996f8a88227078ef824353d8d06c5a0788ef88b` |
| 4 | `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | `bd12e3886dfde3682260b3f83feec6a52010d468824e84dbf924a14f987abc98` |
| 5 | `supabase/migrations/20261208000500_storage_product_images.sql` | `e0ae42aa9968f2159f99fffcfb15a9592b9cd01028e67e15d2efd62a391862` |
| 6 | `supabase/migrations/20261208000600_authorized_initial_seed.sql` | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` |
| 7 | `docs/etapa-4c3c/04-verificacion-previa.sql` | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` |
| 8 | `docs/etapa-4c3c/05-verificacion-posterior.sql` | `ba7533c5d3b932f4a2486e1f87a705cacbf6df9b1a351979313a55ad95bd7434` |
