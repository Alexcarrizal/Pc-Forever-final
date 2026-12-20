-- =============================================================================
-- PCForeverMX — Script de Verificación Posterior (100% SOLO LECTURA)
-- Actualizado en Etapa 4C.4.E (Paquete Canónico de 6 Migraciones)
-- =============================================================================
-- Propósito:
--   Ejecutar en Supabase Dashboard -> SQL Editor DESPUÉS de aplicar en orden
--   las 6 migraciones canónicas (`20261208000100` a `20261208000600`) sobre la
--   nueva base de datos.
--
-- Garantías:
--   - Contiene exclusivamente consultas `SELECT` (cero DDL, cero DML).
--   - Valida las 17 tablas públicas activas (0 en `private`), 30 columnas en
--     `orders`, 20 columnas en `order_admin_accounting`, 7 RPCs transaccionales
--     de pedidos, 5 funciones de precios, configuración comercial de
--     financiamiento/formas de pago/apartado informativo, RLS, privilegios
--     mínimos, Storage, ausencia total de objetos CLIP/OTP y conteos iniciales.
-- =============================================================================

-- 1. Resumen ejecutivo de validación (todas las banderas deben devolver `true`)
SELECT
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'categories', 'brands', 'products', 'banners', 'services', 'site_settings',
    'profiles', 'user_roles', 'orders', 'order_items', 'order_admin_accounting',
    'order_inventory_movements', 'order_events', 'pricing_margins',
    'pricing_settings', 'product_pricing', 'assembly_quotes'
  )) = 17 AS ok_17_public_tables,
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'private') = 0 AS ok_0_private_tables,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = true
     AND c.relname IN (
       'categories', 'brands', 'products', 'banners', 'services', 'site_settings',
       'profiles', 'user_roles', 'orders', 'order_items', 'order_admin_accounting',
       'order_inventory_movements', 'order_events', 'pricing_margins',
       'pricing_settings', 'product_pricing', 'assembly_quotes'
     )) = 17 AS ok_rls_enabled_all_17,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'orders') = 30 AS ok_orders_30_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'order_items') = 19 AS ok_order_items_19_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'order_admin_accounting') = 20 AS ok_order_admin_accounting_20_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'order_inventory_movements') = 16 AS ok_order_inventory_movements_16_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'order_events') = 10 AS ok_order_events_10_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'pricing_settings'
     AND column_name IN (
       'payment_fee', 'payment_fixed_fee', 'payment_fee_iva', 'payment_channel_rates',
       'financing_tariff_reference', 'financing_tariff_updated_at',
       'msi_enabled', 'msi_min_amount', 'msi_rates'
     )) = 9 AS ok_9_financing_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'site_settings'
     AND column_name IN ('enabled_payment_methods', 'layaway_enabled', 'layaway_info_text')) = 3 AS ok_3_public_payment_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'pricing_settings'
     AND column_name IN ('clip_fee', 'clip_fee_iva', 'clip_msi_enabled', 'clip_msi_min_amount', 'clip_msi_rates')) = 0 AS ok_0_legacy_clip_pricing_columns,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'orders'
     AND column_name IN (
       'clip_checkout_id', 'clip_payment_id', 'clip_payload', 'idempotency_key',
       'checkout_session_token_hash', 'checkout_attempt_id', 'payment_url',
       'payment_expires_at', 'payment_status_detail', 'paid_at',
       'inventory_status', 'inventory_notes', 'inventory_resolved_at',
       'inventory_resolved_by', 'clip_last_synced_at', 'clip_sync_error'
     )) = 0 AS ok_0_legacy_clip_order_columns,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname IN (
     'cost_in_mxn', 'round_catalog_price', 'category_margins_for',
     'recalc_product_sale_price', 'set_daily_usd_exchange_rate'
   )) = 5 AS ok_5_pricing_functions,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'private' AND p.proname = 'is_valid_payment_channel_rates') = 1 AS ok_private_channel_rates_validator,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname IN (
     'list_admin_registered_customers',
     'create_manual_order_atomic',
     'update_pending_manual_order_atomic',
     'confirm_manual_order_payment_atomic',
     'cancel_manual_order_atomic',
     'transition_manual_order_status_atomic',
     'update_order_operational_fields_atomic'
   )) = 7 AS ok_7_manual_order_rpcs,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname IN (
     'create_clip_order_atomic', 'attach_clip_checkout_atomic', 'release_clip_order_atomic',
     'confirm_clip_order_payment_atomic', 'resolve_order_inventory_issue_atomic',
     'register_clip_webhook_event_atomic', 'complete_clip_webhook_event_atomic',
     'record_order_alert_atomic', 'check_recovery_rate_limit_atomic',
     'create_guest_order_verification_challenge_atomic',
     'verify_guest_order_verification_challenge_atomic'
   )) = 0 AS ok_0_legacy_clip_otp_rpcs,
  (SELECT count(*) FROM storage.buckets WHERE id = 'imagenes-productos' AND public = false) = 1 AS ok_bucket_imagenes_private,
  (SELECT count(*) FROM storage.buckets WHERE id IN ('videos-productos', 'fichas-tecnicas')) = 0 AS ok_0_excluded_buckets,
  (SELECT count(*) FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'datasheet_url') = 0 AS ok_0_datasheet_url_column;

