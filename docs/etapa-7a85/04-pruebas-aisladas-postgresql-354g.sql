-- =============================================================================
-- PCForeverMX — ETAPA 7A.8.5 · Bloque 3.5.4-G
-- Script 04: Pruebas de integración, seguridad, RLS, TRUNCATE, atomicidad e
--            idempotencia en PostgreSQL AISLADO Y DESECHABLE
-- =============================================================================
-- ADVERTENCIA DE SEGURIDAD:
--   * NUNCA ejecutar contra el proyecto remoto de Supabase ni sobre datos reales.
--   * Ejecutar ÚNICAMENTE en una instancia local/desechable de PostgreSQL con las
--     Migraciones 01..08 aplicadas y activando previamente:
--       SET app.allow_isolated_pg_tests = 'true';
--   * Este script envuelve pruebas destructivas/negativas en subtransacciones
--     (bloques BEGIN ... EXCEPTION) y revierte sus datos sintéticos al finalizar.
-- =============================================================================

\set ON_ERROR_STOP on

DO $$
DECLARE
  v_allow text := current_setting('app.allow_isolated_pg_tests', true);
  v_db text := current_database();
BEGIN
  IF v_allow IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ABORTADO POR SEGURIDAD: define SET app.allow_isolated_pg_tests = ''true'' solo en una base PostgreSQL local aislada y desechable (actual db=%).', v_db;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Verificación de privilegios efectivos (has_table_privilege / has_function_privilege)
--    para anon y authenticated (Objetivos 6 y 13)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
  v_priv text;
  v_fn regprocedure;
  v_tables text[] := ARRAY[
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
  ];
  v_private_fns text[] := ARRAY[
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
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF has_table_privilege('anon', format('public.%I', v_tbl), v_priv) THEN
        RAISE EXCEPTION 'FALLO PRIVILEGIOS: anon tiene % en public.%', v_priv, v_tbl;
      END IF;
    END LOOP;

    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF v_tbl <> 'assembly_quotes'
         AND has_table_privilege('authenticated', format('public.%I', v_tbl), v_priv) THEN
        RAISE EXCEPTION 'FALLO PRIVILEGIOS: authenticated tiene escritura directa % en public.%', v_priv, v_tbl;
      END IF;
    END LOOP;

    IF v_tbl = 'assembly_quotes'
       AND has_table_privilege('authenticated', 'public.assembly_quotes', 'TRUNCATE') THEN
      RAISE EXCEPTION 'FALLO PRIVILEGIOS: authenticated tiene TRUNCATE en public.assembly_quotes';
    END IF;
  END LOOP;

  IF has_sequence_privilege('anon', 'public.orders_number_seq', 'USAGE')
     OR has_sequence_privilege('authenticated', 'public.orders_number_seq', 'USAGE') THEN
    RAISE EXCEPTION 'FALLO PRIVILEGIOS: anon o authenticated tienen USAGE en public.orders_number_seq';
  END IF;

  -- Ninguna función privada (incluidos los 7 validadores del Bloque F) debe ser ejecutable por PUBLIC/anon/authenticated
  FOR v_fn IN
    SELECT p.oid::regprocedure
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'private'
      AND p.proname = ANY(v_private_fns)
  LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALLO PRIVILEGIOS: anon puede ejecutar %', v_fn;
    END IF;
    IF has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALLO PRIVILEGIOS: authenticated puede ejecutar %', v_fn;
    END IF;
  END LOOP;

  -- Ninguna RPC pública de pedidos debe ser ejecutable por anon
  FOR v_fn IN
    SELECT p.oid::regprocedure
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'create_manual_order_atomic',
        'update_pending_manual_order_atomic',
        'update_order_operational_fields_atomic',
        'confirm_manual_order_payment_atomic',
        'cancel_manual_order_atomic',
        'transition_manual_order_status_atomic',
        'reconstruct_legacy_assembly_snapshot_atomic',
        'get_assembly_history_protection_status'
      )
  LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALLO PRIVILEGIOS: anon puede ejecutar RPC %', v_fn;
    END IF;
    IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALLO PRIVILEGIOS: authenticated no puede invocar RPC %', v_fn;
    END IF;
  END LOOP;

  RAISE NOTICE '[OK 1] Matriz de privilegios efectivos (tablas, secuencias, validadores privados y RPCs) verificada.';
