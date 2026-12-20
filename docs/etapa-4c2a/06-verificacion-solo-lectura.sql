-- =============================================================================
-- PCForeverMX — Consultas SQL de Verificación (EXCLUSIVAMENTE SOLO LECTURA)
-- Etapa 4C.2.A — Preparación de la nueva base de datos Supabase
--
-- ADVERTENCIA DE USO:
--   - Este archivo contiene ÚNICAMENTE sentencias SELECT de solo lectura.
--   - No modifica tablas, datos, permisos ni configuraciones.
--   - NO ejecutar todavía contra la base de datos actual hasta recibir
--     autorización expresa en la Etapa 4C.2.B.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- BLOQUE A: Identificación del entorno y verificación de base de datos vacía
-- Resultado esperado ANTES de instalar:
--   - 0 tablas en 'public' y esquema 'private' inexistente
--   - 0 usuarios en auth.users
-- Resultado esperado DESPUÉS de instalar:
--   - 12 tablas esperadas en 'public' + 6 tablas en 'private'
-- -----------------------------------------------------------------------------
SELECT current_database() AS database_name, current_user AS session_user, version() AS pg_version;

SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_schema IN ('public', 'private')
  AND table_type = 'BASE TABLE'
ORDER BY table_schema, table_name;

SELECT count(*) AS total_auth_users FROM auth.users;


-- -----------------------------------------------------------------------------
-- BLOQUE B: Inventario de tablas, columnas y tipos de datos
-- Resultado esperado DESPUÉS de instalar (con brechas resueltas):
--   - public: assembly_quotes, banners, brands, categories, orders,
--     pricing_margins, pricing_settings, product_pricing, products, profiles,
--     services, site_settings, user_roles (13 tablas)
--   - private: clip_webhook_events, guest_order_verification_challenges,
--     inventory_reservations, order_alerts, order_inventory_allocations,
--     recovery_rate_limits (6 tablas)
--   - Verificar presencia crítica de: site_settings.msi_enabled_months,
--     products.free_shipping, products.inventory_mode, orders.idempotency_key
-- -----------------------------------------------------------------------------
SELECT table_schema, table_name, column_name, data_type, udt_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema IN ('public', 'private')
ORDER BY table_schema, table_name, ordinal_position;


-- -----------------------------------------------------------------------------
-- BLOQUE C: Extensiones instaladas
-- Resultado esperado:
--   - 'pgcrypto' instalada (necesaria para gen_random_uuid() si PG < 13 o utilidades)
--   - 'uuid-ossp' opcional
-- -----------------------------------------------------------------------------
SELECT extname, extversion, extnamespace::regnamespace::text AS schema_name
FROM pg_extension
ORDER BY extname;


-- -----------------------------------------------------------------------------
-- BLOQUE D: Funciones RPC y triggers (incluye SECURITY DEFINER y search_path)
-- Resultado esperado:
--   - En public: 8 RPCs CLIP (Etapa 3B), 3 RPCs recuperación/rate-limit (Etapa 4C.1),
--     5 funciones de precios/tipo de cambio y utilidades de actualización/validación
--   - En private: has_role, assert_service_role_caller, validate_order_integrity
--   - TODAS las funciones SECURITY DEFINER deben mostrar proconfig con search_path fijo
-- -----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, p.proname;

SELECT
  n.nspname AS table_schema,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS trigger_enabled,
  pg_get_triggerdef(t.oid) AS trigger_definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal
  AND (n.nspname IN ('public', 'private') OR (n.nspname = 'auth' AND c.relname = 'users'))
ORDER BY n.nspname, c.relname, t.tgname;


-- -----------------------------------------------------------------------------
-- BLOQUE E: Índices y restricciones (UNIQUE parciales, CHECK y FK)
-- Resultado esperado:
--   - En public.orders: orders_idempotency_key_unique_idx,
--     orders_clip_checkout_id_unique_idx, orders_clip_payment_id_unique_idx
--     con predicado WHERE (<col> IS NOT NULL)
--   - Restricciones CHECK en pricing_settings, site_settings, products, orders y private.*
-- -----------------------------------------------------------------------------
SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname IN ('public', 'private')
ORDER BY schemaname, tablename, indexname;

SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  con.conname AS constraint_name,
  con.contype AS constraint_type,
  pg_get_constraintdef(con.oid) AS constraint_definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, c.relname, con.contype, con.conname;


-- -----------------------------------------------------------------------------
-- BLOQUE F: Seguridad RLS, políticas y esquemas privados
-- Resultado esperado:
--   - relrowsecurity = true en TODAS las tablas privadas y de catálogo en public,
--     y también en private.recovery_rate_limits y private.guest_order_verification_challenges
--   - NINGUNA política para anon/public en orders, profiles, user_roles,
--     pricing_settings, product_pricing, pricing_margins, assembly_quotes ni private.*
-- -----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'private')
  AND c.relkind = 'r'