-- 2. Verificar conteos exactos de datos iniciales autorizados (catálogo inicia con 0 productos y 0 pedidos)
SELECT
  (SELECT count(*) FROM public.categories) AS categories_count_expected_12,
  (SELECT count(*) FROM public.brands) AS brands_count_expected_12,
  (SELECT count(*) FROM public.pricing_margins) AS pricing_margins_count_expected_20,
  (SELECT count(*) FROM public.services) AS services_count_expected_9,
  (SELECT count(*) FROM public.site_settings) AS site_settings_count_expected_1,
  (SELECT count(*) FROM public.pricing_settings) AS pricing_settings_count_expected_1,
  (SELECT count(*) FROM public.products) AS products_count_expected_0,
  (SELECT count(*) FROM public.product_pricing) AS product_pricing_count_expected_0,
  (SELECT count(*) FROM public.orders) AS orders_count_expected_0,
  (SELECT count(*) FROM public.order_items) AS order_items_count_expected_0,
  (SELECT count(*) FROM public.order_admin_accounting) AS order_admin_accounting_count_expected_0,
  (SELECT count(*) FROM public.order_inventory_movements) AS order_inventory_movements_count_expected_0,
  (SELECT count(*) FROM public.order_events) AS order_events_count_expected_0,
  (SELECT count(*) FROM public.assembly_quotes) AS assembly_quotes_count_expected_0,
  (SELECT count(*) FROM public.banners) AS banners_count_expected_0,
  (SELECT count(*) FROM public.profiles) AS profiles_count_expected_0,
  (SELECT count(*) FROM public.user_roles) AS user_roles_count_expected_0;

-- 3. Verificar valores singleton iniciales (`site_settings` y `pricing_settings`)
SELECT
  id,
  maintenance_mode,
  transfer_enabled,
  transfer_discount,
  wholesale_enabled,
  wholesale_discount,
  wholesale_min_qty,
  msi_enabled_months,
  enabled_payment_methods,
  layaway_enabled,
  layaway_info_text
FROM public.site_settings;

SELECT
  id,
  rounding,
  min_margin,
  card_fee,
  payment_fee,
  payment_fixed_fee,
  payment_fee_iva,
  payment_channel_rates,
  financing_tariff_reference,
  financing_tariff_updated_at,
  msi_enabled,
  msi_min_amount,
  msi_rates,
  other_fee,
  green_threshold,
  yellow_threshold,
  wholesale_mode,
  usd_exchange_rate,
  exchange_rate_updated_at
FROM public.pricing_settings;

