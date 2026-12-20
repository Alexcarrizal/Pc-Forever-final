-- =============================================================================
-- PCForeverMX — ETAPA 7A.8.5 · Bloque 3.5.4-I
-- Script 03: Reversión Integral, Transaccional y Segura de la Migración 08
--            (Bloques 3.5.4-A a 3.5.4-H · Contrato v6 / 3.5.4-g -> Migración 07)
-- =============================================================================
-- ADVERTENCIA OPERATIVA Y POLÍTICA FAIL-CLOSED:
--   1. Este script NO se ejecuta automáticamente y JAMÁS debe ejecutarse sobre
--      producción sin ventana de mantenimiento y reversión coordinada del código.
--   2. INCOMPATIBILIDAD PARCIAL CON EL CÓDIGO ACTUAL (Bloques A..H):
--      El código actual de PCForeverMX (`src/lib/orders.functions.ts`,
--      `src/lib/assembly-order-guard.ts`, `src/lib/assembly-delete.ts`,
--      `src/integrations/supabase/types.ts`, `OrdersPanel`, `ManualOrderDialog`,
--      `AssembliesPanel`) exige el contrato v6 / `3.5.4-g` de la Migración 08.
--      Si se revierte únicamente la base de datos sin revertir el código:
--        - Las ventas y ediciones comerciales de ensambles quedan bloqueadas
--          fail-closed por `verifyAssemblyOrderProtectionReady()`.
--        - El archivado/restauración de cotizaciones (`archived_at`/`archived_by`)
--          deja de estar disponible.
--        - La reconstrucción histórica (`reconstruct_legacy_assembly_snapshot_atomic`)
--          y el estado de protección (`get_assembly_history_protection_status`)
--          dejan de existir.
--        - La edición operativa de campos fuera de `update_order_operational_fields_atomic`
--          y la preservación de tarifas históricas (`keep_historical`) en pedidos
--          pendientes quedan bloqueadas para evitar que la RPC de Migración 07
--          recalcule comisiones con tarifas actuales.
--      Por seguridad, este script EXIGE confirmación explícita de reversión
--      coordinada de código + base de datos en la sesión antes de ejecutarse:
--        SET pcforever.confirm_migration_08_code_rollback = 'true';
--   3. PROTECCIÓN ABSOLUTA DE DATOS HISTÓRICOS (CERO PÉRDIDA DE DATOS):
--      Si existe al menos 1 registro en cualquiera de las 4 tablas de Migración 08
--      (`order_assembly_snapshots`, `order_assembly_snapshot_history`,
--      `order_assembly_snapshot_events`, `order_accounting_history`), o al menos
--      1 cotización archivada (`archived_at IS NOT NULL OR archived_by IS NOT NULL`),
--      o eventos en `order_events` que referencien snapshots/versiones de M08,
--      o dependencias inesperadas en `pg_depend`, la reversión ABORTA antes de
--      modificar cualquier estructura.
--      NUNCA elimina datos históricos para forzar la reversión.
--   4. CERO `DROP ... CASCADE`:
--      Todas las dependencias se verifican y retiran explícitamente en orden
--      estricto. Cualquier dependencia externa inesperada aborta la transacción.
--   5. RECUPERACIÓN EXACTA DE MIGRACIONES CANÓNICAS 01..07:
--      Las 8 funciones reemplazadas por Migración 08 (5 de Migración 07 y 3 de
--      Migración 03), sus triggers, llaves foráneas y matriz de privilegios
--      mínimos (Migraciones 04 y 07) se restauran fielmente sin aproximaciones.
--   6. EJECUCIÓN 100% TRANSACCIONAL CON VERIFICACIÓN POSTERIOR:
--      Todo el proceso corre dentro de `BEGIN; ... COMMIT;` e incluye una
--      verificación posterior integral que compara conteos de filas previos vs
--      posteriores y valida cada objeto restaurado antes de confirmar.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- FASE 1: PREVALIDACIÓN OBLIGATORIA FAIL-CLOSED (SIN MODIFICAR NINGÚN OBJETO)
-- -----------------------------------------------------------------------------
-- Registra línea base transaccional de conteos para demostrar 0 pérdida de filas
CREATE TEMP TABLE pg_temp._reversion_m08_baseline (
  table_name text PRIMARY KEY,
  row_count bigint NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_confirm_code_rollback text := coalesce(current_setting('pcforever.confirm_migration_08_code_rollback', true), '');
  v_missing_base_tables text[] := ARRAY[]::text[];
  v_missing_base_fns text[] := ARRAY[]::text[];
  v_missing_m07_cols text[] := ARRAY[]::text[];
  v_tbl text;
  v_col text;
  v_sig text;
  v_m08_present boolean := false;
  v_snapshot_count bigint := 0;
  v_history_count bigint := 0;
  v_events_count bigint := 0;
  v_acc_history_count bigint := 0;
  v_archived_count bigint := 0;
  v_m08_order_events_count bigint := 0;
  v_orphan_items_orders bigint := 0;
  v_orphan_items_quotes bigint := 0;
  v_orphan_acc_orders bigint := 0;
  v_missing_acc_for_orders bigint := 0;
  v_incoherent_acc_totals bigint := 0;
  v_orphan_inv_orders bigint := 0;
  v_orphan_inv_items bigint := 0;
  v_orphan_inv_reversals bigint := 0;
  v_orphan_events_orders bigint := 0;
  v_unexpected_deps text := '';
  v_dep_rec record;
  v_owner_issues text := '';
  v_owner_rec record;
  v_cnt bigint;
  v_m08_table_oids oid[] := ARRAY[]::oid[];
  v_m08_proc_oids oid[] := ARRAY[]::oid[];
  v_m08_trigger_oids oid[] := ARRAY[]::oid[];
  v_archived_attnums smallint[] := ARRAY[]::smallint[];
  v_composite_uniq_oid oid := NULL;
BEGIN
  -- 1.1 Bloqueo de coordinación Código + Base de Datos (Requisitos 13 y 14)
  IF v_confirm_code_rollback <> 'true' THEN
    RAISE EXCEPTION
      'Reversión bloqueada por compatibilidad código/esquema: la aplicación actual (Bloques 3.5.4-A..H, contrato v6 / 3.5.4-g) depende de la Migración 08 para ventas de ensambles, archivado/restauración de cotizaciones, historial de versiones, historial contable y reconstrucción histórica. Reversión solo permitida junto con rollback coordinado del código a Migración 07 definiendo previamente: SET pcforever.confirm_migration_08_code_rollback = ''true'';'
      USING ERRCODE = '42501';
  END IF;

  -- 1.2 Verificar existencia de tablas base de Migraciones 01..07
  FOREACH v_tbl IN ARRAY ARRAY[
    'public.orders',
    'public.order_items',
    'public.order_admin_accounting',
    'public.order_inventory_movements',
    'public.order_events',
    'public.assembly_quotes',
    'public.products',
    'public.services',
    'public.pricing_settings',
    'public.site_settings',
    'public.profiles',
    'public.user_roles'
  ] LOOP
    IF to_regclass(v_tbl) IS NULL THEN
      v_missing_base_tables := array_append(v_missing_base_tables, v_tbl);
    END IF;
  END LOOP;

  IF array_length(v_missing_base_tables, 1) IS NOT NULL THEN
    RAISE EXCEPTION
      'Prevalidación fallida: faltan tablas base de Migraciones 01..07 (%). No se puede revertir sobre un esquema incompleto.',
      array_to_string(v_missing_base_tables, ', ')
      USING ERRCODE = '42P01';
  END IF;

  -- 1.3 Verificar existencia de funciones base de Migraciones 01..07 requeridas por las RPCs restauradas
  FOREACH v_sig IN ARRAY ARRAY[
    'public.update_updated_at_column()',
    'private.has_role(uuid, public.app_role)',
    'private.require_admin_actor()',
    'private.resolve_order_modality_key(text, integer)',
    'private.compute_order_internal_commission(numeric, text, integer, text)',
    'private.validate_and_prepare_order_lines(jsonb)'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      v_missing_base_fns := array_append(v_missing_base_fns, v_sig);
    END IF;
  END LOOP;

  IF array_length(v_missing_base_fns, 1) IS NOT NULL THEN
    RAISE EXCEPTION
      'Prevalidación fallida: faltan funciones base de Migraciones 01..07 (%) necesarias para restaurar el estado previo.',
      array_to_string(v_missing_base_fns, ', ')
      USING ERRCODE = '42883';
  END IF;

  -- 1.4 Verificar existencia de las 8 columnas de Migración 07 en public.order_admin_accounting
  FOREACH v_col IN ARRAY ARRAY[
    'modality_key_snapshot',
    'original_amount',
    'agreed_final_amount',
    'commission_absorption_mode',
    'merchant_absorption_pct',
    'customer_absorption_pct',
    'customer_absorbed_commission_amount',
    'merchant_absorbed_commission_amount'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'order_admin_accounting'
        AND column_name = v_col
    ) THEN
      v_missing_m07_cols := array_append(v_missing_m07_cols, v_col);
    END IF;
  END LOOP;

  IF array_length(v_missing_m07_cols, 1) IS NOT NULL THEN
    RAISE EXCEPTION
      'Prevalidación fallida: faltan columnas de Migración 07 en public.order_admin_accounting (%). La base no se encuentra en un estado Migración 07/08 coherente.',
      array_to_string(v_missing_m07_cols, ', ')
      USING ERRCODE = '42703';
  END IF;

  -- 1.5 Verificar que existan artefactos de Migración 08 antes de intentar revertir
  v_m08_present :=
    to_regclass('public.order_assembly_snapshots') IS NOT NULL
    OR to_regclass('public.order_assembly_snapshot_history') IS NOT NULL
    OR to_regclass('public.order_assembly_snapshot_events') IS NOT NULL
    OR to_regclass('public.order_accounting_history') IS NOT NULL
    OR to_regprocedure('public.get_assembly_history_protection_status()') IS NOT NULL
    OR to_regprocedure('private.enter_order_rpc_context(uuid, text)') IS NOT NULL
    OR EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'assembly_quotes'
        AND column_name IN ('archived_at', 'archived_by')
    );

  IF NOT v_m08_present THEN
    RAISE EXCEPTION
      'Prevalidación detenida: no se detectaron estructuras de la Migración 08 instaladas en la base de datos. Nada que revertir.'
      USING ERRCODE = 'P0002';
  END IF;

  -- 1.6 Verificación de propietarios / permisos de ejecución de DDL sobre el esquema objetivo
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    FOR v_owner_rec IN
      SELECT n.nspname || '.' || c.relname AS obj_name, pg_catalog.pg_get_userbyid(c.relowner) AS owner_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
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
        AND NOT pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
    LOOP
      v_owner_issues := v_owner_issues || format('%s (owner=%s); ', v_owner_rec.obj_name, v_owner_rec.owner_name);
    END LOOP;

    IF v_owner_issues <> '' THEN
      RAISE EXCEPTION
        'Prevalidación fallida por privilegios/propietarios: el usuario actual (%) no es propietario ni superusuario para revertir: %',
        current_user, v_owner_issues
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 1.7 POLÍTICA FAIL-CLOSED DE CERO PÉRDIDA DE DATOS HISTÓRICOS
  --     Jamás eliminar filas para hacer pasar la reversión.
  IF to_regclass('public.order_assembly_snapshots') IS NOT NULL THEN
    SELECT count(*) INTO v_snapshot_count FROM public.order_assembly_snapshots;
    IF v_snapshot_count > 0 THEN
      RAISE EXCEPTION
        'Reversión bloqueada por seguridad histórica: existen % snapshots en public.order_assembly_snapshots. Nunca elimines snapshots históricos; conserva la Migración 08 y aplica una migración correctiva hacia adelante.',
        v_snapshot_count
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF to_regclass('public.order_assembly_snapshot_history') IS NOT NULL THEN
    SELECT count(*) INTO v_history_count FROM public.order_assembly_snapshot_history;
    IF v_history_count > 0 THEN
      RAISE EXCEPTION
        'Reversión bloqueada por seguridad histórica: existen % versiones inmutables en public.order_assembly_snapshot_history (incluye originales y/o reconstrucciones históricas). Nunca elimines versiones históricas.',
        v_history_count
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF to_regclass('public.order_assembly_snapshot_events') IS NOT NULL THEN
    SELECT count(*) INTO v_events_count FROM public.order_assembly_snapshot_events;
    IF v_events_count > 0 THEN
      RAISE EXCEPTION
        'Reversión bloqueada por seguridad histórica: existen % eventos de auditoría en public.order_assembly_snapshot_events. Nunca elimines eventos históricos.',
        v_events_count
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF to_regclass('public.order_accounting_history') IS NOT NULL THEN
    SELECT count(*) INTO v_acc_history_count FROM public.order_accounting_history;
    IF v_acc_history_count > 0 THEN
      RAISE EXCEPTION
        'Reversión bloqueada por seguridad histórica: existen % versiones contables inmutables en public.order_accounting_history. Nunca elimines el libro histórico de comisiones y finanzas.',
        v_acc_history_count
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'assembly_quotes'
      AND column_name = 'archived_at'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'assembly_quotes'
        AND column_name = 'archived_by'
    ) THEN
      EXECUTE 'SELECT count(*) FROM public.assembly_quotes WHERE archived_at IS NOT NULL OR archived_by IS NOT NULL'
        INTO v_archived_count;
    ELSE
      EXECUTE 'SELECT count(*) FROM public.assembly_quotes WHERE archived_at IS NOT NULL'
        INTO v_archived_count;
    END IF;

    IF v_archived_count > 0 THEN
      RAISE EXCEPTION
        'Reversión bloqueada por seguridad operativa: existen % cotizaciones archivadas (archived_at IS NOT NULL / archived_by IS NOT NULL). Restáuralas explícitamente y verifica su trazabilidad antes de retirar las columnas de archivado.',
        v_archived_count
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Bloquear también si existen eventos en `public.order_events` que referencien
  -- artefactos exclusivos de Migración 08 (reconstrucciones o versiones M08).
  SELECT count(*)
  INTO v_m08_order_events_count
  FROM public.order_events e
  WHERE e.metadata ? 'history_version_id'
     OR e.metadata ? 'reconstructed_snapshot_version_id'
     OR e.metadata ? 'accounting_history_version_id'
     OR coalesce(e.metadata ->> 'record_origin', '') = 'reconstructed'
     OR coalesce(e.metadata ->> 'edit_classification', '') IN ('commercial_express', 'financial_express', 'commercial_and_financial');

  IF v_m08_order_events_count > 0 THEN
    RAISE EXCEPTION
      'Reversión bloqueada por seguridad histórica: existen % eventos en public.order_events con trazabilidad exclusiva de Migración 08 (reconstrucciones o cambios comerciales/financieros versionados).',
      v_m08_order_events_count
      USING ERRCODE = '42501';
  END IF;

  -- 1.8 Verificación de integridad referencial y contable de los registros existentes
  --     en pedidos, líneas, cotizaciones, contabilidad, movimientos y eventos
  SELECT count(*) INTO v_orphan_items_orders
  FROM public.order_items oi
  LEFT JOIN public.orders o ON o.id = oi.order_id
  WHERE o.id IS NULL;

  IF v_orphan_items_orders > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % filas huérfanas en public.order_items sin pedido en public.orders.',
      v_orphan_items_orders
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_orphan_items_quotes
  FROM public.order_items oi
  LEFT JOIN public.assembly_quotes aq ON aq.id = oi.assembly_quote_id
  WHERE oi.assembly_quote_id IS NOT NULL AND aq.id IS NULL;

  IF v_orphan_items_quotes > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % líneas en public.order_items con assembly_quote_id huérfano.',
      v_orphan_items_quotes
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_orphan_acc_orders
  FROM public.order_admin_accounting a
  LEFT JOIN public.orders o ON o.id = a.order_id
  WHERE o.id IS NULL;

  IF v_orphan_acc_orders > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % registros en public.order_admin_accounting sin pedido asociado.',
      v_orphan_acc_orders
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_missing_acc_for_orders
  FROM public.orders o
  LEFT JOIN public.order_admin_accounting a ON a.order_id = o.id
  WHERE a.order_id IS NULL;

  IF v_missing_acc_for_orders > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % pedidos en public.orders sin fila contable en public.order_admin_accounting.',
      v_missing_acc_for_orders
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_incoherent_acc_totals
  FROM public.order_admin_accounting a
  JOIN public.orders o ON o.id = a.order_id
  WHERE abs(a.agreed_final_amount - o.total) > 0.01;

  IF v_incoherent_acc_totals > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % pedidos cuya contabilidad (agreed_final_amount) difiere de orders.total.',
      v_incoherent_acc_totals
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_orphan_inv_orders
  FROM public.order_inventory_movements m
  LEFT JOIN public.orders o ON o.id = m.order_id
  WHERE o.id IS NULL;

  SELECT count(*) INTO v_orphan_inv_items
  FROM public.order_inventory_movements m
  LEFT JOIN public.order_items oi ON oi.id = m.order_item_id
  WHERE oi.id IS NULL;

  SELECT count(*) INTO v_orphan_inv_reversals
  FROM public.order_inventory_movements r
  LEFT JOIN public.order_inventory_movements m ON m.id = r.reversed_movement_id
  WHERE r.movement_type = 'cancellation_restoration'
    AND (m.id IS NULL OR m.movement_type <> 'sale_deduction');

  IF v_orphan_inv_orders > 0 OR v_orphan_inv_items > 0 OR v_orphan_inv_reversals > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida en public.order_inventory_movements: huérfanos pedido=%, línea=%, reversión=%.',
      v_orphan_inv_orders, v_orphan_inv_items, v_orphan_inv_reversals
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_orphan_events_orders
  FROM public.order_events e
  LEFT JOIN public.orders o ON o.id = e.order_id
  WHERE o.id IS NULL;

  IF v_orphan_events_orders > 0 THEN
    RAISE EXCEPTION
      'Prevalidación fallida: existen % eventos en public.order_events sin pedido asociado.',
      v_orphan_events_orders
      USING ERRCODE = '23503';
  END IF;

  -- 1.9 DETECCIÓN EXHAUSTIVA DE DEPENDENCIAS INESPERADAS EN `pg_depend` (SIN `DROP CASCADE`)
  --     Recopila OIDs de objetos propios de Migración 08 que se eliminarán en orden explícito
  SELECT coalesce(array_agg(c.oid), ARRAY[]::oid[])
  INTO v_m08_table_oids
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN (
      'order_assembly_snapshots',
      'order_assembly_snapshot_history',
      'order_assembly_snapshot_events',
      'order_accounting_history'
    );

  SELECT coalesce(array_agg(p.oid), ARRAY[]::oid[])
  INTO v_m08_proc_oids
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE (
      n.nspname = 'public'
      AND p.proname IN (
        'reconstruct_legacy_assembly_snapshot_atomic',
        'get_assembly_history_protection_status'
      )
    )
    OR (
      n.nspname = 'private'
      AND p.proname IN (
        'resolve_admin_actor_identity',
        'rpc_context_secret',
        'enter_order_rpc_context',
        'is_authorized_order_rpc_context',
        'forbid_historical_table_truncate',
        'guard_assembly_quote_delete',
        'guard_assembly_quote_archived_readonly',
        'guard_order_items_history_protection',
        'guard_order_assembly_snapshot_history_immutable',
        'guard_order_assembly_snapshot_events_immutable',
        'guard_order_assembly_snapshots_mutation',
        'is_valid_uuid_text',
        'is_finite_numeric',
        'parse_strict_uuid',
        'parse_strict_boolean',
        'parse_strict_integer',
        'parse_strict_finite_numeric',
        'validate_and_normalize_snapshot_components',
        'validate_and_prepare_order_lines_v2',
        'build_order_accounting_snapshot_json',
        'compute_commission_from_frozen_rates',
        'guard_order_accounting_history_mutation'
      )
    );

  SELECT coalesce(array_agg(t.oid), ARRAY[]::oid[])
  INTO v_m08_trigger_oids
  FROM pg_catalog.pg_trigger t
  WHERE NOT t.tgisinternal
    AND t.tgname IN (
      'update_order_assembly_snapshots_updated_at',
      'trg_orders_forbid_truncate',
      'trg_order_items_forbid_truncate',
      'trg_order_admin_accounting_forbid_truncate',
      'trg_order_inventory_movements_forbid_truncate',
      'trg_order_events_forbid_truncate',
      'trg_order_assembly_snapshots_forbid_truncate',
      'trg_order_assembly_snapshot_history_forbid_truncate',
      'trg_order_assembly_snapshot_events_forbid_truncate',
      'trg_order_accounting_history_forbid_truncate',
      'trg_assembly_quotes_guard_delete',
      'trg_assembly_quotes_guard_archived_readonly',
      'trg_order_items_guard_history',
      'trg_order_assembly_snapshot_history_immutable',
      'trg_order_assembly_snapshot_events_immutable',
      'trg_order_assembly_snapshots_guard',
      'trg_order_accounting_history_immutable'
    );

  -- 1.9.a Objetos externos dependientes de las 4 tablas de Migración 08
  IF array_length(v_m08_table_oids, 1) IS NOT NULL THEN
    FOR v_dep_rec IN
      SELECT DISTINCT
        pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_obj,
        pg_catalog.pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) AS target_obj
      FROM pg_catalog.pg_depend d
      LEFT JOIN pg_catalog.pg_rewrite rw ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND rw.oid = d.objid
      LEFT JOIN pg_catalog.pg_constraint co ON d.classid = 'pg_catalog.pg_constraint'::regclass AND co.oid = d.objid
      LEFT JOIN pg_catalog.pg_trigger tr ON d.classid = 'pg_catalog.pg_trigger'::regclass AND tr.oid = d.objid
      LEFT JOIN pg_catalog.pg_policy po ON d.classid = 'pg_catalog.pg_policy'::regclass AND po.oid = d.objid
      LEFT JOIN pg_catalog.pg_index ix ON d.classid = 'pg_catalog.pg_class'::regclass AND ix.indexrelid = d.objid
      LEFT JOIN pg_catalog.pg_type ty ON d.classid = 'pg_catalog.pg_type'::regclass AND ty.oid = d.objid
      LEFT JOIN pg_catalog.pg_attrdef ad ON d.classid = 'pg_catalog.pg_attrdef'::regclass AND ad.oid = d.objid
      WHERE d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.refobjid = ANY(v_m08_table_oids)
        AND d.deptype IN ('n', 'a')
        -- Excluir únicamente objetos internos/propios conocidos de las 4 tablas M08
        AND NOT (d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = ANY(v_m08_table_oids))
        AND NOT (d.classid = 'pg_catalog.pg_class'::regclass AND ix.indrelid = ANY(v_m08_table_oids))
        AND NOT (d.classid = 'pg_catalog.pg_constraint'::regclass AND co.conrelid = ANY(v_m08_table_oids))
        AND NOT (d.classid = 'pg_catalog.pg_trigger'::regclass AND tr.oid = ANY(v_m08_trigger_oids))
        AND NOT (
          d.classid = 'pg_catalog.pg_policy'::regclass
          AND po.polrelid = ANY(v_m08_table_oids)
          AND po.polname IN (
            'Admins ven snapshots de ensambles de pedidos',
            'Admins ven historial inmutable de snapshots de ensambles',
            'Admins ven eventos historicos de snapshots de ensambles',
            'Admins ven historial contable de pedidos'
          )
        )
        AND NOT (d.classid = 'pg_catalog.pg_type'::regclass AND ty.typrelid = ANY(v_m08_table_oids))
        AND NOT (d.classid = 'pg_catalog.pg_attrdef'::regclass AND ad.adrelid = ANY(v_m08_table_oids))
        AND NOT (d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = ANY(v_m08_proc_oids))
        AND NOT (d.classid = 'pg_catalog.pg_rewrite'::regclass AND rw.ev_class = ANY(v_m08_table_oids))
    LOOP
      v_unexpected_deps := v_unexpected_deps || format('[%s depende de %s]; ', v_dep_rec.dependent_obj, v_dep_rec.target_obj);
    END LOOP;
  END IF;

  -- 1.9.b Objetos externos dependientes de columnas `archived_at` / `archived_by` en `public.assembly_quotes`
  SELECT coalesce(array_agg(a.attnum), ARRAY[]::smallint[])
  INTO v_archived_attnums
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.assembly_quotes'::regclass
    AND a.attname IN ('archived_at', 'archived_by')
    AND NOT a.attisdropped;

  IF array_length(v_archived_attnums, 1) IS NOT NULL THEN
    FOR v_dep_rec IN
      SELECT DISTINCT
        pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_obj,
        pg_catalog.pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) AS target_obj
      FROM pg_catalog.pg_depend d
      LEFT JOIN pg_catalog.pg_constraint co ON d.classid = 'pg_catalog.pg_constraint'::regclass AND co.oid = d.objid
      LEFT JOIN pg_catalog.pg_class ic ON d.classid = 'pg_catalog.pg_class'::regclass AND ic.oid = d.objid
      WHERE d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.refobjid = 'public.assembly_quotes'::regclass
        AND d.refobjsubid = ANY(v_archived_attnums)
        AND d.deptype IN ('n', 'a')
        -- Excluir únicamente las restricciones e índices conocidos de Migración 08
        AND NOT (
          d.classid = 'pg_catalog.pg_constraint'::regclass
          AND co.conrelid = 'public.assembly_quotes'::regclass
          AND (
            co.conname = 'assembly_quotes_archive_coherence'
            OR (co.contype = 'f' AND array_length(co.conkey, 1) = 1 AND co.conkey[1] = ANY(v_archived_attnums))
          )
        )
        AND NOT (
          d.classid = 'pg_catalog.pg_class'::regclass
          AND ic.relname IN ('assembly_quotes_active_total_created_idx', 'assembly_quotes_archived_at_idx')
        )
    LOOP
      v_unexpected_deps := v_unexpected_deps || format('[%s depende de %s]; ', v_dep_rec.dependent_obj, v_dep_rec.target_obj);
    END LOOP;
  END IF;

  -- 1.9.c Restricciones externas dependientes de `order_items_id_order_type_quote_unique`
  SELECT c.oid
  INTO v_composite_uniq_oid
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.order_items'::regclass
    AND c.conname = 'order_items_id_order_type_quote_unique';

  IF v_composite_uniq_oid IS NOT NULL THEN
    FOR v_dep_rec IN
      SELECT DISTINCT
        pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_obj,
        pg_catalog.pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) AS target_obj
      FROM pg_catalog.pg_depend d
      LEFT JOIN pg_catalog.pg_constraint co ON d.classid = 'pg_catalog.pg_constraint'::regclass AND co.oid = d.objid
      WHERE d.refclassid = 'pg_catalog.pg_constraint'::regclass
        AND d.refobjid = v_composite_uniq_oid
        AND d.deptype IN ('n', 'a')
        AND NOT (d.classid = 'pg_catalog.pg_constraint'::regclass AND co.conrelid = ANY(v_m08_table_oids))
    LOOP
      v_unexpected_deps := v_unexpected_deps || format('[%s depende de %s]; ', v_dep_rec.dependent_obj, v_dep_rec.target_obj);
    END LOOP;
  END IF;

  -- 1.9.d Objetos externos (triggers, vistas, funciones) dependientes de las funciones exclusivas de Migración 08
  IF array_length(v_m08_proc_oids, 1) IS NOT NULL THEN
    FOR v_dep_rec IN
      SELECT DISTINCT
        pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_obj,
        pg_catalog.pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) AS target_obj
      FROM pg_catalog.pg_depend d
      WHERE d.refclassid = 'pg_catalog.pg_proc'::regclass
        AND d.refobjid = ANY(v_m08_proc_oids)
        AND d.deptype IN ('n', 'a')
        AND NOT (d.classid = 'pg_catalog.pg_trigger'::regclass AND d.objid = ANY(v_m08_trigger_oids))
        AND NOT (d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = ANY(v_m08_proc_oids))
    LOOP
      v_unexpected_deps := v_unexpected_deps || format('[%s depende de %s]; ', v_dep_rec.dependent_obj, v_dep_rec.target_obj);
    END LOOP;
  END IF;

  IF v_unexpected_deps <> '' THEN
    RAISE EXCEPTION
      'Reversión bloqueada por dependencias externas inesperadas (DROP CASCADE prohibido): %',
      v_unexpected_deps
      USING ERRCODE = '2BP01';
  END IF;

  -- 1.10 Capturar conteos base para verificación posterior de conservación total de datos
  FOREACH v_tbl IN ARRAY ARRAY[
    'orders',
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events',
    'assembly_quotes',
    'products'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_cnt;
    INSERT INTO pg_temp._reversion_m08_baseline (table_name, row_count)
    VALUES (v_tbl, v_cnt);
  END LOOP;

  RAISE NOTICE 'Prevalidación de reversión de Migración 08 aprobada (0 filas en tablas M08, 0 cotizaciones archivadas, 0 dependencias externas inesperadas).';
END $$;

-- -----------------------------------------------------------------------------
-- FASE 2: RETIRAR TRIGGERS EXCLUSIVOS DE MIGRACIÓN 08 (ORDEN EXPLÍCITO, SIN CASCADE)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.order_assembly_snapshots') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshots_guard ON public.order_assembly_snapshots';
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshots_forbid_truncate ON public.order_assembly_snapshots';
    EXECUTE 'DROP TRIGGER IF EXISTS update_order_assembly_snapshots_updated_at ON public.order_assembly_snapshots';
  END IF;

  IF to_regclass('public.order_assembly_snapshot_history') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_history_immutable ON public.order_assembly_snapshot_history';
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_history_forbid_truncate ON public.order_assembly_snapshot_history';
  END IF;

  IF to_regclass('public.order_assembly_snapshot_events') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_events_immutable ON public.order_assembly_snapshot_events';
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_events_forbid_truncate ON public.order_assembly_snapshot_events';
  END IF;

  IF to_regclass('public.order_accounting_history') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_accounting_history_immutable ON public.order_accounting_history';
    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_accounting_history_forbid_truncate ON public.order_accounting_history';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_orders_forbid_truncate ON public.orders;
DROP TRIGGER IF EXISTS trg_order_items_forbid_truncate ON public.order_items;
DROP TRIGGER IF EXISTS trg_order_items_guard_history ON public.order_items;
DROP TRIGGER IF EXISTS trg_order_admin_accounting_forbid_truncate ON public.order_admin_accounting;
DROP TRIGGER IF EXISTS trg_order_inventory_movements_forbid_truncate ON public.order_inventory_movements;
DROP TRIGGER IF EXISTS trg_order_events_forbid_truncate ON public.order_events;
DROP TRIGGER IF EXISTS trg_assembly_quotes_guard_delete ON public.assembly_quotes;
DROP TRIGGER IF EXISTS trg_assembly_quotes_guard_archived_readonly ON public.assembly_quotes;

-- -----------------------------------------------------------------------------
-- FASE 3: RETIRAR POLÍTICAS RLS DE LAS 4 TABLAS NUEVAS DE MIGRACIÓN 08
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.order_assembly_snapshots') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "Admins ven snapshots de ensambles de pedidos" ON public.order_assembly_snapshots';
  END IF;

  IF to_regclass('public.order_assembly_snapshot_history') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "Admins ven historial inmutable de snapshots de ensambles" ON public.order_assembly_snapshot_history';
  END IF;

  IF to_regclass('public.order_assembly_snapshot_events') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "Admins ven eventos historicos de snapshots de ensambles" ON public.order_assembly_snapshot_events';
  END IF;

  IF to_regclass('public.order_accounting_history') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "Admins ven historial contable de pedidos" ON public.order_accounting_history';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- FASE 4: RESTAURAR DEFINICIONES VERBATIM DE MIGRACIONES CANÓNICAS 03 Y 07
--         (ANTES de eliminar helpers privados de Migración 08)
-- -----------------------------------------------------------------------------

-- 4.1 Restauración exacta de `private.validate_order_integrity()` y trigger
--     `trg_orders_validate_integrity` desde Migración Canónica 03
--     (`supabase/migrations/20261208000300_manual_orders.sql`, líneas 349-453)
CREATE OR REPLACE FUNCTION private.validate_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_in_rpc boolean;
  v_is_privileged boolean;
  v_expected_total numeric(12,2);
BEGIN
  v_in_rpc := coalesce(current_setting('pcforever.in_order_rpc', true), '') = '1';
  v_is_privileged :=
    v_in_rpc
    OR coalesce(auth.role(), '') = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin');

  -- Toda creación o mutación debe pasar por las funciones transaccionales autorizadas
  IF NOT v_is_privileged THEN
    RAISE EXCEPTION 'Los pedidos sólo pueden crearse o modificarse mediante las funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

  -- Validar transición de estados (coherente 1-a-1 con `src/lib/order-state.ts`)
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'delivered' THEN
      RAISE EXCEPTION 'Un pedido entregado no puede cambiar de estado en el flujo ordinario'
        USING ERRCODE = '42501';
    ELSIF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'Un pedido cancelado no puede reactivarse ni cambiar de estado automáticamente'
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'paid' AND OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'Sólo se puede confirmar el pago de un pedido en estado pendiente (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'cancelled' AND OLD.status NOT IN ('pending', 'paid') THEN
      RAISE EXCEPTION 'No se puede cancelar un pedido enviado o entregado en el flujo ordinario (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'shipped' AND OLD.status <> 'paid' THEN
      RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido confirmado como pagado (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'delivered' AND OLD.status NOT IN ('paid', 'shipped') THEN
      RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido pagado o enviado (actual: %)', OLD.status
        USING ERRCODE = '42501';
    ELSIF NEW.status = 'pending' AND OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'No se permite regresar un pedido al estado pendiente'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Una vez confirmado el pago (o enviado/entregado/cancelado), importes y artículos son inmutables
  IF TG_OP = 'UPDATE' AND OLD.status <> 'pending' THEN
    IF NEW.order_number IS DISTINCT FROM OLD.order_number
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.items IS DISTINCT FROM OLD.items
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount
       OR NEW.shipping_cost IS DISTINCT FROM OLD.shipping_cost
       OR NEW.shipping_cost_pending IS DISTINCT FROM OLD.shipping_cost_pending
       OR NEW.fee IS DISTINCT FROM OLD.fee
       OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
       OR NEW.payment_channel IS DISTINCT FROM OLD.payment_channel
       OR NEW.msi_months IS DISTINCT FROM OLD.msi_months THEN
      RAISE EXCEPTION 'Los artículos, importes y método de pago de un pedido confirmado son inmutables'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Validar datos básicos obligatorios (correo electrónico es opcional)
  IF coalesce(btrim(NEW.order_number), '') = ''
     OR coalesce(btrim(NEW.customer_name), '') = ''
     OR coalesce(btrim(NEW.customer_phone), '') = '' THEN
    RAISE EXCEPTION 'El pedido requiere número de orden, nombre completo y teléfono del cliente'
      USING ERRCODE = '22023';
  END IF;

  -- Validar coherencia del plazo MSI
  IF NEW.payment_method IN ('msi', 'clip_msi') THEN
    IF NEW.msi_months IS NULL OR NEW.msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
      RAISE EXCEPTION 'Plazo MSI inválido para pago a meses sin intereses (permitidos: 3, 6, 9, 12, 18 o 24)'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.msi_months IS NOT NULL THEN
    RAISE EXCEPTION 'Sólo los pedidos con método MSI pueden especificar msi_months'
      USING ERRCODE = '22023';
  END IF;

  -- Validar coherencia aritmética exacta de totales
  v_expected_total := round(NEW.subtotal - NEW.discount_amount + NEW.shipping_cost + NEW.fee, 2);
  IF NEW.total < 0 OR abs(NEW.total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'El total del pedido (%) no coincide con subtotal - descuento + envío + comisión (%)',
      NEW.total, v_expected_total
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_validate_integrity ON public.orders;
CREATE TRIGGER trg_orders_validate_integrity
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_integrity();

ALTER TABLE public.orders ENABLE TRIGGER trg_orders_validate_integrity;

-- 4.2 Restauración exacta de `private.validate_order_accounting_integrity()` y trigger
--     `trg_order_accounting_validate_integrity` desde Migración Canónica 07
--     (`supabase/migrations/20261210000700_commission_absorption_and_snapshots.sql`, líneas 816-877)
CREATE OR REPLACE FUNCTION private.validate_order_accounting_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order record;
BEGIN
  SELECT o.id, o.status, o.total
  INTO v_order
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado a order_admin_accounting', NEW.order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF abs(NEW.agreed_final_amount - v_order.total) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia contable: agreed_final_amount (%) no coincide con orders.total (%) para el pedido %',
      NEW.agreed_final_amount, v_order.total, NEW.order_id
      USING ERRCODE = '22023';
  END IF;

  -- Una vez confirmado, enviado, entregado o cancelado el pedido, el snapshot contable
  -- permanece estrictamente inmutable; únicamente pueden actualizarse campos operativos/conciliación
  -- (`paid_by`, `cancelled_by`, `cancellation_reason`, `admin_notes`, `actual_commission_amount`,
  -- `actual_net_amount`, `commission_reconciled_at`).
  IF TG_OP = 'UPDATE' AND v_order.status <> 'pending' THEN
    IF NEW.modality_key_snapshot IS DISTINCT FROM OLD.modality_key_snapshot
       OR NEW.original_amount IS DISTINCT FROM OLD.original_amount
       OR NEW.agreed_final_amount IS DISTINCT FROM OLD.agreed_final_amount
       OR NEW.commission_absorption_mode IS DISTINCT FROM OLD.commission_absorption_mode
       OR NEW.merchant_absorption_pct IS DISTINCT FROM OLD.merchant_absorption_pct
       OR NEW.customer_absorption_pct IS DISTINCT FROM OLD.customer_absorption_pct
       OR NEW.customer_absorbed_commission_amount IS DISTINCT FROM OLD.customer_absorbed_commission_amount
       OR NEW.merchant_absorbed_commission_amount IS DISTINCT FROM OLD.merchant_absorbed_commission_amount
       OR NEW.internal_commission_pct IS DISTINCT FROM OLD.internal_commission_pct
       OR NEW.internal_commission_amount IS DISTINCT FROM OLD.internal_commission_amount
       OR NEW.estimated_net_amount IS DISTINCT FROM OLD.estimated_net_amount
       OR NEW.payment_base_fee_pct IS DISTINCT FROM OLD.payment_base_fee_pct
       OR NEW.payment_additional_msi_pct IS DISTINCT FROM OLD.payment_additional_msi_pct
       OR NEW.payment_fixed_fee_mxn IS DISTINCT FROM OLD.payment_fixed_fee_mxn
       OR NEW.payment_fee_iva_pct IS DISTINCT FROM OLD.payment_fee_iva_pct THEN
      RAISE EXCEPTION 'El snapshot contable del pedido % es inmutable fuera del estado pendiente (estado actual: %)',
        NEW.order_id, v_order.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_order_accounting_validate_integrity ON public.order_admin_accounting;
CREATE TRIGGER trg_order_accounting_validate_integrity
  BEFORE INSERT OR UPDATE ON public.order_admin_accounting
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_accounting_integrity();

-- 4.3 Restauración exacta de `public.create_manual_order_atomic(jsonb, text)`
--     desde Migración Canónica 07 (líneas 895-1220)
CREATE OR REPLACE FUNCTION public.create_manual_order_atomic(
  p_payload jsonb,
  p_operation_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_payload_hash text := md5(coalesce(p_payload::text, ''));
  v_existing record;
  v_user_id uuid;
  v_customer_name text;
  v_customer_phone text;
  v_customer_email text;
  v_sales_channel text;
  v_shipping_method text;
  v_shipping_address text;
  v_shipping_postal_code text;
  v_shipping_references text;
  v_shipping_carrier text;
  v_tracking_number text;
  v_shipping_cost numeric(12,2);
  v_shipping_cost_pending boolean;
  v_payment_method text;
  v_payment_channel text;
  v_msi_months integer;
  v_payment_reference text;
  v_discount_amount numeric(12,2);
  v_discount_reason text;
  v_notes text;
  v_admin_notes text;
  v_prepared record;
  v_total numeric(12,2);
  v_comm record;
  v_modality_key text;
  v_order_number text;
  v_order_id uuid;
  v_line jsonb;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para idempotencia'
      USING ERRCODE = '22023';
  END IF;

  -- Serializar solicitudes duplicadas con la misma clave de operación
  PERFORM pg_advisory_xact_lock(hashtext('pcforever:create_order:' || v_op_key));

  SELECT
    o.id,
    o.order_number,
    o.status,
    o.total,
    (
      SELECT e.metadata ->> 'payload_hash'
      FROM public.order_events e
      WHERE e.order_id = o.id
        AND e.operation_key = v_op_key
        AND e.event_type = 'created'
      LIMIT 1
    ) AS prev_payload_hash
  INTO v_existing
  FROM public.order_admin_accounting a
  JOIN public.orders o ON o.id = a.order_id
  WHERE a.creation_operation_key = v_op_key;

  IF FOUND THEN
    IF v_existing.prev_payload_hash IS NOT NULL
       AND v_existing.prev_payload_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para crear un pedido diferente'
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_existing.id,
      'order_number', v_existing.order_number,
      'status', v_existing.status,
      'total', v_existing.total
    );
  END IF;

  -- Validar datos del cliente (nombre y teléfono obligatorios; correo opcional; sin cuentas falsas)
  v_customer_name := nullif(btrim(coalesce(p_payload ->> 'customer_name', '')), '');
  v_customer_phone := nullif(btrim(coalesce(p_payload ->> 'customer_phone', '')), '');
  v_customer_email := nullif(lower(btrim(coalesce(p_payload ->> 'customer_email', ''))), '');

  IF v_customer_name IS NULL OR length(v_customer_name) < 2 THEN
    RAISE EXCEPTION 'El nombre completo del cliente es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF v_customer_phone IS NULL OR length(regexp_replace(v_customer_phone, '\D', '', 'g')) < 8 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (mínimo 8 dígitos)' USING ERRCODE = '22023';
  END IF;
  IF v_customer_email IS NOT NULL AND v_customer_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'El correo electrónico opcional tiene un formato inválido' USING ERRCODE = '22023';
  END IF;

  -- Vincular únicamente por UUID real verificado en auth.users (nunca por correo o teléfono)
  IF nullif(btrim(coalesce(p_payload ->> 'user_id', '')), '') IS NOT NULL THEN
    v_user_id := (p_payload ->> 'user_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    v_user_id := NULL;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), 'whatsapp');
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), 'convenir');
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := coalesce((p_payload ->> 'shipping_cost_pending')::boolean, false);
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE round(coalesce((p_payload ->> 'shipping_cost')::numeric, 0), 2)
  END;

  IF v_shipping_cost < 0 OR v_shipping_cost > 999999.99 THEN
    RAISE EXCEPTION 'El costo de envío no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_shipping_method = 'paqueteria' AND (v_shipping_postal_code IS NULL OR v_shipping_postal_code !~ '^[0-9]{5}$') THEN
    RAISE EXCEPTION 'Los envíos por paquetería requieren un código postal válido de 5 dígitos'
      USING ERRCODE = '22023';
  END IF;
  IF v_shipping_postal_code IS NOT NULL AND v_shipping_postal_code !~ '^[0-9]{5}$' THEN
    RAISE EXCEPTION 'El código postal debe contener exactamente 5 dígitos' USING ERRCODE = '22023';
  END IF;

  v_payment_method := coalesce(nullif(btrim(p_payload ->> 'payment_method'), ''), 'convenir');
  v_payment_channel := coalesce(
    nullif(btrim(p_payload ->> 'payment_channel'), ''),
    CASE
      WHEN v_payment_method IN ('enlace_pago', 'clip') THEN 'enlace_manual'
      WHEN v_payment_method IN ('tarjeta_debito', 'tarjeta_credito', 'msi', 'clip_msi') THEN 'terminal_fisica'
      WHEN v_payment_method = 'transferencia' THEN 'transferencia_bancaria'
      WHEN v_payment_method = 'efectivo' THEN 'mostrador'
      WHEN v_payment_method = 'apartado' THEN 'whatsapp'
      ELSE 'convenir'
    END
  );
  v_msi_months := CASE
    WHEN v_payment_method IN ('msi', 'clip_msi') AND nullif(btrim(coalesce(p_payload ->> 'msi_months', '')), '') IS NOT NULL
      THEN (p_payload ->> 'msi_months')::integer
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := round(coalesce((p_payload ->> 'discount_amount')::numeric, 0), 2);
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount < 0 THEN
    RAISE EXCEPTION 'El descuento administrativo no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  -- Validar y normalizar líneas en servidor
  SELECT * INTO v_prepared FROM private.validate_and_prepare_order_lines(p_payload -> 'items');

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento (%) no puede superar el subtotal (%)',
      v_discount_amount, v_prepared.subtotal_mxn
      USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);
  IF v_total < 0 THEN
    RAISE EXCEPTION 'El total del pedido no puede ser negativo' USING ERRCODE = '22023';
  END IF;

  -- Distinguir registro de venta manual histórica (`is_historical_sale = true`)
  -- frente a nueva oferta comercial vigente en tienda.
  v_is_historical := coalesce((p_payload ->> 'is_historical_sale')::boolean, false);

  IF NOT v_is_historical THEN
    SELECT ss.msi_enabled_months, ss.enabled_payment_methods INTO v_ss FROM public.site_settings ss WHERE ss.id = true;
    IF v_ss.enabled_payment_methods IS NOT NULL
       AND array_length(v_ss.enabled_payment_methods, 1) > 0
       AND NOT (v_payment_method = ANY(v_ss.enabled_payment_methods)) THEN
      RAISE EXCEPTION 'La forma de pago "%" no está habilitada para nuevas ofertas comerciales (marca venta histórica si corresponde)',
        v_payment_method
        USING ERRCODE = '22023';
    END IF;

    -- Validar reglas vigentes de MSI si se eligió pago a meses sin intereses
    IF v_payment_method IN ('msi', 'clip_msi') THEN
      SELECT ps.msi_enabled, ps.msi_min_amount INTO v_ps FROM public.pricing_settings ps WHERE ps.id = true;
      IF NOT coalesce(v_ps.msi_enabled, false) THEN
        RAISE EXCEPTION 'Los meses sin intereses están desactivados en la configuración vigente'
          USING ERRCODE = '22023';
      END IF;
      IF v_msi_months IS NULL OR NOT (v_msi_months = ANY(coalesce(v_ss.msi_enabled_months, ARRAY[]::integer[]))) THEN
        RAISE EXCEPTION 'El plazo MSI seleccionado no está habilitado actualmente' USING ERRCODE = '22023';
      END IF;
      IF v_total < coalesce(v_ps.msi_min_amount, 0) THEN
        RAISE EXCEPTION 'El importe del pedido (%) es menor al mínimo vigente para MSI (%)',
          v_total, v_ps.msi_min_amount
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  -- Calcular comisión interna estimada usando tasas vigentes por modalidad (sin trasladarla al cliente: `fee = 0`, Modo A)
  SELECT * INTO v_comm FROM private.compute_order_internal_commission(
    v_total,
    v_payment_method,
    v_msi_months,
    v_payment_channel
  );
  v_modality_key := private.resolve_order_modality_key(v_payment_method, v_msi_months);

  v_order_number := 'PCF-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.orders_number_seq')::text, 6, '0');

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  INSERT INTO public.orders (
    order_number, user_id, customer_name, customer_email, customer_phone, sales_channel,
    items, subtotal, discount_amount, shipping_cost, shipping_cost_pending, fee, total,
    shipping_method, shipping_address, shipping_postal_code, shipping_references,
    shipping_carrier, tracking_number, payment_method, payment_channel, msi_months, payment_reference,
    status, notes
  )
  VALUES (
    v_order_number, v_user_id, v_customer_name, v_customer_email, v_customer_phone, v_sales_channel,
    v_prepared.items_summary, v_prepared.subtotal_mxn, v_discount_amount, v_shipping_cost,
    v_shipping_cost_pending, 0, v_total,
    v_shipping_method, v_shipping_address, v_shipping_postal_code, v_shipping_references,
    v_shipping_carrier, v_tracking_number, v_payment_method, v_payment_channel, v_msi_months, v_payment_reference,
    'pending', v_notes
  )
  RETURNING id INTO v_order_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    INSERT INTO public.order_items (
      order_id, item_type, product_id, service_id, assembly_quote_id,
      product_slug, sku, name, image_url, inventory_mode_snapshot, requires_sourcing,
      qty, unit_price, discount_amount, line_total, notes, sort_order
    )
    VALUES (
      v_order_id,
      v_line ->> 'item_type',
      nullif(v_line ->> 'product_id', '')::uuid,
      nullif(v_line ->> 'service_id', '')::uuid,
      nullif(v_line ->> 'assembly_quote_id', '')::uuid,
      nullif(v_line ->> 'product_slug', ''),
      nullif(v_line ->> 'sku', ''),
      v_line ->> 'name',
      nullif(v_line ->> 'image_url', ''),
      nullif(v_line ->> 'inventory_mode_snapshot', ''),
      coalesce((v_line ->> 'requires_sourcing')::boolean, false),
      (v_line ->> 'qty')::integer,
      (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'discount_amount')::numeric,
      (v_line ->> 'line_total')::numeric,
      nullif(v_line ->> 'notes', ''),
      (v_line ->> 'sort_order')::integer
    );
  END LOOP;

  -- Persistencia atómica de la contabilidad y las 8 columnas de snapshot de absorción
  -- en la misma transacción (Modo A vigente bajo candado contractual).
  INSERT INTO public.order_admin_accounting (
    order_id, discount_reason, admin_notes,
    payment_base_fee_pct, payment_additional_msi_pct, payment_fixed_fee_mxn, payment_fee_iva_pct,
    payment_channel_snapshot, internal_commission_pct, internal_commission_amount, estimated_net_amount,
    modality_key_snapshot, original_amount, agreed_final_amount,
    commission_absorption_mode, merchant_absorption_pct, customer_absorption_pct,
    customer_absorbed_commission_amount, merchant_absorbed_commission_amount,
    created_by, creation_operation_key
  )
  VALUES (
    v_order_id, v_discount_reason, v_admin_notes,
    v_comm.base_fee_pct, v_comm.additional_msi_pct, v_comm.fixed_fee_mxn, v_comm.fee_iva_pct,
    v_payment_channel, v_comm.total_with_iva_pct, COALESCE(v_comm.commission_amount, 0), v_comm.estimated_net,
    v_modality_key, v_total, v_total,
    'pc_forever_100', 100, 0,
    0, GREATEST(0, COALESCE(v_comm.commission_amount, 0)),
    v_admin_id, v_op_key
  );

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    v_order_id,
    'created',
    NULL,
    'pending',
    v_admin_id,
    v_op_key,
    'Pedido manual registrado en estado pendiente (sin descuento de inventario).',
    jsonb_build_object(
      'sales_channel', v_sales_channel,
      'payment_method', v_payment_method,
      'payment_channel', v_payment_channel,
      'modality_key_snapshot', v_modality_key,
      'commission_absorption_mode', 'pc_forever_100',
      'shipping_method', v_shipping_method,
      'total', v_total,
      'shipping_cost_pending', v_shipping_cost_pending,
      'is_historical_sale', v_is_historical,
      'payload_hash', v_payload_hash
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', v_order_id,
    'order_number', v_order_number,
    'status', 'pending',
    'total', v_total
  );
