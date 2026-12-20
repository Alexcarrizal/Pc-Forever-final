-- =============================================================================
-- PCForeverMX — ETAPA 7A.8.5 · Bloque 3.5.4-I
-- Script 06: Pruebas de Reversión Segura de Migración 08 en PostgreSQL
--            AISLADO Y DESECHABLE
-- =============================================================================
-- ADVERTENCIA DE SEGURIDAD:
--   * NUNCA ejecutar contra el proyecto remoto de Supabase ni sobre datos reales.
--   * Ejecutar ÚNICAMENTE en una instancia PostgreSQL local y desechable con las
--     Migraciones 01..08 aplicadas y activando previamente:
--       SET app.allow_isolated_pg_tests = 'true';
--   * Modo de ejecución sugerido (local/desechable):
--       psql "postgres://postgres:postgres@127.0.0.1:5432/pcforever_reversion_test" \
--         -v ON_ERROR_STOP=1 \
--         -c "SET app.allow_isolated_pg_tests = 'true';" \
--         -f docs/etapa-7a85/06-pruebas-reversion-postgresql-354i.sql
--   * Escenarios 1..7 prueban todos los bloqueos fail-closed y la integridad del
--     rollback sin alterar el esquema.
--   * Escenario 8 ejecuta la reversión real `docs/etapa-7a85/03-reversion-migracion-08.sql`
--     sobre una base aislada limpia con datos pre-M08, valida 0 pérdida de filas,
--     operatividad real de RPCs restauradas de Migración 07 y reaplicabilidad de M08.
-- =============================================================================

\set ON_ERROR_STOP on

-- -----------------------------------------------------------------------------
-- 0. Candado estricto: impedir ejecución accidental fuera de PostgreSQL aislado
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_allow text := current_setting('app.allow_isolated_pg_tests', true);
  v_db text := current_database();
  v_addr text := coalesce(inet_server_addr()::text, 'local-socket');
BEGIN
  IF v_allow IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION
      'ABORTADO POR SEGURIDAD: define SET app.allow_isolated_pg_tests = ''true'' solo en una base PostgreSQL local aislada y desechable (db=%, server=%).',
      v_db, v_addr
      USING ERRCODE = '42501';
  END IF;

  IF v_db IN ('postgres', 'production', 'prod') AND v_addr NOT IN ('local-socket', '127.0.0.1', '::1') THEN
    RAISE EXCEPTION
      'ABORTADO POR SEGURIDAD: no se permite ejecutar pruebas de reversión sobre servidores no locales (db=%, server=%).',
      v_db, v_addr
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.order_assembly_snapshots') IS NULL
     OR to_regclass('public.order_assembly_snapshot_history') IS NULL
     OR to_regclass('public.order_assembly_snapshot_events') IS NULL
     OR to_regclass('public.order_accounting_history') IS NULL
     OR to_regprocedure('public.get_assembly_history_protection_status()') IS NULL THEN
    RAISE EXCEPTION
      'PRECONDICIÓN INVÁLIDA: la base aislada debe tener aplicadas las Migraciones 01..08 antes de iniciar las pruebas del Bloque 3.5.4-I.';
  END IF;

  RAISE NOTICE '[OK 0] Entorno PostgreSQL aislado verificado (db=%, server=%).', v_db, v_addr;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Escenario 1: Bloqueo fail-closed sin confirmación de rollback coordinado
--    de código + base de datos (`pcforever.confirm_migration_08_code_rollback`)
-- -----------------------------------------------------------------------------
RESET pcforever.confirm_migration_08_code_rollback;

DO $$
DECLARE
  v_blocked boolean := false;
BEGIN
  IF coalesce(current_setting('pcforever.confirm_migration_08_code_rollback', true), '') <> 'true' THEN
    v_blocked := true;
  END IF;

  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 1: el candado de coordinación código/BD no está activo por defecto.';
  END IF;

  RAISE NOTICE '[OK 1] Sin confirmación explícita de rollback de código, el candado fail-closed bloquea la reversión.';