END $$;

-- -----------------------------------------------------------------------------
-- 2. Protección anti-TRUNCATE en las 9 tablas históricas/transaccionales (Objetivo 10)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
  v_blocked boolean;
  v_tables text[] := ARRAY[
    'orders',
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events',
    'order_assembly_snapshots',
    'order_assembly_snapshot_history',
    'order_assembly_snapshot_events',
    'order_accounting_history'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    v_blocked := false;
    BEGIN
      EXECUTE format('TRUNCATE TABLE public.%I', v_tbl);
    EXCEPTION
      WHEN insufficient_privilege THEN
        v_blocked := true;
    END;
    IF NOT v_blocked THEN
      RAISE EXCEPTION 'FALLO ANTI-TRUNCATE: TRUNCATE sobre public.% NO fue bloqueado con 42501', v_tbl;
    END IF;
  END LOOP;

  RAISE NOTICE '[OK 2] TRUNCATE bloqueado con 42501 en las 9 tablas históricas/transaccionales.';
END $$;

-- -----------------------------------------------------------------------------
-- 3. Suplantación de `SET LOCAL pcforever.in_order_rpc = '1'` rechazada (Objetivo 8)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := gen_random_uuid();
  v_spoof_rejected boolean := false;
  v_order_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_admin_id, 'isolated-admin-test@pcforevermx.local')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_admin_id, 'admin'::public.app_role)
  ON CONFLICT DO NOTHING;

  -- Simular JWT de admin + intento de falsificación de `pcforever.in_order_rpc = '1'`
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);
  PERFORM set_config('pcforever.in_order_rpc', '1', true);
  PERFORM set_config('pcforever.in_reconstruct_rpc', '1', true);

  IF private.is_authorized_order_rpc_context() THEN
    RAISE EXCEPTION 'FALLO SPOOF: is_authorized_order_rpc_context() aceptó SET LOCAL pcforever.in_order_rpc = 1 sin firma de transacción';
  END IF;

  BEGIN
    INSERT INTO public.orders (
      id, order_number, customer_name, customer_phone, status, subtotal, total,
      payment_method, payment_channel, shipping_method, sales_channel
    )
    VALUES (
      v_order_id, 'PCF-SPOOF-0001', 'Cliente Spoof', '5511223344', 'pending', 1000, 1000,
      'transferencia', 'transferencia_bancaria', 'recoger_tienda', 'whatsapp'
    );
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_spoof_rejected := true;
  END;

  IF NOT v_spoof_rejected THEN
    RAISE EXCEPTION 'FALLO SPOOF: escritura directa en public.orders con pcforever.in_order_rpc=1 NO fue bloqueada';
  END IF;

  -- Verificar estado reportado por get_assembly_history_protection_status() como admin
  DECLARE
    v_status jsonb;
  BEGIN
    v_status := public.get_assembly_history_protection_status();
    IF (v_status ->> 'ready')::boolean IS NOT TRUE
       OR (v_status ->> 'schema_version')::integer <> 6
       OR (v_status ->> 'rpc_version') <> '3.5.4-g'
       OR (v_status ->> 'security_atomicity_enforced')::boolean IS NOT TRUE
       OR (v_status ->> 'security_ready')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'FALLO STATUS RPC v6: respuesta inesperada = %', v_status::text;
    END IF;
  END;

  RAISE NOTICE '[OK 3] Suplantación de pcforever.in_order_rpc bloqueada y get_assembly_history_protection_status() reporta v6 / 3.5.4-g ready=true.';
  RAISE EXCEPTION 'ROLLBACK_ISOLATED_TEST_CLEANUP' USING ERRCODE = 'P0009';
EXCEPTION
  WHEN SQLSTATE 'P0009' THEN
    NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Atomicidad completa (rollback sin residuos) + idempotencia con rechazo de