END;
$$;

-- 4.4 Restauración exacta de `public.update_pending_manual_order_atomic(uuid, jsonb)`
--     desde Migración Canónica 07 (líneas 1222-1513)
CREATE OR REPLACE FUNCTION public.update_pending_manual_order_atomic(
  p_order_id uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_order record;
  v_user_id uuid;
  v_customer_name text;
  v_customer_phone text;
  v_customer_email text;
  v_sales_channel text;
  v_shipping_method text;
  v_shipping_address text;
  v_shipping_postal_code text;
  v_shipping_references text;
  v_shipping_carrier text;
  v_tracking_number text;
  v_shipping_cost numeric(12,2);
  v_shipping_cost_pending boolean;
  v_payment_method text;
  v_payment_channel text;
  v_msi_months integer;
  v_payment_reference text;
  v_discount_amount numeric(12,2);
  v_discount_reason text;
  v_notes text;
  v_admin_notes text;
  v_prepared record;
  v_total numeric(12,2);
  v_comm record;
  v_modality_key text;
  v_line jsonb;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
  v_expected_updated_at timestamptz;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'Sólo se pueden editar artículos e importes de pedidos en estado pendiente (estado actual: %)',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  -- Control de concurrencia optimista OBLIGATORIO: impide sobrescrituras silenciosas entre administradores
  IF nullif(btrim(coalesce(p_payload ->> 'expected_updated_at', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Se requiere expected_updated_at para guardar cambios con control de concurrencia'
      USING ERRCODE = '22023';
  END IF;
  v_expected_updated_at := (p_payload ->> 'expected_updated_at')::timestamptz;
  IF v_order.updated_at IS DISTINCT FROM v_expected_updated_at THEN
    RAISE EXCEPTION 'El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios'
      USING ERRCODE = '40001';
  END IF;

  v_customer_name := nullif(btrim(coalesce(p_payload ->> 'customer_name', '')), '');
  v_customer_phone := nullif(btrim(coalesce(p_payload ->> 'customer_phone', '')), '');
  v_customer_email := nullif(lower(btrim(coalesce(p_payload ->> 'customer_email', ''))), '');

  IF v_customer_name IS NULL OR length(v_customer_name) < 2 THEN
    RAISE EXCEPTION 'El nombre completo del cliente es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF v_customer_phone IS NULL OR length(regexp_replace(v_customer_phone, '\D', '', 'g')) < 8 THEN
    RAISE EXCEPTION 'El teléfono del cliente es obligatorio (mínimo 8 dígitos)' USING ERRCODE = '22023';
  END IF;
  IF v_customer_email IS NOT NULL AND v_customer_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'El correo electrónico opcional tiene un formato inválido' USING ERRCODE = '22023';
  END IF;

  IF nullif(btrim(coalesce(p_payload ->> 'user_id', '')), '') IS NOT NULL THEN
    v_user_id := (p_payload ->> 'user_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  ELSE
    v_user_id := NULL;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), v_order.sales_channel);
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), v_order.shipping_method);
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := coalesce((p_payload ->> 'shipping_cost_pending')::boolean, false);
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE round(coalesce((p_payload ->> 'shipping_cost')::numeric, 0), 2)
  END;

  IF v_shipping_cost < 0 OR v_shipping_cost > 999999.99 THEN
    RAISE EXCEPTION 'El costo de envío no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_shipping_method = 'paqueteria' AND (v_shipping_postal_code IS NULL OR v_shipping_postal_code !~ '^[0-9]{5}$') THEN
    RAISE EXCEPTION 'Los envíos por paquetería requieren un código postal válido de 5 dígitos'
      USING ERRCODE = '22023';
  END IF;
  IF v_shipping_postal_code IS NOT NULL AND v_shipping_postal_code !~ '^[0-9]{5}$' THEN
    RAISE EXCEPTION 'El código postal debe contener exactamente 5 dígitos' USING ERRCODE = '22023';
  END IF;

  v_payment_method := coalesce(nullif(btrim(p_payload ->> 'payment_method'), ''), v_order.payment_method);
  v_payment_channel := coalesce(nullif(btrim(p_payload ->> 'payment_channel'), ''), v_order.payment_channel);
  v_msi_months := CASE
    WHEN v_payment_method IN ('msi', 'clip_msi') AND nullif(btrim(coalesce(p_payload ->> 'msi_months', '')), '') IS NOT NULL
      THEN (p_payload ->> 'msi_months')::integer
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := round(coalesce((p_payload ->> 'discount_amount')::numeric, 0), 2);
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount < 0 THEN
    RAISE EXCEPTION 'El descuento administrativo no puede ser negativo' USING ERRCODE = '22023';
  END IF;
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_prepared FROM private.validate_and_prepare_order_lines(p_payload -> 'items');

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento no puede superar el subtotal del pedido' USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);

  v_is_historical := coalesce((p_payload ->> 'is_historical_sale')::boolean, false);

  IF NOT v_is_historical THEN
    SELECT ss.msi_enabled_months, ss.enabled_payment_methods INTO v_ss FROM public.site_settings ss WHERE ss.id = true;
    IF v_ss.enabled_payment_methods IS NOT NULL
       AND array_length(v_ss.enabled_payment_methods, 1) > 0
       AND NOT (v_payment_method = ANY(v_ss.enabled_payment_methods)) THEN
      RAISE EXCEPTION 'La forma de pago "%" no está habilitada para nuevas ofertas comerciales (marca venta histórica si corresponde)',
        v_payment_method
        USING ERRCODE = '22023';
    END IF;

    IF v_payment_method IN ('msi', 'clip_msi') THEN
      SELECT ps.msi_enabled, ps.msi_min_amount INTO v_ps FROM public.pricing_settings ps WHERE ps.id = true;
      IF NOT coalesce(v_ps.msi_enabled, false) THEN
        RAISE EXCEPTION 'Los meses sin intereses están desactivados en la configuración vigente'
          USING ERRCODE = '22023';
      END IF;
      IF v_msi_months IS NULL OR NOT (v_msi_months = ANY(coalesce(v_ss.msi_enabled_months, ARRAY[]::integer[]))) THEN
        RAISE EXCEPTION 'El plazo MSI seleccionado no está habilitado actualmente' USING ERRCODE = '22023';
      END IF;
      IF v_total < coalesce(v_ps.msi_min_amount, 0) THEN
        RAISE EXCEPTION 'El importe del pedido (%) es menor al mínimo vigente para MSI (%)',
          v_total, v_ps.msi_min_amount
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_comm FROM private.compute_order_internal_commission(
    v_total,
    v_payment_method,
    v_msi_months,
    v_payment_channel
  );
  v_modality_key := private.resolve_order_modality_key(v_payment_method, v_msi_months);

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    user_id = v_user_id,
    customer_name = v_customer_name,
    customer_email = v_customer_email,
    customer_phone = v_customer_phone,
    sales_channel = v_sales_channel,
    items = v_prepared.items_summary,
    subtotal = v_prepared.subtotal_mxn,
    discount_amount = v_discount_amount,
    shipping_cost = v_shipping_cost,
    shipping_cost_pending = v_shipping_cost_pending,
    fee = 0,
    total = v_total,
    shipping_method = v_shipping_method,
    shipping_address = v_shipping_address,
    shipping_postal_code = v_shipping_postal_code,
    shipping_references = v_shipping_references,
    shipping_carrier = v_shipping_carrier,
    tracking_number = v_tracking_number,
    payment_method = v_payment_method,
    payment_channel = v_payment_channel,
    msi_months = v_msi_months,
    payment_reference = v_payment_reference,
    notes = v_notes
  WHERE id = p_order_id;

  DELETE FROM public.order_items WHERE order_id = p_order_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    INSERT INTO public.order_items (
      order_id, item_type, product_id, service_id, assembly_quote_id,
      product_slug, sku, name, image_url, inventory_mode_snapshot, requires_sourcing,
      qty, unit_price, discount_amount, line_total, notes, sort_order
    )
    VALUES (
      p_order_id,
      v_line ->> 'item_type',
      nullif(v_line ->> 'product_id', '')::uuid,
      nullif(v_line ->> 'service_id', '')::uuid,
      nullif(v_line ->> 'assembly_quote_id', '')::uuid,
      nullif(v_line ->> 'product_slug', ''),
      nullif(v_line ->> 'sku', ''),
      v_line ->> 'name',
      nullif(v_line ->> 'image_url', ''),
      nullif(v_line ->> 'inventory_mode_snapshot', ''),
      coalesce((v_line ->> 'requires_sourcing')::boolean, false),
      (v_line ->> 'qty')::integer,
      (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'discount_amount')::numeric,
      (v_line ->> 'line_total')::numeric,
      nullif(v_line ->> 'notes', ''),
      (v_line ->> 'sort_order')::integer
    );
  END LOOP;

  -- Actualización atómica de la contabilidad y las 8 columnas de snapshot de absorción
  -- mientras el pedido permanezca en `pending` (Modo A vigente bajo candado contractual).
  UPDATE public.order_admin_accounting
  SET
    discount_reason = v_discount_reason,
    admin_notes = v_admin_notes,
    payment_base_fee_pct = v_comm.base_fee_pct,
    payment_additional_msi_pct = v_comm.additional_msi_pct,
    payment_fixed_fee_mxn = v_comm.fixed_fee_mxn,
    payment_fee_iva_pct = v_comm.fee_iva_pct,
    payment_channel_snapshot = v_payment_channel,
    internal_commission_pct = v_comm.total_with_iva_pct,
    internal_commission_amount = COALESCE(v_comm.commission_amount, 0),
    estimated_net_amount = v_comm.estimated_net,
    modality_key_snapshot = v_modality_key,
    original_amount = v_total,
    agreed_final_amount = v_total,
    commission_absorption_mode = 'pc_forever_100',
    merchant_absorption_pct = 100,
    customer_absorption_pct = 0,
    customer_absorbed_commission_amount = 0,
    merchant_absorbed_commission_amount = GREATEST(0, COALESCE(v_comm.commission_amount, 0))
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, summary, metadata
  )
  VALUES (
    p_order_id,
    'edited',
    'pending',
    'pending',
    v_admin_id,
    'Pedido pendiente editado por el administrador.',
    jsonb_build_object(
      'previous_total', v_order.total,
      'new_total', v_total,
      'modality_key_snapshot', v_modality_key,
      'commission_absorption_mode', 'pc_forever_100',
      'is_historical_sale', v_is_historical
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'pending',
    'total', v_total
  );
END;
$$;

-- 4.5 Restauración exacta de `public.confirm_manual_order_payment_atomic(uuid, text, text, text)`
--     desde Migración Canónica 07 (líneas 1517-1733)
CREATE OR REPLACE FUNCTION public.confirm_manual_order_payment_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_payment_reference text DEFAULT NULL,
  p_admin_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_order record;
  v_req record;
  v_item record;
  v_prod record;
  v_stock_before integer;
  v_stock_after integer;
  v_deducted_count integer := 0;
  v_backorder_count integer := 0;
  v_confirmed_at timestamptz := now();
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para confirmar el pago'
      USING ERRCODE = '22023';
  END IF;

  -- Bloquear fila del pedido para serializar confirmaciones/cancelaciones concurrentes
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotencia exacta por (order_id, operation_key)
  IF EXISTS (
    SELECT 1 FROM public.order_events e
    WHERE e.order_id = p_order_id AND e.operation_key = v_op_key AND e.event_type = 'payment_confirmed'
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'payment_confirmed_at', v_order.payment_confirmed_at
    );
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'No se puede confirmar el pago porque el pedido ya se encuentra en estado "%"',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = p_order_id) THEN
    RAISE EXCEPTION 'El pedido no contiene artículos registrados' USING ERRCODE = '22023';
  END IF;

  -- Adquirir bloqueos FOR UPDATE sobre todos los productos involucrados en orden determinista (ORDER BY id ASC)
  -- para prevenir deadlocks y condiciones de carrera sobre la última unidad disponible.
  FOR v_req IN
    SELECT oi.product_id, sum(oi.qty)::integer AS total_qty
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'product'
      AND oi.product_id IS NOT NULL
    GROUP BY oi.product_id
    ORDER BY oi.product_id ASC
  LOOP
    SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
    INTO v_prod
    FROM public.products p
    WHERE p.id = v_req.product_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Uno de los productos del pedido ya no existe en el catálogo (ID %)', v_req.product_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_prod.inventory_mode = 'tracked' AND v_prod.stock < v_req.total_qty THEN
      RAISE EXCEPTION 'Inventario insuficiente para "%": disponibles %, requeridos %',
        v_prod.name, v_prod.stock, v_req.total_qty
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  -- Ejecutar descuentos línea por línea y registrar movimientos inmutables
  FOR v_item IN
    SELECT oi.*
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'product'
    ORDER BY oi.product_id ASC NULLS LAST, oi.sort_order ASC, oi.id ASC
  LOOP
    IF v_item.product_id IS NULL THEN
      RAISE EXCEPTION 'El artículo de catálogo "%" no tiene producto vinculado válido', v_item.name
        USING ERRCODE = '22023';
    END IF;

    SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
    INTO v_prod
    FROM public.products p
    WHERE p.id = v_item.product_id;

    IF v_prod.inventory_mode = 'tracked' THEN
      v_stock_before := v_prod.stock;
      v_stock_after := v_prod.stock - v_item.qty;
      IF v_stock_after < 0 THEN
        RAISE EXCEPTION 'Inventario insuficiente para "%" durante la confirmación atómica', v_prod.name
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.products
      SET stock = v_stock_after
      WHERE id = v_prod.id;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, notes
      )
      VALUES (
        p_order_id, v_item.id, v_prod.id, v_prod.name, v_prod.sku,
        'sale_deduction', v_item.qty, v_stock_before, v_stock_after, 'tracked',
        v_admin_id, v_op_key, 'Descuento automático al confirmar pago del pedido ' || v_order.order_number
      );

      UPDATE public.order_items
      SET inventory_mode_snapshot = 'tracked', requires_sourcing = false
      WHERE id = v_item.id;

      v_deducted_count := v_deducted_count + 1;

    ELSIF v_prod.inventory_mode = 'backorder' THEN
      -- Producto sobre pedido: nunca crea inventario negativo ni cambia a tracked
      UPDATE public.order_items
      SET inventory_mode_snapshot = 'backorder', requires_sourcing = true
      WHERE id = v_item.id;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, notes
      )
      VALUES (
        p_order_id, v_item.id, v_prod.id, v_prod.name, v_prod.sku,
        'backorder_noted', v_item.qty, NULL, NULL, 'backorder',
        v_admin_id, v_op_key, 'Producto sobre pedido: requiere abastecimiento con proveedor (sin descuento de stock).'
      );

      v_backorder_count := v_backorder_count + 1;

    ELSE
      -- `untracked`: no modifica inventario
      UPDATE public.order_items
      SET inventory_mode_snapshot = 'untracked', requires_sourcing = false
      WHERE id = v_item.id;
    END IF;
  END LOOP;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = 'paid',
    payment_confirmed_at = v_confirmed_at,
    payment_reference = coalesce(nullif(btrim(coalesce(p_payment_reference, '')), ''), payment_reference)
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    paid_by = v_admin_id,
    admin_notes = CASE
      WHEN nullif(btrim(coalesce(p_admin_notes, '')), '') IS NOT NULL
        THEN coalesce(admin_notes || E'\n', '') || btrim(p_admin_notes)
      ELSE admin_notes
    END
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'payment_confirmed',
    'pending',
    'paid',
    v_admin_id,
    v_op_key,
    'Pago confirmado manualmente por el administrador.',
    jsonb_build_object(
      'deducted_lines', v_deducted_count,
      'backorder_lines', v_backorder_count,
      'payment_reference', nullif(btrim(coalesce(p_payment_reference, '')), '')
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'paid',
    'payment_confirmed_at', v_confirmed_at,
    'deducted_lines', v_deducted_count,
    'backorder_lines', v_backorder_count
  );
