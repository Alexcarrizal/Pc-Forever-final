-- =============================================================================
-- PCForeverMX — ETAPA 7A.8.5 · Fase 3.5.4-G
-- Script 01: Verificación PREVIA a la Migración 08 (100% SOLO LECTURA)
-- =============================================================================
-- Ejecutar manualmente en Supabase SQL Editor ANTES de aplicar la migración 08
-- cuando exista autorización expresa. No realiza ninguna escritura.
-- =============================================================================

-- 1. Estado actual de la clave foránea `order_items_assembly_quote_id_fkey`
SELECT
  c.conname AS constraint_name,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND t.relname = 'order_items'
  AND c.conname = 'order_items_assembly_quote_id_fkey';

-- 2. Verificar ausencia de referencias huérfanas no nulas en `order_items.assembly_quote_id`
SELECT
  count(*) AS orphan_assembly_quote_refs
FROM public.order_items oi
LEFT JOIN public.assembly_quotes aq ON aq.id = oi.assembly_quote_id
WHERE oi.assembly_quote_id IS NOT NULL
  AND aq.id IS NULL;

-- 3. Conteo de líneas de ensamble existentes y diagnóstico de registros históricos incompletos
--    (las filas heredadas incompletas se preservan intactas sin impedir la instalación)
SELECT
  count(*) FILTER (WHERE item_type = 'assembly') AS assembly_type_items,
  count(*) FILTER (WHERE assembly_quote_id IS NOT NULL) AS linked_quote_items,
  count(*) FILTER (WHERE item_type = 'assembly' AND assembly_quote_id IS NULL) AS legacy_assembly_null_quote_items,
  count(*) FILTER (WHERE item_type <> 'assembly' AND assembly_quote_id IS NOT NULL) AS legacy_non_assembly_with_quote_items,
  count(*) AS total_order_items
FROM public.order_items;

-- 4. Diagnóstico de pedidos históricos previos sin registro en `order_admin_accounting`
SELECT
  count(*) AS total_orders,
  count(oaa.order_id) AS orders_with_accounting,
  count(*) FILTER (WHERE oaa.order_id IS NULL) AS legacy_orders_without_accounting
FROM public.orders o
LEFT JOIN public.order_admin_accounting oaa ON oaa.order_id = o.id;

-- 5. Línea base de conteos antes de la Migración 08 (para verificar cero pérdida tras migrar)
SELECT
  (SELECT count(*) FROM public.orders) AS baseline_orders_count,
  (SELECT count(*) FROM public.order_items) AS baseline_order_items_count,
  (SELECT count(*) FROM public.order_admin_accounting) AS baseline_accounting_count,
  (SELECT count(*) FROM public.assembly_quotes) AS baseline_assembly_quotes_count;

-- 6. Verificar columnas actuales de `public.assembly_quotes`
SELECT
  column_name,
  data_type,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'assembly_quotes'
ORDER BY ordinal_position;

-- 7. Verificar que aún no existen las tablas nuevas de la Migración 08 (0 filas antes de migrar)
SELECT
  table_schema,
  table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  )
ORDER BY table_name;

-- 8. Verificar índices existentes en `assembly_quotes` y `order_items`
SELECT
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('assembly_quotes', 'order_items')
ORDER BY tablename, indexname;

-- 9. Diagnóstico numérico previo en `assembly_quotes` (verificar compatibilidad con `gain_percent <= 1000`)
SELECT
  count(*) AS total_quotes,
  min(gain_percent) AS min_gain_percent,
  max(gain_percent) AS max_gain_percent,
  count(*) FILTER (WHERE gain_percent = 1000) AS quotes_with_gain_1000,
  count(*) FILTER (WHERE gain_percent < 0 OR gain_percent > 1000) AS quotes_out_of_range_gain,
  min(cost_total) AS min_cost_total,
  max(cost_total) AS max_cost_total,
  min(total) AS min_total,
  max(total) AS max_total
FROM public.assembly_quotes;

-- 10. Diagnóstico de precios de venta cero y descuentos del 100% en `order_items` existentes
SELECT
  item_type,
  count(*) AS total_lines,
  count(*) FILTER (WHERE unit_price = 0) AS zero_unit_price_lines,
  count(*) FILTER (WHERE line_total = 0) AS zero_line_total_lines,
  count(*) FILTER (WHERE discount_amount > round(unit_price * qty, 2)) AS excess_discount_lines
FROM public.order_items
GROUP BY item_type
ORDER BY item_type;

-- 11. Diagnóstico previo de privilegios efectivos sobre tablas de pedidos y secuencia `orders_number_seq`
SELECT
  t.relname AS table_name,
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
    'assembly_quotes'
  )
ORDER BY t.relname;

SELECT
  has_sequence_privilege('anon', 'public.orders_number_seq', 'USAGE') AS anon_seq_usage,
  has_sequence_privilege('authenticated', 'public.orders_number_seq', 'USAGE') AS auth_seq_usage;

-- 12. Diagnóstico previo de acciones FK en tablas de pedidos (`confdeltype`: r=RESTRICT, c=CASCADE, n=SET NULL)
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
    'order_events'
  )
ORDER BY t.relname, c.conname;
