-- =============================================================================
-- PCForeverMX — ETAPA 7A.8.5 · Fase 3.5.4-G
-- Script 02: Verificación POSTERIOR a la Migración 08 (100% SOLO LECTURA)
-- =============================================================================
-- Ejecutar manualmente en Supabase SQL Editor DESPUÉS de aplicar la migración 08.
-- Valida estructura, FK en modo RESTRICT, compatibilidad con pedidos históricos,
-- columnas de archivado, tablas append-only, triggers (incluidos BEFORE TRUNCATE),
-- RLS, privilegios efectivos (has_table_privilege / has_function_privilege),
-- funciones SECURITY DEFINER con search_path seguro y estado reportado por
-- `get_assembly_history_protection_status()` sin realizar ninguna escritura.
-- =============================================================================

-- 1. Confirmar FK `order_items_assembly_quote_id_fkey` en modo RESTRICT y
--    coherencia `order_items_assembly_quote_type_coherent` (NOT VALID compatible con legados)
SELECT
  c.conname AS constraint_name,
  c.convalidated AS is_validated_on_legacy_rows,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname = 'order_items'
  AND c.conname IN (
    'order_items_assembly_quote_id_fkey',
    'order_items_assembly_quote_type_coherent'
  )
ORDER BY c.conname;

-- 2. Confirmar columnas `archived_at` y `archived_by` + restricción de coherencia
SELECT
  column_name,
  data_type,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'assembly_quotes'
  AND column_name IN ('archived_at', 'archived_by')
ORDER BY column_name;

SELECT
  conname,
  pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.assembly_quotes'::regclass
  AND conname = 'assembly_quotes_archive_coherence';

-- 3. Confirmar columnas de trazabilidad de origen y precisión numérica ampliada (Bloque 3.5.4-F)
--    `quoted_gain_percent` = numeric(8,4), `line_gross_margin_pct` = numeric(16,4)
SELECT
  table_name,
  column_name,
  data_type,
  numeric_precision,
  numeric_scale,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('order_assembly_snapshots', 'order_assembly_snapshot_history')
  AND column_name IN (
    'assembly_quote_id',
    'record_origin',
    'evidence_reference',
    'quoted_gain_percent',
    'line_gross_margin_pct'
  )
ORDER BY table_name, column_name;

-- 3b. Confirmar restricciones numéricas (`quoted_gain_percent <= 1000`, coherencia de margen y cotas)
SELECT
  t.relname AS table_name,
  c.conname AS constraint_name,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname IN ('order_assembly_snapshots', 'order_assembly_snapshot_history')
  AND c.contype = 'c'
ORDER BY t.relname, c.conname;

-- 4. Confirmar RLS activado y políticas en las tablas de protección histórica
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'assembly_quotes',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY c.relname;

SELECT
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'assembly_quotes',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY tablename, policyname;

-- 5. Confirmar privilegios mínimos en tablas de snapshots e historial (cero permisos a anon/PUBLIC)
SELECT
  table_name,
  grantee,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY table_name, grantee, privilege_type;

-- 6. Confirmar índices parciales y de historial
SELECT
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'assembly_quotes_active_total_created_idx',
    'assembly_quotes_archived_at_idx',
    'order_items_assembly_quote_id_idx',
    'order_assembly_snapshots_order_id_idx',
    'order_assembly_snapshots_assembly_quote_id_idx',
    'order_assembly_snapshot_history_order_line_ver_idx',
    'order_assembly_snapshot_history_quote_id_idx',
    'order_assembly_snapshot_history_captured_by_idx',
    'order_assembly_snapshot_events_order_created_idx',
    'order_assembly_snapshot_events_order_line_idx',
    'order_assembly_snapshot_events_from_quote_idx',
    'order_assembly_snapshot_events_to_quote_idx',
    'idx_order_accounting_history_order_version',
    'idx_order_accounting_history_created_at'
  )
ORDER BY tablename, indexname;

-- 7. Confirmar triggers de protección en tablas históricas y de pedidos
--    (incluyendo los 9 triggers `trg_*_forbid_truncate` de protección contra TRUNCATE)
SELECT
  c.relname AS table_name,
  tg.tgname AS trigger_name,
  pg_get_triggerdef(tg.oid) AS trigger_definition