ORDER BY n.nspname, c.relname;

SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname IN ('public', 'private', 'storage')
ORDER BY schemaname, tablename, policyname;


-- -----------------------------------------------------------------------------
-- BLOQUE G: Matriz de privilegios efectivos (anon, authenticated, service_role)
-- Resultado esperado:
--   - anon: CERO privilegios en orders, profiles, user_roles, pricing_*,
--     assembly_quotes y tablas/funciones private.*
--   - authenticated: USAGE en schema private (para evaluar private.has_role),
--     SELECT en 18 columnas no internas de orders, UPDATE solo en orders.status,
--     CERO EXECUTE en las 11 RPCs exclusivas de service_role
--   - service_role: EXECUTE en las 11 RPCs y acceso total en tablas private.*
-- -----------------------------------------------------------------------------
SELECT
  r.rolname AS role_name,
  has_schema_privilege(r.rolname, 'private', 'USAGE') AS can_use_private_schema
FROM pg_roles r
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY r.rolname;

SELECT grantee, table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema IN ('public', 'private')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY table_schema, table_name, grantee, privilege_type;

SELECT grantee, table_schema, table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('orders', 'site_settings')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_name, grantee, column_name, privilege_type;

SELECT routine_schema, routine_name, grantee, privilege_type
FROM information_schema.role_routine_grants
WHERE routine_schema IN ('public', 'private')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY routine_schema, routine_name, grantee;


-- -----------------------------------------------------------------------------
-- BLOQUE H: Buckets y políticas de Supabase Storage
-- Resultado esperado:
--   - 3 buckets creados: 'imagenes-productos', 'videos-productos', 'fichas-tecnicas'
--   - Todos con public = false (acceso público controlado por rutas /api/public/*)
-- -----------------------------------------------------------------------------
SELECT id, name, public, file_size_limit, allowed_mime_types, created_at
FROM storage.buckets
ORDER BY id;


-- -----------------------------------------------------------------------------
-- BLOQUE I: Registro de migraciones (cuando se apliquen vía Supabase CLI)
-- Nota: Si el esquema 'supabase_migrations' no existe (p. ej. instalación manual
--       por SQL Editor), esta consulta puede omitirse sin afectar la base.
-- -----------------------------------------------------------------------------
SELECT to_regclass('supabase_migrations.schema_migrations') AS migration_registry_table;


-- -----------------------------------------------------------------------------
-- BLOQUE J: Verificación de tienda limpia (cero datos comerciales anteriores)
-- Resultado esperado en tienda nueva lista para arrancar:
--   - products = 0 (tras limpiar los 8 productos demo de la migración 01)
--   - orders = 0, assembly_quotes = 0, profiles <= 1 (solo admin si ya se creó)
--   - private.* = 0 en las 6 tablas
-- -----------------------------------------------------------------------------
SELECT 'products' AS tabla, count(*) AS total FROM public.products
UNION ALL
SELECT 'orders', count(*) FROM public.orders
UNION ALL
SELECT 'profiles', count(*) FROM public.profiles
UNION ALL
SELECT 'user_roles', count(*) FROM public.user_roles
UNION ALL
SELECT 'categories', count(*) FROM public.categories
UNION ALL
SELECT 'brands', count(*) FROM public.brands
UNION ALL
SELECT 'services', count(*) FROM public.services
UNION ALL
SELECT 'banners', count(*) FROM public.banners
UNION ALL
SELECT 'pricing_margins', count(*) FROM public.pricing_margins
UNION ALL
SELECT 'product_pricing', count(*) FROM public.product_pricing;


-- -----------------------------------------------------------------------------
-- BLOQUE K: Configuración inicial singleton esperada
-- Resultado esperado:
--   - Exactamente 1 fila en public.site_settings (id = true, maintenance_mode = false)
--   - Exactamente 1 fila en public.pricing_settings (id = true, clip_fee = 3.6,
--     clip_fee_iva = 16, clip_msi_enabled = true, clip_msi_min_amount = 500)
-- -----------------------------------------------------------------------------
SELECT id, maintenance_mode, transfer_enabled, wholesale_enabled, msi_enabled_months
FROM public.site_settings;

SELECT
  id,
  rounding,
  min_margin,
  clip_fee,
  clip_fee_iva,
  clip_msi_enabled,
  clip_msi_min_amount,
  clip_msi_rates
FROM public.pricing_settings;


-- -----------------------------------------------------------------------------
-- BLOQUE L: Integridad referencial y ausencia de duplicados en triggers/índices
-- Resultado esperado:
--   - 0 triggers duplicados llamando validate_order_integrity
--   - 0 registros huérfanos en user_roles o orders
-- -----------------------------------------------------------------------------
SELECT
  t.tgname AS trigger_name,
  n.nspname || '.' || p.proname AS invoked_function
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE t.tgrelid = to_regclass('public.orders')
  AND NOT t.tgisinternal;
