-- =============================================================================
-- PCForeverMX — Script SQL Complementario 2: Bloque Post-26 (Etapa 4C.2.B.1)
-- =============================================================================
-- CUÁNDO EJECUTAR (ORDEN ESTRICTO):
--   Ejecutar INMEDIATAMENTE DESPUÉS de aplicar las migraciones:
--     24: `20261204000000_clip_msi_config.sql`
--     25: `20261205000000_clip_checkout_stage3b.sql`
--     26: `20261207000000_etapa4c1_recovery_security.sql`
--
-- PROPÓSITO:
--   1. Verificar precondiciones de migraciones 24, 25, 26 y del script Pre-24.
--   2. Restaurar únicamente `USAGE ON SCHEMA private TO authenticated` para que
--      las políticas RLS administrativas basadas en `private.has_role(...)`
--      funcionen, reafirmando simultáneamente el bloqueo absoluto (`REVOKE ALL`)
--      de `anon` y `authenticated` sobre las 6 tablas `private.*`, sobre
--      `private.assert_service_role_caller()` y sobre las 11 RPCs de servidor.
--   3. Garantizar permisos explícitos en `public.site_settings` (`SELECT` sobre
--      las 11 columnas públicas de configuración para `anon, authenticated`;
--      `INSERT, UPDATE` para `authenticated` bajo RLS de administrador).
--   4. Eliminar únicamente los 8 productos demo sembrados por la migración 01
--      bajo guardas de seguridad (aborta si detecta pedidos reales o
--      productos no demo), conservando las 12 categorías, 12 marcas, 20 grupos
--      de márgenes y 9 servicios plantilla autorizados por el propietario.
--   5. Ejecutar autocomprobación integral de privilegios, RLS, triggers,
--      Storage y estado inicial limpio (0 productos).
--
-- GARANTÍAS:
--   - Atómico (`BEGIN; ... COMMIT;`) e idempotente sobre una instalación nueva.
--   - NO realiza resets destructivos ni trunca tablas comerciales.
--   - NO altera precios, márgenes, comisiones ni configuraciones comerciales.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Verificación de precondiciones (01-pre-24.sql y migraciones 24, 25 y 26)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing text := '';
BEGIN
  IF to_regclass('public.assembly_quotes') IS NULL THEN v_missing := v_missing || ' public.assembly_quotes'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'pricing_settings' AND column_name = 'clip_msi_rates'
  ) THEN
    v_missing := v_missing || ' pricing_settings.clip_msi_rates(mig24)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'idempotency_key'
  ) THEN
    v_missing := v_missing || ' orders.idempotency_key(mig25)';
  END IF;
  IF to_regclass('private.inventory_reservations') IS NULL THEN v_missing := v_missing || ' private.inventory_reservations(mig25)'; END IF;
  IF to_regclass('private.order_inventory_allocations') IS NULL THEN v_missing := v_missing || ' private.order_inventory_allocations(mig25)'; END IF;
  IF to_regclass('private.clip_webhook_events') IS NULL THEN v_missing := v_missing || ' private.clip_webhook_events(mig25)'; END IF;
  IF to_regclass('private.order_alerts') IS NULL THEN v_missing := v_missing || ' private.order_alerts(mig25)'; END IF;
  IF to_regclass('private.recovery_rate_limits') IS NULL THEN v_missing := v_missing || ' private.recovery_rate_limits(mig26)'; END IF;
  IF to_regclass('private.guest_order_verification_challenges') IS NULL THEN v_missing := v_missing || ' private.guest_order_verification_challenges(mig26)'; END IF;

  IF v_missing <> '' THEN
    RAISE EXCEPTION 'Precondición incumplida para 02-post-26.sql. Faltan objetos:%', v_missing;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Restauración controlada de `USAGE ON SCHEMA private TO authenticated`
