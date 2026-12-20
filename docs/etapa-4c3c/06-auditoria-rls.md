# Auditoría de Seguridad RLS y Privilegios Mínimos — PCForeverMX (Etapa 4C.3.C)

> **Alcance de esta auditoría:** Revisión estática exhaustiva del diseño definido en `supabase/migrations/20261208000400_rls_and_least_privilege.sql` y `20261208000500_storage_product_images.sql`. La validación empírica en tiempo de ejecución sobre PostgreSQL real queda pendiente hasta que el propietario autorice la instalación en su nuevo proyecto Supabase y ejecute `05-verificacion-posterior.sql`.

## 1. Matriz de RLS y privilegios por tabla (`public.*` — 17 tablas, actualizado en Etapa 4C.4.A)

Todas las tablas tienen `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` y revocación previa `REVOKE ALL ... FROM PUBLIC, anon, authenticated;`.

| Tabla | RLS | `anon` | `authenticated` (usuario estándar) | `authenticated` (`admin`) | `service_role` |
|---|:---:|---|---|---|---|
| `categories` | Sí | `SELECT` (todas) | `SELECT` (todas) | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |
| `brands` | Sí | `SELECT` (todas) | `SELECT` (todas) | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |
| `products` | Sí | `SELECT` (`is_active = true`) | `SELECT` (`is_active = true`) | `SELECT/INSERT/UPDATE/DELETE` (todas) | `ALL` |
| `banners` | Sí | `SELECT` (`is_active = true`) | `SELECT` (`is_active = true`) | `SELECT/INSERT/UPDATE/DELETE` (todos) | `ALL` |
| `services` | Sí | `SELECT` (`is_active = true`) | `SELECT` (`is_active = true`) | `SELECT/INSERT/UPDATE/DELETE` (todos) | `ALL` |
| `site_settings` | Sí | `SELECT` (11 cols explícitas) | `SELECT` (11 cols explícitas) | `SELECT/INSERT/UPDATE` (sin `DELETE`) | `ALL` |
| `profiles` | Sí | **Ninguno** | `SELECT/INSERT/UPDATE` (`auth.uid() = id`) | `SELECT` (todos) + `INSERT/UPDATE` (su perfil) | `ALL` |
| `user_roles` | Sí | **Ninguno** | `SELECT` (`auth.uid() = user_id`) | `SELECT/INSERT/UPDATE/DELETE` (todos) | `ALL` |
| `orders` | Sí | **Ninguno** | `SELECT` (`user_id IS NOT NULL AND auth.uid() = user_id`) | `SELECT` (todos; mutaciones solo vía RPCs) | `ALL` |
| `order_items` | Sí | **Ninguno** | `SELECT` (solo líneas de pedidos propios) | `SELECT` (todos; mutaciones solo vía RPCs) | `ALL` |
| `order_admin_accounting` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT` (todos; mutaciones solo vía RPCs) | `ALL` |
| `order_inventory_movements` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT` (inmutable; inserción solo vía RPCs) | `ALL` |
| `order_events` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT` (inmutable; inserción solo vía RPCs) | `ALL` |
| `pricing_margins` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |
| `pricing_settings` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |
| `product_pricing` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |
| `assembly_quotes` | Sí | **Ninguno** | **Bloqueado por RLS** | `SELECT/INSERT/UPDATE/DELETE` | `ALL` |

> **Nota sobre las 5 tablas de pedidos (`orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`):** `authenticated` posee **exclusivamente `SELECT`** (cero `INSERT`, `UPDATE` ni `DELETE` directos). Toda creación, edición de pendientes, confirmación de pago, cancelación y actualización operativa pasa por los 7 RPCs transaccionales con verificación interna `private.require_admin_actor()` y bandera de contexto `pcforever.in_order_rpc`.

---

## 2. Evaluación explícita de `GRANT USAGE ON SCHEMA private TO authenticated`

### Por qué es estrictamente necesario
En PostgreSQL / Supabase, las políticas RLS declaradas sobre las 17 tablas `public.*` y `storage.objects` evalúan `private.has_role(auth.uid(), 'admin'::public.app_role)` bajo el rol del cliente autenticado (`authenticated`). Asimismo, cuando un administrador modifica precios o invoca `public.set_daily_usd_exchange_rate(rate)`, las funciones y triggers de precios invocan `private.is_admin_or_service()` y `private.sync_product_pricing(uuid, boolean)`. Si se revoca `USAGE ON SCHEMA private` a `authenticated` (error histórico heredado de las migraciones 25/26), **todas las consultas y escrituras del panel administrativo fallan con `permission denied for schema private`**.

### Por qué es seguro tras la Etapa 4C.4.A
1. **Cero tablas en `private`:** Las 6 tablas privadas heredadas de CLIP/OTP fueron eliminadas definitivamente. El esquema `private` contiene exclusivamente funciones internas.
2. **`anon` nunca tiene `USAGE`:** `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;` seguido únicamente de `GRANT USAGE ON SCHEMA private TO authenticated, service_role;`. Ningún visitante anónimo puede resolver ni invocar nada en `private`.
3. **Separación de políticas `anon` vs `authenticated`:** Ninguna política dirigida a `anon` o `PUBLIC` invoca `private.has_role(...)`, evitando cualquier intento de evaluación sobre `private` en sesiones anónimas.
4. **Lista blanca mínima de `EXECUTE`:** Todas las funciones tienen `REVOKE ALL ... FROM PUBLIC, anon, authenticated;`. `authenticated` recibe `EXECUTE` únicamente en las funciones autorizadas (3 helpers de `private`, 5 funciones de precios y los 7 RPCs transaccionales de pedidos, los cuales validan `private.require_admin_actor()` internamente).
5. **Protección de objetos futuros:** `ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM PUBLIC, anon, authenticated;` y su equivalente en `public`.

---

## 3. Revisión de `SECURITY DEFINER` y `search_path`

Todas las funciones `SECURITY DEFINER` declaran `SET search_path` explícito (incluyendo `pg_temp`) y validan permisos internamente:
1. `private.has_role(_user_id uuid, _role public.app_role)` — lectura booleana sin efectos secundarios sobre `public.user_roles`.
2. `public.handle_new_user()` — trigger sobre `auth.users` (`EXECUTE` revocado de `PUBLIC`, `anon`, `authenticated`).
3. `private.require_admin_actor()`, `private.compute_order_internal_commission(...)`, `private.validate_and_prepare_order_lines(...)` — helpers internos con `EXECUTE` exclusivo de `service_role` (invocados por los RPCs de pedidos).
4. Los 7 RPCs transaccionales de pedidos en `public.*` (`list_admin_registered_customers`, `create_manual_order_atomic`, `update_pending_manual_order_atomic`, `confirm_manual_order_payment_atomic`, `cancel_manual_order_atomic`, `transition_manual_order_status_atomic`, `update_order_operational_fields_atomic`) — cada uno ejecuta `private.require_admin_actor()` como primera instrucción y declara `SET search_path = ... pg_temp`, con `EXECUTE` revocado de `PUBLIC` y `anon`.

Todas las demás funciones de precios y triggers son `SECURITY INVOKER` con `SET search_path` explícito.

---

## 4. Storage (`imagenes-productos`)

- El único bucket creado es `imagenes-productos` con `public = false`, límite de 10 MB y lista blanca de MIME de imagen (`image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/gif`).
- Ninguna política de `storage.objects` concede acceso a `anon` ni a `PUBLIC`.
- Solo administradores autenticados (`private.has_role(auth.uid(), 'admin'::public.app_role)`) pueden listar, subir, actualizar o eliminar imágenes en `imagenes-productos`.
- El público recibe imágenes del catálogo exclusivamente a través de la ruta controlada de servidor `/api/public/img/$name` (`supabaseAdmin`).

---

## 5. Prevención de auto-escalamiento de privilegios

- Un usuario recién registrado no recibe automáticamente ningún rol privilegiado en `public.user_roles`.
- La única política disponible para usuarios no administradores en `public.user_roles` es `SELECT` de sus propias filas (`auth.uid() = user_id`).
- Toda operación `INSERT`, `UPDATE` o `DELETE` en `public.user_roles` exige `private.has_role(auth.uid(), 'admin'::public.app_role)`, por lo que ningún usuario estándar puede asignarse el rol `admin`.