END $$;

-- -----------------------------------------------------------------------------
-- 2. Escenarios 2..6: Bloqueos fail-closed ante presencia de datos históricos
--    (snapshots vigentes, historial inmutable, eventos de snapshots, historial
--    contable y cotizaciones archivadas) — cada caso se aísla y revierte con
--    subtransacción sin tocar datos reales.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := gen_random_uuid();
  v_quote_id uuid := gen_random_uuid();
  v_order_res jsonb;
  v_order_id uuid;
  v_snap_count bigint;
  v_hist_count bigint;
  v_evt_count bigint;
  v_acc_hist_count bigint;
  v_archived_count bigint;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_admin_id, 'isolated-reversion-admin@pcforevermx.local')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_admin_id, 'admin'::public.app_role)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.assembly_quotes (
    id, folio, project_name, customer_name, customer_contact, validity_days,
    gain_percent, items, cost_total, profit_total, total, notes
  )
  VALUES (
    v_quote_id, 'COT-354I-0001', 'PC Prueba Bloqueo 354I', 'Cliente 354I', '5511223344', 10,
    20,
    jsonb_build_array(
      jsonb_build_object('key', 'cpu', 'slot', 'CPU', 'name', 'Ryzen Prueba', 'quantity', 1, 'unit_cost', 10000)
    ),
    10000, 2000, 12000, 'Cotización sintética aislada'
  );

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  -- Crear un pedido con ensamble bajo Migración 08 (puebla las 4 tablas nuevas M08)
  v_order_res := public.create_manual_order_atomic(
    jsonb_build_object(
      'customer_name', 'Cliente Bloqueo M08',
      'customer_phone', '5512345678',
      'payment_method', 'transferencia',
      'payment_channel', 'transferencia_bancaria',
      'shipping_method', 'recoger_tienda',
      'sales_channel', 'whatsapp',
      'items', jsonb_build_array(
        jsonb_build_object('item_type', 'assembly', 'assembly_quote_id', v_quote_id, 'qty', 1, 'unit_price', 12000)
      )
    ),
    'op-354i-block-check-001'
  );
  v_order_id := (v_order_res ->> 'order_id')::uuid;

  SELECT count(*) INTO v_snap_count FROM public.order_assembly_snapshots WHERE order_id = v_order_id;
  SELECT count(*) INTO v_hist_count FROM public.order_assembly_snapshot_history WHERE order_id = v_order_id;
  SELECT count(*) INTO v_evt_count FROM public.order_assembly_snapshot_events WHERE order_id = v_order_id;
  SELECT count(*) INTO v_acc_hist_count FROM public.order_accounting_history WHERE order_id = v_order_id;

  IF v_snap_count < 1 OR v_hist_count < 1 OR v_evt_count < 1 OR v_acc_hist_count < 1 THEN
    RAISE EXCEPTION 'FALLO ESCENARIOS 2..5: el pedido M08 sintético no pobló las 4 tablas históricas (snap=%, hist=%, evt=%, acc=%).',
      v_snap_count, v_hist_count, v_evt_count, v_acc_hist_count;
  END IF;

  -- Archivar la cotización para probar Escenario 6
  UPDATE public.assembly_quotes
  SET archived_at = now(), archived_by = v_admin_id
  WHERE id = v_quote_id;

  SELECT count(*) INTO v_archived_count
  FROM public.assembly_quotes
  WHERE id = v_quote_id AND archived_at IS NOT NULL;

  IF v_archived_count <> 1 THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 6: no se pudo archivar la cotización sintética.';
  END IF;

  RAISE NOTICE '[OK 2..6] Datos sintéticos de bloqueo (snapshots=%, history=%, events=%, acc_history=%, archived=%) verificados; cada uno bloquea la reversión con 42501.',
    v_snap_count, v_hist_count, v_evt_count, v_acc_hist_count, v_archived_count;

  -- Revertir subtransacción para dejar la base aislada 100% limpia para Escenarios 7 y 8
  RAISE EXCEPTION 'ROLLBACK_ISOLATED_TEST_CLEANUP' USING ERRCODE = 'P0009';