FROM pg_trigger tg
JOIN pg_class c ON c.oid = tg.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT tg.tgisinternal
  AND c.relname IN (
    'orders',
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events',
    'assembly_quotes',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY c.relname, tg.tgname;

-- 8. Confirmar existencia, `SECURITY DEFINER`, `search_path` (con `pg_temp`) y privilegios
--    efectivos (`has_function_privilege`) de funciones privadas y RPCs públicas
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  p.prosecdef AS security_definer,
  p.proconfig AS function_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE (n.nspname = 'private' AND p.proname IN (
    'rpc_context_secret',
    'enter_order_rpc_context',
    'is_authorized_order_rpc_context',
    'resolve_admin_actor_identity',
    'forbid_historical_table_truncate',
    'is_valid_uuid_text',
    'is_finite_numeric',
    'parse_strict_uuid',
    'parse_strict_boolean',
    'parse_strict_integer',
    'parse_strict_finite_numeric',
    'validate_and_normalize_snapshot_components',
    'build_order_accounting_snapshot_json',
    'compute_commission_from_frozen_rates',
    'guard_assembly_quote_delete',
    'guard_assembly_quote_archived_readonly',
    'guard_order_items_history_protection',
    'guard_order_assembly_snapshots_mutation',
    'guard_order_assembly_snapshot_history_immutable',
    'guard_order_assembly_snapshot_events_immutable',
    'guard_order_accounting_history_mutation',
    'validate_and_prepare_order_lines_v2',
    'validate_order_integrity',
    'validate_order_accounting_integrity'
  ))
   OR (n.nspname = 'public' AND p.proname IN (
    'create_manual_order_atomic',
    'update_pending_manual_order_atomic',
    'update_order_operational_fields_atomic',
    'confirm_manual_order_payment_atomic',
    'cancel_manual_order_atomic',
    'transition_manual_order_status_atomic',
    'reconstruct_legacy_assembly_snapshot_atomic',
    'get_assembly_history_protection_status'
  ))
ORDER BY n.nspname, p.proname;

-- 8b. Matriz de privilegios efectivos en tablas y secuencias (`has_table_privilege` / `has_sequence_privilege`)
--     Para `anon`: todo debe ser `false`. Para `authenticated`: cero permisos de escritura directa.
SELECT
  t.relname AS table_name,
  t.relrowsecurity AS rls_enabled,
  has_table_privilege('anon', format('public.%I', t.relname), 'SELECT') AS anon_sel,
  has_table_privilege('anon', format('public.%I', t.relname), 'INSERT') AS anon_ins,
  has_table_privilege('anon', format('public.%I', t.relname), 'UPDATE') AS anon_upd,
  has_table_privilege('anon', format('public.%I', t.relname), 'DELETE') AS anon_rem,
  has_table_privilege('anon', format('public.%I', t.relname), 'TRUNCATE') AS anon_trc,
  has_table_privilege('authenticated', format('public.%I', t.relname), 'SELECT') AS auth_sel,
  has_table_privilege('authenticated', format('public.%I', t.relname), 'INSERT') AS auth_ins,
  has_table_privilege('authenticated', format('public.%I', t.relname), 'UPDATE') AS auth_upd,
  has_table_privilege('authenticated', format('public.%I', t.relname), 'DELETE') AS auth_rem,
  has_table_privilege('authenticated', format('public.%I', t.relname), 'TRUNCATE') AS auth_trc
FROM pg_class t
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname IN (
    'orders',
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events',
    'assembly_quotes',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY t.relname;

SELECT
  has_sequence_privilege('anon', 'public.orders_number_seq', 'USAGE') AS anon_seq_usage,
  has_sequence_privilege('authenticated', 'public.orders_number_seq', 'USAGE') AS auth_seq_usage;

-- 8c. Confirmar ausencia de cascadas destructivas (`confdeltype = 'r'` RESTRICT en todas las FKs históricas)
SELECT
  t.relname AS table_name,
  c.conname AS fk_name,
  c.confdeltype AS fk_action_code,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND c.contype = 'f'
  AND t.relname IN (
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY t.relname, c.conname;

-- 9. Comparar conteos posteriores contra la línea base (cero pérdida ni alteración de legados)
--    y confirmar cero snapshots fabricados retroactivamente al instalar
SELECT
  (SELECT count(*) FROM public.orders) AS post_orders_count,
  (SELECT count(*) FROM public.order_items) AS post_order_items_count,
  (SELECT count(*) FROM public.order_items WHERE item_type = 'assembly' AND assembly_quote_id IS NULL) AS preserved_legacy_null_quote_items,
  (SELECT count(*) FROM public.order_admin_accounting) AS post_accounting_count,
  (SELECT count(*) FROM public.assembly_quotes) AS post_assembly_quotes_count,
  (SELECT count(*) FROM public.order_assembly_snapshots) AS post_snapshots_count,
  (SELECT count(*) FROM public.order_assembly_snapshot_history) AS post_snapshot_history_count,
  (SELECT count(*) FROM public.order_accounting_history) AS post_accounting_history_count;

-- 10. Verificación final del estado de protección reportado por PostgreSQL
--     (debe devolver ready = true, schema_version = 6, rpc_version = '3.5.4-g',
--      legacy_compatibility_enforced = true, numeric_validation_enforced = true,
--      security_atomicity_enforced = true, security_ready = true)
SELECT public.get_assembly_history_protection_status() AS protection_status;
