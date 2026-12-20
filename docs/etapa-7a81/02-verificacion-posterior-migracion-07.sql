-- =============================================================================
-- PCForeverMX · Etapa 7A.8.1.1 · Script 02: Verificación posterior a Migración 07
-- ESTRICTAMENTE DE SOLO LECTURA (únicamente consultas SELECT).
-- Ejecutar en Supabase SQL Editor DESPUÉS de aplicar:
--   supabase/migrations/20261210000700_commission_absorption_and_snapshots.sql
--
-- Nota técnica sobre privilegios PUBLIC:
--   PostgreSQL representa el pseudogrupo PUBLIC con `grantee = 0` dentro del
--   ACL (`aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner)))`).
--   Este script NO usa `has_function_privilege('public', ...)` para evitar
--   errores por resolución de rol inexistente en instancias PostgreSQL/Supabase.
-- =============================================================================

-- 1. Contexto de verificación
SELECT
  current_database() AS database_name,
  current_user AS current_sql_user,
  now() AS verified_at_utc;

-- 2. Verificar funciones en esquema `private`, volatilidad, search_path, integración de tasas
--    y privilegios mínimos (public_exec = false, anon_exec = false en todas)
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  p.provolatile AS volatility,
  p.proconfig AS function_config,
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
ORDER BY p.proname;

-- 3. Matriz de pruebas vivas de solo lectura sobre `private.is_valid_commission_absorption_policies(jsonb)`
--    Todas las filas deben mostrar `passed = true`.
WITH cases(case_name, payload, expected) AS (
  VALUES
    ('objeto_vacio_inicial', '{}'::jsonb, true),
    ('null_sql', NULL::jsonb, false),
    ('arreglo_json', '[]'::jsonb, false),
    ('objeto_incompleto_msi_12_vacio', '{"msi_12": {}}'::jsonb, false),
    (
      'campo_obligatorio_json_null_enabled',
      '{"tarjeta_credito": {"enabled": null, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'clave_modalidad_desconocida',
      '{"criptomoneda": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'clave_interna_desconocida',
      '{"tarjeta_credito": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null, "campo_extra": 123}}'::jsonb,
      false
    ),
    (
      'canal_invalido_enlace_pago_en_terminal',
      '{"enlace_pago": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'canal_invalido_tarjeta_debito_en_enlace',
      '{"tarjeta_debito": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'sobretasa_msi_en_una_exhibicion',
      '{"tarjeta_credito": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 4.5, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'incoherencia_modo_a_con_share_positivo',
      '{"tarjeta_credito": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 10, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'incoherencia_modo_b_con_share_menor_100',
      '{"msi_12": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 12.77, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "customer_100", "customer_share_pct": 80, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'incoherencia_modo_c_con_share_cero',
      '{"msi_12": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 12.77, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "shared", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'incoherencia_modo_c_con_share_100',
      '{"msi_12": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 12.77, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "shared", "customer_share_pct": 100, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'tasa_efectiva_con_iva_mayor_o_igual_100',
      '{"msi_24": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 40, "additional_msi_pct": 50, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      false
    ),
    (
      'candado_contractual_rechaza_compliance_authorized_true_con_6_chars',
      '{"msi_12": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 12.77, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "customer_100", "customer_share_pct": 100, "compliance_authorized": true, "compliance_reference": "123456"}}'::jsonb,
      false
    ),
    (
      'valido_modo_a_y_modos_b_c_simulacion',
      '{"tarjeta_debito": {"enabled": true, "channel": "terminal_fisica", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 0, "absorption_mode": "pc_forever_100", "customer_share_pct": 0, "compliance_authorized": false, "compliance_reference": null}, "enlace_pago": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 0, "fixed_fee_mxn": 4, "iva_pct": 16, "min_amount": 0, "absorption_mode": "customer_100", "customer_share_pct": 100, "compliance_authorized": false, "compliance_reference": null}, "msi_12": {"enabled": true, "channel": "enlace_manual", "base_fee_pct": 3.6, "additional_msi_pct": 12.77, "fixed_fee_mxn": 0, "iva_pct": 16, "min_amount": 500, "absorption_mode": "shared", "customer_share_pct": 50, "compliance_authorized": false, "compliance_reference": null}}'::jsonb,
      true
    )
)
SELECT
  case_name,
  expected,
  private.is_valid_commission_absorption_policies(payload) AS actual,
  (private.is_valid_commission_absorption_policies(payload) IS NOT DISTINCT FROM expected) AS passed
FROM cases;