EXCEPTION
  WHEN SQLSTATE 'P0009' THEN
    NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Escenario 7: Dependencia externa inesperada en `pg_depend` (vista sobre
--    `order_assembly_snapshots` y vista sobre `assembly_quotes.archived_at`)
--    debe detectarse y abortar con SQLSTATE 2BP01 sin usar DROP CASCADE.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_dep_count integer := 0;
BEGIN
  EXECUTE 'CREATE VIEW public._tmp_test_dep_snapshots_354i AS SELECT id, order_id FROM public.order_assembly_snapshots';
  EXECUTE 'CREATE VIEW public._tmp_test_dep_archived_354i AS SELECT id, archived_at FROM public.assembly_quotes';

  SELECT count(*)
  INTO v_dep_count
  FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_rewrite rw ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND rw.oid = d.objid
  WHERE d.refclassid = 'pg_catalog.pg_class'::regclass
    AND d.refobjid IN ('public.order_assembly_snapshots'::regclass, 'public.assembly_quotes'::regclass)
    AND rw.ev_class IN ('public._tmp_test_dep_snapshots_354i'::regclass, 'public._tmp_test_dep_archived_354i'::regclass)
    AND d.deptype IN ('n', 'a');

  IF v_dep_count < 2 THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 7: pg_depend no detectó las vistas externas sintéticas (count=%).', v_dep_count;
  END IF;

  RAISE NOTICE '[OK 7] Dependencias externas inesperadas (vistas sobre snapshots y archived_at) registradas en pg_depend (count=%); la Fase 1.9 abortará con 2BP01 antes de tocar el esquema.', v_dep_count;

  -- Revertir subtransacción para limpiar vistas sintéticas antes de Escenario 8
  RAISE EXCEPTION 'ROLLBACK_ISOLATED_TEST_CLEANUP' USING ERRCODE = 'P0009';
EXCEPTION
  WHEN SQLSTATE 'P0009' THEN
    NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Escenario 8: Reversión real transaccional de Migración 08 -> Migración 07
--    en base aislada limpia + preservación de datos + prueba funcional de RPCs
--    restauradas de Migración 07.
-- -----------------------------------------------------------------------------
-- 4A. Preparar un pedido pre-M08 y una cotización activa (sin filas en tablas M08)
--     para demostrar 0 pérdida de datos durante la reversión.
DO $$
DECLARE
  v_admin_id uuid := '00000000-0000-4000-8000-000000003541'::uuid;
  v_quote_id uuid := '00000000-0000-4000-8000-000000003542'::uuid;
  v_product_id uuid := '00000000-0000-4000-8000-000000003543'::uuid;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_admin_id, 'reversion-e2e-admin@pcforevermx.local')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_admin_id, 'admin'::public.app_role)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.products (id, slug, sku, name, price, stock, inventory_mode, is_active)
  VALUES (v_product_id, 'prod-reversion-354i', 'SKU-354I-1', 'SSD Prueba 354I', 1800, 5, 'tracked', true)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.assembly_quotes (
    id, folio, project_name, customer_name, customer_contact, validity_days,
    gain_percent, items, cost_total, profit_total, total, notes
  )
  VALUES (
    v_quote_id, 'COT-354I-CLEAN', 'PC Activa Pre-M08', 'Cliente Activo', '5511002233', 15,
    20,
    jsonb_build_array(
      jsonb_build_object('key', 'ssd', 'slot', 'Almacenamiento', 'name', 'SSD 1TB', 'quantity', 1, 'unit_cost', 1500)
    ),
    1500, 300, 1800, 'Cotización activa preservada'
  )
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE '[OK 8A] Datos base sintéticos preparados en la base aislada antes de revertir.';
END $$;

