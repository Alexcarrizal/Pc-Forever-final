-- =============================================================================
-- PCForeverMX · Etapa 7A.8.1.1 · Script 01: Verificación previa a Migración 07
-- ESTRICTAMENTE DE SOLO LECTURA (únicamente consultas SELECT).
-- Ejecutar en Supabase SQL Editor ANTES de aplicar:
--   supabase/migrations/20261210000700_commission_absorption_and_snapshots.sql
--
-- Nota técnica sobre privilegios PUBLIC:
--   PostgreSQL representa el pseudogrupo PUBLIC con `grantee = 0` dentro del
--   ACL (`aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner)))`).
--   Este script NO usa `has_function_privilege('public', ...)` para evitar
--   errores por resolución de rol inexistente en instancias PostgreSQL/Supabase.
-- =============================================================================

-- 1. Contexto de conexión
SELECT
  current_database() AS database_name,
  current_user AS current_sql_user,
  now() AS checked_at_utc;

-- 2. Estado de RLS en las 17 tablas canónicas de public.*
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'assembly_quotes', 'banners', 'brands', 'categories',
    'order_admin_accounting', 'order_events', 'order_inventory_movements',
    'order_items', 'orders', 'pricing_margins', 'pricing_settings',
    'product_pricing', 'products', 'profiles', 'services',
    'site_settings', 'user_roles'
  )
ORDER BY c.relname;

-- 3. Confirmar si columnas, funciones o triggers de la migración 07 ya existen
--    (esperado antes de migrar: 0 filas en columnas nuevas y trigger)
SELECT
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'pricing_settings' AND column_name = 'commission_absorption_policies')
    OR (
      table_name = 'order_admin_accounting'
      AND column_name IN (
        'modality_key_snapshot',
        'original_amount',
        'agreed_final_amount',
        'commission_absorption_mode',
        'merchant_absorption_pct',
        'customer_absorption_pct',
        'customer_absorbed_commission_amount',
        'merchant_absorbed_commission_amount'
      )
    )
  )
ORDER BY table_name, column_name;

SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) AS public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec,
  (pg_get_functiondef(p.oid) LIKE '%commission_absorption_policies%') AS references_modality_policies
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'private'
  AND p.proname IN (
    'is_valid_commission_absorption_policies',
    'resolve_order_modality_key',
    'compute_order_internal_commission',
    'validate_order_accounting_integrity'
  )
ORDER BY n.nspname, p.proname;

SELECT
  t.tgname AS trigger_name,
  c.relname AS table_name,
  t.tgenabled AS enabled_flag
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'order_admin_accounting'
  AND t.tgname = 'trg_order_accounting_validate_integrity'
  AND NOT t.tgisinternal;

-- 4. Verificar fila única de `public.pricing_settings` y columnas previas de comisiones
SELECT
  count(*) AS pricing_settings_rows,
  bool_and(id = true) AS singleton_id_true,
  min(payment_fee) AS payment_fee,
  min(payment_fixed_fee) AS payment_fixed_fee,
  min(payment_fee_iva) AS payment_fee_iva,
  bool_and(msi_enabled) AS msi_enabled,
  min(msi_min_amount) AS msi_min_amount
FROM public.pricing_settings;

-- 5. Inventario de pedidos históricos por estado y forma de pago
SELECT
  o.status,
  o.payment_method,
  count(*) AS orders_count,
  min(o.total) AS min_total,
  max(o.total) AS max_total,
  sum(o.total) AS sum_total
FROM public.orders o
GROUP BY o.status, o.payment_method
ORDER BY o.status, o.payment_method;

-- 6. Diagnóstico de `public.order_admin_accounting` previo al backfill
SELECT
  count(*) AS total_accounting_rows,
  count(*) FILTER (WHERE a.internal_commission_amount IS NULL) AS null_commission_rows,
  count(*) FILTER (WHERE a.internal_commission_amount < 0) AS negative_commission_rows,
  count(*) FILTER (WHERE o.id IS NULL) AS orphan_accounting_rows,
  (
    SELECT count(*)
    FROM public.orders ord
    LEFT JOIN public.order_admin_accounting acc ON acc.order_id = ord.id
    WHERE acc.order_id IS NULL
  ) AS orders_missing_accounting_rows
FROM public.order_admin_accounting a
LEFT JOIN public.orders o ON o.id = a.order_id;

-- 7. Verificar existencia y privilegios actuales del esquema `private` y RPCs de pedidos
SELECT
  'private' AS schema_name,
  has_schema_privilege('anon', 'private', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'private', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'private', 'USAGE') AS service_role_usage;

SELECT
  p.proname AS rpc_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) AS public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'create_manual_order_atomic',
    'update_pending_manual_order_atomic',
    'confirm_manual_order_payment_atomic',
    'cancel_manual_order_atomic'
  )
ORDER BY p.proname;