-- 4. Verificar columnas nuevas (`original_amount` y `agreed_final_amount` deben ser `is_nullable = 'NO'`),
--    CHECK constraints validadas y trigger de coherencia cruzada en `order_admin_accounting`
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
  c.conrelid::regclass AS table_name,
  c.conname AS constraint_name,
  c.convalidated AS is_validated,
  pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
WHERE c.conname IN (
  'pricing_settings_commission_absorption_valid',
  'order_admin_accounting_modality_key_valid',
  'order_admin_accounting_absorption_mode_valid',
  'order_admin_accounting_absorption_pcts_valid',
  'order_admin_accounting_absorption_amounts_valid'
)
ORDER BY table_name, constraint_name;

SELECT
  t.tgname AS trigger_name,
  c.relname AS table_name,
  t.tgenabled AS enabled_flag,
  pg_get_triggerdef(t.oid) AS trigger_definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'order_admin_accounting'
  AND t.tgname = 'trg_order_accounting_validate_integrity'
  AND NOT t.tgisinternal;

-- 5. Verificar integridad 100% del backfill histórico y coherencia cruzada con `public.orders.total`
--    (todas las columnas de anomalía deben ser 0)
SELECT
  count(*) AS total_accounting_rows,
  count(*) FILTER (WHERE a.original_amount IS NULL OR a.agreed_final_amount IS NULL) AS missing_amount_snapshots,
  count(*) FILTER (WHERE abs(a.agreed_final_amount - o.total) > 0.01) AS mismatch_agreed_vs_order_total,
  count(*) FILTER (
    WHERE a.commission_absorption_mode = 'pc_forever_100'
      AND (
        a.original_amount IS DISTINCT FROM o.total
        OR a.agreed_final_amount IS DISTINCT FROM o.total
        OR a.merchant_absorption_pct IS DISTINCT FROM 100
        OR a.customer_absorption_pct IS DISTINCT FROM 0
        OR a.customer_absorbed_commission_amount IS DISTINCT FROM 0
        OR abs(a.merchant_absorbed_commission_amount - GREATEST(0, COALESCE(a.internal_commission_amount, 0))) > 0.01
      )
  ) AS incoherent_mode_a_rows,
  count(*) FILTER (
    WHERE a.commission_absorption_mode = 'customer_100'
      AND (
        a.merchant_absorbed_commission_amount IS DISTINCT FROM 0
        OR abs(a.customer_absorbed_commission_amount - GREATEST(0, COALESCE(a.internal_commission_amount, 0))) > 0.02
      )
  ) AS incoherent_mode_b_rows,
  count(*) FILTER (
    WHERE a.commission_absorption_mode = 'shared'
      AND (
        abs(a.customer_absorbed_commission_amount - round(GREATEST(0, COALESCE(a.internal_commission_amount, 0)) * a.customer_absorption_pct / 100.0, 2)) > 0.02
        OR abs(a.merchant_absorbed_commission_amount - round(GREATEST(0, COALESCE(a.internal_commission_amount, 0)) * a.merchant_absorption_pct / 100.0, 2)) > 0.02
      )
  ) AS incoherent_mode_c_rows,
  count(*) FILTER (
    WHERE abs(
      (a.customer_absorbed_commission_amount + a.merchant_absorbed_commission_amount)
      - COALESCE(a.internal_commission_amount, 0)
    ) > 0.02
  ) AS incoherent_commission_split_rows,
  (
    SELECT count(*)
    FROM public.orders ord
    LEFT JOIN public.order_admin_accounting acc ON acc.order_id = ord.id
    WHERE acc.order_id IS NULL
  ) AS orders_missing_accounting_rows
FROM public.order_admin_accounting a
JOIN public.orders o ON o.id = a.order_id;

-- 6. Verificar RPCs actualizadas (privilegios mínimos con aclexplode para PUBLIC,
--    persistencia atómica de snapshots y guarda IF NOT FOUND de fila contable)
SELECT
  p.proname AS rpc_name,
  EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
    WHERE a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) AS public_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec,
  (pg_get_functiondef(p.oid) LIKE '%modality_key_snapshot%'
    AND pg_get_functiondef(p.oid) LIKE '%merchant_absorbed_commission_amount%') AS writes_absorption_snapshot_atomically,
  (pg_get_functiondef(p.oid) LIKE '%Falta el registro contable en order_admin_accounting%') AS enforces_missing_accounting_guard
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

-- 7. Confirmar que RLS permanece activo en todas las 17 tablas de public.*
SELECT
  count(*) AS total_canonical_tables,
  count(*) FILTER (WHERE c.relrowsecurity) AS tables_with_rls_enabled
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
  );