END;
$$;

-- 4.6 Restauración exacta de `public.cancel_manual_order_atomic(uuid, text, text)`
--     desde Migración Canónica 07 (líneas 1737-1913)
CREATE OR REPLACE FUNCTION public.cancel_manual_order_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_order record;
  v_mov record;
  v_prod record;
  v_stock_before integer;
  v_stock_after integer;
  v_restored_count integer := 0;
  v_restored_units integer := 0;
  v_cancelled_at timestamptz := now();
  v_note text;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para cancelar el pedido'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotencia exacta por (order_id, operation_key)
  IF EXISTS (
    SELECT 1 FROM public.order_events e
    WHERE e.order_id = p_order_id AND e.operation_key = v_op_key AND e.event_type = 'cancelled'
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'cancelled_at', v_order.cancelled_at
    );
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'El pedido ya fue cancelado previamente' USING ERRCODE = '42501';
  END IF;

  IF v_order.status IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'No se puede cancelar un pedido ya enviado o entregado en el flujo ordinario sin comprobar devolución física'
      USING ERRCODE = '42501';
  END IF;

  -- Si el pedido ya había descontado inventario (`paid`), restaurar EXACTAMENTE desde los movimientos
  -- originales de tipo `sale_deduction` sin depender del modo de inventario actual del producto.
  IF v_order.status = 'paid' THEN
    -- Bloqueo determinista de productos afectados (ORDER BY product_id ASC)
    FOR v_mov IN
      SELECT m.*
      FROM public.order_inventory_movements m
      WHERE m.order_id = p_order_id
        AND m.movement_type = 'sale_deduction'
        AND NOT EXISTS (
          SELECT 1 FROM public.order_inventory_movements r
          WHERE r.reversed_movement_id = m.id
            AND r.movement_type = 'cancellation_restoration'
        )
      ORDER BY m.product_id ASC NULLS FIRST, m.id ASC
    LOOP
      IF v_mov.product_id IS NULL THEN
        RAISE EXCEPTION 'El producto original "%" del movimiento % fue eliminado del catálogo; requiere revisión manual antes de cancelar',
          v_mov.product_name_snapshot, v_mov.id
          USING ERRCODE = 'P0002';
      END IF;

      SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
      INTO v_prod
      FROM public.products p
      WHERE p.id = v_mov.product_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'El producto original "%" ya no existe en el catálogo; requiere revisión manual antes de cancelar',
          v_mov.product_name_snapshot
          USING ERRCODE = 'P0002';
      END IF;

      v_stock_before := v_prod.stock;
      v_stock_after := v_prod.stock + v_mov.quantity;

      UPDATE public.products
      SET stock = v_stock_after
      WHERE id = v_prod.id;

      v_note := CASE
        WHEN v_prod.inventory_mode <> v_mov.inventory_mode_at_movement THEN
          'Restauración exacta por cancelación basada en movimiento original (el modo actual cambió de '
          || v_mov.inventory_mode_at_movement || ' a ' || v_prod.inventory_mode || ').'
        ELSE
          'Restauración exacta de inventario al cancelar pedido pagado ' || v_order.order_number || '.'
      END;

      INSERT INTO public.order_inventory_movements (
        order_id, order_item_id, product_id, product_name_snapshot, product_sku_snapshot,
        movement_type, quantity, stock_before, stock_after, inventory_mode_at_movement,
        admin_user_id, operation_key, reversed_movement_id, notes
      )
      VALUES (
        p_order_id, v_mov.order_item_id, v_prod.id, v_mov.product_name_snapshot, v_mov.product_sku_snapshot,
        'cancellation_restoration', v_mov.quantity, v_stock_before, v_stock_after, v_prod.inventory_mode,
        v_admin_id, v_op_key, v_mov.id, v_note
      );

      v_restored_count := v_restored_count + 1;
      v_restored_units := v_restored_units + v_mov.quantity;
    END LOOP;
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = 'cancelled',
    cancelled_at = v_cancelled_at
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    cancelled_by = v_admin_id,
    cancellation_reason = v_reason
  WHERE order_id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'cancelled',
    v_order.status,
    'cancelled',
    v_admin_id,
    v_op_key,
    CASE
      WHEN v_order.status = 'paid' THEN
        'Pedido pagado cancelado (sin reembolso automático); inventario descontado restaurado.'
      ELSE
        'Pedido pendiente cancelado sin afectar inventario.'
    END,
    jsonb_build_object(
      'reason', v_reason,
      'restored_movements', v_restored_count,
      'restored_units', v_restored_units
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'cancelled',
    'cancelled_at', v_cancelled_at,
    'restored_movements', v_restored_count,
    'restored_units', v_restored_units
  );