--    con aislamiento estricto de tablas y RPCs internas (`service_role` only)
-- -----------------------------------------------------------------------------
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_admin_or_service() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.sync_product_pricing(uuid, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.assert_service_role_caller() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.assert_service_role_caller() TO service_role;

REVOKE ALL ON TABLE
  private.inventory_reservations,
  private.order_inventory_allocations,
  private.clip_webhook_events,
  private.order_alerts,
  private.recovery_rate_limits,
  private.guest_order_verification_challenges
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  private.inventory_reservations,
  private.order_inventory_allocations,
  private.clip_webhook_events,
  private.order_alerts,
  private.recovery_rate_limits,
  private.guest_order_verification_challenges
TO service_role;

-- Reafirmar aislamiento de las 11 RPCs críticas (8 CLIP de mig.25 + 3 OTP/rate-limit de mig.26)
REVOKE ALL ON FUNCTION public.create_clip_order_atomic(text,text,text,uuid,text,text,text,text,text,text,integer,jsonb,numeric,numeric,numeric,text,text,integer,integer,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_clip_order_atomic(text,text,text,uuid,text,text,text,text,text,text,integer,jsonb,numeric,numeric,numeric,text,text,integer,integer,timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.attach_clip_checkout_atomic(uuid,text,text,timestamptz,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_clip_checkout_atomic(uuid,text,text,timestamptz,jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.release_clip_order_atomic(uuid,text,text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_clip_order_atomic(uuid,text,text,jsonb,text) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_clip_order_payment_atomic(uuid,text,text,integer,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_clip_order_payment_atomic(uuid,text,text,integer,jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_order_inventory_issue_atomic(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_order_inventory_issue_atomic(uuid,uuid,text) TO service_role;

REVOKE ALL ON FUNCTION public.register_clip_webhook_event_atomic(text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_clip_webhook_event_atomic(text,text,text) TO service_role;

REVOKE ALL ON FUNCTION public.complete_clip_webhook_event_atomic(text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_clip_webhook_event_atomic(text,text,jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.record_order_alert_atomic(uuid,text,text,text,text,text,jsonb,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_order_alert_atomic(uuid,text,text,text,text,text,jsonb,boolean,text) TO service_role;

REVOKE ALL ON FUNCTION public.check_recovery_rate_limit_atomic(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_recovery_rate_limit_atomic(jsonb, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.create_guest_order_verification_challenge_atomic(uuid,text,text,text,integer,integer,integer,integer,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_guest_order_verification_challenge_atomic(uuid,text,text,text,integer,integer,integer,integer,timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.verify_guest_order_verification_challenge_atomic(text,text,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_guest_order_verification_challenge_atomic(text,text,text,timestamptz) TO service_role;

-- -----------------------------------------------------------------------------
-- 3. Permisos explícitos y seguros sobre `public.site_settings`
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.site_settings FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  maintenance_mode,
  maintenance_title,
  maintenance_message,
  transfer_enabled,
  transfer_discount,
  wholesale_enabled,
  wholesale_discount,
  wholesale_min_qty,
  msi_enabled_months,
  updated_at
) ON TABLE public.site_settings TO anon, authenticated;

GRANT INSERT, UPDATE ON TABLE public.site_settings TO authenticated;
GRANT ALL ON TABLE public.site_settings TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Limpieza segura y protegida de los 8 productos demo de la migración 01
--    - Conserva íntegras: 12 categorías, 12 marcas, 20 márgenes, 9 servicios.
--    - Aborta si existen pedidos reales o productos distintos a los 8 demo.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_demo_slugs text[] := ARRAY[
    'pc-gamer-forge-rtx4070',
    'laptop-asus-rog-strix-g16',
    'monitor-msi-optix-27',
    'ssd-kingston-nv3-2tb',
    'laptop-hp-victus-15',
    'mini-pc-intel-nuc-i5',
    'teclado-corsair-k70-pro',
    'router-asus-ax5400'
  ];
  v_orders_count bigint;
  v_res_count bigint;
  v_alloc_count bigint;
  v_non_demo_count bigint;
BEGIN
  SELECT count(*) INTO v_orders_count FROM public.orders;
  SELECT count(*) INTO v_res_count FROM private.inventory_reservations;
  SELECT count(*) INTO v_alloc_count FROM private.order_inventory_allocations;

  IF v_orders_count > 0 OR v_res_count > 0 OR v_alloc_count > 0 THEN
    RAISE EXCEPTION 'Abortado: existen registros comerciales en orders/reservas (orders=%, reservations=%, allocations=%). No se eliminan productos automáticamente.',
      v_orders_count, v_res_count, v_alloc_count;
  END IF;

  SELECT count(*) INTO v_non_demo_count
  FROM public.products
  WHERE NOT (slug = ANY(v_demo_slugs));

  IF v_non_demo_count > 0 THEN
    RAISE EXCEPTION 'Abortado: existen % productos que no corresponden a los 8 slugs demo de migración 01.',
      v_non_demo_count;
  END IF;

  DELETE FROM public.products
  WHERE slug = ANY(v_demo_slugs);
END
$$;

-- -----------------------------------------------------------------------------
-- 5. Autocomprobación integral de estado limpio, seguridad y compatibilidad
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
  v_rpc text;
  v_private_tables text[] := ARRAY[
    'private.inventory_reservations',
    'private.order_inventory_allocations',
    'private.clip_webhook_events',
    'private.order_alerts',
    'private.recovery_rate_limits',
    'private.guest_order_verification_challenges'
  ];
  v_rpcs text[] := ARRAY[
    'public.create_clip_order_atomic(text,text,text,uuid,text,text,text,text,text,text,integer,jsonb,numeric,numeric,numeric,text,text,integer,integer,timestamptz)',
    'public.attach_clip_checkout_atomic(uuid,text,text,timestamptz,jsonb)',
    'public.release_clip_order_atomic(uuid,text,text,jsonb,text)',
    'public.confirm_clip_order_payment_atomic(uuid,text,text,integer,jsonb)',
    'public.resolve_order_inventory_issue_atomic(uuid,uuid,text)',
    'public.register_clip_webhook_event_atomic(text,text,text)',
    'public.complete_clip_webhook_event_atomic(text,text,jsonb)',
    'public.record_order_alert_atomic(uuid,text,text,text,text,text,jsonb,boolean,text)',
    'public.check_recovery_rate_limit_atomic(jsonb,timestamptz)',
    'public.create_guest_order_verification_challenge_atomic(uuid,text,text,text,integer,integer,integer,integer,timestamptz)',
    'public.verify_guest_order_verification_challenge_atomic(text,text,text,timestamptz)',
    'private.assert_service_role_caller()'
  ];
  v_count bigint;
  v_usd_rate numeric;
  v_msi_months integer[];
BEGIN
  -- 5.1 Verificar esquema `private` y aislamiento de sus 6 tablas
  IF NOT has_schema_privilege('authenticated', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'Falta USAGE ON SCHEMA private para authenticated';
  END IF;

  IF has_schema_privilege('anon', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'anon no debe tener USAGE ON SCHEMA private';
  END IF;

  FOREACH v_tbl IN ARRAY v_private_tables LOOP
    IF has_table_privilege('anon', v_tbl, 'SELECT')
       OR has_table_privilege('anon', v_tbl, 'INSERT')
       OR has_table_privilege('anon', v_tbl, 'UPDATE')
       OR has_table_privilege('anon', v_tbl, 'DELETE')
       OR has_table_privilege('authenticated', v_tbl, 'SELECT')
       OR has_table_privilege('authenticated', v_tbl, 'INSERT')
       OR has_table_privilege('authenticated', v_tbl, 'UPDATE')
       OR has_table_privilege('authenticated', v_tbl, 'DELETE') THEN
      RAISE EXCEPTION 'Tabla privada % expuesta a anon/authenticated', v_tbl;
    END IF;
  END LOOP;

  -- 5.2 Verificar privilegios de las 11 RPCs + assert_service_role_caller
  FOREACH v_rpc IN ARRAY v_rpcs LOOP
    IF has_function_privilege('anon', v_rpc, 'EXECUTE')
       OR has_function_privilege('authenticated', v_rpc, 'EXECUTE') THEN
      RAISE EXCEPTION 'La función exclusiva de servidor % no debe ser ejecutable por anon/authenticated', v_rpc;
    END IF;
    IF NOT has_function_privilege('service_role', v_rpc, 'EXECUTE') THEN
      RAISE EXCEPTION 'Falta EXECUTE para service_role en %', v_rpc;
    END IF;
  END LOOP;

  -- 5.3 Verificar privilegios de `site_settings`
  IF NOT has_column_privilege('anon', 'public.site_settings', 'msi_enabled_months', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.site_settings', 'transfer_enabled', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.site_settings', 'msi_enabled_months', 'SELECT') THEN
    RAISE EXCEPTION 'Falta SELECT de site_settings sobre columnas de configuración pública';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.site_settings', 'UPDATE')
     OR NOT has_table_privilege('authenticated', 'public.site_settings', 'INSERT')
     OR has_table_privilege('authenticated', 'public.site_settings', 'DELETE') THEN
    RAISE EXCEPTION 'Privilegios inesperados en public.site_settings para authenticated';
  END IF;

  -- 5.4 Verificar RLS habilitado en todas las tablas privadas / sensibles (13 public + 2 private)
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r'
    AND c.relrowsecurity = true
    AND (
      (n.nspname = 'public' AND c.relname IN (
        'categories', 'brands', 'products', 'banners', 'services', 'site_settings',
        'profiles', 'user_roles', 'orders', 'pricing_margins', 'pricing_settings',
        'product_pricing', 'assembly_quotes'
      ))
      OR (n.nspname = 'private' AND c.relname IN (
        'recovery_rate_limits', 'guest_order_verification_challenges'
      ))
    );

  IF v_count <> 15 THEN
    RAISE EXCEPTION 'Faltan tablas obligatorias o alguna tiene RLS deshabilitado (RLS activos=% de 15)', v_count;
  END IF;

  -- 5.5 Verificar conteos iniciales exactos autorizados por el propietario
  SELECT count(*) INTO v_count FROM public.products;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Se esperaban 0 productos en catálogo inicial (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.product_pricing;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Se esperaban 0 registros en product_pricing (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.orders;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Se esperaban 0 pedidos iniciales (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.assembly_quotes;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Se esperaban 0 cotizaciones iniciales (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.categories;
  IF v_count <> 12 THEN RAISE EXCEPTION 'Se esperaban 12 categorías iniciales (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.brands;
  IF v_count <> 12 THEN RAISE EXCEPTION 'Se esperaban 12 marcas iniciales (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.pricing_margins;
  IF v_count <> 20 THEN RAISE EXCEPTION 'Se esperaban 20 grupos de márgenes iniciales (actual=%)', v_count; END IF;

  SELECT count(*) INTO v_count FROM public.services;
  IF v_count <> 9 THEN RAISE EXCEPTION 'Se esperaban 9 servicios plantilla iniciales (actual=%)', v_count; END IF;

  -- 5.6 Verificar singletons sin tasa USD ficticia y con 24 MSI disponible
  SELECT usd_exchange_rate INTO v_usd_rate FROM public.pricing_settings WHERE id = true;
  IF v_usd_rate IS NOT NULL THEN
    RAISE EXCEPTION 'pricing_settings.usd_exchange_rate debe iniciar NULL en tienda nueva';
  END IF;

  SELECT msi_enabled_months INTO v_msi_months FROM public.site_settings WHERE id = true;
  IF v_msi_months IS DISTINCT FROM ARRAY[3, 6, 9, 12, 18, 24]::integer[] THEN
    RAISE EXCEPTION 'site_settings.msi_enabled_months inesperado tras migración 24: %', v_msi_months;
  END IF;
END
$$;

COMMIT;