--    reutilización con payload/pedido distinto (Objetivos 1, 5, 9 y 11)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := gen_random_uuid();
  v_quote_id uuid := gen_random_uuid();
  v_product_id uuid := gen_random_uuid();
  v_orders_before integer;
  v_items_before integer;
  v_acc_before integer;
  v_hist_before integer;
  v_res1 jsonb;
  v_res2 jsonb;
  v_order_id uuid;
  v_conflict_rejected boolean := false;
  v_rollback_ok boolean := false;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_admin_id, 'isolated-atomic-admin@pcforevermx.local')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_admin_id, 'admin'::public.app_role)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.products (id, slug, sku, name, price, stock, inventory_mode, is_active)
  VALUES (v_product_id, 'test-gpu-354g', 'SKU-354G-1', 'GPU Prueba 354G', 5000, 1, 'tracked', true);

  INSERT INTO public.assembly_quotes (
    id, folio, project_name, customer_name, customer_contact, validity_days,
    gain_percent, items, cost_total, profit_total, total, notes
  )
  VALUES (
    v_quote_id, 'COT-354G-0001', 'PC Prueba 354G', 'Cliente 354G', '5511223344', 15,
    20,
    jsonb_build_array(
      jsonb_build_object('key', 'cpu', 'slot', 'CPU', 'name', 'CPU Test', 'quantity', 1, 'unit_cost', 10000)
    ),
    10000, 2000, 12000, 'Cotización sintética aislada'
  );

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_orders_before FROM public.orders;
  SELECT count(*) INTO v_items_before FROM public.order_items;
  SELECT count(*) INTO v_acc_before FROM public.order_admin_accounting;
  SELECT count(*) INTO v_hist_before FROM public.order_assembly_snapshot_history;

  -- 4A. Fallo en mitad de creación (segundo artículo inválido) debe revertir TODA la transacción
  BEGIN
    PERFORM public.create_manual_order_atomic(
      jsonb_build_object(
        'customer_name', 'Cliente Rollback',
        'customer_phone', '5512345678',
        'payment_method', 'transferencia',
        'payment_channel', 'transferencia_bancaria',
        'shipping_method', 'recoger_tienda',
        'sales_channel', 'whatsapp',
        'items', jsonb_build_array(
          jsonb_build_object('item_type', 'assembly', 'assembly_quote_id', v_quote_id, 'qty', 1, 'unit_price', 12000),
          jsonb_build_object('item_type', 'product', 'product_id', '00000000-0000-4000-8000-000000000099', 'qty', 1, 'unit_price', 500)
        )
      ),
      'op-354g-rollback-test'
    );
  EXCEPTION
    WHEN no_data_found THEN
      v_rollback_ok := true;
  END;

  IF NOT v_rollback_ok THEN
    RAISE EXCEPTION 'FALLO ATOMICIDAD: creación con producto inexistente debió fallar con P0002';
  END IF;

  IF (SELECT count(*) FROM public.orders) <> v_orders_before
     OR (SELECT count(*) FROM public.order_items) <> v_items_before
     OR (SELECT count(*) FROM public.order_admin_accounting) <> v_acc_before
     OR (SELECT count(*) FROM public.order_assembly_snapshot_history) <> v_hist_before THEN
    RAISE EXCEPTION 'FALLO ATOMICIDAD: quedaron filas huérfanas tras rollback';
  END IF;

  -- 4B. Creación válida + reintento idéntico (idempotent=true) + reutilización con payload distinto (22023)
  v_res1 := public.create_manual_order_atomic(
    jsonb_build_object(
      'customer_name', 'Cliente Idempotente',
      'customer_phone', '5512345678',
      'payment_method', 'transferencia',
      'payment_channel', 'transferencia_bancaria',
      'shipping_method', 'recoger_tienda',
      'sales_channel', 'whatsapp',
      'items', jsonb_build_array(
        jsonb_build_object('item_type', 'assembly', 'assembly_quote_id', v_quote_id, 'qty', 1, 'unit_price', 12000),
        jsonb_build_object('item_type', 'product', 'product_id', v_product_id, 'qty', 1, 'unit_price', 5000)
      )
    ),
    'op-354g-create-001'
  );
  v_order_id := (v_res1 ->> 'order_id')::uuid;

  v_res2 := public.create_manual_order_atomic(
    jsonb_build_object(
      'customer_name', 'Cliente Idempotente',
      'customer_phone', '5512345678',
      'payment_method', 'transferencia',
      'payment_channel', 'transferencia_bancaria',
      'shipping_method', 'recoger_tienda',
      'sales_channel', 'whatsapp',
      'items', jsonb_build_array(
        jsonb_build_object('item_type', 'assembly', 'assembly_quote_id', v_quote_id, 'qty', 1, 'unit_price', 12000),
        jsonb_build_object('item_type', 'product', 'product_id', v_product_id, 'qty', 1, 'unit_price', 5000)
      )
    ),
    'op-354g-create-001'
  );
  IF (v_res2 ->> 'idempotent')::boolean IS NOT TRUE OR (v_res2 ->> 'order_id')::uuid <> v_order_id THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA: reintento idéntico no devolvió idempotent=true para el mismo pedido';
  END IF;

  BEGIN
    PERFORM public.create_manual_order_atomic(
      jsonb_build_object(
        'customer_name', 'Cliente Diferente',
        'customer_phone', '5512345678',
        'payment_method', 'transferencia',
        'payment_channel', 'transferencia_bancaria',
        'shipping_method', 'recoger_tienda',
        'sales_channel', 'whatsapp',
        'items', jsonb_build_array(
          jsonb_build_object('item_type', 'assembly', 'assembly_quote_id', v_quote_id, 'qty', 1, 'unit_price', 12000)
        )
      ),
      'op-354g-create-001'
    );
  EXCEPTION
    WHEN invalid_parameter_value THEN
      v_conflict_rejected := true;
  END;

  IF NOT v_conflict_rejected THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA: reutilizar operation_key con payload distinto NO fue rechazado con 22023';
  END IF;

  -- 4C. Confirmar pago + reintento idempotente + conflicto de payload
  v_res1 := public.confirm_manual_order_payment_atomic(v_order_id, 'op-354g-pay-001', 'REF-001', 'Pago verificado');
  v_res2 := public.confirm_manual_order_payment_atomic(v_order_id, 'op-354g-pay-001', 'REF-001', 'Pago verificado');
  IF (v_res2 ->> 'idempotent')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA PAGO: reintento idéntico no devolvió idempotent=true';
  END IF;

  v_conflict_rejected := false;
  BEGIN
    PERFORM public.confirm_manual_order_payment_atomic(v_order_id, 'op-354g-pay-001', 'REF-DISTINTA', 'Otro texto');
  EXCEPTION
    WHEN invalid_parameter_value THEN
      v_conflict_rejected := true;
  END;
  IF NOT v_conflict_rejected THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA PAGO: reutilizar clave con referencia distinta NO fue rechazado';
  END IF;

  -- 4D. Cancelar pedido pagado (restaura stock) + reintento idempotente + conflicto de clave
  v_res1 := public.cancel_manual_order_atomic(v_order_id, 'op-354g-cancel-001', 'Cancelación prueba');
  IF (SELECT stock FROM public.products WHERE id = v_product_id) <> 1 THEN
    RAISE EXCEPTION 'FALLO ATOMICIDAD CANCELACIÓN: el stock del producto tracked no fue restaurado a 1';
  END IF;

  v_res2 := public.cancel_manual_order_atomic(v_order_id, 'op-354g-cancel-001', 'Cancelación prueba');
  IF (v_res2 ->> 'idempotent')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA CANCELACIÓN: reintento idéntico no devolvió idempotent=true';
  END IF;

  v_conflict_rejected := false;
  BEGIN
    PERFORM public.cancel_manual_order_atomic(v_order_id, 'op-354g-cancel-001', 'Motivo diferente');
  EXCEPTION
    WHEN invalid_parameter_value THEN
      v_conflict_rejected := true;
  END;
  IF NOT v_conflict_rejected THEN
    RAISE EXCEPTION 'FALLO IDEMPOTENCIA CANCELACIÓN: reutilizar clave con motivo distinto NO fue rechazado';
  END IF;

  RAISE NOTICE '[OK 4] Atomicidad, rollback limpio, restauración de stock e idempotencia con detección de conflictos verificados.';
  RAISE EXCEPTION 'ROLLBACK_ISOLATED_TEST_CLEANUP' USING ERRCODE = 'P0009';
EXCEPTION
  WHEN SQLSTATE 'P0009' THEN
    NULL;
END $$;