END;
$$;

-- 4.7 Restauración exacta de `public.transition_manual_order_status_atomic(...)`
--     desde Migración Canónica 03 (líneas 1901-2010)
CREATE OR REPLACE FUNCTION public.transition_manual_order_status_atomic(
  p_order_id uuid,
  p_to_status text,
  p_operation_key text,
  p_shipping_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_order record;
  v_prev_event record;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida' USING ERRCODE = '22023';
  END IF;

  IF p_to_status NOT IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'Usa las funciones dedicadas para confirmar pago o cancelar; esta función sólo admite shipped o delivered'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT e.to_status
  INTO v_prev_event
  FROM public.order_events e
  WHERE e.order_id = p_order_id
    AND e.operation_key = v_op_key
    AND e.event_type = 'status_changed'
  LIMIT 1;

  IF FOUND THEN
    IF v_prev_event.to_status IS DISTINCT FROM p_to_status THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para la transición hacia "%"',
        v_prev_event.to_status
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status
    );
  END IF;

  IF p_to_status = 'shipped' AND v_order.status <> 'paid' THEN
    RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido en estado pagado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;
  IF p_to_status = 'delivered' AND v_order.status NOT IN ('paid', 'shipped') THEN
    RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido pagado o enviado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    status = p_to_status,
    shipping_carrier = coalesce(nullif(btrim(coalesce(p_shipping_carrier, '')), ''), shipping_carrier),
    tracking_number = coalesce(nullif(btrim(coalesce(p_tracking_number, '')), ''), tracking_number)
  WHERE id = p_order_id;

  IF nullif(btrim(coalesce(p_notes, '')), '') IS NOT NULL THEN
    UPDATE public.order_admin_accounting
    SET admin_notes = coalesce(admin_notes || E'\n', '') || btrim(p_notes)
    WHERE order_id = p_order_id;
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'status_changed',
    v_order.status,
    p_to_status,
    v_admin_id,
    v_op_key,
    CASE
      WHEN p_to_status = 'shipped' THEN 'Pedido marcado como enviado.'
      ELSE 'Pedido marcado como entregado.'
    END,
    jsonb_build_object(
      'shipping_carrier', nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
      'tracking_number', nullif(btrim(coalesce(p_tracking_number, '')), ''),
      'notes', nullif(btrim(coalesce(p_notes, '')), '')
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', p_to_status
  );