-- 4. Verificar privilegios críticos de esquema, tablas, columnas y funciones
SELECT
  has_schema_privilege('anon', 'private', 'USAGE') AS anon_has_private_usage_expected_false,
  has_schema_privilege('authenticated', 'private', 'USAGE') AS auth_has_private_usage_expected_true,
  has_table_privilege('anon', 'public.pricing_settings', 'SELECT') AS anon_pricing_settings_expected_false,
  has_table_privilege('anon', 'public.product_pricing', 'SELECT') AS anon_product_pricing_expected_false,
  has_table_privilege('anon', 'public.pricing_margins', 'SELECT') AS anon_pricing_margins_expected_false,
  has_table_privilege('anon', 'public.assembly_quotes', 'SELECT') AS anon_assembly_quotes_expected_false,
  has_table_privilege('anon', 'public.orders', 'SELECT') AS anon_orders_expected_false,
  has_table_privilege('anon', 'public.order_items', 'SELECT') AS anon_order_items_expected_false,
  has_table_privilege('anon', 'public.order_admin_accounting', 'SELECT') AS anon_order_accounting_expected_false,
  has_table_privilege('anon', 'public.order_inventory_movements', 'SELECT') AS anon_order_inv_mov_expected_false,
  has_table_privilege('anon', 'public.order_events', 'SELECT') AS anon_order_events_expected_false,
  has_table_privilege('anon', 'public.profiles', 'SELECT') AS anon_profiles_expected_false,
  has_table_privilege('anon', 'public.user_roles', 'SELECT') AS anon_user_roles_expected_false,
  has_column_privilege('anon', 'public.site_settings', 'msi_enabled_months', 'SELECT') AS anon_site_settings_msi_expected_true,
  has_column_privilege('anon', 'public.site_settings', 'enabled_payment_methods', 'SELECT') AS anon_site_settings_pm_expected_true,
  has_column_privilege('anon', 'public.site_settings', 'layaway_enabled', 'SELECT') AS anon_site_settings_layaway_expected_true,
  has_column_privilege('anon', 'public.site_settings', 'layaway_info_text', 'SELECT') AS anon_site_settings_layaway_text_expected_true,
  has_table_privilege('authenticated', 'public.site_settings', 'UPDATE') AS auth_site_settings_update_expected_true,
  has_table_privilege('authenticated', 'public.site_settings', 'DELETE') AS auth_site_settings_delete_expected_false,
  -- Cero escrituras directas de `authenticated` en tablas de pedidos (todo pasa por RPCs atómicos)
  has_table_privilege('authenticated', 'public.orders', 'INSERT') AS auth_orders_insert_expected_false,
  has_table_privilege('authenticated', 'public.orders', 'UPDATE') AS auth_orders_update_expected_false,
  has_table_privilege('authenticated', 'public.orders', 'DELETE') AS auth_orders_delete_expected_false,
  has_table_privilege('authenticated', 'public.order_items', 'INSERT') AS auth_order_items_insert_expected_false,
  has_table_privilege('authenticated', 'public.order_admin_accounting', 'UPDATE') AS auth_order_accounting_update_expected_false,
  has_table_privilege('authenticated', 'public.order_inventory_movements', 'INSERT') AS auth_order_inv_mov_insert_expected_false,
  has_table_privilege('authenticated', 'public.order_inventory_movements', 'DELETE') AS auth_order_inv_mov_delete_expected_false,
  has_table_privilege('authenticated', 'public.order_events', 'INSERT') AS auth_order_events_insert_expected_false,
  has_table_privilege('authenticated', 'public.order_events', 'DELETE') AS auth_order_events_delete_expected_false,
  -- `anon` jamás puede ejecutar RPCs transaccionales de pedidos
  has_function_privilege('anon', 'public.create_manual_order_atomic(jsonb, text)', 'EXECUTE') AS anon_exec_create_order_expected_false,
  has_function_privilege('anon', 'public.confirm_manual_order_payment_atomic(uuid, text, text, text)', 'EXECUTE') AS anon_exec_confirm_payment_expected_false,
  has_function_privilege('anon', 'public.cancel_manual_order_atomic(uuid, text, text)', 'EXECUTE') AS anon_exec_cancel_order_expected_false;

-- 5. Verificar que NINGUNA política RLS sobre tablas privadas o Storage exponga a `anon` o `public`
SELECT
  schemaname,
  tablename,
  policyname,
  roles,
  cmd
FROM pg_policies
WHERE (
    schemaname = 'public'
    AND tablename IN (
      'pricing_settings', 'product_pricing', 'pricing_margins', 'assembly_quotes',
      'orders', 'order_items', 'order_admin_accounting', 'order_inventory_movements',
      'order_events', 'profiles', 'user_roles'
    )
    AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  )
  OR (
    schemaname = 'storage'
    AND tablename = 'objects'
    AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  )
ORDER BY schemaname, tablename, policyname;

-- 6. Inventario completo de políticas RLS activas en `public` y `storage`
SELECT
  schemaname,
  tablename,
  policyname,
  roles,
  cmd
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
ORDER BY schemaname, tablename, policyname;

-- 7. Inventario de triggers activos (no internos) en `public` y `auth.users`
SELECT
  n.nspname AS table_schema,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled,
  pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal
  AND (n.nspname = 'public' OR (n.nspname = 'auth' AND c.relname = 'users'))
ORDER BY n.nspname, c.relname, t.tgname;

-- 8. Verificar `SECURITY DEFINER` y `search_path` explícito en funciones propias
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  p.prosecdef AS is_security_definer,
  p.proconfig AS config_settings
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, p.proname;

-- 9. Verificar bucket de Storage (`imagenes-productos` único y privado)
SELECT
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
FROM storage.buckets
ORDER BY id;
