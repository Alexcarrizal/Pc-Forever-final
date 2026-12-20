# Auditoría Estática de Migraciones SQL Canónicas y Matriz RLS — Etapa 4C.4.C (Bloques 7 y 8)

- **Proyecto**: PCForeverMX
- **Paquete auditado**: Las 6 migraciones activas en `supabase/migrations/20261208000100..600_*.sql`.
- **Ejecución SQL**: **Ninguna** (auditoría 100 % estática; prohibido ejecutar SQL en esta etapa).

## 1. Resumen estructural del esquema canónico

| Migración | Responsabilidad | Transacción (`BEGIN`/`COMMIT`) | Objetos clave |
| --- | --- | --- | --- |
| `20261208000100_core_auth_and_catalog.sql` | Extensiones, esquemas, enum `app_role`, `profiles`, `user_roles`, `categories`, `brands`, `products`, `banners`, `services`, `site_settings`, trigger `handle_new_user` | Sí | 8 tablas `public.*`, 0 tablas `private.*`, 1 trigger en `auth.users` |
| `20261208000200_pricing_financing_and_quotes.sql` | `pricing_margins`, `pricing_settings`, `product_pricing`, `assembly_quotes`, funciones de redondeo/conversión/recalculo, triggers de precios | Sí | 4 tablas `public.*`, 5 funciones `public.*`, 3 triggers de precios |
| `20261208000300_manual_orders.sql` | `orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`, triggers de inmutabilidad/integridad y 7 RPCs atómicos | Sí | 5 tablas `public.*`, 7 RPCs `public.*`, 4 índices únicos parciales |
| `20261208000400_rls_and_least_privilege.sql` | `ENABLE ROW LEVEL SECURITY` en 17 tablas, revocación de privilegios por defecto, `GRANT` mínimos, políticas RLS por rol y permisos `EXECUTE` de funciones | Sí | 17 tablas con RLS, 0 políticas permisivas `USING (true)` en tablas privadas |
| `20261208000500_storage_product_images.sql` | Bucket privado único `imagenes-productos` (`public = false`, límite 5 MB, MIME raster) y políticas en `storage.objects` | Sí | 1 bucket privado (sin `videos-productos` ni `fichas-tecnicas`) |
| `20261208000600_authorized_initial_seed.sql` | Seed inicial idempotente autorizado por el propietario | Sí | 1 `site_settings`, 1 `pricing_settings` (`usd_exchange_rate = NULL`), 12 categorías, 12 marcas, 20 márgenes, 9 servicios, 0 productos demo, 0 clientes/pedidos/usuarios |

## 2. Verificación de higiene y coherencia SQL (Bloque 7)

- **Cero infraestructura CLIP directa / OTP / Resend**: Confirmado por inspección directa y `sql-schema-coherence.test.ts` (0 tablas, columnas, RPCs ni políticas heredadas).
- **Cero tablas en esquema `private`**: El esquema `private` contiene exclusivamente funciones auxiliares/triggers; todas las tablas residen en `public` con RLS habilitada.
- **Integridad referencial**:
  - `categories.parent_id` con `ON DELETE SET NULL` y check anti-autoreferencia (`id <> parent_id`).
  - `orders.user_id` con `ON DELETE SET NULL` (permite invitados y preserva historial si se elimina cuenta).
  - `order_items.product_id` con `ON DELETE SET NULL`; `order_inventory_movements` con `ON DELETE RESTRICT` sobre `order_id`, `order_item_id`, `admin_user_id` y `reversed_movement_id` (impide borrado silencioso del historial auditable).
  - `product_pricing.supplier_url` restringido por check `^https?://`.
  - `products.inventory_mode` restringido a `'tracked' | 'backorder' | 'untracked'` y `stock >= 0`.
- **Revisión de funciones `SECURITY DEFINER` y `search_path`**:

| Función | Modo | `SET search_path` | Verificación de actor | Permiso `EXECUTE` |
| --- | --- | --- | --- | --- |
| `private.has_role(uuid, app_role)` | `SECURITY DEFINER` | `public, private, pg_temp` | Consulta interna de rol | `authenticated`, `service_role` |
| `public.handle_new_user()` | `SECURITY DEFINER` | `public, pg_temp` | Trigger `AFTER INSERT ON auth.users` | Solo `service_role` (trigger) |
| `private.require_admin_actor()` | `SECURITY DEFINER` | `public, private, pg_temp` | Verifica `auth.uid()` + `has_role(..., 'admin')` | Solo `service_role` (llamada desde RPCs) |
| `private.compute_order_internal_commission(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Helper interno de RPCs admin | Solo `service_role` |
| `private.validate_and_prepare_order_lines(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Helper interno de RPCs admin | Solo `service_role` |
| `public.list_admin_registered_customers()` | `SECURITY DEFINER` | `public, private, auth, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.create_manual_order_atomic(...)` | `SECURITY DEFINER` | `public, private, auth, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.update_pending_manual_order_atomic(...)` | `SECURITY DEFINER` | `public, private, auth, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.confirm_manual_order_payment_atomic(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.cancel_manual_order_atomic(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.transition_manual_order_status_atomic(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.update_order_operational_fields_atomic(...)` | `SECURITY DEFINER` | `public, private, pg_temp` | Llama `private.require_admin_actor()` | `authenticated`, `service_role` |
| `public.set_daily_usd_exchange_rate(numeric)` | `SECURITY INVOKER` | `public, private, pg_temp` | `private.is_admin_or_service()` + RLS | `authenticated`, `service_role` |
| `public.recalc_product_sale_price(...)` | `SECURITY INVOKER` | `public, private, pg_temp` | `private.is_admin_or_service()` + RLS | `authenticated`, `service_role` |
| `public.category_margins_for(uuid)` | `SECURITY INVOKER` | `public, private, pg_temp` | `private.is_admin_or_service()` + RLS | `authenticated`, `service_role` |

## 3. Matriz completa de RLS y privilegios por tabla y rol (Bloque 8)

Convenciones: `S` = SELECT, `I` = INSERT, `U` = UPDATE, `D` = DELETE, `—` = Denegado por `REVOKE` y/o RLS.

| # | Tabla (`public.*`) | RLS | `anon` | `authenticated` (cliente) | `authenticated` (admin) | `service_role` | Notas de alcance |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `categories` | Activa | `S` (todas) | `S` (todas) | `S, I, U, D` | Completo | Catálogo público; escritura solo admin. |
| 2 | `brands` | Activa | `S` (todas) | `S` (todas) | `S, I, U, D` | Completo | Catálogo público; escritura solo admin. |
| 3 | `products` | Activa | `S` (`is_active = true`) | `S` (`is_active = true`) | `S, I, U, D` (todos) | Completo | Inactivos ocultos al público; cero datos de costo. |
| 4 | `banners` | Activa | `S` (`is_active = true`) | `S` (`is_active = true`) | `S, I, U, D` (todos) | Completo | Inactivos ocultos al público. |
| 5 | `services` | Activa | `S` (`is_active = true`) | `S` (`is_active = true`) | `S, I, U, D` (todos) | Completo | Inactivos ocultos al público. |
| 6 | `site_settings` | Activa | `S` (fila única) | `S` (fila única) | `S, I, U` | Completo | Configuración comercial pública (sin tasas privadas). |
| 7 | `profiles` | Activa | `—` | `S, I, U` (`auth.uid() = id`) | `S` (todos), `I, U` (propio) | Completo | Sin `DELETE` directo (cascada desde `auth.users`). |
| 8 | `user_roles` | Activa | `—` | `S` (`auth.uid() = user_id`) | `S` (todos) | Completo | Sin `I/U/D` para `authenticated`: impide auto-escalamiento a `admin`. |
| 9 | `orders` | Activa | `—` | `S` (`user_id IS NOT NULL AND auth.uid() = user_id`) | `S` (todos); mutación **solo vía RPC** | Completo | `REVOKE I/U/D` a `authenticated` + trigger `pcforever.in_order_rpc`. Invitados (`user_id IS NULL`) invisibles a clientes. |
| 10 | `order_items` | Activa | `—` | `S` (si es dueño del `order_id`) | `S` (todos); mutación **solo vía RPC** | Completo | Mismo aislamiento por propiedad y cero escritura directa. |
| 11 | `order_admin_accounting` | Activa | `—` | `—` | `S` (todos); mutación **solo vía RPC** | Completo | Comisiones internas, neto estimado y notas privadas jamás expuestos a clientes. |
| 12 | `order_inventory_movements` | Activa | `—` | `—` | `S` (todos); inserción **solo vía RPC** | Completo | Inmutable (`trg_order_inv_mov_immutable` bloquea `U/D`). |
| 13 | `order_events` | Activa | `—` | `—` | `S` (todos); inserción **solo vía RPC** | Completo | Inmutable (`trg_order_events_immutable` bloquea `U/D`). |
| 14 | `pricing_margins` | Activa | `—` | `—` | `S, I, U, D` | Completo | Privado admin (márgenes comerciales). |
| 15 | `pricing_settings` | Activa | `—` | `—` | `S, I, U` | Completo | Privado admin (tasas de comisión, IVA, tipo de cambio USD, umbrales). |
| 16 | `product_pricing` | Activa | `—` | `—` | `S, I, U, D` | Completo | Privado admin (costos de proveedor, enlaces, utilidad y margen real). |
| 17 | `assembly_quotes` | Activa | `—` | `—` | `S, I, U, D` | Completo | Privado admin (cotizaciones y snapshot de costos de ensamble). |
| — | `storage.objects` (`imagenes-productos`) | Activa | `—` | `—` | `S, I, U, D` (solo bucket `imagenes-productos`) | Completo | Lectura pública servida exclusivamente vía `/api/public/img/$name` con validación de ruta y MIME. |

## 4. Hallazgos menores observados en SQL/RLS

| ID | Severidad | Archivo | Observación | Evaluación / Acción |
| --- | --- | --- | --- | --- |
| **SQL-01** | Bajo | `20261208000400_rls_and_least_privilege.sql` | `GRANT USAGE, SELECT ON SEQUENCE public.assembly_quotes_folio_seq TO authenticated, service_role;` permite técnicamente que un usuario autenticado no admin invoque `nextval()` directamente para avanzar el contador de folios de ensambles (aunque no puede leer ni insertar en `assembly_quotes`). | Riesgo muy bajo (solo saltos en numeración si alguien llamara SQL crudo). Se documenta como mejora futura opcional (mover la asignación de folio a un trigger o RPC `SECURITY DEFINER` si se desea cerrar incluso el salto de secuencia). |
| **SQL-02** | Bajo | `20261208000300_manual_orders.sql` | `update_pending_manual_order_atomic`, `create_manual_order_atomic` y `transition_manual_order_status_atomic` requerían validación de concurrencia optimista y conflicto de idempotencia. | **Resuelto en Bloque 6** (ver `05-auditoria-pedidos-inventario.md`). |
| **SQL-03** | Bajo | `20261208000300_manual_orders.sql` | `list_admin_registered_customers()` aplica `LIMIT 200` sin búsqueda por texto. Suficiente para el lanzamiento inicial, pero si la tienda supera 200 usuarios registrados podría requerir búsqueda en servidor. | Documentado como observación de escalabilidad futura (sin impacto actual). |