END;
$$;

-- 4.8 Restauración exacta de `public.update_order_operational_fields_atomic(...)`
--     desde Migración Canónica 03 (líneas 2013-2138)
CREATE OR REPLACE FUNCTION public.update_order_operational_fields_atomic(
  p_order_id uuid,
  p_expected_updated_at timestamptz,
  p_shipping_carrier text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_payment_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_admin_notes text DEFAULT NULL,
  p_actual_commission_amount numeric DEFAULT NULL,
  p_actual_net_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_order record;
  v_actual_comm numeric(12,2) := NULL;
  v_actual_net numeric(12,2) := NULL;
  v_has_reconciliation boolean := (p_actual_commission_amount IS NOT NULL OR p_actual_net_amount IS NOT NULL);
  v_reconciled_at timestamptz := NULL;
BEGIN
  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Se requiere expected_updated_at para guardar datos operativos con control de concurrencia'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios'
      USING ERRCODE = '40001';
  END IF;

  IF v_has_reconciliation THEN
    IF v_order.status = 'pending' THEN
      RAISE EXCEPTION 'La conciliación de comisión real sólo puede registrarse después de confirmar el pago del pedido'
        USING ERRCODE = '22023';
    END IF;

    IF p_actual_commission_amount IS NOT NULL THEN
      v_actual_comm := round(p_actual_commission_amount, 2);
      IF v_actual_comm < 0 OR v_actual_comm > 9999999.99 THEN
        RAISE EXCEPTION 'La comisión real confirmada debe ser mayor o igual a 0 y estar dentro del rango permitido'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF p_actual_net_amount IS NOT NULL THEN
      v_actual_net := round(p_actual_net_amount, 2);
      IF v_actual_net < -9999999.99 OR v_actual_net > v_order.total THEN
        RAISE EXCEPTION 'El neto real confirmado no puede superar el total del pedido (%)', v_order.total
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF v_actual_comm IS NOT NULL AND v_actual_net IS NULL THEN
      v_actual_net := round(v_order.total - v_actual_comm, 2);
    ELSIF v_actual_net IS NOT NULL AND v_actual_comm IS NULL THEN
      v_actual_comm := round(v_order.total - v_actual_net, 2);
    ELSIF abs((v_actual_comm + v_actual_net) - v_order.total) > 0.01 THEN
      RAISE EXCEPTION 'La suma de comisión real (%) y neto real (%) debe coincidir con el total del pedido (%)',
        v_actual_comm, v_actual_net, v_order.total
        USING ERRCODE = '22023';
    END IF;

    v_reconciled_at := now();
  END IF;

  PERFORM set_config('pcforever.in_order_rpc', '1', true);

  UPDATE public.orders
  SET
    shipping_carrier = nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
    tracking_number = nullif(btrim(coalesce(p_tracking_number, '')), ''),
    payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
    notes = nullif(btrim(coalesce(p_notes, '')), '')
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    admin_notes = nullif(btrim(coalesce(p_admin_notes, '')), ''),
    actual_commission_amount = CASE WHEN v_has_reconciliation THEN v_actual_comm ELSE actual_commission_amount END,
    actual_net_amount = CASE WHEN v_has_reconciliation THEN v_actual_net ELSE actual_net_amount END,
    commission_reconciled_at = CASE WHEN v_has_reconciliation THEN v_reconciled_at ELSE commission_reconciled_at END
  WHERE order_id = p_order_id;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, summary, metadata
  )
  VALUES (
    p_order_id,
    'operational_updated',
    v_order.status,
    v_order.status,
    v_admin_id,
    CASE
      WHEN v_has_reconciliation THEN
        'Datos operativos y conciliación de comisión real actualizados (sin modificar el total del cliente).'
      ELSE
        'Datos operativos del pedido actualizados (guía, paquetería, referencia u observaciones).'
    END,
    jsonb_build_object(
      'shipping_carrier', nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
      'tracking_number', nullif(btrim(coalesce(p_tracking_number, '')), ''),
      'payment_reference', nullif(btrim(coalesce(p_payment_reference, '')), ''),
      'actual_commission_amount', v_actual_comm,
      'actual_net_amount', v_actual_net
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', v_order.status,
    'actual_commission_amount', v_actual_comm,
    'actual_net_amount', v_actual_net
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- FASE 5: RETIRAR FUNCIONES EXCLUSIVAS DE MIGRACIÓN 08 (FIRMAS EXACTAS, SIN CASCADE)
-- -----------------------------------------------------------------------------
-- 5.1 RPCs públicas exclusivas de Migración 08
DROP FUNCTION IF EXISTS public.get_assembly_history_protection_status();
DROP FUNCTION IF EXISTS public.reconstruct_legacy_assembly_snapshot_atomic(
  uuid, uuid, text, text, boolean, jsonb, text, text, text, numeric, numeric, text, text
);
DROP FUNCTION IF EXISTS public.reconstruct_legacy_assembly_snapshot_atomic(
  uuid, uuid, text, text, boolean, jsonb, text, text, text, numeric, numeric, text
);

-- 5.2 Funciones privadas exclusivas de Migración 08 (en orden de invocadores a hojas)
DROP FUNCTION IF EXISTS private.validate_and_prepare_order_lines_v2(jsonb, uuid);
DROP FUNCTION IF EXISTS private.validate_and_prepare_order_lines_v2(jsonb, uuid[]);
DROP FUNCTION IF EXISTS private.validate_and_normalize_snapshot_components(jsonb, text, text);
DROP FUNCTION IF EXISTS private.guard_order_assembly_snapshots_mutation();
DROP FUNCTION IF EXISTS private.guard_order_assembly_snapshot_events_immutable();
DROP FUNCTION IF EXISTS private.guard_order_assembly_snapshot_history_immutable();
DROP FUNCTION IF EXISTS private.guard_order_items_history_protection();
DROP FUNCTION IF EXISTS private.guard_order_accounting_history_mutation();
DROP FUNCTION IF EXISTS private.guard_assembly_quote_archived_readonly();
DROP FUNCTION IF EXISTS private.guard_assembly_quote_delete();
DROP FUNCTION IF EXISTS private.forbid_historical_table_truncate();
DROP FUNCTION IF EXISTS private.build_order_accounting_snapshot_json(
  numeric, numeric, numeric, numeric, boolean, text, text, text, integer, public.order_admin_accounting
);
DROP FUNCTION IF EXISTS private.compute_commission_from_frozen_rates(
  numeric, numeric, numeric, numeric, numeric, text, numeric, numeric
);
DROP FUNCTION IF EXISTS private.parse_strict_finite_numeric(
  jsonb, text, text, numeric, numeric, integer, boolean, numeric
);
DROP FUNCTION IF EXISTS private.parse_strict_integer(
  jsonb, text, text, integer, integer, boolean
);
DROP FUNCTION IF EXISTS private.parse_strict_boolean(jsonb, text, text, boolean);
DROP FUNCTION IF EXISTS private.parse_strict_uuid(jsonb, text, text, boolean);
DROP FUNCTION IF EXISTS private.is_finite_numeric(numeric);
DROP FUNCTION IF EXISTS private.is_valid_uuid_text(text);
DROP FUNCTION IF EXISTS private.resolve_admin_actor_identity(uuid);
DROP FUNCTION IF EXISTS private.is_authorized_order_rpc_context(text);
DROP FUNCTION IF EXISTS private.enter_order_rpc_context(uuid, text);
DROP FUNCTION IF EXISTS private.rpc_context_secret();

-- -----------------------------------------------------------------------------
-- FASE 6: RETIRAR ÍNDICES Y TABLAS NUEVAS DE MIGRACIÓN 08 (ORDEN ESTRICTO FK, SIN CASCADE)
--         Todas las tablas fueron verificadas con 0 filas en Fase 1.
-- -----------------------------------------------------------------------------
-- 6.1 Puntero vigente `public.order_assembly_snapshots` (referencia `order_assembly_snapshot_history` y `order_items`)
DROP INDEX IF EXISTS public.order_assembly_snapshots_order_id_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshots_assembly_quote_id_idx;
DROP TABLE IF EXISTS public.order_assembly_snapshots;

-- 6.2 Bitácora de eventos `public.order_assembly_snapshot_events` (referencia `order_assembly_snapshot_history`)
DROP INDEX IF EXISTS public.order_assembly_snapshot_events_order_created_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshot_events_order_line_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshot_events_from_quote_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshot_events_to_quote_idx;
DROP TABLE IF EXISTS public.order_assembly_snapshot_events;

-- 6.3 Historial inmutable `public.order_assembly_snapshot_history`
DROP INDEX IF EXISTS public.order_assembly_snapshot_history_order_line_ver_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshot_history_quote_id_idx;
DROP INDEX IF EXISTS public.order_assembly_snapshot_history_captured_by_idx;
DROP TABLE IF EXISTS public.order_assembly_snapshot_history;

-- 6.4 Libro contable append-only `public.order_accounting_history`
DROP INDEX IF EXISTS public.idx_order_accounting_history_order_version;
DROP INDEX IF EXISTS public.idx_order_accounting_history_created_at;
DROP TABLE IF EXISTS public.order_accounting_history;

-- -----------------------------------------------------------------------------
-- FASE 7: RESTAURAR RESTRICCIONES, FKs, ÍNDICES Y COLUMNAS ORIGINALES (M02..M07)
--         Sin borrar pedidos, líneas, cotizaciones, productos, movimientos ni contabilidad.
-- -----------------------------------------------------------------------------

-- 7.1 `public.order_items`: retirar restricciones/índice de M08 y restaurar FKs exactas de M03
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_id_order_type_quote_unique;

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_assembly_quote_type_coherent;

DROP INDEX IF EXISTS public.order_items_assembly_quote_id_idx;

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_assembly_quote_id_fkey;

ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_assembly_quote_id_fkey
  FOREIGN KEY (assembly_quote_id)
  REFERENCES public.assembly_quotes(id)
  ON DELETE SET NULL;

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_order_id_fkey;

ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_order_id_fkey
  FOREIGN KEY (order_id)
  REFERENCES public.orders(id)
  ON DELETE CASCADE;

-- 7.2 `public.order_admin_accounting`: restaurar FK exacta de M03 hacia `public.orders`
ALTER TABLE public.order_admin_accounting
  DROP CONSTRAINT IF EXISTS order_admin_accounting_order_id_fkey;

ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_order_id_fkey
  FOREIGN KEY (order_id)
  REFERENCES public.orders(id)
  ON DELETE CASCADE;

-- 7.3 `public.assembly_quotes`: retirar índices, CHECK, FK de `archived_by` y columnas de archivado
--     (ya se verificó en Fase 1 que existen 0 cotizaciones archivadas y 0 dependencias externas)
DROP INDEX IF EXISTS public.assembly_quotes_active_total_created_idx;
DROP INDEX IF EXISTS public.assembly_quotes_archived_at_idx;

ALTER TABLE public.assembly_quotes
  DROP CONSTRAINT IF EXISTS assembly_quotes_archive_coherence;

DO $$
DECLARE
  v_fk_name text;
BEGIN
  FOR v_fk_name IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public.assembly_quotes'::regclass
      AND c.contype = 'f'
      AND a.attname = 'archived_by'
      AND array_length(c.conkey, 1) = 1
  LOOP
    EXECUTE format('ALTER TABLE public.assembly_quotes DROP CONSTRAINT %I', v_fk_name);
  END LOOP;
END $$;

ALTER TABLE public.assembly_quotes
  DROP COLUMN IF EXISTS archived_by;

ALTER TABLE public.assembly_quotes
  DROP COLUMN IF EXISTS archived_at;

-- -----------------------------------------------------------------------------
-- FASE 8: RESTAURAR MATRIZ EXACTA DE PRIVILEGIOS MÍNIMOS (MIGRACIONES 04 Y 07)
-- -----------------------------------------------------------------------------

-- 8.1 Tablas y secuencias de pedidos (Migración 04, sección 3.5)
REVOKE ALL ON TABLE
  public.orders,
  public.order_items,
  public.order_admin_accounting,
  public.order_inventory_movements,
  public.order_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.orders,
  public.order_items,
  public.order_admin_accounting,
  public.order_inventory_movements,
  public.order_events
TO authenticated;

GRANT ALL ON TABLE
  public.orders,
  public.order_items,
  public.order_admin_accounting,
  public.order_inventory_movements,
  public.order_events
TO service_role;

REVOKE ALL ON SEQUENCE public.orders_number_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE public.orders_number_seq TO service_role;

-- 8.2 Cotizaciones de ensamble y secuencia de folio (Migración 04, sección 3.6)
REVOKE ALL ON TABLE public.assembly_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.assembly_quotes TO authenticated;
GRANT ALL ON TABLE public.assembly_quotes TO service_role;

REVOKE ALL ON SEQUENCE public.assembly_quotes_folio_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.assembly_quotes_folio_seq TO authenticated, service_role;
GRANT ALL ON SEQUENCE public.assembly_quotes_folio_seq TO service_role;

-- 8.3 Funciones restauradas (Migración 04 sección 3.7 y Migración 07 secciones 9-10)
REVOKE ALL ON FUNCTION private.validate_order_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_order_integrity() TO service_role;

REVOKE ALL ON FUNCTION private.validate_order_accounting_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_order_accounting_integrity() TO service_role;

REVOKE ALL ON FUNCTION public.create_manual_order_atomic(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_order_atomic(jsonb, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- FASE 9: VERIFICACIÓN POSTERIOR OBLIGATORIA (DENTRO DE LA MISMA TRANSACCIÓN)
--         Cualquier desviación aborta y revierte automáticamente toda la operación.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_obj text;
  v_fn_sig text;
  v_fn_def text;
  v_trg_rec record;
  v_fk_rec record;
  v_base_rec record;
  v_after_cnt bigint;
  v_priv text;
  v_tbl text;
BEGIN
  -- 9.1 Confirmar que las 4 tablas de Migración 08 fueron eliminadas
  FOREACH v_obj IN ARRAY ARRAY[
    'public.order_assembly_snapshots',
    'public.order_assembly_snapshot_history',
    'public.order_assembly_snapshot_events',
    'public.order_accounting_history'
  ] LOOP
    IF to_regclass(v_obj) IS NOT NULL THEN
      RAISE EXCEPTION 'Verificación posterior fallida: la tabla % todavía existe.', v_obj;
    END IF;
  END LOOP;

  -- 9.2 Confirmar que no existen columnas de archivado en `public.assembly_quotes`
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'assembly_quotes'
      AND column_name IN ('archived_at', 'archived_by')
  ) THEN
    RAISE EXCEPTION 'Verificación posterior fallida: aún existen columnas archived_at o archived_by en public.assembly_quotes.';
  END IF;

  -- 9.3 Confirmar que ninguno de los 14 índices de Migración 08 subsiste
  FOREACH v_obj IN ARRAY ARRAY[
    'public.assembly_quotes_active_total_created_idx',
    'public.assembly_quotes_archived_at_idx',
    'public.order_items_assembly_quote_id_idx',
    'public.order_assembly_snapshot_history_order_line_ver_idx',
    'public.order_assembly_snapshot_history_quote_id_idx',
    'public.order_assembly_snapshot_history_captured_by_idx',
    'public.order_assembly_snapshot_events_order_created_idx',
    'public.order_assembly_snapshot_events_order_line_idx',
    'public.order_assembly_snapshot_events_from_quote_idx',
    'public.order_assembly_snapshot_events_to_quote_idx',
    'public.order_assembly_snapshots_order_id_idx',
    'public.order_assembly_snapshots_assembly_quote_id_idx',
    'public.idx_order_accounting_history_order_version',
    'public.idx_order_accounting_history_created_at'
  ] LOOP
    IF to_regclass(v_obj) IS NOT NULL THEN
      RAISE EXCEPTION 'Verificación posterior fallida: el índice % todavía existe.', v_obj;
    END IF;
  END LOOP;

  -- 9.4 Confirmar que ninguna de las funciones exclusivas de Migración 08 subsiste
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE (
        n.nspname = 'public'
        AND p.proname IN (
          'reconstruct_legacy_assembly_snapshot_atomic',
          'get_assembly_history_protection_status'
        )
      )
      OR (
        n.nspname = 'private'
        AND p.proname IN (
          'resolve_admin_actor_identity',
          'rpc_context_secret',
          'enter_order_rpc_context',
          'is_authorized_order_rpc_context',
          'forbid_historical_table_truncate',
          'guard_assembly_quote_delete',
          'guard_assembly_quote_archived_readonly',
          'guard_order_items_history_protection',
          'guard_order_assembly_snapshot_history_immutable',
          'guard_order_assembly_snapshot_events_immutable',
          'guard_order_assembly_snapshots_mutation',
          'is_valid_uuid_text',
          'is_finite_numeric',
          'parse_strict_uuid',
          'parse_strict_boolean',
          'parse_strict_integer',
          'parse_strict_finite_numeric',
          'validate_and_normalize_snapshot_components',
          'validate_and_prepare_order_lines_v2',
          'build_order_accounting_snapshot_json',
          'compute_commission_from_frozen_rates',
          'guard_order_accounting_history_mutation'
        )
      )
  ) THEN
    RAISE EXCEPTION 'Verificación posterior fallida: persiste al menos una función exclusiva de Migración 08.';
  END IF;

  -- 9.5 Confirmar que ningún trigger exclusivo de Migración 08 subsiste
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    WHERE NOT t.tgisinternal
      AND t.tgname IN (
        'update_order_assembly_snapshots_updated_at',
        'trg_orders_forbid_truncate',
        'trg_order_items_forbid_truncate',
        'trg_order_admin_accounting_forbid_truncate',
        'trg_order_inventory_movements_forbid_truncate',
        'trg_order_events_forbid_truncate',
        'trg_order_assembly_snapshots_forbid_truncate',
        'trg_order_assembly_snapshot_history_forbid_truncate',
        'trg_order_assembly_snapshot_events_forbid_truncate',
        'trg_order_accounting_history_forbid_truncate',
        'trg_assembly_quotes_guard_delete',
        'trg_assembly_quotes_guard_archived_readonly',
        'trg_order_items_guard_history',
        'trg_order_assembly_snapshot_history_immutable',
        'trg_order_assembly_snapshot_events_immutable',
        'trg_order_assembly_snapshots_guard',
        'trg_order_accounting_history_immutable'
      )
  ) THEN
    RAISE EXCEPTION 'Verificación posterior fallida: persiste al menos un trigger exclusivo de Migración 08.';
  END IF;

  -- 9.6 Confirmar que ninguna restricción exclusiva de Migración 08 subsiste
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'public'
      AND c.conname IN (
        'assembly_quotes_archive_coherence',
        'order_items_assembly_quote_type_coherent',
        'order_items_id_order_type_quote_unique'
      )
  ) THEN
    RAISE EXCEPTION 'Verificación posterior fallida: persiste al menos una restricción exclusiva de Migración 08.';
  END IF;

  -- 9.7 Confirmar restauración exacta de las 3 llaves foráneas de Migración 03
  SELECT confdeltype, confupdtype INTO v_fk_rec
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.order_items'::regclass
    AND conname = 'order_items_assembly_quote_id_fkey'
    AND contype = 'f';
  IF NOT FOUND OR v_fk_rec.confdeltype <> 'n' THEN
    RAISE EXCEPTION 'Verificación posterior fallida: order_items_assembly_quote_id_fkey no tiene ON DELETE SET NULL.';
  END IF;

  SELECT confdeltype, confupdtype INTO v_fk_rec
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.order_items'::regclass
    AND conname = 'order_items_order_id_fkey'
    AND contype = 'f';
  IF NOT FOUND OR v_fk_rec.confdeltype <> 'c' THEN
    RAISE EXCEPTION 'Verificación posterior fallida: order_items_order_id_fkey no tiene ON DELETE CASCADE (M03).';
  END IF;

  SELECT confdeltype, confupdtype INTO v_fk_rec
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.order_admin_accounting'::regclass
    AND conname = 'order_admin_accounting_order_id_fkey'
    AND contype = 'f';
  IF NOT FOUND OR v_fk_rec.confdeltype <> 'c' THEN
    RAISE EXCEPTION 'Verificación posterior fallida: order_admin_accounting_order_id_fkey no tiene ON DELETE CASCADE (M03).';
  END IF;

  -- 9.8 Confirmar restauración de triggers canónicos de Migraciones 03 y 07 (BEFORE INSERT OR UPDATE, sin DELETE)
  SELECT t.tgtype, t.tgenabled INTO v_trg_rec
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = 'public.orders'::regclass
    AND t.tgname = 'trg_orders_validate_integrity'
    AND NOT t.tgisinternal;
  IF NOT FOUND OR v_trg_rec.tgenabled = 'D' OR (v_trg_rec.tgtype & 16) <> 0 THEN
    RAISE EXCEPTION 'Verificación posterior fallida: trg_orders_validate_integrity no quedó restaurado en estado M03 (BEFORE INSERT OR UPDATE).';
  END IF;

  SELECT t.tgtype, t.tgenabled INTO v_trg_rec
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = 'public.order_admin_accounting'::regclass
    AND t.tgname = 'trg_order_accounting_validate_integrity'
    AND NOT t.tgisinternal;
  IF NOT FOUND OR v_trg_rec.tgenabled = 'D' OR (v_trg_rec.tgtype & 16) <> 0 THEN
    RAISE EXCEPTION 'Verificación posterior fallida: trg_order_accounting_validate_integrity no quedó restaurado en estado M07 (BEFORE INSERT OR UPDATE).';
  END IF;

  -- 9.9 Confirmar existencia y limpieza de las 8 funciones restauradas (cero referencias residuales a M08)
  FOREACH v_fn_sig IN ARRAY ARRAY[
    'private.validate_order_integrity()',
    'private.validate_order_accounting_integrity()',
    'public.create_manual_order_atomic(jsonb, text)',
    'public.update_pending_manual_order_atomic(uuid, jsonb)',
    'public.confirm_manual_order_payment_atomic(uuid, text, text, text)',
    'public.cancel_manual_order_atomic(uuid, text, text)',
    'public.transition_manual_order_status_atomic(uuid, text, text, text, text, text)',
    'public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric)'
  ] LOOP
    IF to_regprocedure(v_fn_sig) IS NULL THEN
      RAISE EXCEPTION 'Verificación posterior fallida: falta la función restaurada %.', v_fn_sig;
    END IF;

    SELECT pg_catalog.pg_get_functiondef(to_regprocedure(v_fn_sig)) INTO v_fn_def;
    IF v_fn_def ~* '(order_assembly_snapshots|order_assembly_snapshot_history|order_assembly_snapshot_events|order_accounting_history|enter_order_rpc_context|is_authorized_order_rpc_context|validate_and_prepare_order_lines_v2)' THEN
      RAISE EXCEPTION 'Verificación posterior fallida: la función % aún contiene referencias a objetos de Migración 08.', v_fn_sig;
    END IF;
  END LOOP;

  -- 9.10 Confirmar matriz exacta de privilegios efectivos (Migraciones 04 y 07)
  FOREACH v_tbl IN ARRAY ARRAY[
    'orders',
    'order_items',
    'order_admin_accounting',
    'order_inventory_movements',
    'order_events'
  ] LOOP
    FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF has_table_privilege('anon', format('public.%I', v_tbl), v_priv) THEN
        RAISE EXCEPTION 'Verificación posterior fallida: anon conserva privilegio % en public.%.', v_priv, v_tbl;
      END IF;
    END LOOP;

    IF NOT has_table_privilege('authenticated', format('public.%I', v_tbl), 'SELECT') THEN
      RAISE EXCEPTION 'Verificación posterior fallida: authenticated perdió SELECT en public.%.', v_tbl;
    END IF;

    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF has_table_privilege('authenticated', format('public.%I', v_tbl), v_priv) THEN
        RAISE EXCEPTION 'Verificación posterior fallida: authenticated tiene privilegio excesivo % en public.%.', v_priv, v_tbl;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
    IF has_table_privilege('anon', 'public.assembly_quotes', v_priv) THEN
      RAISE EXCEPTION 'Verificación posterior fallida: anon conserva privilegio % en public.assembly_quotes.', v_priv;
    END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.assembly_quotes', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Verificación posterior fallida: authenticated tiene privilegio TRUNCATE en public.assembly_quotes.';
  END IF;

  IF has_sequence_privilege('anon', 'public.orders_number_seq', 'USAGE')
     OR has_sequence_privilege('authenticated', 'public.orders_number_seq', 'USAGE') THEN
    RAISE EXCEPTION 'Verificación posterior fallida: privilegio indebido en public.orders_number_seq.';
  END IF;

  FOREACH v_fn_sig IN ARRAY ARRAY[
    'private.validate_order_integrity()',
    'private.validate_order_accounting_integrity()'
  ] LOOP
    IF has_function_privilege('anon', v_fn_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verificación posterior fallida: privilegio EXECUTE excesivo en función privada %.', v_fn_sig;
    END IF;
  END LOOP;

  FOREACH v_fn_sig IN ARRAY ARRAY[
    'public.create_manual_order_atomic(jsonb, text)',
    'public.update_pending_manual_order_atomic(uuid, jsonb)',
    'public.confirm_manual_order_payment_atomic(uuid, text, text, text)',
    'public.cancel_manual_order_atomic(uuid, text, text)',
    'public.transition_manual_order_status_atomic(uuid, text, text, text, text, text)',
    'public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric)'
  ] LOOP
    IF has_function_privilege('anon', v_fn_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verificación posterior fallida: anon puede ejecutar %.', v_fn_sig;
    END IF;
    IF NOT has_function_privilege('authenticated', v_fn_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Verificación posterior fallida: authenticated no puede ejecutar %.', v_fn_sig;
    END IF;
  END LOOP;

  -- 9.11 Demostrar 0 pérdida de filas en todas las tablas operativas conservadas
  FOR v_base_rec IN SELECT table_name, row_count FROM pg_temp._reversion_m08_baseline LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', v_base_rec.table_name) INTO v_after_cnt;
    IF v_after_cnt <> v_base_rec.row_count THEN
      RAISE EXCEPTION
        'Verificación posterior fallida: discrepancia de filas en public.% (antes=%, después=%). Se revierte toda la transacción.',
        v_base_rec.table_name, v_base_rec.row_count, v_after_cnt;
    END IF;
  END LOOP;

  RAISE NOTICE 'Verificación posterior de reversión de Migración 08 aprobada: estado exacto de Migración 07 restaurado con 0 pérdida de datos.';
END $$;

COMMIT;