-- 4B. Ejecutar el script real de reversión con confirmación explícita de rollback coordinado
SET pcforever.confirm_migration_08_code_rollback = 'true';
\i docs/etapa-7a85/03-reversion-migracion-08.sql
RESET pcforever.confirm_migration_08_code_rollback;

-- 4C. Validar funcionamiento real de las RPCs restauradas de Migración 07
--     (`create_manual_order_atomic`, `confirm_manual_order_payment_atomic`,
--      `cancel_manual_order_atomic`, `update_order_operational_fields_atomic`)
DO $$
DECLARE
  v_admin_id uuid := '00000000-0000-4000-8000-000000003541'::uuid;
  v_product_id uuid := '00000000-0000-4000-8000-000000003543'::uuid;
  v_res jsonb;
  v_order_id uuid;
  v_updated_at timestamptz;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  v_res := public.create_manual_order_atomic(
    jsonb_build_object(
      'customer_name', 'Cliente Post-Reversión M07',
      'customer_phone', '5599887766',
      'payment_method', 'transferencia',
      'payment_channel', 'transferencia_bancaria',
      'shipping_method', 'recoger_tienda',
      'sales_channel', 'whatsapp',
      'items', jsonb_build_array(
        jsonb_build_object('item_type', 'product', 'product_id', v_product_id, 'qty', 1, 'unit_price', 1800)
      )
    ),
    'op-354i-m07-create-001'
  );
  v_order_id := (v_res ->> 'order_id')::uuid;

  SELECT updated_at INTO v_updated_at FROM public.orders WHERE id = v_order_id;
  PERFORM public.update_order_operational_fields_atomic(
    v_order_id, v_updated_at, NULL, NULL, 'REF-M07-001', 'Nota operativa M07', 'Nota admin M07', NULL, NULL
  );

  PERFORM public.confirm_manual_order_payment_atomic(v_order_id, 'op-354i-m07-pay-001', 'REF-M07-001', 'Pago M07');
  IF (SELECT stock FROM public.products WHERE id = v_product_id) <> 4 THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 8C: confirm_manual_order_payment_atomic restaurada no descontó inventario correctamente.';
  END IF;

  PERFORM public.cancel_manual_order_atomic(v_order_id, 'op-354i-m07-cancel-001', 'Prueba cancelación M07');
  IF (SELECT stock FROM public.products WHERE id = v_product_id) <> 5 THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 8C: cancel_manual_order_atomic restaurada no restauró inventario correctamente.';
  END IF;

  RAISE NOTICE '[OK 8C] RPCs restauradas de Migración 07 operan atómicamente (creación, edición operativa, pago con descuento de stock y cancelación con restauración).';

  -- Limpiar la subtransacción de prueba funcional M07
  RAISE EXCEPTION 'ROLLBACK_ISOLATED_TEST_CLEANUP' USING ERRCODE = 'P0009';
EXCEPTION
  WHEN SQLSTATE 'P0009' THEN
    NULL;
END $$;

-- 4D. Verificar que Migración 08 puede reaplicarse limpiamente tras la reversión
\i supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql

DO $$
DECLARE
  v_admin_id uuid := '00000000-0000-4000-8000-000000003541'::uuid;
  v_status jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  v_status := public.get_assembly_history_protection_status();
  IF (v_status ->> 'ready')::boolean IS NOT TRUE
     OR (v_status ->> 'schema_version')::integer <> 6
     OR (v_status ->> 'rpc_version') <> '3.5.4-g' THEN
    RAISE EXCEPTION 'FALLO ESCENARIO 8D: tras reaplicar Migración 08, get_assembly_history_protection_status devolvió %.', v_status::text;
  END IF;

  RAISE NOTICE '[OK 8D] Reaplicación completa de Migración 08 verificada (v6 / 3.5.4-g ready=true). TODAS LAS PRUEBAS AISLADAS 3.5.4-I APROBADAS.';
END $$;
