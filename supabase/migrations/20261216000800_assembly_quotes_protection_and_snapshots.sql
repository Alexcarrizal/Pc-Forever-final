-- =============================================================================
-- PCForeverMX — Migración Aditiva 08: Protección Histórica de Cotizaciones y
-- Snapshots Privados de Ensambles en Pedidos (ETAPA 7A.8.5 · Fase 3.5.2)
-- =============================================================================
-- Alcance exclusivo (estrictamente aditivo; no modifica migraciones 01..07):
--   1. Verificación previa de integridad referencial sobre `order_items.assembly_quote_id`
--      sin fabricar snapshots sintéticos ni alterar pedidos históricos.
--   2. Sistema de archivado de cotizaciones en `public.assembly_quotes`:
--      - Columnas `archived_at timestamptz NULL` y `archived_by uuid NULL`
--        (`ON DELETE SET NULL`), restricción CHECK de coherencia e índices parciales.
--   3. Protección multinivel contra eliminación física de cotizaciones vinculadas:
--      - Índice parcial en `public.order_items (assembly_quote_id) WHERE assembly_quote_id IS NOT NULL`.
--      - Cambio de `order_items_assembly_quote_id_fkey` de `ON DELETE SET NULL` a `ON DELETE RESTRICT`.
--      - Trigger `BEFORE DELETE` en `public.assembly_quotes` con mensaje controlado.
--   4. Tabla privada exclusivamente administrativa `public.order_assembly_snapshots`:
--      - Identificación unívoca por línea (`order_item_id UNIQUE`), `schema_version`,
--        separación explícita entre montos unitarios y de línea (`unit_*` vs `line_*`),
--        soporte para `line_qty > 1`, descuentos y utilidades/márgenes negativos (pérdidas).
--      - No duplica comisiones de pago (permanecen exclusivamente en `order_admin_accounting`).
--      - RLS activado, privilegios mínimos (`SELECT` únicamente a administradores autenticados;
--        mutaciones únicamente dentro de los RPCs transaccionales de pedidos) e inmutabilidad
--        estricta fuera del estado `pending`.
--   5. Concurrencia segura sin bloqueos mutuos:
--      - `private.validate_and_prepare_order_lines_v2` adquiere bloqueo explícito `FOR SHARE`
--        en orden determinista ascendente por UUID sobre las filas de `assembly_quotes`
--        referenciadas, serializando eliminaciones, archivados y ediciones concurrentes.
--   6. Actualización atómica de `public.create_manual_order_atomic` y
--      `public.update_pending_manual_order_atomic`:
--      - Creación atómica de pedido + `order_items` + `order_assembly_snapshots` +
--        `order_admin_accounting` (preservando Modo A y las 8 columnas de migración 07)
--        en la misma transacción; reversión completa si falla cualquier snapshot.
--      - Edición de pedidos pendientes con reconciliación in-place de `order_items.id`,
--        distinguiendo ediciones operativas (preservan `order_items.id` y snapshots intactos)
--        frente a ediciones comerciales expresas (exigen `confirm_commercial_assembly_change = true`
--        y registran auditoría estructurada en `order_events`).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Verificación previa de integridad (sin fabricar snapshots históricos)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_orphan_count bigint;
  v_incoherent_type_count bigint;
  v_existing_assembly_lines bigint;
BEGIN
  SELECT count(*)
  INTO v_orphan_count
  FROM public.order_items oi
  LEFT JOIN public.assembly_quotes aq ON aq.id = oi.assembly_quote_id
  WHERE oi.assembly_quote_id IS NOT NULL
    AND aq.id IS NULL;

  IF v_orphan_count > 0 THEN
    RAISE EXCEPTION 'Existen % líneas en order_items con assembly_quote_id huérfano; resuelve la inconsistencia antes de aplicar la migración 08',
      v_orphan_count
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*)
  INTO v_incoherent_type_count
  FROM public.order_items oi
  WHERE (oi.item_type = 'assembly' AND oi.assembly_quote_id IS NULL)
     OR (oi.item_type <> 'assembly' AND oi.assembly_quote_id IS NOT NULL);

  IF v_incoherent_type_count > 0 THEN
    RAISE NOTICE 'Migración 08 (compatibilidad histórica A-03): existen % líneas históricas previas en order_items con item_type/assembly_quote_id incompleto; se conservarán intactas sin eliminar ni modificar referencias históricas (la restricción order_items_assembly_quote_type_coherent se instalará como NOT VALID para regir todas las escrituras nuevas).',
      v_incoherent_type_count;
  END IF;

  SELECT count(*)
  INTO v_existing_assembly_lines
  FROM public.order_items oi
  WHERE oi.item_type = 'assembly'
     OR oi.assembly_quote_id IS NOT NULL;

  IF v_existing_assembly_lines > 0 THEN
    RAISE NOTICE 'Migración 08: existen % líneas históricas de ensamble previas; no se fabricarán snapshots sintéticos retroactivos.',
      v_existing_assembly_lines;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Columnas de archivado e índices parciales en `public.assembly_quotes`
-- -----------------------------------------------------------------------------
ALTER TABLE public.assembly_quotes
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS archived_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.assembly_quotes.archived_at IS
  'Fecha y hora en que la cotización fue archivada (NULL = activa). Las cotizaciones archivadas permanecen en modo de solo lectura y se ocultan de selectores de nuevos pedidos conservando su historial intacto.';
COMMENT ON COLUMN public.assembly_quotes.archived_by IS
  'UUID del administrador que archivó la cotización (NULL cuando está activa o si la cuenta administrativa fue eliminada vía ON DELETE SET NULL sin restaurar ni eliminar la cotización).';

ALTER TABLE public.assembly_quotes
  DROP CONSTRAINT IF EXISTS assembly_quotes_archive_coherence;

-- Coherencia compatible con `archived_by REFERENCES auth.users(id) ON DELETE SET NULL`:
-- - Cotización activa (`archived_at IS NULL`) exige `archived_by IS NULL`.
-- - Cotización archivada (`archived_at IS NOT NULL`) admite `archived_by IS NULL`
--   si la cuenta administrativa es eliminada posteriormente (el trigger BEFORE INSERT/UPDATE
--   exige `archived_by IS NOT NULL` al momento de archivar y permite únicamente la
--   transición `archived_by NOT NULL -> NULL` sin restaurar ni alterar la cotización).
ALTER TABLE public.assembly_quotes
  ADD CONSTRAINT assembly_quotes_archive_coherence
  CHECK (
    (archived_at IS NULL AND archived_by IS NULL)
    OR archived_at IS NOT NULL
  );

CREATE INDEX IF NOT EXISTS assembly_quotes_active_total_created_idx
  ON public.assembly_quotes (total ASC, created_at ASC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS assembly_quotes_archived_at_idx
  ON public.assembly_quotes (archived_at DESC)
  WHERE archived_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. Protección referencial y anti-cascada en `order_items` y `order_admin_accounting`
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS order_items_assembly_quote_id_idx
  ON public.order_items (assembly_quote_id)
  WHERE assembly_quote_id IS NOT NULL;

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_assembly_quote_id_fkey;

ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_assembly_quote_id_fkey
  FOREIGN KEY (assembly_quote_id)
  REFERENCES public.assembly_quotes(id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

-- Sustituir `ON DELETE CASCADE` (Migración 03) por `ON DELETE RESTRICT` para impedir
-- que la eliminación de un pedido destruya en cascada sus líneas o su contabilidad.
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_order_id_fkey;

ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_order_id_fkey
  FOREIGN KEY (order_id)
  REFERENCES public.orders(id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

ALTER TABLE public.order_admin_accounting
  DROP CONSTRAINT IF EXISTS order_admin_accounting_order_id_fkey;

ALTER TABLE public.order_admin_accounting
  ADD CONSTRAINT order_admin_accounting_order_id_fkey
  FOREIGN KEY (order_id)
  REFERENCES public.orders(id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_assembly_quote_type_coherent;

-- `NOT VALID` garantiza que registros históricos previos incompletos (por ejemplo líneas de ensamble
-- cuyo `assembly_quote_id` quedó en NULL bajo el antiguo `ON DELETE SET NULL` de la Migración 03)
-- NO impidan instalar la Migración 08 ni sean alterados/eliminados, mientras toda nueva inserción
-- o actualización comercial sí queda estrictamente sujeta a coherencia referencial.
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_assembly_quote_type_coherent
  CHECK (
    (item_type = 'assembly' AND assembly_quote_id IS NOT NULL)
    OR (item_type <> 'assembly' AND assembly_quote_id IS NULL)
  ) NOT VALID;

-- Clave única compuesta que habilita llaves foráneas compuestas desde
-- `order_assembly_snapshots` y prepara el versionado histórico inmutable del bloque C.
ALTER TABLE public.order_items
  DROP CONSTRAINT IF EXISTS order_items_id_order_type_quote_unique;

ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_id_order_type_quote_unique
  UNIQUE (id, order_id, item_type, assembly_quote_id);

-- -----------------------------------------------------------------------------
-- 4. Historial append-only de versiones, eventos y puntero vigente de ensambles
-- -----------------------------------------------------------------------------

-- Resuelve y congela la identidad histórica del administrador responsable al momento
-- de la captura (UUID + nombre + correo), para que sobreviva incluso si la cuenta
-- administrativa en `auth.users` es eliminada posteriormente.
CREATE OR REPLACE FUNCTION private.resolve_admin_actor_identity(p_admin_id uuid)
RETURNS TABLE (
  actor_user_id uuid,
  actor_name text,
  actor_email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_email text;
  v_full_name text;
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Se requiere un administrador autenticado para registrar versiones históricas'
      USING ERRCODE = '42501';
  END IF;

  SELECT nullif(btrim(u.email::text), '')
  INTO v_email
  FROM auth.users u
  WHERE u.id = p_admin_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La cuenta administrativa responsable (%) no existe en auth.users', p_admin_id
      USING ERRCODE = 'P0002';
  END IF;

  SELECT nullif(btrim(p.full_name), '')
  INTO v_full_name
  FROM public.profiles p
  WHERE p.id = p_admin_id;

  RETURN QUERY
  SELECT
    p_admin_id,
    coalesce(v_full_name, v_email, p_admin_id::text),
    v_email;
END;
$$;

REVOKE ALL ON FUNCTION private.resolve_admin_actor_identity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.resolve_admin_actor_identity(uuid) TO service_role;

-- 4A. Tabla append-only de versiones históricas inmutables (`public.order_assembly_snapshot_history`)
-- Conserva cada versión financiera (v1, v2, ...) sin permitir jamás UPDATE ni DELETE.
-- Utiliza `line_identity_id` (identidad estable de la línea, igual a `order_items.id` al nacer)
-- SIN llave foránea hacia `order_items` para sobrevivir íntegramente a retiros o conversiones.
CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schema_version integer NOT NULL DEFAULT 2,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  line_identity_id uuid NOT NULL,
  version_number integer NOT NULL,
  previous_version_id uuid NULL REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  event_type text NOT NULL,
  record_origin text NOT NULL DEFAULT 'original',
  evidence_reference text NULL,
  change_reason text NOT NULL,
  assembly_quote_id uuid NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  quote_folio text NOT NULL,
  quote_project_name text NOT NULL,
  quote_customer_name text NOT NULL,
  quote_customer_contact text NOT NULL DEFAULT '',
  quote_validity_days integer NOT NULL,
  quote_notes text NOT NULL DEFAULT '',
  quote_created_at timestamptz NOT NULL,
  quote_updated_at timestamptz NOT NULL,
  components jsonb NOT NULL,
  unit_cost_total_with_iva numeric(12,2) NOT NULL,
  quoted_gain_percent numeric(8,4) NOT NULL,
  quoted_unit_profit numeric(12,2) NOT NULL,
  quoted_unit_total numeric(12,2) NOT NULL,
  line_qty integer NOT NULL,
  agreed_unit_price numeric(12,2) NOT NULL,
  line_discount_amount numeric(12,2) NOT NULL DEFAULT 0,
  line_agreed_total numeric(12,2) NOT NULL,
  line_cost_total_with_iva numeric(12,2) NOT NULL,
  line_gross_profit numeric(12,2) NOT NULL,
  line_gross_margin_pct numeric(16,4) NULL,
  -- Identidad histórica congelada del administrador (sin FK destructiva a auth.users;
  -- validada contra auth.users al insertar y preservada intacta si se elimina su cuenta).
  captured_by uuid NOT NULL,
  captured_by_name text NOT NULL,
  captured_by_email text NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_assembly_snapshot_history_schema_version_valid CHECK (schema_version >= 1),
  CONSTRAINT order_assembly_snapshot_history_version_positive CHECK (version_number >= 1),
  CONSTRAINT order_assembly_snapshot_history_line_version_unique
    UNIQUE (order_id, line_identity_id, version_number),
  CONSTRAINT order_assembly_snapshot_history_composite_identity_unique
    UNIQUE (id, order_id, line_identity_id, assembly_quote_id),
  CONSTRAINT order_assembly_snapshot_history_prev_chain_coherent CHECK (
    (version_number = 1 AND previous_version_id IS NULL)
    OR (version_number > 1 AND previous_version_id IS NOT NULL)
  ),
  CONSTRAINT order_assembly_snapshot_history_event_type_valid CHECK (
    event_type IN ('created', 'commercial_updated', 'quote_substituted', 'snapshot_refreshed', 'reconstructed')
  ),
  CONSTRAINT order_assembly_snapshot_history_record_origin_valid CHECK (
    record_origin IN ('original', 'reconstructed')
  ),
  CONSTRAINT order_assembly_snapshot_history_origin_coherent CHECK (
    (
      record_origin = 'original'
      AND event_type <> 'reconstructed'
      AND assembly_quote_id IS NOT NULL
      AND evidence_reference IS NULL
    )
    OR (
      record_origin = 'reconstructed'
      AND event_type = 'reconstructed'
      AND version_number = 1
      AND previous_version_id IS NULL
      AND evidence_reference IS NOT NULL
      AND length(btrim(evidence_reference)) >= 10
      AND length(btrim(evidence_reference)) <= 500
    )
  ),
  CONSTRAINT order_assembly_snapshot_history_reason_valid CHECK (
    btrim(change_reason) <> '' AND length(btrim(change_reason)) <= 400
  ),
  CONSTRAINT order_assembly_snapshot_history_actor_name_non_empty CHECK (
    btrim(captured_by_name) <> ''
  ),
  CONSTRAINT order_assembly_snapshot_history_folio_non_empty CHECK (btrim(quote_folio) <> ''),
  CONSTRAINT order_assembly_snapshot_history_project_non_empty CHECK (btrim(quote_project_name) <> ''),
  CONSTRAINT order_assembly_snapshot_history_customer_non_empty CHECK (btrim(quote_customer_name) <> ''),
  CONSTRAINT order_assembly_snapshot_history_validity_range CHECK (
    quote_validity_days >= 1 AND quote_validity_days <= 365
  ),
  CONSTRAINT order_assembly_snapshot_history_components_array CHECK (
    jsonb_typeof(components) = 'array' AND jsonb_array_length(components) >= 1
  ),
  CONSTRAINT order_assembly_snapshot_history_qty_range CHECK (line_qty >= 1 AND line_qty <= 100),
  CONSTRAINT order_assembly_snapshot_history_non_negative_bases CHECK (
    unit_cost_total_with_iva >= 0
    AND unit_cost_total_with_iva <= 999999999.99
    AND quoted_gain_percent >= 0 AND quoted_gain_percent <= 1000
    AND quoted_unit_total >= 0
    AND quoted_unit_total <= 999999999.99
    AND agreed_unit_price >= 0
    AND agreed_unit_price <= 9999999.99
    AND line_discount_amount >= 0
    AND line_discount_amount <= round(agreed_unit_price * line_qty, 2)
    AND line_agreed_total >= 0
    AND line_cost_total_with_iva >= 0
  ),
  CONSTRAINT order_assembly_snapshot_history_margin_coherent CHECK (
    (line_agreed_total = 0 AND line_gross_margin_pct IS NULL)
    OR (
      line_agreed_total > 0
      AND line_gross_margin_pct IS NOT NULL
      AND line_gross_margin_pct <= 100
    )
  ),
  CONSTRAINT order_assembly_snapshot_history_line_math_coherent CHECK (
    abs(line_cost_total_with_iva - round(unit_cost_total_with_iva * line_qty, 2)) <= 0.01
    AND abs(line_agreed_total - round((agreed_unit_price * line_qty) - line_discount_amount, 2)) <= 0.01
    AND abs(line_gross_profit - round(line_agreed_total - line_cost_total_with_iva, 2)) <= 0.01
  )
);

COMMENT ON TABLE public.order_assembly_snapshot_history IS
  'Historial estrictamente append-only e inmutable (exclusivamente administración) de todas las versiones financieras de snapshots de ensambles por pedido e identidad estable de línea. Jamás permite UPDATE ni DELETE y sobrevive a retiros, sustituciones, conversiones y eliminación de cuentas administrativas.';

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_history_order_line_ver_idx
  ON public.order_assembly_snapshot_history (order_id, line_identity_id, version_number DESC);

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_history_quote_id_idx
  ON public.order_assembly_snapshot_history (assembly_quote_id);

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_history_captured_by_idx
  ON public.order_assembly_snapshot_history (captured_by);

-- 4B. Bitácora append-only de eventos del ciclo de vida de snapshots (`public.order_assembly_snapshot_events`)
-- Registra creación, modificación comercial, sustitución de cotización, refresco, retiro y conversión.
CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  line_identity_id uuid NOT NULL,
  event_type text NOT NULL,
  from_version_id uuid NULL REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  to_version_id uuid NULL REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  from_assembly_quote_id uuid NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  to_assembly_quote_id uuid NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  from_item_type text NULL,
  to_item_type text NULL,
  reason text NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_name text NOT NULL,
  actor_email text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_assembly_snapshot_events_type_valid CHECK (
    event_type IN (
      'created',
      'commercial_updated',
      'quote_substituted',
      'snapshot_refreshed',
      'reconstructed',
      'line_removed',
      'line_converted'
    )
  ),
  CONSTRAINT order_assembly_snapshot_events_reason_valid CHECK (
    btrim(reason) <> '' AND length(btrim(reason)) <= 400
  ),
  CONSTRAINT order_assembly_snapshot_events_actor_name_non_empty CHECK (
    btrim(actor_name) <> ''
  ),
  CONSTRAINT order_assembly_snapshot_events_transition_coherent CHECK (
    (
      event_type = 'created'
      AND from_version_id IS NULL
      AND to_version_id IS NOT NULL
      AND to_assembly_quote_id IS NOT NULL
      AND to_item_type = 'assembly'
    )
    OR (
      event_type = 'reconstructed'
      AND from_version_id IS NULL
      AND to_version_id IS NOT NULL
      AND to_item_type = 'assembly'
    )
    OR (
      event_type IN ('commercial_updated', 'quote_substituted', 'snapshot_refreshed')
      AND from_version_id IS NOT NULL
      AND to_version_id IS NOT NULL
      AND from_version_id <> to_version_id
      AND from_assembly_quote_id IS NOT NULL
      AND to_assembly_quote_id IS NOT NULL
      AND from_item_type = 'assembly'
      AND to_item_type = 'assembly'
    )
    OR (
      event_type = 'line_removed'
      AND from_version_id IS NOT NULL
      AND to_version_id IS NULL
      AND from_assembly_quote_id IS NOT NULL
      AND to_assembly_quote_id IS NULL
      AND from_item_type = 'assembly'
      AND to_item_type IS NULL
    )
    OR (
      event_type = 'line_converted'
      AND from_version_id IS NOT NULL
      AND to_version_id IS NULL
      AND from_assembly_quote_id IS NOT NULL
      AND to_assembly_quote_id IS NULL
      AND from_item_type = 'assembly'
      AND to_item_type IS NOT NULL
      AND to_item_type <> 'assembly'
    )
  )
);

COMMENT ON TABLE public.order_assembly_snapshot_events IS
  'Registro append-only e inmutable de eventos del ciclo de vida de snapshots de ensambles (creación, cambio comercial, sustitución, refresco, retiro y conversión). Conserva la identidad histórica del administrador responsable incluso si su cuenta es eliminada.';

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_events_order_created_idx
  ON public.order_assembly_snapshot_events (order_id, created_at ASC);

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_events_order_line_idx
  ON public.order_assembly_snapshot_events (order_id, line_identity_id, created_at ASC);

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_events_from_quote_idx
  ON public.order_assembly_snapshot_events (from_assembly_quote_id)
  WHERE from_assembly_quote_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS order_assembly_snapshot_events_to_quote_idx
  ON public.order_assembly_snapshot_events (to_assembly_quote_id)
  WHERE to_assembly_quote_id IS NOT NULL;

-- 4C. Tabla puntero de versión vigente por línea activa (`public.order_assembly_snapshots`)
-- Garantiza una única versión vigente por cada línea activa de ensamble en `order_items`,
-- enlazada mediante llave foránea compuesta tanto a `order_items` como a la versión inmutable
-- vigente en `order_assembly_snapshot_history`. Retirar o convertir la línea elimina solo este
-- puntero activo sin tocar jamás el historial inmutable.
CREATE TABLE IF NOT EXISTS public.order_assembly_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schema_version integer NOT NULL DEFAULT 2,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  order_item_id uuid NOT NULL UNIQUE REFERENCES public.order_items(id) ON DELETE RESTRICT,
  order_item_type text NOT NULL DEFAULT 'assembly',
  assembly_quote_id uuid NOT NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  current_version_id uuid NOT NULL UNIQUE REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  version_number integer NOT NULL DEFAULT 1,
  record_origin text NOT NULL DEFAULT 'original',
  evidence_reference text NULL,
  change_reason text NOT NULL DEFAULT 'Creación inicial del pedido manual',
  quote_folio text NOT NULL,
  quote_project_name text NOT NULL,
  quote_customer_name text NOT NULL,
  quote_customer_contact text NOT NULL DEFAULT '',
  quote_validity_days integer NOT NULL,
  quote_notes text NOT NULL DEFAULT '',
  quote_created_at timestamptz NOT NULL,
  quote_updated_at timestamptz NOT NULL,
  components jsonb NOT NULL,
  -- Montos unitarios congelados de la cotización vigente en esta versión
  unit_cost_total_with_iva numeric(12,2) NOT NULL,
  quoted_gain_percent numeric(8,4) NOT NULL,
  quoted_unit_profit numeric(12,2) NOT NULL,
  quoted_unit_total numeric(12,2) NOT NULL,
  -- Montos exactos de la línea del pedido (soporta line_qty > 1, descuentos y pérdidas negativas)
  line_qty integer NOT NULL,
  agreed_unit_price numeric(12,2) NOT NULL,
  line_discount_amount numeric(12,2) NOT NULL DEFAULT 0,
  line_agreed_total numeric(12,2) NOT NULL,
  line_cost_total_with_iva numeric(12,2) NOT NULL,
  line_gross_profit numeric(12,2) NOT NULL,
  line_gross_margin_pct numeric(16,4) NULL,
  -- Identidad histórica congelada del administrador (sin FK destructiva a auth.users)
  captured_by uuid NOT NULL,
  captured_by_name text NOT NULL,
  captured_by_email text NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_assembly_snapshots_schema_version_valid CHECK (schema_version >= 1),
  CONSTRAINT order_assembly_snapshots_version_positive CHECK (version_number >= 1),
  CONSTRAINT order_assembly_snapshots_record_origin_valid CHECK (
    record_origin IN ('original', 'reconstructed')
  ),
  CONSTRAINT order_assembly_snapshots_origin_coherent CHECK (
    (record_origin = 'original' AND evidence_reference IS NULL)
    OR (
      record_origin = 'reconstructed'
      AND evidence_reference IS NOT NULL
      AND length(btrim(evidence_reference)) >= 10
      AND length(btrim(evidence_reference)) <= 500
    )
  ),
  CONSTRAINT order_assembly_snapshots_reason_valid CHECK (
    btrim(change_reason) <> '' AND length(btrim(change_reason)) <= 400
  ),
  CONSTRAINT order_assembly_snapshots_actor_name_non_empty CHECK (btrim(captured_by_name) <> ''),
  CONSTRAINT order_assembly_snapshots_item_type_assembly CHECK (order_item_type = 'assembly'),
  CONSTRAINT order_assembly_snapshots_order_item_composite_fkey
    FOREIGN KEY (order_item_id, order_id, order_item_type, assembly_quote_id)
    REFERENCES public.order_items (id, order_id, item_type, assembly_quote_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT order_assembly_snapshots_current_version_composite_fkey
    FOREIGN KEY (current_version_id, order_id, order_item_id, assembly_quote_id)
    REFERENCES public.order_assembly_snapshot_history (id, order_id, line_identity_id, assembly_quote_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  -- Clave única compuesta de identidad del puntero vigente
  CONSTRAINT order_assembly_snapshots_id_order_item_quote_unique
    UNIQUE (id, order_id, order_item_id, assembly_quote_id),
  CONSTRAINT order_assembly_snapshots_folio_non_empty CHECK (btrim(quote_folio) <> ''),
  CONSTRAINT order_assembly_snapshots_project_non_empty CHECK (btrim(quote_project_name) <> ''),
  CONSTRAINT order_assembly_snapshots_customer_non_empty CHECK (btrim(quote_customer_name) <> ''),
  CONSTRAINT order_assembly_snapshots_validity_range CHECK (quote_validity_days >= 1 AND quote_validity_days <= 365),
  CONSTRAINT order_assembly_snapshots_components_array CHECK (
    jsonb_typeof(components) = 'array' AND jsonb_array_length(components) >= 1
  ),
  CONSTRAINT order_assembly_snapshots_qty_range CHECK (line_qty >= 1 AND line_qty <= 100),
  CONSTRAINT order_assembly_snapshots_non_negative_bases CHECK (
    unit_cost_total_with_iva >= 0
    AND unit_cost_total_with_iva <= 999999999.99
    AND quoted_gain_percent >= 0 AND quoted_gain_percent <= 1000
    AND quoted_unit_total >= 0
    AND quoted_unit_total <= 999999999.99
    AND agreed_unit_price >= 0
    AND agreed_unit_price <= 9999999.99
    AND line_discount_amount >= 0
    AND line_discount_amount <= round(agreed_unit_price * line_qty, 2)
    AND line_agreed_total >= 0
    AND line_cost_total_with_iva >= 0
  ),
  CONSTRAINT order_assembly_snapshots_margin_coherent CHECK (
    (line_agreed_total = 0 AND line_gross_margin_pct IS NULL)
    OR (
      line_agreed_total > 0
      AND line_gross_margin_pct IS NOT NULL
      AND line_gross_margin_pct <= 100
    )
  ),
  CONSTRAINT order_assembly_snapshots_line_math_coherent CHECK (
    abs(line_cost_total_with_iva - round(unit_cost_total_with_iva * line_qty, 2)) <= 0.01
    AND abs(line_agreed_total - round((agreed_unit_price * line_qty) - line_discount_amount, 2)) <= 0.01
    AND abs(line_gross_profit - round(line_agreed_total - line_cost_total_with_iva, 2)) <= 0.01
  )
);

COMMENT ON TABLE public.order_assembly_snapshots IS
  'Puntero privado de versión vigente (1:1 por línea activa de ensamble en order_items, exclusivamente administración). Apunta mediante FK compuesta a la versión inmutable activa en order_assembly_snapshot_history sin sobrescribir jamás versiones previas.';

CREATE INDEX IF NOT EXISTS order_assembly_snapshots_order_id_idx
  ON public.order_assembly_snapshots (order_id);

CREATE INDEX IF NOT EXISTS order_assembly_snapshots_assembly_quote_id_idx
  ON public.order_assembly_snapshots (assembly_quote_id);

DROP TRIGGER IF EXISTS update_order_assembly_snapshots_updated_at ON public.order_assembly_snapshots;
CREATE TRIGGER update_order_assembly_snapshots_updated_at
  BEFORE UPDATE ON public.order_assembly_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 5. RLS y privilegios mínimos en tablas privadas de snapshots e historial
-- -----------------------------------------------------------------------------
ALTER TABLE public.order_assembly_snapshot_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_assembly_snapshot_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_assembly_snapshot_history TO authenticated;
GRANT ALL ON TABLE public.order_assembly_snapshot_history TO service_role;

DROP POLICY IF EXISTS "Admins ven historial inmutable de snapshots de ensambles" ON public.order_assembly_snapshot_history;
CREATE POLICY "Admins ven historial inmutable de snapshots de ensambles"
  ON public.order_assembly_snapshot_history
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

ALTER TABLE public.order_assembly_snapshot_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_assembly_snapshot_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_assembly_snapshot_events TO authenticated;
GRANT ALL ON TABLE public.order_assembly_snapshot_events TO service_role;

DROP POLICY IF EXISTS "Admins ven eventos historicos de snapshots de ensambles" ON public.order_assembly_snapshot_events;
CREATE POLICY "Admins ven eventos historicos de snapshots de ensambles"
  ON public.order_assembly_snapshot_events
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

ALTER TABLE public.order_assembly_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_assembly_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_assembly_snapshots TO authenticated;
GRANT ALL ON TABLE public.order_assembly_snapshots TO service_role;

DROP POLICY IF EXISTS "Admins ven snapshots de ensambles de pedidos" ON public.order_assembly_snapshots;
CREATE POLICY "Admins ven snapshots de ensambles de pedidos"
  ON public.order_assembly_snapshots
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- Reafirmación explícita de privilegios mínimos sobre tablas y secuencias heredadas de pedidos
-- (garantiza revocación efectiva de INSERT/UPDATE/DELETE/TRUNCATE para PUBLIC, anon y authenticated)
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

-- -----------------------------------------------------------------------------
-- 6. Contexto transaccional firmado, protección anti-TRUNCATE y triggers
--    de inmutabilidad en cotizaciones, líneas, pedidos y snapshots (Bloque 3.5.4-G)
-- -----------------------------------------------------------------------------
-- Secreto aleatorio único por instalación (0 tablas en `private`), inaccesible a
-- `PUBLIC`, `anon` y `authenticated`, usado para firmar el contexto transaccional
-- de las RPCs autorizadas y evitar que `SET LOCAL pcforever.in_order_rpc = '1'`
-- pueda eludir los triggers de protección histórica.
DO $$
DECLARE
  v_secret text := md5(gen_random_uuid()::text || ':' || clock_timestamp()::text || ':' || pg_backend_pid()::text);
BEGIN
  EXECUTE format(
    $fn$
    CREATE OR REPLACE FUNCTION private.rpc_context_secret()
    RETURNS text
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $body$ SELECT %L::text; $body$;
    $fn$,
    v_secret
  );
END $$;

REVOKE ALL ON FUNCTION private.rpc_context_secret() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.rpc_context_secret() TO service_role;

CREATE OR REPLACE FUNCTION private.enter_order_rpc_context(
  p_admin_id uuid,
  p_rpc_name text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_token text;
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Se requiere un administrador autenticado para entrar al contexto transaccional de pedidos'
      USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_role(p_admin_id, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Acceso denegado: la cuenta (%) no cuenta con rol administrativo', p_admin_id
      USING ERRCODE = '42501';
  END IF;

  IF p_rpc_name IS NULL OR p_rpc_name NOT IN (
    'create_manual_order_atomic',
    'update_pending_manual_order_atomic',
    'update_order_operational_fields_atomic',
    'reconstruct_legacy_assembly_snapshot_atomic',
    'confirm_manual_order_payment_atomic',
    'cancel_manual_order_atomic',
    'transition_manual_order_status_atomic'
  ) THEN
    RAISE EXCEPTION 'Nombre de RPC transaccional no autorizado (%)' , coalesce(p_rpc_name, '<null>')
      USING ERRCODE = '42501';
  END IF;

  v_token := md5(
    txid_current()::text
    || ':' || pg_backend_pid()::text
    || ':' || p_admin_id::text
    || ':' || p_rpc_name
    || ':' || private.rpc_context_secret()
  );

  PERFORM set_config('pcforever.in_order_rpc', '1', true);
  PERFORM set_config('pcforever.rpc_actor_id', p_admin_id::text, true);
  PERFORM set_config('pcforever.rpc_name', p_rpc_name, true);
  PERFORM set_config('pcforever.rpc_tx_token', v_token, true);
  PERFORM set_config(
    'pcforever.in_reconstruct_rpc',
    CASE WHEN p_rpc_name = 'reconstruct_legacy_assembly_snapshot_atomic' THEN '1' ELSE '0' END,
    true
  );
END;
$$;

REVOKE ALL ON FUNCTION private.enter_order_rpc_context(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.enter_order_rpc_context(uuid, text) TO service_role;

-- Verifica en profundidad que la escritura ocurra exclusivamente dentro de una RPC
-- transaccional autorizada en la misma transacción y sesión, con actor admin verificado.
-- Jamás depende únicamente de `pcforever.in_order_rpc = '1'`.
CREATE OR REPLACE FUNCTION private.is_authorized_order_rpc_context(
  p_required_rpc text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_flag text := coalesce(current_setting('pcforever.in_order_rpc', true), '');
  v_actor_text text := nullif(btrim(coalesce(current_setting('pcforever.rpc_actor_id', true), '')), '');
  v_rpc_name text := nullif(btrim(coalesce(current_setting('pcforever.rpc_name', true), '')), '');
  v_tx_token text := nullif(btrim(coalesce(current_setting('pcforever.rpc_tx_token', true), '')), '');
  v_actor_id uuid;
  v_expected_token text;
  v_caller_uid uuid;
BEGIN
  IF v_flag <> '1' OR v_actor_text IS NULL OR v_rpc_name IS NULL OR v_tx_token IS NULL THEN
    RETURN false;
  END IF;

  IF v_rpc_name NOT IN (
    'create_manual_order_atomic',
    'update_pending_manual_order_atomic',
    'update_order_operational_fields_atomic',
    'reconstruct_legacy_assembly_snapshot_atomic',
    'confirm_manual_order_payment_atomic',
    'cancel_manual_order_atomic',
    'transition_manual_order_status_atomic'
  ) THEN
    RETURN false;
  END IF;

  IF p_required_rpc IS NOT NULL AND v_rpc_name IS DISTINCT FROM p_required_rpc THEN
    RETURN false;
  END IF;

  IF v_actor_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  v_actor_id := v_actor_text::uuid;
  v_caller_uid := auth.uid();

  -- Si existe identidad JWT activa (`authenticated`), debe coincidir exactamente con el actor del contexto
  IF v_caller_uid IS NOT NULL AND v_caller_uid IS DISTINCT FROM v_actor_id THEN
    RETURN false;
  END IF;

  IF NOT private.has_role(v_actor_id, 'admin'::public.app_role) THEN
    RETURN false;
  END IF;

  v_expected_token := md5(
    txid_current()::text
    || ':' || pg_backend_pid()::text
    || ':' || v_actor_id::text
    || ':' || v_rpc_name
    || ':' || private.rpc_context_secret()
  );

  RETURN v_tx_token = v_expected_token;
END;
$$;

REVOKE ALL ON FUNCTION private.is_authorized_order_rpc_context(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_authorized_order_rpc_context(text) TO service_role;

-- Protección estricta contra TRUNCATE en todas las tablas históricas y transaccionales de pedidos
CREATE OR REPLACE FUNCTION private.forbid_historical_table_truncate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'La operación TRUNCATE está estrictamente prohibida sobre la tabla histórica/transaccional public.%',
    TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.forbid_historical_table_truncate() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.forbid_historical_table_truncate() TO service_role;

DROP TRIGGER IF EXISTS trg_orders_forbid_truncate ON public.orders;
CREATE TRIGGER trg_orders_forbid_truncate
  BEFORE TRUNCATE ON public.orders
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_items_forbid_truncate ON public.order_items;
CREATE TRIGGER trg_order_items_forbid_truncate
  BEFORE TRUNCATE ON public.order_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_admin_accounting_forbid_truncate ON public.order_admin_accounting;
CREATE TRIGGER trg_order_admin_accounting_forbid_truncate
  BEFORE TRUNCATE ON public.order_admin_accounting
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_inventory_movements_forbid_truncate ON public.order_inventory_movements;
CREATE TRIGGER trg_order_inventory_movements_forbid_truncate
  BEFORE TRUNCATE ON public.order_inventory_movements
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_events_forbid_truncate ON public.order_events;
CREATE TRIGGER trg_order_events_forbid_truncate
  BEFORE TRUNCATE ON public.order_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_assembly_snapshots_forbid_truncate ON public.order_assembly_snapshots;
CREATE TRIGGER trg_order_assembly_snapshots_forbid_truncate
  BEFORE TRUNCATE ON public.order_assembly_snapshots
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_history_forbid_truncate ON public.order_assembly_snapshot_history;
CREATE TRIGGER trg_order_assembly_snapshot_history_forbid_truncate
  BEFORE TRUNCATE ON public.order_assembly_snapshot_history
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_events_forbid_truncate ON public.order_assembly_snapshot_events;
CREATE TRIGGER trg_order_assembly_snapshot_events_forbid_truncate
  BEFORE TRUNCATE ON public.order_assembly_snapshot_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

CREATE OR REPLACE FUNCTION private.guard_assembly_quote_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    WHERE oi.assembly_quote_id = OLD.id
  ) OR EXISTS (
    SELECT 1
    FROM public.order_assembly_snapshots oas
    WHERE oas.assembly_quote_id = OLD.id
  ) OR EXISTS (
    SELECT 1
    FROM public.order_assembly_snapshot_history oash
    WHERE oash.assembly_quote_id = OLD.id
  ) OR EXISTS (
    SELECT 1
    FROM public.order_assembly_snapshot_events oase
    WHERE oase.from_assembly_quote_id = OLD.id
       OR oase.to_assembly_quote_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'Esta cotización está vinculada a uno o más pedidos y no puede eliminarse definitivamente. Puedes archivarla para conservar su historial.'
      USING ERRCODE = '23503';
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_assembly_quote_delete() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_assembly_quote_delete() TO service_role;

DROP TRIGGER IF EXISTS trg_assembly_quotes_guard_delete ON public.assembly_quotes;
CREATE TRIGGER trg_assembly_quotes_guard_delete
  BEFORE DELETE ON public.assembly_quotes
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_assembly_quote_delete();

-- Modo de solo lectura estricto para cotizaciones archivadas y compatibilidad
-- garantizada con `archived_by REFERENCES auth.users(id) ON DELETE SET NULL`.
CREATE OR REPLACE FUNCTION private.guard_assembly_quote_archived_readonly()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_content_changed boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.archived_at IS NOT NULL AND NEW.archived_by IS NULL THEN
      RAISE EXCEPTION 'Archivar una cotización requiere registrar el administrador responsable (archived_by).'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  v_content_changed :=
    OLD.folio IS DISTINCT FROM NEW.folio
    OR OLD.project_name IS DISTINCT FROM NEW.project_name
    OR OLD.customer_name IS DISTINCT FROM NEW.customer_name
    OR OLD.customer_contact IS DISTINCT FROM NEW.customer_contact
    OR OLD.validity_days IS DISTINCT FROM NEW.validity_days
    OR OLD.gain_percent IS DISTINCT FROM NEW.gain_percent
    OR OLD.items IS DISTINCT FROM NEW.items
    OR OLD.cost_total IS DISTINCT FROM NEW.cost_total
    OR OLD.profit_total IS DISTINCT FROM NEW.profit_total
    OR OLD.total IS DISTINCT FROM NEW.total
    OR OLD.notes IS DISTINCT FROM NEW.notes
    OR OLD.created_by IS DISTINCT FROM NEW.created_by
    OR OLD.created_at IS DISTINCT FROM NEW.created_at;

  -- Transición activa -> archivada: exigir `archived_by` y prohibir mutación simultánea de contenido
  IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    IF NEW.archived_by IS NULL THEN
      RAISE EXCEPTION 'Archivar una cotización requiere registrar el administrador responsable (archived_by).'
        USING ERRCODE = '23514';
    END IF;
    IF v_content_changed THEN
      RAISE EXCEPTION 'No se pueden modificar componentes, costos, márgenes ni datos comerciales al archivar una cotización.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Cotización ya archivada: modo de solo lectura estricto
  IF OLD.archived_at IS NOT NULL THEN
    -- Caso permitido 1: restauración explícita (sin alterar ningún dato comercial ni histórico)
    IF NEW.archived_at IS NULL AND NEW.archived_by IS NULL AND NOT v_content_changed THEN
      RETURN NEW;
    END IF;

    -- Caso permitido 2: `ON DELETE SET NULL` en `archived_by` al eliminar una cuenta administrativa
    -- Conserva `archived_at` intacto (jamás restaura ni elimina la cotización archivada).
    IF NEW.archived_at IS NOT DISTINCT FROM OLD.archived_at
       AND OLD.archived_by IS NOT NULL
       AND NEW.archived_by IS NULL
       AND NOT v_content_changed THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Esta cotización está archivada y se encuentra en modo de solo lectura. Restáurala o guárdala como una nueva cotización para editarla.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_assembly_quote_archived_readonly() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_assembly_quote_archived_readonly() TO service_role;

DROP TRIGGER IF EXISTS trg_assembly_quotes_guard_archived_readonly ON public.assembly_quotes;
CREATE TRIGGER trg_assembly_quotes_guard_archived_readonly
  BEFORE INSERT OR UPDATE ON public.assembly_quotes
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_assembly_quote_archived_readonly();

-- Protección histórica sobre `public.order_items`: exige contexto RPC autorizado
-- y fuera del estado `pending` impide eliminar líneas o mutar su identidad referencial e importes.
CREATE OR REPLACE FUNCTION private.guard_order_items_history_protection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_order_status text;
  v_in_rpc boolean := private.is_authorized_order_rpc_context();
BEGIN
  IF NOT v_in_rpc AND NOT (coalesce(auth.role(), '') = 'service_role' AND auth.uid() IS NULL) THEN
    RAISE EXCEPTION 'Las líneas de pedidos sólo pueden modificarse o eliminarse mediante las funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.status
  INTO v_order_status
  FROM public.orders o
  WHERE o.id = OLD.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado a la línea de pedido %', OLD.order_id, OLD.id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order_status <> 'pending' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Las líneas de pedidos fuera del estado pendiente son inmutables y no pueden eliminarse (pedido %, estado: %)',
        OLD.order_id, v_order_status
        USING ERRCODE = '42501';
    END IF;

    IF OLD.order_id IS DISTINCT FROM NEW.order_id
       OR OLD.item_type IS DISTINCT FROM NEW.item_type
       OR OLD.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id
       OR OLD.qty IS DISTINCT FROM NEW.qty
       OR OLD.unit_price IS DISTINCT FROM NEW.unit_price
       OR OLD.discount_amount IS DISTINCT FROM NEW.discount_amount
       OR OLD.line_total IS DISTINCT FROM NEW.line_total THEN
      RAISE EXCEPTION 'Las referencias e importes de las líneas de pedido son inmutables fuera del estado pendiente (pedido %, estado: %)',
        OLD.order_id, v_order_status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_order_items_history_protection() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_items_history_protection() TO service_role;

DROP TRIGGER IF EXISTS trg_order_items_guard_history ON public.order_items;
CREATE TRIGGER trg_order_items_guard_history
  BEFORE UPDATE OR DELETE ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_order_items_history_protection();

-- Inmutabilidad estricta (append-only) para `public.order_assembly_snapshot_history`
CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_history_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_in_rpc boolean;
  v_in_reconstruct_rpc boolean;
  v_order_status text;
  v_item record;
  v_last record;
  v_prev_ref record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Las versiones históricas de snapshots de ensambles son estrictamente inmutables (append-only) y no pueden sobrescribirse ni eliminarse'
      USING ERRCODE = '42501';
  END IF;

  v_in_rpc := private.is_authorized_order_rpc_context();
  v_in_reconstruct_rpc := private.is_authorized_order_rpc_context('reconstruct_legacy_assembly_snapshot_atomic');
  IF NOT v_in_rpc THEN
    RAISE EXCEPTION 'Las versiones históricas de snapshots de ensambles sólo pueden registrarse mediante las funciones transaccionales autorizadas de pedidos'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.record_origin = 'reconstructed' AND NOT v_in_reconstruct_rpc THEN
    RAISE EXCEPTION 'Las reconstrucciones históricas de snapshots sólo pueden registrarse mediante la función verificada reconstruct_legacy_assembly_snapshot_atomic'
      USING ERRCODE = '42501';
  END IF;

  IF v_in_reconstruct_rpc AND (NEW.record_origin IS DISTINCT FROM 'reconstructed' OR NEW.event_type IS DISTINCT FROM 'reconstructed') THEN
    RAISE EXCEPTION 'Una reconstrucción histórica jamás puede registrarse como snapshot original'
      USING ERRCODE = '23514';
  END IF;

  SELECT o.status
  INTO v_order_status
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado a la versión histórica de snapshot', NEW.order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT (v_in_reconstruct_rpc AND NEW.record_origin = 'reconstructed') THEN
    IF v_order_status <> 'pending' THEN
      RAISE EXCEPTION 'No se pueden registrar nuevas versiones financieras de ensambles fuera del estado pendiente (pedido %, estado actual: %)',
        NEW.order_id, v_order_status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = NEW.captured_by) THEN
    RAISE EXCEPTION 'El administrador responsable (%) debe existir al momento de capturar la versión histórica', NEW.captured_by
      USING ERRCODE = '23503';
  END IF;

  -- Verificar al momento de captura que la línea activa corresponda exactamente al pedido, tipo y cotización
  SELECT oi.order_id, oi.item_type, oi.assembly_quote_id
  INTO v_item
  FROM public.order_items oi
  WHERE oi.id = NEW.line_identity_id;

  IF NOT FOUND
     OR v_item.order_id IS DISTINCT FROM NEW.order_id
     OR v_item.item_type IS DISTINCT FROM 'assembly'
     OR v_item.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id THEN
    RAISE EXCEPTION 'Incoherencia referencial al capturar versión histórica: la línea (%) no coincide con pedido (%), tipo assembly y cotización (%)',
      NEW.line_identity_id, NEW.order_id, NEW.assembly_quote_id
      USING ERRCODE = '23503';
  END IF;

  -- Validar explícitamente que previous_version_id pertenezca exactamente al mismo pedido y línea
  IF NEW.previous_version_id IS NOT NULL THEN
    SELECT h.id, h.order_id, h.line_identity_id, h.version_number
    INTO v_prev_ref
    FROM public.order_assembly_snapshot_history h
    WHERE h.id = NEW.previous_version_id
    FOR SHARE;

    IF NOT FOUND
       OR v_prev_ref.order_id IS DISTINCT FROM NEW.order_id
       OR v_prev_ref.line_identity_id IS DISTINCT FROM NEW.line_identity_id THEN
      RAISE EXCEPTION 'Incoherencia referencial en previous_version_id (%): debe pertenecer al mismo pedido (%) y línea (%)',
        NEW.previous_version_id, NEW.order_id, NEW.line_identity_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Garantizar secuencia estricta de versiones (1, 2, 3...) sin huecos y encadenamiento exacto
  SELECT h.id, h.version_number
  INTO v_last
  FROM public.order_assembly_snapshot_history h
  WHERE h.order_id = NEW.order_id
    AND h.line_identity_id = NEW.line_identity_id
  ORDER BY h.version_number DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    IF NEW.version_number <> 1 OR NEW.previous_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'La primera versión histórica de la línea (%) debe ser version_number = 1 con previous_version_id NULL',
        NEW.line_identity_id
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.record_origin = 'reconstructed' THEN
      RAISE EXCEPTION 'No se permite reconstruir la línea (%) porque ya cuenta con historial financiero registrado',
        NEW.line_identity_id
        USING ERRCODE = '42501';
    END IF;
    IF NEW.version_number <> v_last.version_number + 1 OR NEW.previous_version_id IS DISTINCT FROM v_last.id THEN
      RAISE EXCEPTION 'Secuencia de versión inválida para la línea (%): se esperaba versión % encadenada a %',
        NEW.line_identity_id, v_last.version_number + 1, v_last.id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_order_assembly_snapshot_history_immutable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_assembly_snapshot_history_immutable() TO service_role;

DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_history_immutable ON public.order_assembly_snapshot_history;
CREATE TRIGGER trg_order_assembly_snapshot_history_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_assembly_snapshot_history
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_order_assembly_snapshot_history_immutable();

-- Inmutabilidad estricta (append-only) para `public.order_assembly_snapshot_events`
CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_in_rpc boolean;
  v_in_reconstruct_rpc boolean;
  v_order_status text;
  v_ver record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Los eventos históricos de snapshots de ensambles son estrictamente inmutables (append-only) y no pueden sobrescribirse ni eliminarse'
      USING ERRCODE = '42501';
  END IF;

  v_in_rpc := private.is_authorized_order_rpc_context();
  v_in_reconstruct_rpc := private.is_authorized_order_rpc_context('reconstruct_legacy_assembly_snapshot_atomic');
  IF NOT v_in_rpc THEN
    RAISE EXCEPTION 'Los eventos históricos de snapshots de ensambles sólo pueden registrarse mediante las funciones transaccionales autorizadas de pedidos'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.status
  INTO v_order_status
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado al evento histórico de snapshot', NEW.order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT (v_in_reconstruct_rpc AND NEW.event_type = 'reconstructed') THEN
    IF v_order_status <> 'pending' THEN
      RAISE EXCEPTION 'No se pueden registrar eventos comerciales de snapshots fuera del estado pendiente (pedido %, estado actual: %)',
        NEW.order_id, v_order_status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = NEW.actor_user_id) THEN
    RAISE EXCEPTION 'El administrador responsable (%) debe existir al momento de registrar el evento histórico', NEW.actor_user_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.from_version_id IS NOT NULL THEN
    SELECT h.order_id, h.line_identity_id, h.assembly_quote_id
    INTO v_ver
    FROM public.order_assembly_snapshot_history h
    WHERE h.id = NEW.from_version_id;

    IF NOT FOUND
       OR v_ver.order_id IS DISTINCT FROM NEW.order_id
       OR v_ver.line_identity_id IS DISTINCT FROM NEW.line_identity_id
       OR v_ver.assembly_quote_id IS DISTINCT FROM NEW.from_assembly_quote_id THEN
      RAISE EXCEPTION 'Incoherencia referencial en evento histórico: from_version_id (%) no corresponde al pedido/línea/cotización',
        NEW.from_version_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF NEW.to_version_id IS NOT NULL THEN
    SELECT h.order_id, h.line_identity_id, h.assembly_quote_id
    INTO v_ver
    FROM public.order_assembly_snapshot_history h
    WHERE h.id = NEW.to_version_id;

    IF NOT FOUND
       OR v_ver.order_id IS DISTINCT FROM NEW.order_id
       OR v_ver.line_identity_id IS DISTINCT FROM NEW.line_identity_id
       OR v_ver.assembly_quote_id IS DISTINCT FROM NEW.to_assembly_quote_id THEN
      RAISE EXCEPTION 'Incoherencia referencial en evento histórico: to_version_id (%) no corresponde al pedido/línea/cotización',
        NEW.to_version_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_order_assembly_snapshot_events_immutable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_assembly_snapshot_events_immutable() TO service_role;

DROP TRIGGER IF EXISTS trg_order_assembly_snapshot_events_immutable ON public.order_assembly_snapshot_events;
CREATE TRIGGER trg_order_assembly_snapshot_events_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_assembly_snapshot_events
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_order_assembly_snapshot_events_immutable();

-- Guardia del puntero de versión vigente (`public.order_assembly_snapshots`)
-- Verifica igualdad 1-a-1 de TODOS los campos del puntero contra la versión inmutable referenciada.
CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshots_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_in_rpc boolean;
  v_in_reconstruct_rpc boolean;
  v_target_order_id uuid;
  v_target_item_id uuid;
  v_order_status text;
  v_item record;
  v_ver public.order_assembly_snapshot_history%ROWTYPE;
BEGIN
  v_in_rpc := private.is_authorized_order_rpc_context();
  v_in_reconstruct_rpc := private.is_authorized_order_rpc_context('reconstruct_legacy_assembly_snapshot_atomic');

  IF NOT v_in_rpc THEN
    RAISE EXCEPTION 'Los snapshots históricos de ensambles sólo pueden gestionarse mediante las funciones transaccionales autorizadas de pedidos'
      USING ERRCODE = '42501';
  END IF;

  v_target_order_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
  v_target_item_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_item_id ELSE NEW.order_item_id END;

  SELECT o.status
  INTO v_order_status
  FROM public.orders o
  WHERE o.id = v_target_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado al snapshot de ensamble', v_target_order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order_status <> 'pending'
     AND NOT (TG_OP = 'INSERT' AND v_in_reconstruct_rpc AND NEW.record_origin = 'reconstructed') THEN
    RAISE EXCEPTION 'El snapshot histórico de ensamble del pedido % es inmutable fuera del estado pendiente (estado actual: %)',
      v_target_order_id, v_order_status
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.order_id IS DISTINCT FROM NEW.order_id
       OR OLD.order_item_id IS DISTINCT FROM NEW.order_item_id
       OR OLD.order_item_type IS DISTINCT FROM NEW.order_item_type
       OR OLD.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id THEN
      RAISE EXCEPTION 'No se permite reasignar la identidad referencial (order_id, order_item_id, order_item_type, assembly_quote_id) de un snapshot existente'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.current_version_id IS NOT DISTINCT FROM OLD.current_version_id
       OR NEW.version_number <= OLD.version_number THEN
      RAISE EXCEPTION 'El puntero vigente de snapshot solo puede avanzar hacia una nueva versión inmutable posterior (versión anterior: %, nueva: %)',
        OLD.version_number, NEW.version_number
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW.order_item_type IS DISTINCT FROM 'assembly' THEN
      RAISE EXCEPTION 'Incoherencia referencial: todo snapshot de ensamble debe tener order_item_type = assembly'
        USING ERRCODE = '23514';
    END IF;

    SELECT oi.order_id, oi.item_type, oi.assembly_quote_id
    INTO v_item
    FROM public.order_items oi
    WHERE oi.id = v_target_item_id;

    IF NOT FOUND
       OR v_item.order_id IS DISTINCT FROM NEW.order_id
       OR v_item.item_type IS DISTINCT FROM 'assembly'
       OR v_item.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id THEN
      RAISE EXCEPTION 'Incoherencia referencial: la línea (%) no coincide con pedido (%), tipo assembly y cotización (%)',
        v_target_item_id, NEW.order_id, NEW.assembly_quote_id
        USING ERRCODE = '23503';
    END IF;

    SELECT h.*
    INTO v_ver
    FROM public.order_assembly_snapshot_history h
    WHERE h.id = NEW.current_version_id;

    IF NOT FOUND
       OR v_ver.schema_version IS DISTINCT FROM NEW.schema_version
       OR v_ver.order_id IS DISTINCT FROM NEW.order_id
       OR v_ver.line_identity_id IS DISTINCT FROM NEW.order_item_id
       OR v_ver.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id
       OR v_ver.version_number IS DISTINCT FROM NEW.version_number
       OR v_ver.record_origin IS DISTINCT FROM NEW.record_origin
       OR v_ver.evidence_reference IS DISTINCT FROM NEW.evidence_reference
       OR v_ver.change_reason IS DISTINCT FROM NEW.change_reason
       OR v_ver.quote_folio IS DISTINCT FROM NEW.quote_folio
       OR v_ver.quote_project_name IS DISTINCT FROM NEW.quote_project_name
       OR v_ver.quote_customer_name IS DISTINCT FROM NEW.quote_customer_name
       OR v_ver.quote_customer_contact IS DISTINCT FROM NEW.quote_customer_contact
       OR v_ver.quote_validity_days IS DISTINCT FROM NEW.quote_validity_days
       OR v_ver.quote_notes IS DISTINCT FROM NEW.quote_notes
       OR v_ver.quote_created_at IS DISTINCT FROM NEW.quote_created_at
       OR v_ver.quote_updated_at IS DISTINCT FROM NEW.quote_updated_at
       OR v_ver.components IS DISTINCT FROM NEW.components
       OR v_ver.unit_cost_total_with_iva IS DISTINCT FROM NEW.unit_cost_total_with_iva
       OR v_ver.quoted_gain_percent IS DISTINCT FROM NEW.quoted_gain_percent
       OR v_ver.quoted_unit_profit IS DISTINCT FROM NEW.quoted_unit_profit
       OR v_ver.quoted_unit_total IS DISTINCT FROM NEW.quoted_unit_total
       OR v_ver.line_qty IS DISTINCT FROM NEW.line_qty
       OR v_ver.agreed_unit_price IS DISTINCT FROM NEW.agreed_unit_price
       OR v_ver.line_discount_amount IS DISTINCT FROM NEW.line_discount_amount
       OR v_ver.line_agreed_total IS DISTINCT FROM NEW.line_agreed_total
       OR v_ver.line_cost_total_with_iva IS DISTINCT FROM NEW.line_cost_total_with_iva
       OR v_ver.line_gross_profit IS DISTINCT FROM NEW.line_gross_profit
       OR v_ver.line_gross_margin_pct IS DISTINCT FROM NEW.line_gross_margin_pct
       OR v_ver.captured_by IS DISTINCT FROM NEW.captured_by
       OR v_ver.captured_by_name IS DISTINCT FROM NEW.captured_by_name
       OR v_ver.captured_by_email IS DISTINCT FROM NEW.captured_by_email
       OR v_ver.captured_at IS DISTINCT FROM NEW.captured_at THEN
      RAISE EXCEPTION 'Incoherencia de puntero vigente: todos los campos del snapshot activo deben coincidir exactamente con la versión inmutable % en order_assembly_snapshot_history',
        NEW.current_version_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_order_assembly_snapshots_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_assembly_snapshots_mutation() TO service_role;

DROP TRIGGER IF EXISTS trg_order_assembly_snapshots_guard ON public.order_assembly_snapshots;
CREATE TRIGGER trg_order_assembly_snapshots_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_assembly_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_order_assembly_snapshots_mutation();

-- -----------------------------------------------------------------------------
-- 6.5 Helpers estrictos de validación JSON, UUID, numérica finita y componentes
--     (Bloque 3.5.4-F: validan estructura, tipos y rangos ANTES de realizar casts
--     SQL o adquirir bloqueos FOR SHARE; jamás normalizan en silencio valores inválidos)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.is_valid_uuid_text(p_val text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
  SELECT p_val IS NOT NULL
    AND btrim(p_val) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;

REVOKE ALL ON FUNCTION private.is_valid_uuid_text(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_valid_uuid_text(text) TO service_role;

CREATE OR REPLACE FUNCTION private.is_finite_numeric(p_val numeric)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
  SELECT p_val IS NOT NULL
    AND p_val::text NOT IN ('NaN', 'Infinity', '-Infinity');
$$;

REVOKE ALL ON FUNCTION private.is_finite_numeric(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_finite_numeric(numeric) TO service_role;

CREATE OR REPLACE FUNCTION private.parse_strict_uuid(
  p_obj jsonb,
  p_key text,
  p_label text,
  p_required boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_raw jsonb;
  v_type text;
  v_txt text;
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) <> 'object' THEN
    RAISE EXCEPTION 'Estructura JSON inválida al validar %', p_label USING ERRCODE = '22023';
  END IF;

  IF NOT (p_obj ? p_key) THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un UUID válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  v_raw := p_obj -> p_key;
  v_type := jsonb_typeof(v_raw);

  IF v_type = 'null' THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un UUID válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  IF v_type <> 'string' THEN
    RAISE EXCEPTION 'El campo % debe ser una cadena UUID válida (tipo recibido: %)', p_label, v_type
      USING ERRCODE = '22023';
  END IF;

  v_txt := nullif(btrim(p_obj ->> p_key), '');
  IF v_txt IS NULL THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un UUID válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  IF NOT private.is_valid_uuid_text(v_txt) THEN
    RAISE EXCEPTION 'Identificador UUID inválido en % ("%")', p_label, left(v_txt, 64)
      USING ERRCODE = '22023';
  END IF;

  RETURN v_txt::uuid;
END;
$$;

REVOKE ALL ON FUNCTION private.parse_strict_uuid(jsonb, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.parse_strict_uuid(jsonb, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION private.parse_strict_boolean(
  p_obj jsonb,
  p_key text,
  p_label text,
  p_default boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_raw jsonb;
  v_type text;
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) <> 'object' THEN
    RAISE EXCEPTION 'Estructura JSON inválida al validar %', p_label USING ERRCODE = '22023';
  END IF;

  IF NOT (p_obj ? p_key) THEN
    RETURN p_default;
  END IF;

  v_raw := p_obj -> p_key;
  v_type := jsonb_typeof(v_raw);

  IF v_type = 'null' THEN
    RETURN p_default;
  END IF;

  IF v_type <> 'boolean' THEN
    RAISE EXCEPTION 'El campo % debe ser un valor booleano válido (tipo recibido: %)', p_label, v_type
      USING ERRCODE = '22023';
  END IF;

  RETURN (p_obj ->> p_key)::boolean;
END;
$$;

REVOKE ALL ON FUNCTION private.parse_strict_boolean(jsonb, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.parse_strict_boolean(jsonb, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION private.parse_strict_integer(
  p_obj jsonb,
  p_key text,
  p_label text,
  p_min integer,
  p_max integer,
  p_required boolean DEFAULT true
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_raw jsonb;
  v_type text;
  v_txt text;
  v_big bigint;
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) <> 'object' THEN
    RAISE EXCEPTION 'Estructura JSON inválida al validar %', p_label USING ERRCODE = '22023';
  END IF;

  IF NOT (p_obj ? p_key) THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un entero válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  v_raw := p_obj -> p_key;
  v_type := jsonb_typeof(v_raw);

  IF v_type = 'null' THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un entero válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  IF v_type NOT IN ('number', 'string') THEN
    RAISE EXCEPTION 'El campo % debe ser un número entero válido (tipo recibido: %)', p_label, v_type
      USING ERRCODE = '22023';
  END IF;

  v_txt := nullif(btrim(p_obj ->> p_key), '');
  IF v_txt IS NULL THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un entero válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;

  IF v_txt !~ '^-?[0-9]+$' OR length(v_txt) > 12 THEN
    RAISE EXCEPTION 'Valor entero inválido en % ("%")', p_label, left(v_txt, 64)
      USING ERRCODE = '22023';
  END IF;

  v_big := v_txt::bigint;
  IF v_big < p_min OR v_big > p_max THEN
    RAISE EXCEPTION 'El valor de % (%) está fuera del rango permitido (% a %)', p_label, v_big, p_min, p_max
      USING ERRCODE = '22023';
  END IF;

  RETURN v_big::integer;
END;
$$;

REVOKE ALL ON FUNCTION private.parse_strict_integer(jsonb, text, text, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.parse_strict_integer(jsonb, text, text, integer, integer, boolean) TO service_role;

CREATE OR REPLACE FUNCTION private.parse_strict_finite_numeric(
  p_obj jsonb,
  p_key text,
  p_label text,
  p_min numeric,
  p_max numeric,
  p_scale integer DEFAULT 2,
  p_required boolean DEFAULT false,
  p_default numeric DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_raw jsonb;
  v_type text;
  v_txt text;
  v_val numeric;
BEGIN
  IF p_obj IS NULL OR jsonb_typeof(p_obj) <> 'object' THEN
    RAISE EXCEPTION 'Estructura JSON inválida al validar %', p_label USING ERRCODE = '22023';
  END IF;

  IF NOT (p_obj ? p_key) THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un número finito válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN p_default;
  END IF;

  v_raw := p_obj -> p_key;
  v_type := jsonb_typeof(v_raw);

  IF v_type = 'null' THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un número finito válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN p_default;
  END IF;

  IF v_type NOT IN ('number', 'string') THEN
    RAISE EXCEPTION 'El campo % debe ser numérico finito (tipo recibido: %)', p_label, v_type
      USING ERRCODE = '22023';
  END IF;

  v_txt := nullif(btrim(p_obj ->> p_key), '');
  IF v_txt IS NULL THEN
    IF p_required THEN
      RAISE EXCEPTION 'El campo % es obligatorio y debe ser un número finito válido', p_label USING ERRCODE = '22023';
    END IF;
    RETURN p_default;
  END IF;

  -- Rechaza NaN, Infinity, -Infinity y notación malformada ANTES de cualquier cast a numeric
  IF v_txt !~ '^-?[0-9]+(\.[0-9]+)?$' OR length(v_txt) > 32 THEN
    RAISE EXCEPTION 'Valor numérico no finito o inválido en % ("%")', p_label, left(v_txt, 64)
      USING ERRCODE = '22023';
  END IF;

  v_val := v_txt::numeric;
  IF NOT private.is_finite_numeric(v_val) THEN
    RAISE EXCEPTION 'Valor numérico no finito en %', p_label USING ERRCODE = '22023';
  END IF;

  IF v_val < p_min OR v_val > p_max THEN
    RAISE EXCEPTION 'El valor de % (%) está fuera del rango permitido (% a %)', p_label, v_val, p_min, p_max
      USING ERRCODE = '22023';
  END IF;

  RETURN round(v_val, p_scale);
END;
$$;

REVOKE ALL ON FUNCTION private.parse_strict_finite_numeric(jsonb, text, text, numeric, numeric, integer, boolean, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.parse_strict_finite_numeric(jsonb, text, text, numeric, numeric, integer, boolean, numeric) TO service_role;

-- Valida y normaliza estrictamente los componentes de un snapshot de ensamble:
-- - Jamás normaliza en silencio cantidades, nombres o costos inválidos.
-- - Usa contador independiente de componentes `v_comp_idx` (jamás el índice de línea del pedido).
-- - Genera claves estables únicas (`<prefix>-<v_comp_idx>`) y rechaza claves duplicadas.
CREATE OR REPLACE FUNCTION private.validate_and_normalize_snapshot_components(
  p_components jsonb,
  p_context_label text,
  p_key_prefix text DEFAULT 'comp'
)
RETURNS TABLE (
  normalized_components jsonb,
  unit_cost_cents bigint,
  unit_cost_total numeric(12,2)
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_comp jsonb;
  v_comp_idx integer := 0;
  v_comp_key text;
  v_comp_slot text;
  v_comp_name text;
  v_comp_sku text;
  v_comp_product_id uuid;
  v_comp_qty integer;
  v_comp_unit_cost numeric(12,2);
  v_comp_unit_cents bigint;
  v_comp_line_cents bigint;
  v_comp_line_cost numeric(12,2);
  v_total_cost_cents bigint := 0;
  v_seen_keys text[] := ARRAY[]::text[];
  v_norm jsonb := '[]'::jsonb;
  v_prefix text := coalesce(nullif(btrim(p_key_prefix), ''), 'comp');
BEGIN
  IF p_components IS NULL OR jsonb_typeof(p_components) <> 'array' OR jsonb_array_length(p_components) = 0 THEN
    RAISE EXCEPTION 'No existen componentes válidos en % para generar el snapshot histórico', p_context_label
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_components) > 100 THEN
    RAISE EXCEPTION 'La lista de componentes en % supera el máximo permitido de 100 elementos', p_context_label
      USING ERRCODE = '22023';
  END IF;

  FOR v_comp IN SELECT * FROM jsonb_array_elements(p_components) LOOP
    v_comp_idx := v_comp_idx + 1;

    IF jsonb_typeof(v_comp) <> 'object' THEN
      RAISE EXCEPTION 'Componente #% con formato inválido en %', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;

    IF (v_comp ? 'key') AND jsonb_typeof(v_comp -> 'key') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Clave de componente inválida en el componente #% de %', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    v_comp_key := coalesce(nullif(btrim(v_comp ->> 'key'), ''), v_prefix || '-' || v_comp_idx::text);
    IF length(v_comp_key) > 100 THEN
      RAISE EXCEPTION 'La clave del componente #% en % excede 100 caracteres', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    IF v_comp_key = ANY(v_seen_keys) THEN
      RAISE EXCEPTION 'Clave de componente duplicada ("%") en el componente #% de %', v_comp_key, v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    v_seen_keys := array_append(v_seen_keys, v_comp_key);

    IF (v_comp ? 'name') AND jsonb_typeof(v_comp -> 'name') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Nombre inválido en el componente #% de %', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    v_comp_name := nullif(btrim(coalesce(v_comp ->> 'name', '')), '');
    IF v_comp_name IS NULL OR length(v_comp_name) > 200 THEN
      RAISE EXCEPTION 'El componente #% de % debe indicar un nombre válido (1 a 200 caracteres)', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;

    IF (v_comp ? 'slot') AND jsonb_typeof(v_comp -> 'slot') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Ranura/slot inválida en el componente #% de %', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    v_comp_slot := coalesce(nullif(btrim(v_comp ->> 'slot'), ''), 'Componente');
    IF length(v_comp_slot) > 100 THEN
      RAISE EXCEPTION 'La ranura/slot del componente #% en % excede 100 caracteres', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;

    IF (v_comp ? 'sku') AND jsonb_typeof(v_comp -> 'sku') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'SKU inválido en el componente #% de %', v_comp_idx, p_context_label
        USING ERRCODE = '22023';
    END IF;
    v_comp_sku := nullif(btrim(coalesce(v_comp ->> 'sku', '')), '');

    v_comp_product_id := private.parse_strict_uuid(
      v_comp,
      'product_id',
      'product_id del componente #' || v_comp_idx::text || ' en ' || p_context_label,
      false
    );

    v_comp_qty := private.parse_strict_integer(
      v_comp,
      'quantity',
      'cantidad del componente #' || v_comp_idx::text || ' en ' || p_context_label,
      1,
      100,
      true
    );

    v_comp_unit_cost := private.parse_strict_finite_numeric(
      v_comp,
      'unit_cost',
      'costo unitario con IVA del componente #' || v_comp_idx::text || ' en ' || p_context_label,
      0,
      9999999.99,
      2,
      true,
      NULL
    );

    v_comp_unit_cents := round(v_comp_unit_cost * 100)::bigint;
    v_comp_line_cents := v_comp_unit_cents * v_comp_qty;
    v_comp_line_cost := round(v_comp_line_cents / 100.0, 2);
    v_total_cost_cents := v_total_cost_cents + v_comp_line_cents;

    IF v_total_cost_cents > 99999999999 THEN
      RAISE EXCEPTION 'El costo total de componentes en % supera el límite monetario permitido', p_context_label
        USING ERRCODE = '22023';
    END IF;

    v_norm := v_norm || jsonb_build_array(
      jsonb_build_object(
        'key', v_comp_key,
        'slot', v_comp_slot,
        'product_id', v_comp_product_id,
        'name', v_comp_name,
        'sku', v_comp_sku,
        'quantity', v_comp_qty,
        'unit_cost', v_comp_unit_cost,
        'line_cost', v_comp_line_cost
      )
    );
  END LOOP;

  RETURN QUERY
  SELECT
    v_norm,
    v_total_cost_cents,
    round(v_total_cost_cents / 100.0, 2)::numeric(12,2);
END;
$$;

REVOKE ALL ON FUNCTION private.validate_and_normalize_snapshot_components(jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_and_normalize_snapshot_components(jsonb, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 7. Preparación y bloqueo determinista `FOR SHARE` de líneas con ensambles
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS private.validate_and_prepare_order_lines_v2(jsonb, uuid[]);

CREATE OR REPLACE FUNCTION private.validate_and_prepare_order_lines_v2(
  p_raw_items jsonb,
  p_existing_order_id uuid DEFAULT NULL
)
RETURNS TABLE (
  normalized_items jsonb,
  items_summary jsonb,
  subtotal_mxn numeric(12,2),
  assembly_snapshots jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_elem jsonb;
  v_idx integer := 0;
  v_pre_idx integer := 0;
  v_item_id uuid;
  v_item_type text;
  v_product_id uuid;
  v_service_id uuid;
  v_assembly_quote_id uuid;
  v_refresh_snapshot boolean;
  v_qty integer;
  v_unit_price numeric(12,2);
  v_discount numeric(12,2);
  v_line_gross_cents bigint;
  v_line_disc_cents bigint;
  v_line_total_cents bigint;
  v_subtotal_cents bigint := 0;
  v_total_units integer := 0;
  v_name text;
  v_slug text;
  v_sku text;
  v_image_url text;
  v_inv_mode text;
  v_requires_sourcing boolean;
  v_notes text;
  v_prod record;
  v_srv record;
  v_quote record;
  v_legacy_item record;
  v_is_preserved_legacy_null_assembly boolean := false;
  v_quote_ids uuid[] := ARRAY[]::uuid[];
  v_comp_result record;
  v_unit_cost_total numeric(12,2);
  v_line_cost_total numeric(12,2);
  v_line_agreed_total numeric(12,2);
  v_line_gross_profit numeric(12,2);
  v_line_gross_margin_pct numeric(16,4);
  v_quoted_gain_pct numeric(8,4);
  v_norm_arr jsonb := '[]'::jsonb;
  v_sum_arr jsonb := '[]'::jsonb;
  v_snap_arr jsonb := '[]'::jsonb;
BEGIN
  IF p_raw_items IS NULL OR jsonb_typeof(p_raw_items) <> 'array' OR jsonb_array_length(p_raw_items) = 0 THEN
    RAISE EXCEPTION 'El pedido debe incluir al menos un artículo o concepto'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_raw_items) > 100 THEN
    RAISE EXCEPTION 'Un pedido no puede superar las 100 líneas de artículos'
      USING ERRCODE = '22023';
  END IF;

  -- Pase previo de validación estricta JSON, tipos e identificadores UUID ANTES
  -- de adquirir cualquier bloqueo `FOR SHARE` o realizar casts SQL directos.
  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_raw_items) LOOP
    v_pre_idx := v_pre_idx + 1;

    IF jsonb_typeof(v_elem) <> 'object' THEN
      RAISE EXCEPTION 'Artículo #% con formato inválido (se esperaba un objeto JSON)', v_pre_idx
        USING ERRCODE = '22023';
    END IF;

    IF (v_elem ? 'item_type') AND jsonb_typeof(v_elem -> 'item_type') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Tipo de artículo con formato inválido en la línea #%', v_pre_idx
        USING ERRCODE = '22023';
    END IF;
    v_item_type := coalesce(nullif(btrim(v_elem ->> 'item_type'), ''), 'manual');
    IF v_item_type NOT IN ('product', 'service', 'assembly', 'manual') THEN
      RAISE EXCEPTION 'Tipo de artículo inválido (%) en la línea #%', v_item_type, v_pre_idx
        USING ERRCODE = '22023';
    END IF;

    PERFORM private.parse_strict_uuid(v_elem, 'id', 'id de la línea #' || v_pre_idx::text, false);
    PERFORM private.parse_strict_uuid(v_elem, 'product_id', 'product_id de la línea #' || v_pre_idx::text, false);
    PERFORM private.parse_strict_uuid(v_elem, 'service_id', 'service_id de la línea #' || v_pre_idx::text, false);
    v_assembly_quote_id := private.parse_strict_uuid(
      v_elem,
      'assembly_quote_id',
      'assembly_quote_id de la línea #' || v_pre_idx::text,
      false
    );
    PERFORM private.parse_strict_boolean(
      v_elem,
      'refresh_assembly_snapshot',
      'refresh_assembly_snapshot de la línea #' || v_pre_idx::text,
      false
    );
    PERFORM private.parse_strict_integer(
      v_elem,
      'qty',
      'cantidad de la línea #' || v_pre_idx::text,
      1,
      100,
      true
    );
    PERFORM private.parse_strict_finite_numeric(
      v_elem,
      'discount_amount',
      'descuento de la línea #' || v_pre_idx::text,
      0,
      9999999.99,
      2,
      false,
      0
    );
    PERFORM private.parse_strict_finite_numeric(
      v_elem,
      'unit_price',
      'precio unitario de la línea #' || v_pre_idx::text,
      0,
      9999999.99,
      2,
      false,
      NULL
    );

    IF v_item_type = 'assembly' AND v_assembly_quote_id IS NOT NULL THEN
      v_quote_ids := array_append(v_quote_ids, v_assembly_quote_id);
    END IF;
  END LOOP;

  -- Ordenar y deduplicar UUIDs ya validados antes de adquirir bloqueos `FOR SHARE`
  -- en orden ascendente determinista para prevenir bloqueos mutuos (deadlocks).
  IF array_length(v_quote_ids, 1) > 0 THEN
    SELECT array_agg(DISTINCT qid ORDER BY qid ASC)
    INTO v_quote_ids
    FROM unnest(v_quote_ids) AS qid;

    PERFORM aq.id
    FROM public.assembly_quotes aq
    WHERE aq.id = ANY(v_quote_ids)
    ORDER BY aq.id ASC
    FOR SHARE;
  END IF;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_raw_items) LOOP
    v_idx := v_idx + 1;

    v_item_id := private.parse_strict_uuid(v_elem, 'id', 'id de la línea #' || v_idx::text, false);
    v_refresh_snapshot := private.parse_strict_boolean(
      v_elem,
      'refresh_assembly_snapshot',
      'refresh_assembly_snapshot de la línea #' || v_idx::text,
      false
    );
    v_item_type := coalesce(nullif(btrim(v_elem ->> 'item_type'), ''), 'manual');
    v_qty := private.parse_strict_integer(
      v_elem,
      'qty',
      'cantidad de la línea #' || v_idx::text,
      1,
      100,
      true
    );

    v_total_units := v_total_units + v_qty;
    IF v_total_units > 500 THEN
      RAISE EXCEPTION 'El pedido supera el máximo de 500 unidades totales' USING ERRCODE = '22023';
    END IF;

    v_discount := private.parse_strict_finite_numeric(
      v_elem,
      'discount_amount',
      'descuento de la línea #' || v_idx::text,
      0,
      9999999.99,
      2,
      false,
      0
    );

    v_notes := nullif(btrim(coalesce(v_elem ->> 'notes', '')), '');
    v_product_id := NULL;
    v_service_id := NULL;
    v_assembly_quote_id := NULL;
    v_slug := NULL;
    v_sku := NULL;
    v_image_url := NULL;
    v_inv_mode := NULL;
    v_requires_sourcing := false;

    IF v_item_type = 'product' THEN
      v_product_id := private.parse_strict_uuid(
        v_elem,
        'product_id',
        'product_id de la línea #' || v_idx::text,
        true
      );

      SELECT p.id, p.slug, p.sku, p.name, p.image_url, p.price, p.inventory_mode, p.is_active
      INTO v_prod
      FROM public.products p
      WHERE p.id = v_product_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'El producto de catálogo en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
      END IF;

      v_unit_price := private.parse_strict_finite_numeric(
        v_elem,
        'unit_price',
        'precio unitario de la línea #' || v_idx::text,
        0,
        9999999.99,
        2,
        false,
        round(v_prod.price, 2)
      );

      IF v_unit_price <= 0 OR v_unit_price > 9999999.99 THEN
        RAISE EXCEPTION 'Precio unitario inválido para el producto "%" en la línea #%', v_prod.name, v_idx
          USING ERRCODE = '22023';
      END IF;

      v_name := v_prod.name;
      v_slug := v_prod.slug;
      v_sku := v_prod.sku;
      v_image_url := v_prod.image_url;
      v_inv_mode := v_prod.inventory_mode;
      v_requires_sourcing := (v_prod.inventory_mode = 'backorder');

    ELSIF v_item_type = 'service' THEN
      v_service_id := private.parse_strict_uuid(
        v_elem,
        'service_id',
        'service_id de la línea #' || v_idx::text,
        false
      );
      IF v_service_id IS NOT NULL THEN
        SELECT s.id, s.slug, s.name INTO v_srv FROM public.services s WHERE s.id = v_service_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'El servicio seleccionado en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
        END IF;
        v_name := coalesce(nullif(btrim(v_elem ->> 'name'), ''), v_srv.name);
        v_slug := v_srv.slug;
      ELSE
        v_name := nullif(btrim(coalesce(v_elem ->> 'name', '')), '');
        v_slug := 'servicio-manual';
      END IF;

      IF v_name IS NULL THEN
        RAISE EXCEPTION 'La línea #% de servicio requiere un nombre', v_idx USING ERRCODE = '22023';
      END IF;
      v_unit_price := private.parse_strict_finite_numeric(
        v_elem,
        'unit_price',
        'precio unitario del servicio línea #' || v_idx::text,
        0,
        9999999.99,
        2,
        true,
        NULL
      );

    ELSIF v_item_type = 'assembly' THEN
      v_is_preserved_legacy_null_assembly := false;
      v_assembly_quote_id := private.parse_strict_uuid(
        v_elem,
        'assembly_quote_id',
        'assembly_quote_id de la línea #' || v_idx::text,
        false
      );

      -- Todo pedido nuevo o nueva línea de ensamble exige una cotización real (`assembly_quote_id`).
      -- Únicamente al editar un pedido histórico existente se admite conservar sin alterar una línea
      -- heredada anterior a la Migración 08 cuyo `assembly_quote_id` ya era NULL (sin fabricar snapshot).
      IF v_assembly_quote_id IS NULL THEN
        IF p_existing_order_id IS NOT NULL AND v_item_id IS NOT NULL THEN
          SELECT oi.id, oi.name, oi.sku, oi.product_slug, oi.qty, oi.unit_price, oi.discount_amount
          INTO v_legacy_item
          FROM public.order_items oi
          WHERE oi.id = v_item_id
            AND oi.order_id = p_existing_order_id
            AND oi.item_type = 'assembly'
            AND oi.assembly_quote_id IS NULL;

          IF FOUND THEN
            v_is_preserved_legacy_null_assembly := true;
            v_assembly_quote_id := NULL;
            v_name := v_legacy_item.name;
            v_sku := v_legacy_item.sku;
            v_slug := coalesce(v_legacy_item.product_slug, 'ensamble-historico');
            v_unit_price := private.parse_strict_finite_numeric(
              v_elem,
              'unit_price',
              'precio unitario de la línea #' || v_idx::text,
              0,
              9999999.99,
              2,
              false,
              round(v_legacy_item.unit_price, 2)
            );
          END IF;
        END IF;

        IF NOT v_is_preserved_legacy_null_assembly THEN
          RAISE EXCEPTION 'La línea #% de ensamble requiere una cotización válida para generar su snapshot histórico', v_idx
            USING ERRCODE = '22023';
        END IF;
      ELSE
        SELECT
          aq.id,
          aq.folio,
          aq.project_name,
          aq.customer_name,
          aq.customer_contact,
          aq.validity_days,
          aq.gain_percent,
          aq.items,
          aq.cost_total,
          aq.profit_total,
          aq.total,
          aq.notes,
          aq.created_at,
          aq.updated_at,
          aq.archived_at
        INTO v_quote
        FROM public.assembly_quotes aq
        WHERE aq.id = v_assembly_quote_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'La cotización de ensamble en la línea #% no existe', v_idx USING ERRCODE = 'P0002';
        END IF;

        IF v_quote.archived_at IS NOT NULL THEN
          IF p_existing_order_id IS NULL
             OR v_item_id IS NULL
             OR NOT EXISTS (
               SELECT 1
               FROM public.order_items oi
               WHERE oi.id = v_item_id
                 AND oi.order_id = p_existing_order_id
                 AND oi.item_type = 'assembly'
                 AND oi.assembly_quote_id = v_quote.id
             ) THEN
            RAISE EXCEPTION 'La cotización % está archivada y solo puede conservarse en su línea original del pedido. No puede incorporarse a pedidos nuevos ni a nuevas líneas.',
              v_quote.folio
              USING ERRCODE = '22023';
          END IF;
        END IF;

        IF v_quote.items IS NULL OR jsonb_typeof(v_quote.items) <> 'array' OR jsonb_array_length(v_quote.items) = 0 THEN
          RAISE EXCEPTION 'La cotización % no contiene componentes válidos para generar el snapshot histórico',
            v_quote.folio
            USING ERRCODE = '22023';
        END IF;

        v_name := coalesce(nullif(btrim(v_elem ->> 'name'), ''), v_quote.project_name);
        v_sku := v_quote.folio;
        v_slug := 'ensamble-' || lower(regexp_replace(v_quote.folio, '[^a-zA-Z0-9]+', '-', 'g'));
        v_unit_price := private.parse_strict_finite_numeric(
          v_elem,
          'unit_price',
          'precio unitario del ensamble línea #' || v_idx::text,
          0,
          9999999.99,
          2,
          false,
          round(v_quote.total, 2)
        );

        IF v_name IS NULL OR v_unit_price <= 0 OR v_unit_price > 9999999.99 THEN
          RAISE EXCEPTION 'Datos inválidos en el ensamble de la línea #% (el precio unitario debe ser mayor a $0)', v_idx
            USING ERRCODE = '22023';
        END IF;
      END IF;

    ELSE
      v_name := nullif(btrim(coalesce(v_elem ->> 'name', '')), '');
      IF v_name IS NULL THEN
        RAISE EXCEPTION 'La línea #% manual requiere nombre o descripción', v_idx USING ERRCODE = '22023';
      END IF;
      v_unit_price := private.parse_strict_finite_numeric(
        v_elem,
        'unit_price',
        'precio unitario de la línea manual #' || v_idx::text,
        0,
        9999999.99,
        2,
        true,
        NULL
      );
      v_slug := 'concepto-manual';
      v_sku := nullif(btrim(coalesce(v_elem ->> 'sku', '')), '');
    END IF;

    v_line_gross_cents := round(v_unit_price * 100)::bigint * v_qty;
    v_line_disc_cents := round(v_discount * 100)::bigint;
    IF v_line_disc_cents > v_line_gross_cents THEN
      RAISE EXCEPTION 'El descuento de la línea #% supera el importe del artículo', v_idx
        USING ERRCODE = '22023';
    END IF;
    v_line_total_cents := v_line_gross_cents - v_line_disc_cents;
    v_subtotal_cents := v_subtotal_cents + v_line_total_cents;
    v_line_agreed_total := round(v_line_total_cents / 100.0, 2);

    IF v_item_type = 'assembly' AND NOT v_is_preserved_legacy_null_assembly THEN
      -- Validar y normalizar estrictamente todos los componentes usando un contador independiente
      -- de componentes y rechazando claves duplicadas o valores numéricos inválidos.
      SELECT *
      INTO v_comp_result
      FROM private.validate_and_normalize_snapshot_components(
        v_quote.items,
        'la cotización ' || v_quote.folio,
        'comp'
      );

      v_unit_cost_total := v_comp_result.unit_cost_total;
      IF v_quote.cost_total IS NOT NULL
         AND private.is_finite_numeric(v_quote.cost_total)
         AND abs(round(v_quote.cost_total, 2) - v_unit_cost_total) <= 0.01 THEN
        v_unit_cost_total := round(v_quote.cost_total, 2);
      END IF;

      IF NOT private.is_finite_numeric(coalesce(v_quote.gain_percent, 0))
         OR coalesce(v_quote.gain_percent, 0) < 0
         OR coalesce(v_quote.gain_percent, 0) > 1000 THEN
        RAISE EXCEPTION 'El porcentaje cotizado (%) de la cotización % está fuera del rango permitido (0 a 1000)',
          v_quote.gain_percent, v_quote.folio
          USING ERRCODE = '22023';
      END IF;
      v_quoted_gain_pct := round(coalesce(v_quote.gain_percent, 0), 4);

      v_line_cost_total := round((round(v_unit_cost_total * 100)::bigint * v_qty) / 100.0, 2);
      v_line_gross_profit := round(v_line_agreed_total - v_line_cost_total, 2);
      v_line_gross_margin_pct := CASE
        WHEN v_line_agreed_total > 0 THEN round((v_line_gross_profit / v_line_agreed_total) * 100.0, 4)
        ELSE NULL
      END;

      v_snap_arr := v_snap_arr || jsonb_build_array(
        jsonb_build_object(
          'sort_order', v_idx,
          'order_item_id', v_item_id,
          'refresh_assembly_snapshot', v_refresh_snapshot,
          'assembly_quote_id', v_quote.id,
          'quote_folio', v_quote.folio,
          'quote_project_name', v_quote.project_name,
          'quote_customer_name', v_quote.customer_name,
          'quote_customer_contact', coalesce(v_quote.customer_contact, ''),
          'quote_validity_days', v_quote.validity_days,
          'quote_notes', coalesce(v_quote.notes, ''),
          'quote_created_at', v_quote.created_at,
          'quote_updated_at', v_quote.updated_at,
          'components', v_comp_result.normalized_components,
          'unit_cost_total_with_iva', v_unit_cost_total,
          'quoted_gain_percent', v_quoted_gain_pct,
          'quoted_unit_profit', round(coalesce(v_quote.profit_total, 0), 2),
          'quoted_unit_total', round(coalesce(v_quote.total, 0), 2),
          'line_qty', v_qty,
          'agreed_unit_price', v_unit_price,
          'line_discount_amount', round(v_line_disc_cents / 100.0, 2),
          'line_agreed_total', v_line_agreed_total,
          'line_cost_total_with_iva', v_line_cost_total,
          'line_gross_profit', v_line_gross_profit,
          'line_gross_margin_pct', v_line_gross_margin_pct
        )
      );
    END IF;

    v_norm_arr := v_norm_arr || jsonb_build_array(
      jsonb_build_object(
        'id', v_item_id,
        'refresh_assembly_snapshot', v_refresh_snapshot,
        'item_type', v_item_type,
        'product_id', v_product_id,
        'service_id', v_service_id,
        'assembly_quote_id', v_assembly_quote_id,
        'product_slug', v_slug,
        'sku', v_sku,
        'name', v_name,
        'image_url', v_image_url,
        'inventory_mode_snapshot', v_inv_mode,
        'requires_sourcing', v_requires_sourcing,
        'qty', v_qty,
        'unit_price', v_unit_price,
        'discount_amount', round(v_line_disc_cents / 100.0, 2),
        'line_total', v_line_agreed_total,
        'notes', v_notes,
        'sort_order', v_idx
      )
    );

    v_sum_arr := v_sum_arr || jsonb_build_array(
      jsonb_build_object(
        'slug', coalesce(v_slug, 'item-' || v_idx::text),
        'name', v_name,
        'qty', v_qty,
        'price', v_unit_price,
        'item_type', v_item_type,
        'sku', v_sku,
        'product_id', v_product_id
      )
    );
  END LOOP;

  RETURN QUERY
  SELECT
    v_norm_arr,
    v_sum_arr,
    round(v_subtotal_cents / 100.0, 2),
    v_snap_arr;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_and_prepare_order_lines_v2(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_and_prepare_order_lines_v2(jsonb, uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 7B. Protección histórica de costos y comisiones (Bloque 3.5.4-D)
--     - Libro mayor privado append-only `public.order_accounting_history`
--     - Cálculo exacto de comisiones usando tarifas históricas congeladas
--       sin consultar `pricing_settings` ni sustituir tasas en silencio
--     - Endurecimiento de `private.validate_order_accounting_integrity()`
--       para proteger todos los estados post-pendiente y bloquear borrados
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.order_accounting_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  version_number integer NOT NULL CHECK (version_number >= 1),
  previous_version_id uuid NULL REFERENCES public.order_accounting_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN (
      'created',
      'commercial_updated',
      'financial_updated',
      'commercial_and_financial_updated',
      'reconciled'
    )
  ),
  change_categories text[] NOT NULL DEFAULT ARRAY[]::text[],
  rate_policy_applied text NOT NULL CHECK (
    rate_policy_applied IN (
      'initial_snapshot',
      'keep_historical',
      'use_current',
      'reconciliation_only'
    )
  ),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5 AND length(btrim(reason)) <= 400),
  previous_snapshot jsonb NULL,
  new_snapshot jsonb NOT NULL,
  delta_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id uuid NOT NULL,
  actor_name text NOT NULL CHECK (length(btrim(actor_name)) > 0),
  actor_email text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_accounting_history_order_version_unique
    UNIQUE (order_id, version_number),
  CONSTRAINT order_accounting_history_version_chain_valid CHECK (
    (version_number = 1 AND previous_version_id IS NULL)
    OR (version_number > 1 AND previous_version_id IS NOT NULL)
  ),
  CONSTRAINT order_accounting_history_snapshots_object CHECK (
    (previous_snapshot IS NULL OR jsonb_typeof(previous_snapshot) = 'object')
    AND jsonb_typeof(new_snapshot) = 'object'
    AND jsonb_typeof(delta_summary) = 'object'
  ),
  CONSTRAINT order_accounting_history_categories_valid CHECK (
    array_length(change_categories, 1) >= 1
    AND change_categories <@ ARRAY['operational', 'commercial', 'financial', 'reconciliation']::text[]
  )
);

CREATE INDEX IF NOT EXISTS idx_order_accounting_history_order_version
  ON public.order_accounting_history (order_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_order_accounting_history_created_at
  ON public.order_accounting_history (created_at DESC);

COMMENT ON TABLE public.order_accounting_history IS
  'Historial privado estrictamente append-only de cambios financieros, contables, de tarifas/comisiones y conciliaciones administrativas por pedido. Jamás se sobrescribe ni elimina y nunca se expone al cliente.';

ALTER TABLE public.order_accounting_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins ven historial contable de pedidos" ON public.order_accounting_history;
CREATE POLICY "Admins ven historial contable de pedidos"
  ON public.order_accounting_history FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

REVOKE ALL ON TABLE public.order_accounting_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_accounting_history TO authenticated;
GRANT ALL ON TABLE public.order_accounting_history TO service_role;

-- Helper puro para construir el snapshot JSONB canónico de contabilidad/finanzas de un pedido
CREATE OR REPLACE FUNCTION private.build_order_accounting_snapshot_json(
  p_order_total numeric,
  p_order_subtotal numeric,
  p_order_discount numeric,
  p_order_shipping_cost numeric,
  p_order_shipping_cost_pending boolean,
  p_order_shipping_method text,
  p_order_payment_method text,
  p_order_payment_channel text,
  p_order_msi_months integer,
  p_acc public.order_admin_accounting
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
  SELECT jsonb_build_object(
    'subtotal', round(coalesce(p_order_subtotal, 0), 2),
    'discount_amount', round(coalesce(p_order_discount, 0), 2),
    'shipping_method', p_order_shipping_method,
    'shipping_cost', round(coalesce(p_order_shipping_cost, 0), 2),
    'shipping_cost_pending', coalesce(p_order_shipping_cost_pending, false),
    'total', round(coalesce(p_order_total, 0), 2),
    'payment_method', p_order_payment_method,
    'payment_channel', p_order_payment_channel,
    'msi_months', p_order_msi_months,
    'modality_key_snapshot', p_acc.modality_key_snapshot,
    'payment_channel_snapshot', p_acc.payment_channel_snapshot,
    'payment_base_fee_pct', p_acc.payment_base_fee_pct,
    'payment_additional_msi_pct', p_acc.payment_additional_msi_pct,
    'payment_fixed_fee_mxn', p_acc.payment_fixed_fee_mxn,
    'payment_fee_iva_pct', p_acc.payment_fee_iva_pct,
    'internal_commission_pct', p_acc.internal_commission_pct,
    'internal_commission_amount', p_acc.internal_commission_amount,
    'estimated_net_amount', p_acc.estimated_net_amount,
    'original_amount', p_acc.original_amount,
    'agreed_final_amount', p_acc.agreed_final_amount,
    'commission_absorption_mode', p_acc.commission_absorption_mode,
    'merchant_absorption_pct', p_acc.merchant_absorption_pct,
    'customer_absorption_pct', p_acc.customer_absorption_pct,
    'customer_absorbed_commission_amount', p_acc.customer_absorbed_commission_amount,
    'merchant_absorbed_commission_amount', p_acc.merchant_absorbed_commission_amount,
    'actual_commission_amount', p_acc.actual_commission_amount,
    'actual_net_amount', p_acc.actual_net_amount,
    'commission_reconciled_at', p_acc.commission_reconciled_at
  );
$$;

REVOKE ALL ON FUNCTION private.build_order_accounting_snapshot_json(
  numeric, numeric, numeric, numeric, boolean, text, text, text, integer, public.order_admin_accounting
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.build_order_accounting_snapshot_json(
  numeric, numeric, numeric, numeric, boolean, text, text, text, integer, public.order_admin_accounting
) TO service_role;

-- Helper puro para recalcular comisión e importe neto usando EXCLUSIVAMENTE
-- las tarifas históricas congeladas del pedido (jamás consulta `pricing_settings`).
-- Conserva las 3 modalidades de absorción (`pc_forever_100`, `customer_100`, `shared`)
-- sin habilitar traslados públicos bloqueados.
CREATE OR REPLACE FUNCTION private.compute_commission_from_frozen_rates(
  p_total numeric,
  p_base_fee_pct numeric,
  p_additional_msi_pct numeric,
  p_fixed_fee_mxn numeric,
  p_fee_iva_pct numeric,
  p_absorption_mode text DEFAULT 'pc_forever_100',
  p_merchant_absorption_pct numeric DEFAULT 100,
  p_customer_absorption_pct numeric DEFAULT 0
)
RETURNS TABLE (
  base_fee_pct numeric(10,6),
  additional_msi_pct numeric(10,6),
  fixed_fee_mxn numeric(10,2),
  fee_iva_pct numeric(10,6),
  total_with_iva_pct numeric(10,6),
  commission_amount numeric(12,2),
  estimated_net numeric(12,2),
  absorption_mode text,
  merchant_absorption_pct numeric(5,2),
  customer_absorption_pct numeric(5,2),
  merchant_absorbed_amount numeric(12,2),
  customer_absorbed_amount numeric(12,2),
  original_amount numeric(12,2),
  agreed_final_amount numeric(12,2)
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_safe_total numeric(12,2);
  v_base numeric(10,6);
  v_add numeric(10,6);
  v_fixed numeric(10,2);
  v_iva numeric(10,6);
  v_total_pct numeric(10,6);
  v_pct_before_iva numeric(12,2) := 0;
  v_before_iva numeric(12,2) := 0;
  v_fee_iva numeric(12,2) := 0;
  v_fee_mxn numeric(12,2) := 0;
  v_mode text;
  v_merchant_pct numeric(5,2);
  v_customer_pct numeric(5,2);
  v_merchant_abs numeric(12,2) := 0;
  v_customer_abs numeric(12,2) := 0;
  v_orig_amt numeric(12,2);
BEGIN
  IF NOT private.is_finite_numeric(p_total) OR p_total < 0 OR p_total > 999999999.99 THEN
    RAISE EXCEPTION 'Importe total inválido o fuera de rango para cálculo de comisión (%)' , p_total
      USING ERRCODE = '22023';
  END IF;
  IF NOT private.is_finite_numeric(coalesce(p_base_fee_pct, 0))
     OR coalesce(p_base_fee_pct, 0) < 0 OR coalesce(p_base_fee_pct, 0) > 50 THEN
    RAISE EXCEPTION 'Comisión base histórica inválida (%). Debe estar entre 0%% y 50%%', p_base_fee_pct
      USING ERRCODE = '22023';
  END IF;
  IF NOT private.is_finite_numeric(coalesce(p_additional_msi_pct, 0))
     OR coalesce(p_additional_msi_pct, 0) < 0 OR coalesce(p_additional_msi_pct, 0) >= 100 THEN
    RAISE EXCEPTION 'Sobretasa MSI histórica inválida (%). Debe estar entre 0%% y menor a 100%%', p_additional_msi_pct
      USING ERRCODE = '22023';
  END IF;
  IF NOT private.is_finite_numeric(coalesce(p_fixed_fee_mxn, 0))
     OR coalesce(p_fixed_fee_mxn, 0) < 0 OR coalesce(p_fixed_fee_mxn, 0) > 9999.99 THEN
    RAISE EXCEPTION 'Cargo fijo histórico inválido (%). Debe estar entre $0.00 y $9,999.99 MXN', p_fixed_fee_mxn
      USING ERRCODE = '22023';
  END IF;
  IF NOT private.is_finite_numeric(coalesce(p_fee_iva_pct, 0))
     OR coalesce(p_fee_iva_pct, 0) < 0 OR coalesce(p_fee_iva_pct, 0) > 50 THEN
    RAISE EXCEPTION 'IVA histórico sobre comisiones inválido (%). Debe estar entre 0%% y 50%%', p_fee_iva_pct
      USING ERRCODE = '22023';
  END IF;

  IF p_absorption_mode IS NULL OR p_absorption_mode NOT IN ('pc_forever_100', 'customer_100', 'shared') THEN
    RAISE EXCEPTION 'Modo de absorción histórico inválido ("%"). Permitidos: pc_forever_100, customer_100, shared',
      coalesce(p_absorption_mode, 'NULL')
      USING ERRCODE = '22023';
  END IF;

  v_safe_total := round(p_total, 2);
  v_base := round(coalesce(p_base_fee_pct, 0), 6);
  v_add := round(coalesce(p_additional_msi_pct, 0), 6);
  v_fixed := round(coalesce(p_fixed_fee_mxn, 0), 2);
  v_iva := round(coalesce(p_fee_iva_pct, 0), 6);
  v_total_pct := round((v_base + v_add) * (1 + v_iva / 100.0), 6);
  v_mode := p_absorption_mode;
  v_orig_amt := v_safe_total;

  IF v_total_pct >= 100 THEN
    RAISE EXCEPTION 'La tasa histórica total con IVA (%) debe ser menor al 100%%', v_total_pct
      USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'pc_forever_100' THEN
    v_merchant_pct := 100;
    v_customer_pct := 0;
  ELSIF v_mode = 'customer_100' THEN
    v_merchant_pct := 0;
    v_customer_pct := 100;
  ELSE
    IF NOT private.is_finite_numeric(coalesce(p_customer_absorption_pct, 0))
       OR (p_merchant_absorption_pct IS NOT NULL AND NOT private.is_finite_numeric(p_merchant_absorption_pct)) THEN
      RAISE EXCEPTION 'Porcentajes no finitos en absorción compartida' USING ERRCODE = '22023';
    END IF;
    v_customer_pct := round(coalesce(p_customer_absorption_pct, 0), 2);
    v_merchant_pct := round(coalesce(p_merchant_absorption_pct, 100 - v_customer_pct), 2);
    IF v_customer_pct <= 0 OR v_customer_pct >= 100 OR (v_merchant_pct + v_customer_pct) <> 100 THEN
      RAISE EXCEPTION 'Porcentajes históricos inválidos para absorción compartida (comercio %, cliente %)',
        v_merchant_pct, v_customer_pct
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_safe_total > 0 AND (v_base > 0 OR v_add > 0 OR v_fixed > 0) THEN
    -- Fórmula aditiva exacta en 2 pasos (redondeo mitad lejos de cero a centavos,
    -- 100% coherente con `calculateOrderCommissionExact` en TypeScript y migración 07)
    v_pct_before_iva := round(v_safe_total * (v_base + v_add) / 100.0, 2);
    v_before_iva := round(v_pct_before_iva + v_fixed, 2);
    v_fee_iva := round(v_before_iva * v_iva / 100.0, 2);
    v_fee_mxn := round(v_before_iva + v_fee_iva, 2);
  END IF;

  IF v_mode = 'pc_forever_100' THEN
    v_customer_abs := 0;
    v_merchant_abs := v_fee_mxn;
    v_orig_amt := v_safe_total;
  ELSIF v_mode = 'customer_100' THEN
    v_merchant_abs := 0;
    v_customer_abs := v_fee_mxn;
    v_orig_amt := greatest(0, round(v_safe_total - v_customer_abs, 2));
  ELSE
    v_customer_abs := round(v_fee_mxn * v_customer_pct / 100.0, 2);
    v_merchant_abs := greatest(0, round(v_fee_mxn - v_customer_abs, 2));
    v_orig_amt := greatest(0, round(v_safe_total - v_customer_abs, 2));
  END IF;

  RETURN QUERY
  SELECT
    v_base,
    v_add,
    v_fixed,
    v_iva,
    v_total_pct,
    v_fee_mxn,
    round(v_safe_total - v_fee_mxn, 2),
    v_mode,
    v_merchant_pct,
    v_customer_pct,
    v_merchant_abs,
    v_customer_abs,
    v_orig_amt,
    v_safe_total;
END;
$$;

REVOKE ALL ON FUNCTION private.compute_commission_from_frozen_rates(
  numeric, numeric, numeric, numeric, numeric, text, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.compute_commission_from_frozen_rates(
  numeric, numeric, numeric, numeric, numeric, text, numeric, numeric
) TO service_role;

-- Trigger estrictamente append-only sobre `public.order_accounting_history`
CREATE OR REPLACE FUNCTION private.guard_order_accounting_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_in_rpc boolean := private.is_authorized_order_rpc_context();
  v_order record;
  v_prev record;
  v_prev_ref record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'El historial financiero en order_accounting_history es estrictamente inmutable y no puede modificarse'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'El historial financiero en order_accounting_history es estrictamente inmutable y no puede eliminarse'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_in_rpc THEN
    RAISE EXCEPTION 'Las versiones en order_accounting_history sólo pueden registrarse mediante funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.id, o.status
  INTO v_order
  FROM public.orders o
  WHERE o.id = NEW.order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el pedido % asociado a order_accounting_history', NEW.order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    IF NEW.event_type <> 'reconciled' OR NEW.rate_policy_applied <> 'reconciliation_only' THEN
      RAISE EXCEPTION 'Los pedidos en estado "%" sólo permiten registrar conciliación administrativa en el historial financiero',
        v_order.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.actor_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = NEW.actor_user_id) THEN
    RAISE EXCEPTION 'El administrador responsable (%) debe existir al registrar una versión financiera',
      NEW.actor_user_id
      USING ERRCODE = '22023';
  END IF;

  IF NEW.previous_version_id IS NOT NULL THEN
    SELECT h.id, h.order_id, h.version_number
    INTO v_prev_ref
    FROM public.order_accounting_history h
    WHERE h.id = NEW.previous_version_id
    FOR SHARE;

    IF NOT FOUND OR v_prev_ref.order_id IS DISTINCT FROM NEW.order_id THEN
      RAISE EXCEPTION 'Incoherencia referencial en order_accounting_history: previous_version_id (%) no pertenece al pedido %',
        NEW.previous_version_id, NEW.order_id
        USING ERRCODE = '23503';
    END IF;
  END IF;

  SELECT h.id, h.version_number
  INTO v_prev
  FROM public.order_accounting_history h
  WHERE h.order_id = NEW.order_id
  ORDER BY h.version_number DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    IF NEW.version_number <> 1 OR NEW.previous_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'La primera versión financiera del pedido % debe iniciar en version_number = 1 y previous_version_id NULL',
        NEW.order_id
        USING ERRCODE = '22023';
    END IF;
  ELSE
    IF NEW.version_number <> (v_prev.version_number + 1)
       OR NEW.previous_version_id IS DISTINCT FROM v_prev.id THEN
      RAISE EXCEPTION 'Secuencia inválida en order_accounting_history para el pedido % (esperada versión % encadenada a %)',
        NEW.order_id, (v_prev.version_number + 1), v_prev.id
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_order_accounting_history_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.guard_order_accounting_history_mutation() TO service_role;

DROP TRIGGER IF EXISTS trg_order_accounting_history_immutable ON public.order_accounting_history;
CREATE TRIGGER trg_order_accounting_history_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_accounting_history
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_order_accounting_history_mutation();

DROP TRIGGER IF EXISTS trg_order_accounting_history_forbid_truncate ON public.order_accounting_history;
CREATE TRIGGER trg_order_accounting_history_forbid_truncate
  BEFORE TRUNCATE ON public.order_accounting_history
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.forbid_historical_table_truncate();

-- Endurecimiento de `private.validate_order_integrity()` (Bloque 3.5.4-G):
--   1. Exige contexto RPC transaccional firmado (jamás depende sólo de `pcforever.in_order_rpc`).
--   2. Bloquea cualquier DELETE directo sobre `public.orders`.
--   3. Preserva todas las reglas de transición de estados, inmutabilidad e integridad de totales.
CREATE OR REPLACE FUNCTION private.validate_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_is_privileged boolean :=
    private.is_authorized_order_rpc_context()
    OR (coalesce(auth.role(), '') = 'service_role' AND auth.uid() IS NULL);
  v_expected_total numeric(12,2);
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los pedidos son registros históricos y no pueden eliminarse directamente; utiliza cancelación atómica'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_is_privileged THEN
    RAISE EXCEPTION 'Los pedidos sólo pueden crearse o modificarse mediante las funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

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

  IF coalesce(btrim(NEW.order_number), '') = ''
     OR coalesce(btrim(NEW.customer_name), '') = ''
     OR coalesce(btrim(NEW.customer_phone), '') = '' THEN
    RAISE EXCEPTION 'El pedido requiere número de orden, nombre completo y teléfono del cliente'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.payment_method IN ('msi', 'clip_msi') THEN
    IF NEW.msi_months IS NULL OR NEW.msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
      RAISE EXCEPTION 'Plazo MSI inválido para pago a meses sin intereses (permitidos: 3, 6, 9, 12, 18 o 24)'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.msi_months IS NOT NULL THEN
    RAISE EXCEPTION 'Sólo los pedidos con método MSI pueden especificar msi_months'
      USING ERRCODE = '22023';
  END IF;

  v_expected_total := round(NEW.subtotal - NEW.discount_amount + NEW.shipping_cost + NEW.fee, 2);
  IF NEW.total < 0 OR abs(NEW.total - v_expected_total) > 0.01 THEN
    RAISE EXCEPTION 'El total del pedido (%) no coincide con subtotal - descuento + envío + comisión (%)',
      NEW.total, v_expected_total
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_order_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_order_integrity() TO service_role;

DROP TRIGGER IF EXISTS trg_orders_validate_integrity ON public.orders;
CREATE TRIGGER trg_orders_validate_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_integrity();

-- Endurecimiento de `private.validate_order_accounting_integrity()` (Bloque 3.5.4-G):
--   1. `SECURITY DEFINER` + contexto RPC transaccional firmado (nunca depende sólo de GUC).
--   2. Bloquea cualquier DELETE sobre `public.order_admin_accounting`.
--   3. Valida coherencia aritmética de absorción y comisiones (sin duplicación ni sustituciones).
--   4. Bloquea modificación de TODAS las columnas financieras/tarifas/canal/absorción fuera de `pending`.
CREATE OR REPLACE FUNCTION private.validate_order_accounting_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_is_privileged boolean :=
    private.is_authorized_order_rpc_context()
    OR (coalesce(auth.role(), '') = 'service_role' AND auth.uid() IS NULL);
  v_order record;
  v_expected_original numeric(12,2);
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los registros contables en order_admin_accounting son históricos y no pueden eliminarse'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_is_privileged THEN
    RAISE EXCEPTION 'La contabilidad interna de pedidos sólo puede modificarse mediante funciones transaccionales autorizadas'
      USING ERRCODE = '42501';
  END IF;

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

  -- Coherencia financiera integral de absorción de comisiones e ingreso neto (Objetivo 14)
  IF abs((NEW.merchant_absorption_pct + NEW.customer_absorption_pct) - 100.00) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia contable: merchant_absorption_pct (%) + customer_absorption_pct (%) debe sumar 100%%',
      NEW.merchant_absorption_pct, NEW.customer_absorption_pct
      USING ERRCODE = '22023';
  END IF;

  IF abs((NEW.merchant_absorbed_commission_amount + NEW.customer_absorbed_commission_amount) - NEW.internal_commission_amount) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia contable: la suma de comisión absorbida por comercio (%) y cliente (%) debe coincidir con internal_commission_amount (%)',
      NEW.merchant_absorbed_commission_amount, NEW.customer_absorbed_commission_amount, NEW.internal_commission_amount
      USING ERRCODE = '22023';
  END IF;

  IF abs(NEW.estimated_net_amount - round(NEW.agreed_final_amount - NEW.internal_commission_amount, 2)) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia contable: estimated_net_amount (%) debe coincidir con agreed_final_amount - internal_commission_amount (%)',
      NEW.estimated_net_amount, round(NEW.agreed_final_amount - NEW.internal_commission_amount, 2)
      USING ERRCODE = '22023';
  END IF;

  IF NEW.commission_absorption_mode = 'pc_forever_100' THEN
    IF NEW.customer_absorbed_commission_amount <> 0 OR abs(NEW.original_amount - NEW.agreed_final_amount) > 0.01 THEN
      RAISE EXCEPTION 'Incoherencia contable en modo pc_forever_100: original_amount (%) debe coincidir con agreed_final_amount (%) y customer_absorbed_commission_amount debe ser 0',
        NEW.original_amount, NEW.agreed_final_amount
        USING ERRCODE = '22023';
    END IF;
  ELSE
    v_expected_original := greatest(0, round(NEW.agreed_final_amount - NEW.customer_absorbed_commission_amount, 2));
    IF abs(NEW.original_amount - v_expected_original) > 0.01 THEN
      RAISE EXCEPTION 'Incoherencia contable en absorción %: original_amount (%) no coincide con agreed_final_amount - customer_absorbed_commission_amount (%)',
        NEW.commission_absorption_mode, NEW.original_amount, v_expected_original
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND v_order.status <> 'pending' THEN
    IF NEW.modality_key_snapshot IS DISTINCT FROM OLD.modality_key_snapshot
       OR NEW.payment_channel_snapshot IS DISTINCT FROM OLD.payment_channel_snapshot
       OR NEW.discount_reason IS DISTINCT FROM OLD.discount_reason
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
       OR NEW.payment_fee_iva_pct IS DISTINCT FROM OLD.payment_fee_iva_pct
       OR NEW.creation_operation_key IS DISTINCT FROM OLD.creation_operation_key THEN
      RAISE EXCEPTION 'El snapshot contable del pedido % es inmutable fuera del estado pendiente (estado actual: %)',
        NEW.order_id, v_order.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_order_accounting_integrity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_order_accounting_integrity() TO service_role;

DROP TRIGGER IF EXISTS trg_order_accounting_validate_integrity ON public.order_admin_accounting;
CREATE TRIGGER trg_order_accounting_validate_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_admin_accounting
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_accounting_integrity();

-- -----------------------------------------------------------------------------
-- 8. Actualización atómica de `public.create_manual_order_atomic`
--    (preserva 100% de migración 07 + registra versión inmutable v1, evento
--    `created`, puntero vigente en `order_assembly_snapshots` y versión inicial
--    en `order_accounting_history` atómicamente)
-- -----------------------------------------------------------------------------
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
  v_actor record;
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
  v_order_item_id uuid;
  v_line jsonb;
  v_snap jsonb;
  v_version_id uuid;
  v_version_captured_at timestamptz;
  v_initial_reason constant text := 'Creación inicial del pedido manual';
  v_assembly_line_count integer := 0;
  v_history_inserted_count integer := 0;
  v_snapshot_inserted_count integer := 0;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
  v_acc_row public.order_admin_accounting%ROWTYPE;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'El payload del pedido debe ser un objeto JSON válido'
      USING ERRCODE = '22023';
  END IF;

  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida para idempotencia'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pcforever:order_op:' || v_op_key));

  -- Rechazar reutilización de clave de operación usada previamente en otro tipo de evento
  IF EXISTS (
    SELECT 1
    FROM public.order_events e
    WHERE e.operation_key = v_op_key
      AND e.event_type <> 'created'
  ) THEN
    RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue utilizada en otro tipo de operación'
      USING ERRCODE = '22023';
  END IF;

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
    IF v_existing.prev_payload_hash IS NULL
       OR v_existing.prev_payload_hash IS DISTINCT FROM v_payload_hash THEN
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

  SELECT *
  INTO v_actor
  FROM private.resolve_admin_actor_identity(v_admin_id);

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

  v_user_id := private.parse_strict_uuid(p_payload, 'user_id', 'user_id del cliente', false);
  IF v_user_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), 'whatsapp');
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), 'convenir');
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := private.parse_strict_boolean(
    p_payload,
    'shipping_cost_pending',
    'shipping_cost_pending',
    false
  );
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE private.parse_strict_finite_numeric(
      p_payload,
      'shipping_cost',
      'costo de envío',
      0,
      999999.99,
      2,
      false,
      0
    )
  END;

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
    WHEN v_payment_method IN ('msi', 'clip_msi')
      THEN private.parse_strict_integer(p_payload, 'msi_months', 'plazo MSI', 3, 24, false)
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := private.parse_strict_finite_numeric(
    p_payload,
    'discount_amount',
    'descuento administrativo',
    0,
    9999999.99,
    2,
    false,
    0
  );
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  -- Validar líneas y adquirir bloqueos `FOR SHARE` ordenados sobre `assembly_quotes`
  SELECT *
  INTO v_prepared
  FROM private.validate_and_prepare_order_lines_v2(p_payload -> 'items', NULL);

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento (%) no puede superar el subtotal (%)',
      v_discount_amount, v_prepared.subtotal_mxn
      USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);
  IF v_total < 0 THEN
    RAISE EXCEPTION 'El total del pedido no puede ser negativo' USING ERRCODE = '22023';
  END IF;

  v_is_historical := private.parse_strict_boolean(
    p_payload,
    'is_historical_sale',
    'is_historical_sale',
    false
  );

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

  v_order_number := 'PCF-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.orders_number_seq')::text, 6, '0');

  PERFORM private.enter_order_rpc_context(v_admin_id, 'create_manual_order_atomic');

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
    )
    RETURNING id INTO v_order_item_id;

    IF (v_line ->> 'item_type') = 'assembly' THEN
      v_assembly_line_count := v_assembly_line_count + 1;

      SELECT s
      INTO v_snap
      FROM jsonb_array_elements(v_prepared.assembly_snapshots) AS s
      WHERE (s ->> 'sort_order')::integer = (v_line ->> 'sort_order')::integer
      LIMIT 1;

      IF v_snap IS NULL THEN
        RAISE EXCEPTION 'No se pudo construir el snapshot histórico para la línea de ensamble #%',
          (v_line ->> 'sort_order')::integer
          USING ERRCODE = '22023';
      END IF;

      -- 1) Registrar versión inmutable v1 en el libro append-only
      INSERT INTO public.order_assembly_snapshot_history (
        schema_version,
        order_id,
        line_identity_id,
        assembly_quote_id,
        version_number,
        previous_version_id,
        event_type,
        change_reason,
        quote_folio,
        quote_project_name,
        quote_customer_name,
        quote_customer_contact,
        quote_validity_days,
        quote_notes,
        quote_created_at,
        quote_updated_at,
        components,
        unit_cost_total_with_iva,
        quoted_gain_percent,
        quoted_unit_profit,
        quoted_unit_total,
        line_qty,
        agreed_unit_price,
        line_discount_amount,
        line_agreed_total,
        line_cost_total_with_iva,
        line_gross_profit,
        line_gross_margin_pct,
        captured_by,
        captured_by_name,
        captured_by_email
      )
      VALUES (
        2,
        v_order_id,
        v_order_item_id,
        (v_snap ->> 'assembly_quote_id')::uuid,
        1,
        NULL,
        'created',
        v_initial_reason,
        v_snap ->> 'quote_folio',
        v_snap ->> 'quote_project_name',
        v_snap ->> 'quote_customer_name',
        coalesce(v_snap ->> 'quote_customer_contact', ''),
        (v_snap ->> 'quote_validity_days')::integer,
        coalesce(v_snap ->> 'quote_notes', ''),
        (v_snap ->> 'quote_created_at')::timestamptz,
        (v_snap ->> 'quote_updated_at')::timestamptz,
        v_snap -> 'components',
        (v_snap ->> 'unit_cost_total_with_iva')::numeric,
        (v_snap ->> 'quoted_gain_percent')::numeric,
        (v_snap ->> 'quoted_unit_profit')::numeric,
        (v_snap ->> 'quoted_unit_total')::numeric,
        (v_snap ->> 'line_qty')::integer,
        (v_snap ->> 'agreed_unit_price')::numeric,
        (v_snap ->> 'line_discount_amount')::numeric,
        (v_snap ->> 'line_agreed_total')::numeric,
        (v_snap ->> 'line_cost_total_with_iva')::numeric,
        (v_snap ->> 'line_gross_profit')::numeric,
        CASE
          WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL
          ELSE (v_snap ->> 'line_gross_margin_pct')::numeric
        END,
        v_actor.actor_user_id,
        v_actor.actor_name,
        v_actor.actor_email
      )
      RETURNING id, captured_at INTO v_version_id, v_version_captured_at;

      v_history_inserted_count := v_history_inserted_count + 1;

      -- 2) Registrar evento append-only de creación
      INSERT INTO public.order_assembly_snapshot_events (
        order_id,
        line_identity_id,
        event_type,
        from_version_id,
        to_version_id,
        from_assembly_quote_id,
        to_assembly_quote_id,
        from_item_type,
        to_item_type,
        reason,
        actor_user_id,
        actor_name,
        actor_email,
        metadata
      )
      VALUES (
        v_order_id,
        v_order_item_id,
        'created',
        NULL,
        v_version_id,
        NULL,
        (v_snap ->> 'assembly_quote_id')::uuid,
        NULL,
        'assembly',
        v_initial_reason,
        v_actor.actor_user_id,
        v_actor.actor_name,
        v_actor.actor_email,
        jsonb_build_object(
          'version_number', 1,
          'quote_folio', v_snap ->> 'quote_folio',
          'line_qty', (v_snap ->> 'line_qty')::integer,
          'line_agreed_total', (v_snap ->> 'line_agreed_total')::numeric
        )
      );

      -- 3) Crear puntero vigente 1:1 en `order_assembly_snapshots`
      INSERT INTO public.order_assembly_snapshots (
        schema_version,
        order_id,
        order_item_id,
        order_item_type,
        assembly_quote_id,
        current_version_id,
        version_number,
        change_reason,
        quote_folio,
        quote_project_name,
        quote_customer_name,
        quote_customer_contact,
        quote_validity_days,
        quote_notes,
        quote_created_at,
        quote_updated_at,
        components,
        unit_cost_total_with_iva,
        quoted_gain_percent,
        quoted_unit_profit,
        quoted_unit_total,
        line_qty,
        agreed_unit_price,
        line_discount_amount,
        line_agreed_total,
        line_cost_total_with_iva,
        line_gross_profit,
        line_gross_margin_pct,
        captured_by,
        captured_by_name,
        captured_by_email,
        captured_at
      )
      VALUES (
        2,
        v_order_id,
        v_order_item_id,
        'assembly',
        (v_snap ->> 'assembly_quote_id')::uuid,
        v_version_id,
        1,
        v_initial_reason,
        v_snap ->> 'quote_folio',
        v_snap ->> 'quote_project_name',
        v_snap ->> 'quote_customer_name',
        coalesce(v_snap ->> 'quote_customer_contact', ''),
        (v_snap ->> 'quote_validity_days')::integer,
        coalesce(v_snap ->> 'quote_notes', ''),
        (v_snap ->> 'quote_created_at')::timestamptz,
        (v_snap ->> 'quote_updated_at')::timestamptz,
        v_snap -> 'components',
        (v_snap ->> 'unit_cost_total_with_iva')::numeric,
        (v_snap ->> 'quoted_gain_percent')::numeric,
        (v_snap ->> 'quoted_unit_profit')::numeric,
        (v_snap ->> 'quoted_unit_total')::numeric,
        (v_snap ->> 'line_qty')::integer,
        (v_snap ->> 'agreed_unit_price')::numeric,
        (v_snap ->> 'line_discount_amount')::numeric,
        (v_snap ->> 'line_agreed_total')::numeric,
        (v_snap ->> 'line_cost_total_with_iva')::numeric,
        (v_snap ->> 'line_gross_profit')::numeric,
        CASE
          WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL
          ELSE (v_snap ->> 'line_gross_margin_pct')::numeric
        END,
        v_actor.actor_user_id,
        v_actor.actor_name,
        v_actor.actor_email,
        v_version_captured_at
      );

      v_snapshot_inserted_count := v_snapshot_inserted_count + 1;
    END IF;
  END LOOP;

  -- Garantía de atomicidad: ningún pedido nuevo con ensambles puede crearse sin sus versiones y punteros
  IF v_assembly_line_count <> v_history_inserted_count
     OR v_assembly_line_count <> v_snapshot_inserted_count THEN
    RAISE EXCEPTION 'Incoherencia transaccional: se insertaron % líneas de ensamble, % versiones históricas y % punteros vigentes',
      v_assembly_line_count, v_history_inserted_count, v_snapshot_inserted_count
      USING ERRCODE = '22023';
  END IF;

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
  )
  RETURNING * INTO v_acc_row;

  -- Registrar versión inicial inmutable v1 del snapshot financiero/contable del pedido
  INSERT INTO public.order_accounting_history (
    order_id,
    version_number,
    previous_version_id,
    event_type,
    change_categories,
    rate_policy_applied,
    reason,
    previous_snapshot,
    new_snapshot,
    delta_summary,
    actor_user_id,
    actor_name,
    actor_email
  )
  VALUES (
    v_order_id,
    1,
    NULL,
    'created',
    ARRAY['commercial', 'financial']::text[],
    'initial_snapshot',
    v_initial_reason,
    NULL,
    private.build_order_accounting_snapshot_json(
      v_total,
      v_prepared.subtotal_mxn,
      v_discount_amount,
      v_shipping_cost,
      v_shipping_cost_pending,
      v_shipping_method,
      v_payment_method,
      v_payment_channel,
      v_msi_months,
      v_acc_row
    ),
    jsonb_build_object(
      'total_delta', v_total,
      'commission_delta', COALESCE(v_comm.commission_amount, 0),
      'estimated_net_delta', v_comm.estimated_net
    ),
    v_actor.actor_user_id,
    v_actor.actor_name,
    v_actor.actor_email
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
      'assembly_snapshots_created', v_snapshot_inserted_count,
      'assembly_versions_created', v_history_inserted_count,
      'accounting_version_created', 1,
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

-- -----------------------------------------------------------------------------
-- 9. Actualización atómica de `public.update_pending_manual_order_atomic`
--    Separación estricta en 3 categorías (operativa, comercial y financiera),
--    aislamiento operativo sin recálculos ni revalidación de tarifas actuales,
--    política explícita `keep_historical` vs `use_current` (sin sustitución
--    silenciosa), reconciliación in-place de `order_items.id`, versiones
--    append-only de ensambles y libro mayor inmutable `order_accounting_history`.
-- -----------------------------------------------------------------------------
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
  v_actor record;
  v_order record;
  v_existing_acc public.order_admin_accounting%ROWTYPE;
  v_updated_acc public.order_admin_accounting%ROWTYPE;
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
  v_frozen_comm record;
  v_modality_key text;
  v_prev_modality_key text;
  v_prev_channel text;
  v_line jsonb;
  v_snap jsonb;
  v_ps record;
  v_ss record;
  v_is_historical boolean := false;
  v_expected_updated_at timestamptz;
  v_confirm_commercial boolean := false;
  v_commercial_change_reason text;
  v_confirm_financial boolean := false;
  v_financial_change_reason text;
  v_rate_policy text := 'keep_historical';
  v_historical_rates_applicable boolean := true;
  v_has_operational_change boolean := false;
  v_has_commercial_change boolean := false;
  v_has_assembly_commercial_change boolean := false;
  v_has_financial_change boolean := false;
  v_is_purely_operational boolean := false;
  v_requires_current_tariff_validation boolean := false;
  v_requires_financial_confirmation boolean := false;
  v_change_categories text[] := ARRAY[]::text[];
  v_existing_item record;
  v_existing_snap record;
  v_removed_item record;
  v_last_hist record;
  v_last_acc_hist record;
  v_prev_version_id uuid;
  v_prev_quote_id uuid;
  v_next_version integer;
  v_new_version_id uuid;
  v_new_version_captured_at timestamptz;
  v_version_event_type text;
  v_line_id uuid;
  v_next_quote_id uuid;
  v_quote_replaced boolean := false;
  v_kept_item_ids uuid[] := ARRAY[]::uuid[];
  v_removed_any_count integer := 0;
  v_removed_assembly_count integer := 0;
  v_converted_assembly_count integer := 0;
  v_added_assembly_count integer := 0;
  v_updated_assembly_count integer := 0;
  v_refreshed_snapshot_count integer := 0;
  v_versions_created_count integer := 0;
  v_events_recorded_count integer := 0;
  v_item_is_commercial_change boolean := false;
  v_new_order_item_id uuid;
  v_new_line_cost numeric(12,2);
  v_new_line_profit numeric(12,2);
  v_new_line_margin numeric(16,4);
  v_missing_snapshots bigint := 0;
  v_has_existing_acc boolean := false;
  v_preserved_legacy_no_snap_item_ids uuid[] := ARRAY[]::uuid[];
  v_has_any_hist boolean := false;
  v_prev_acc_snapshot jsonb;
  v_new_acc_snapshot jsonb;
  v_next_acc_version integer;
  v_acc_event_type text;
  v_acc_reason text;
  v_acc_version_recorded integer := NULL;
  v_eff_base_fee numeric(10,6) := 0;
  v_eff_add_msi numeric(10,6) := 0;
  v_eff_fixed_fee numeric(10,2) := 0;
  v_eff_iva_pct numeric(10,6) := 0;
  v_eff_total_pct numeric(10,6) := 0;
  v_eff_comm_amount numeric(12,2) := 0;
  v_eff_est_net numeric(12,2) := 0;
  v_eff_orig_amount numeric(12,2) := 0;
  v_eff_agreed_amount numeric(12,2) := 0;
  v_eff_abs_mode text := 'pc_forever_100';
  v_eff_merch_pct numeric(5,2) := 100;
  v_eff_cust_pct numeric(5,2) := 0;
  v_eff_cust_abs numeric(12,2) := 0;
  v_eff_merch_abs numeric(12,2) := 0;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'El payload de edición del pedido debe ser un objeto JSON válido'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'Sólo se pueden editar artículos e importes de pedidos en estado pendiente (estado actual: %)',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_existing_acc
  FROM public.order_admin_accounting
  WHERE order_id = p_order_id
  FOR UPDATE;

  v_has_existing_acc := FOUND;

  IF nullif(btrim(coalesce(p_payload ->> 'expected_updated_at', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Se requiere expected_updated_at para guardar cambios con control de concurrencia'
      USING ERRCODE = '22023';
  END IF;
  v_expected_updated_at := (p_payload ->> 'expected_updated_at')::timestamptz;
  IF v_order.updated_at IS DISTINCT FROM v_expected_updated_at THEN
    RAISE EXCEPTION 'El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios'
      USING ERRCODE = '40001';
  END IF;

  -- Orden determinista global de bloqueos (Bloque 3.5.4-G):
  -- orders -> order_admin_accounting -> order_items (ORDER BY id ASC) -> assembly_quotes (FOR SHARE ORDER BY id ASC)
  PERFORM oi.id
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
  ORDER BY oi.id ASC
  FOR UPDATE;

  v_confirm_commercial := private.parse_strict_boolean(
    p_payload,
    'confirm_commercial_assembly_change',
    'confirm_commercial_assembly_change',
    false
  );
  v_commercial_change_reason := nullif(btrim(coalesce(p_payload ->> 'commercial_assembly_change_reason', '')), '');
  v_confirm_financial := private.parse_strict_boolean(
    p_payload,
    'confirm_financial_change',
    'confirm_financial_change',
    false
  );
  v_financial_change_reason := nullif(btrim(coalesce(p_payload ->> 'financial_change_reason', '')), '');
  v_rate_policy := coalesce(nullif(btrim(coalesce(p_payload ->> 'commission_rate_policy', '')), ''), 'keep_historical');

  IF v_rate_policy NOT IN ('keep_historical', 'use_current') THEN
    RAISE EXCEPTION 'Política de tarifas inválida ("%"). Valores permitidos: keep_historical o use_current',
      v_rate_policy
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_actor
  FROM private.resolve_admin_actor_identity(v_admin_id);

  -- Validaciones operativas obligatorias (se aplican siempre, incluso en ediciones puramente operativas)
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

  v_user_id := private.parse_strict_uuid(p_payload, 'user_id', 'user_id del cliente', false);
  IF v_user_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'El cliente registrado seleccionado no existe en el sistema' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_sales_channel := coalesce(nullif(btrim(p_payload ->> 'sales_channel'), ''), v_order.sales_channel);
  v_shipping_method := coalesce(nullif(btrim(p_payload ->> 'shipping_method'), ''), v_order.shipping_method);
  v_shipping_address := nullif(btrim(coalesce(p_payload ->> 'shipping_address', '')), '');
  v_shipping_postal_code := nullif(btrim(coalesce(p_payload ->> 'shipping_postal_code', '')), '');
  v_shipping_references := nullif(btrim(coalesce(p_payload ->> 'shipping_references', '')), '');
  v_shipping_carrier := nullif(btrim(coalesce(p_payload ->> 'shipping_carrier', '')), '');
  v_tracking_number := nullif(btrim(coalesce(p_payload ->> 'tracking_number', '')), '');
  v_shipping_cost_pending := private.parse_strict_boolean(
    p_payload,
    'shipping_cost_pending',
    'shipping_cost_pending',
    false
  );
  IF v_shipping_method = 'recoger_tienda' THEN
    v_shipping_cost_pending := false;
  END IF;
  v_shipping_cost := CASE
    WHEN v_shipping_cost_pending OR v_shipping_method = 'recoger_tienda' THEN 0
    ELSE private.parse_strict_finite_numeric(
      p_payload,
      'shipping_cost',
      'costo de envío',
      0,
      999999.99,
      2,
      false,
      0
    )
  END;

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
    WHEN v_payment_method IN ('msi', 'clip_msi')
      THEN private.parse_strict_integer(p_payload, 'msi_months', 'plazo MSI', 3, 24, false)
    ELSE NULL
  END;
  v_payment_reference := nullif(btrim(coalesce(p_payload ->> 'payment_reference', '')), '');
  v_notes := nullif(btrim(coalesce(p_payload ->> 'notes', '')), '');
  v_admin_notes := nullif(btrim(coalesce(p_payload ->> 'admin_notes', '')), '');

  v_discount_amount := private.parse_strict_finite_numeric(
    p_payload,
    'discount_amount',
    'descuento administrativo',
    0,
    9999999.99,
    2,
    false,
    0
  );
  v_discount_reason := nullif(btrim(coalesce(p_payload ->> 'discount_reason', '')), '');
  IF v_discount_amount > 0 AND v_discount_reason IS NULL THEN
    RAISE EXCEPTION 'Debes registrar el motivo del descuento administrativo' USING ERRCODE = '22023';
  END IF;

  -- Permitir conservar una cotización archivada únicamente en su línea original exacta
  -- `(order_item_id, assembly_quote_id)` de este pedido pendiente; jamás en líneas nuevas ni ajenas.
  SELECT *
  INTO v_prepared
  FROM private.validate_and_prepare_order_lines_v2(
    p_payload -> 'items',
    p_order_id
  );

  IF v_discount_amount > v_prepared.subtotal_mxn THEN
    RAISE EXCEPTION 'El descuento no puede superar el subtotal del pedido' USING ERRCODE = '22023';
  END IF;

  v_total := round(v_prepared.subtotal_mxn - v_discount_amount + v_shipping_cost, 2);
  v_is_historical := private.parse_strict_boolean(
    p_payload,
    'is_historical_sale',
    'is_historical_sale',
    false
  );

  -- ---------------------------------------------------------------------------
  -- Clasificación en 3 categorías: OPERATIVA, COMERCIAL y FINANCIERA
  -- ---------------------------------------------------------------------------
  v_has_operational_change :=
    v_user_id IS DISTINCT FROM v_order.user_id
    OR v_customer_name IS DISTINCT FROM v_order.customer_name
    OR v_customer_phone IS DISTINCT FROM v_order.customer_phone
    OR v_customer_email IS DISTINCT FROM v_order.customer_email
    OR v_sales_channel IS DISTINCT FROM v_order.sales_channel
    OR v_shipping_address IS DISTINCT FROM v_order.shipping_address
    OR v_shipping_postal_code IS DISTINCT FROM v_order.shipping_postal_code
    OR v_shipping_references IS DISTINCT FROM v_order.shipping_references
    OR v_shipping_carrier IS DISTINCT FROM v_order.shipping_carrier
    OR v_tracking_number IS DISTINCT FROM v_order.tracking_number
    OR v_payment_reference IS DISTINCT FROM v_order.payment_reference
    OR v_notes IS DISTINCT FROM v_order.notes
    OR v_admin_notes IS DISTINCT FROM v_existing_acc.admin_notes
    OR v_discount_reason IS DISTINCT FROM v_existing_acc.discount_reason;

  v_has_financial_change :=
    v_payment_method IS DISTINCT FROM v_order.payment_method
    OR v_msi_months IS DISTINCT FROM v_order.msi_months
    OR v_payment_channel IS DISTINCT FROM v_order.payment_channel
    OR v_shipping_method IS DISTINCT FROM v_order.shipping_method
    OR v_shipping_cost IS DISTINCT FROM round(coalesce(v_order.shipping_cost, 0), 2)
    OR v_shipping_cost_pending IS DISTINCT FROM coalesce(v_order.shipping_cost_pending, false)
    OR v_discount_amount IS DISTINCT FROM round(coalesce(v_order.discount_amount, 0), 2);

  -- Analizar cambios comerciales (tanto generales como de ensambles) antes de escribir
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    v_line_id := nullif(v_line ->> 'id', '')::uuid;

    IF v_line_id IS NOT NULL THEN
      SELECT *
      INTO v_existing_item
      FROM public.order_items oi
      WHERE oi.id = v_line_id
        AND oi.order_id = p_order_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'La línea % no pertenece al pedido pendiente %', v_line_id, p_order_id
          USING ERRCODE = '22023';
      END IF;

      IF v_line_id = ANY(v_kept_item_ids) THEN
        RAISE EXCEPTION 'Identificador de línea duplicado (%) al actualizar el pedido', v_line_id
          USING ERRCODE = '22023';
      END IF;
      v_kept_item_ids := array_append(v_kept_item_ids, v_line_id);

      IF v_existing_item.item_type IS DISTINCT FROM (v_line ->> 'item_type')
         OR v_existing_item.product_id IS DISTINCT FROM nullif(v_line ->> 'product_id', '')::uuid
         OR v_existing_item.service_id IS DISTINCT FROM nullif(v_line ->> 'service_id', '')::uuid
         OR v_existing_item.assembly_quote_id IS DISTINCT FROM nullif(v_line ->> 'assembly_quote_id', '')::uuid
         OR v_existing_item.qty IS DISTINCT FROM (v_line ->> 'qty')::integer
         OR round(v_existing_item.unit_price, 2) IS DISTINCT FROM round((v_line ->> 'unit_price')::numeric, 2)
         OR round(coalesce(v_existing_item.discount_amount, 0), 2) IS DISTINCT FROM round(coalesce((v_line ->> 'discount_amount')::numeric, 0), 2)
         OR coalesce((v_line ->> 'refresh_assembly_snapshot')::boolean, false)
         OR (v_existing_item.item_type IN ('manual', 'service') AND v_existing_item.name IS DISTINCT FROM (v_line ->> 'name')) THEN
        v_has_commercial_change := true;
      END IF;

      IF v_existing_item.notes IS DISTINCT FROM nullif(v_line ->> 'notes', '')
         OR v_existing_item.sort_order IS DISTINCT FROM (v_line ->> 'sort_order')::integer THEN
        v_has_operational_change := true;
      END IF;

      IF v_existing_item.item_type = 'assembly' OR (v_line ->> 'item_type') = 'assembly' THEN
        IF v_existing_item.item_type IS DISTINCT FROM (v_line ->> 'item_type')
           OR v_existing_item.assembly_quote_id IS DISTINCT FROM nullif(v_line ->> 'assembly_quote_id', '')::uuid
           OR v_existing_item.qty IS DISTINCT FROM (v_line ->> 'qty')::integer
           OR round(v_existing_item.unit_price, 2) IS DISTINCT FROM round((v_line ->> 'unit_price')::numeric, 2)
           OR round(coalesce(v_existing_item.discount_amount, 0), 2) IS DISTINCT FROM round(coalesce((v_line ->> 'discount_amount')::numeric, 0), 2)
           OR coalesce((v_line ->> 'refresh_assembly_snapshot')::boolean, false) THEN
          v_has_assembly_commercial_change := true;
        END IF;
      END IF;
    ELSE
      v_has_commercial_change := true;
      IF (v_line ->> 'item_type') = 'assembly' THEN
        v_has_assembly_commercial_change := true;
      END IF;
    END IF;
  END LOOP;

  -- Detectar eliminación de cualquier línea existente y de líneas de ensamble
  SELECT
    count(*),
    count(*) FILTER (WHERE oi.item_type = 'assembly')
  INTO v_removed_any_count, v_removed_assembly_count
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND NOT (oi.id = ANY(v_kept_item_ids));

  IF v_removed_any_count > 0 THEN
    v_has_commercial_change := true;
  END IF;
  IF v_removed_assembly_count > 0 THEN
    v_has_assembly_commercial_change := true;
  END IF;

  v_is_purely_operational :=
    NOT v_has_commercial_change
    AND NOT v_has_financial_change
    AND v_rate_policy = 'keep_historical';

  IF v_has_operational_change OR v_is_purely_operational THEN
    v_change_categories := array_append(v_change_categories, 'operational');
  END IF;
  IF v_has_commercial_change THEN
    v_change_categories := array_append(v_change_categories, 'commercial');
  END IF;
  IF v_has_financial_change OR v_rate_policy = 'use_current' THEN
    v_change_categories := array_append(v_change_categories, 'financial');
  END IF;

  -- ===========================================================================
  -- RUTA A: MODIFICACIÓN PURAMENTE OPERATIVA (Objetivos 2 y 3)
  --   - NO revalida formas de pago, MSI ni tarifas actuales
  --   - NO recalcula costos, precios, descuentos, comisiones, utilidades ni snapshots
  --   - Conserva intactos order_admin_accounting (tarifas/absorción/comisiones)
  --     y order_assembly_snapshots / order_assembly_snapshot_history
  -- ===========================================================================
  IF v_is_purely_operational THEN
    PERFORM private.enter_order_rpc_context(v_admin_id, 'update_pending_manual_order_atomic');

    UPDATE public.orders
    SET
      user_id = v_user_id,
      customer_name = v_customer_name,
      customer_email = v_customer_email,
      customer_phone = v_customer_phone,
      sales_channel = v_sales_channel,
      shipping_address = v_shipping_address,
      shipping_postal_code = v_shipping_postal_code,
      shipping_references = v_shipping_references,
      shipping_carrier = v_shipping_carrier,
      tracking_number = v_tracking_number,
      payment_reference = v_payment_reference,
      notes = v_notes
    WHERE id = p_order_id;

    -- Actualizar únicamente notas u orden operativo por línea si cambiaron (jamás importes
    -- ni líneas históricas incompletas de ensamble con assembly_quote_id IS NULL)
    FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
      v_line_id := nullif(v_line ->> 'id', '')::uuid;
      IF v_line_id IS NOT NULL THEN
        UPDATE public.order_items
        SET
          notes = nullif(v_line ->> 'notes', ''),
          sort_order = (v_line ->> 'sort_order')::integer
        WHERE id = v_line_id
          AND order_id = p_order_id
          AND NOT (item_type = 'assembly' AND assembly_quote_id IS NULL)
          AND (
            notes IS DISTINCT FROM nullif(v_line ->> 'notes', '')
            OR sort_order IS DISTINCT FROM (v_line ->> 'sort_order')::integer
          );
      END IF;
    END LOOP;

    -- Actualizar exclusivamente notas administrativas / motivo de descuento ya existente
    -- sin tocar tasas, comisiones, absorción ni neto estimado. Si el pedido es histórico y
    -- carece de `order_admin_accounting`, conservar esa ausencia sin fabricar registros en $0.00.
    IF v_has_existing_acc THEN
      UPDATE public.order_admin_accounting
      SET
        discount_reason = v_discount_reason,
        admin_notes = v_admin_notes
      WHERE order_id = p_order_id;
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
      'Modificación operativa guardada: costos, comisiones históricas y snapshots preservados sin recálculo.',
      jsonb_build_object(
        'previous_total', v_order.total,
        'new_total', v_order.total,
        'modality_key_snapshot', CASE WHEN v_has_existing_acc THEN v_existing_acc.modality_key_snapshot ELSE NULL END,
        'commission_absorption_mode', CASE WHEN v_has_existing_acc THEN v_existing_acc.commission_absorption_mode ELSE NULL END,
        'legacy_accounting_missing', NOT v_has_existing_acc,
        'edit_scope', 'operational',
        'change_categories', to_jsonb(v_change_categories),
        'commission_rate_policy', 'keep_historical',
        'recalculated_accounting', false,
        'revalidated_current_tariffs', false,
        'confirmed_commercial_assembly_change', false,
        'confirmed_financial_change', false
      )
    );

    RETURN jsonb_build_object(
      'ok', true,
      'order_id', p_order_id,
      'order_number', v_order.order_number,
      'status', 'pending',
      'total', v_order.total,
      'edit_scope', 'operational'
    );
  END IF;

  -- ===========================================================================
  -- RUTA B: MODIFICACIÓN COMERCIAL Y/O FINANCIERA (Objetivos 4..13 + Bloque E)
  -- ===========================================================================
  -- Bloquear modificaciones comerciales ambiguas sobre ensambles históricos sin snapshot
  -- financiero previo o sin `assembly_quote_id` válido (Hallazgo A-03: jamás fabricar
  -- snapshots retroactivos usando costos, componentes o precios vigentes).
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    v_line_id := nullif(v_line ->> 'id', '')::uuid;
    IF v_line_id IS NOT NULL THEN
      SELECT *
      INTO v_existing_item
      FROM public.order_items oi
      WHERE oi.id = v_line_id
        AND oi.order_id = p_order_id;

      IF FOUND AND v_existing_item.item_type = 'assembly' THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.order_assembly_snapshot_history h
          WHERE h.order_id = p_order_id
            AND h.line_identity_id = v_line_id
        )
        INTO v_has_any_hist;

        v_item_is_commercial_change :=
          v_existing_item.item_type IS DISTINCT FROM (v_line ->> 'item_type')
          OR v_existing_item.assembly_quote_id IS DISTINCT FROM nullif(v_line ->> 'assembly_quote_id', '')::uuid
          OR v_existing_item.qty IS DISTINCT FROM (v_line ->> 'qty')::integer
          OR round(v_existing_item.unit_price, 2) IS DISTINCT FROM round((v_line ->> 'unit_price')::numeric, 2)
          OR round(coalesce(v_existing_item.discount_amount, 0), 2) IS DISTINCT FROM round(coalesce((v_line ->> 'discount_amount')::numeric, 0), 2)
          OR coalesce((v_line ->> 'refresh_assembly_snapshot')::boolean, false);

        IF v_item_is_commercial_change AND (NOT v_has_any_hist OR v_existing_item.assembly_quote_id IS NULL) THEN
          RAISE EXCEPTION 'No se permite modificar comercialmente la línea histórica de ensamble "%" porque carece de snapshot financiero original o de una cotización válida (assembly_quote_id). Conserva las ediciones exclusivamente operativas o registra primero una reconstrucción histórica verificable.',
            v_existing_item.name
            USING ERRCODE = '22023';
        END IF;

        IF NOT v_item_is_commercial_change AND NOT v_has_any_hist THEN
          v_preserved_legacy_no_snap_item_ids := array_append(v_preserved_legacy_no_snap_item_ids, v_line_id);
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- También impedir retirar de forma ambigua una línea histórica de ensamble sin snapshot ni cotización válida
  FOR v_removed_item IN
    SELECT oi.id, oi.assembly_quote_id, oi.name
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'assembly'
      AND NOT (oi.id = ANY(v_kept_item_ids))
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM public.order_assembly_snapshot_history h
      WHERE h.order_id = p_order_id
        AND h.line_identity_id = v_removed_item.id
    )
    INTO v_has_any_hist;

    IF NOT v_has_any_hist OR v_removed_item.assembly_quote_id IS NULL THEN
      RAISE EXCEPTION 'No se permite retirar o alterar comercialmente la línea histórica de ensamble "%" porque carece de snapshot financiero original o de una cotización válida (assembly_quote_id). Conserva la referencia histórica o registra primero una reconstrucción verificable.',
        v_removed_item.name
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF NOT v_has_existing_acc THEN
    RAISE EXCEPTION 'Este pedido histórico carece de registro contable (order_admin_accounting); sólo se permiten consultas y modificaciones operativas seguras sin recalcular condiciones financieras.'
      USING ERRCODE = '22023';
  END IF;

  v_prev_modality_key := coalesce(
    v_existing_acc.modality_key_snapshot,
    private.resolve_order_modality_key(v_order.payment_method, v_order.msi_months)
  );
  v_modality_key := private.resolve_order_modality_key(v_payment_method, v_msi_months);
  v_prev_channel := coalesce(v_existing_acc.payment_channel_snapshot, v_order.payment_channel);

  -- Determinar aplicabilidad exacta de las tarifas históricas congeladas:
  --   1) Destino no comisionable (efectivo, transferencia, apartado, convenir) -> aplicable ($0)
  --   2) Misma modalidad comisionable y mismo canal de cobro -> aplicable (recalcula con tasas congeladas)
  --   3) Cambio a modalidad o canal comisionable distinto -> NO aplicable (jamás sustituir en silencio)
  v_historical_rates_applicable :=
    (v_modality_key IS NULL)
    OR (
      v_prev_modality_key IS NOT NULL
      AND v_modality_key = v_prev_modality_key
      AND v_payment_channel IS NOT DISTINCT FROM v_prev_channel
    );

  IF v_rate_policy = 'keep_historical' AND NOT v_historical_rates_applicable THEN
    RAISE EXCEPTION 'Las tarifas históricas del pedido (% / %) no son aplicables a la nueva modalidad o canal (% / %). Elige explícitamente aplicar tarifas vigentes y confirma el impacto económico.',
      coalesce(v_prev_modality_key, v_order.payment_method),
      coalesce(v_prev_channel, 'sin_canal'),
      coalesce(v_modality_key, v_payment_method),
      coalesce(v_payment_channel, 'sin_canal')
      USING ERRCODE = '22023';
  END IF;

  -- Validar confirmación y motivo comercial de ensambles (Bloque C intacto)
  IF v_has_assembly_commercial_change THEN
    IF NOT v_confirm_commercial THEN
      RAISE EXCEPTION 'Modificar ensambles, cantidades o precios acordados en un pedido pendiente requiere confirmación comercial expresa'
        USING ERRCODE = '22023';
    END IF;
    IF v_commercial_change_reason IS NULL
       OR length(v_commercial_change_reason) < 5
       OR length(v_commercial_change_reason) > 400 THEN
      RAISE EXCEPTION 'Modificar comercialmente ensambles en un pedido pendiente requiere registrar un motivo claro (entre 5 y 400 caracteres)'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Validar confirmación y motivo financiero expreso cuando haya cambio financiero,
  -- cambio de política de tarifas a `use_current`, o cambio de total por ajuste comercial
  v_requires_financial_confirmation :=
    v_has_financial_change
    OR v_rate_policy = 'use_current'
    OR (v_has_commercial_change AND v_total IS DISTINCT FROM v_order.total);

  IF v_requires_financial_confirmation THEN
    IF NOT v_confirm_financial THEN
      RAISE EXCEPTION 'Modificar condiciones financieras, tarifas o importes totales de un pedido pendiente requiere confirmación expresa tras revisar el impacto económico'
        USING ERRCODE = '22023';
    END IF;
    IF v_financial_change_reason IS NULL
       OR length(v_financial_change_reason) < 5
       OR length(v_financial_change_reason) > 400 THEN
      RAISE EXCEPTION 'Registrar un cambio financiero o de tarifas en un pedido pendiente requiere un motivo claro (entre 5 y 400 caracteres)'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Revalidar forma de pago / MSI vigentes ÚNICAMENTE si cambió la forma de pago/MSI
  -- o se optó explícitamente por aplicar tarifas vigentes (nunca en conservación histórica)
  v_requires_current_tariff_validation :=
    NOT v_is_historical
    AND (
      v_payment_method IS DISTINCT FROM v_order.payment_method
      OR v_msi_months IS DISTINCT FROM v_order.msi_months
      OR v_rate_policy = 'use_current'
    );

  IF v_requires_current_tariff_validation THEN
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

  -- Resolver cálculo de comisión según política explícita elegida (jamás sustitución silenciosa)
  IF v_rate_policy = 'keep_historical' THEN
    IF v_modality_key IS NULL THEN
      v_eff_base_fee := 0;
      v_eff_add_msi := 0;
      v_eff_fixed_fee := 0;
      v_eff_iva_pct := 0;
      v_eff_total_pct := 0;
      v_eff_comm_amount := 0;
      v_eff_est_net := v_total;
      v_eff_orig_amount := v_total;
      v_eff_agreed_amount := v_total;
      v_eff_abs_mode := 'pc_forever_100';
      v_eff_merch_pct := 100;
      v_eff_cust_pct := 0;
      v_eff_cust_abs := 0;
      v_eff_merch_abs := 0;
    ELSE
      SELECT *
      INTO v_frozen_comm
      FROM private.compute_commission_from_frozen_rates(
        v_total,
        v_existing_acc.payment_base_fee_pct,
        v_existing_acc.payment_additional_msi_pct,
        v_existing_acc.payment_fixed_fee_mxn,
        v_existing_acc.payment_fee_iva_pct,
        v_existing_acc.commission_absorption_mode,
        v_existing_acc.merchant_absorption_pct,
        v_existing_acc.customer_absorption_pct
      );
      v_eff_base_fee := v_frozen_comm.base_fee_pct;
      v_eff_add_msi := v_frozen_comm.additional_msi_pct;
      v_eff_fixed_fee := v_frozen_comm.fixed_fee_mxn;
      v_eff_iva_pct := v_frozen_comm.fee_iva_pct;
      v_eff_total_pct := v_frozen_comm.total_with_iva_pct;
      v_eff_comm_amount := COALESCE(v_frozen_comm.commission_amount, 0);
      v_eff_est_net := v_frozen_comm.estimated_net;
      v_eff_orig_amount := v_frozen_comm.original_amount;
      v_eff_agreed_amount := v_frozen_comm.agreed_final_amount;
      v_eff_abs_mode := v_frozen_comm.absorption_mode;
      v_eff_merch_pct := v_frozen_comm.merchant_absorption_pct;
      v_eff_cust_pct := v_frozen_comm.customer_absorption_pct;
      v_eff_cust_abs := v_frozen_comm.customer_absorbed_amount;
      v_eff_merch_abs := v_frozen_comm.merchant_absorbed_amount;
    END IF;
  ELSE
    -- Política explícita `use_current`: aplica tarifas actuales bajo el candado vigente Modo A
    SELECT * INTO v_comm FROM private.compute_order_internal_commission(
      v_total,
      v_payment_method,
      v_msi_months,
      v_payment_channel
    );
    v_eff_base_fee := v_comm.base_fee_pct;
    v_eff_add_msi := v_comm.additional_msi_pct;
    v_eff_fixed_fee := v_comm.fixed_fee_mxn;
    v_eff_iva_pct := v_comm.fee_iva_pct;
    v_eff_total_pct := v_comm.total_with_iva_pct;
    v_eff_comm_amount := COALESCE(v_comm.commission_amount, 0);
    v_eff_est_net := v_comm.estimated_net;
    v_eff_orig_amount := v_total;
    v_eff_agreed_amount := v_total;
    v_eff_abs_mode := 'pc_forever_100';
    v_eff_merch_pct := 100;
    v_eff_cust_pct := 0;
    v_eff_cust_abs := 0;
    v_eff_merch_abs := GREATEST(0, COALESCE(v_comm.commission_amount, 0));
  END IF;

  -- Capturar estado financiero ANTERIOR antes de ejecutar las mutaciones
  v_prev_acc_snapshot := private.build_order_accounting_snapshot_json(
    v_order.total,
    v_order.subtotal,
    v_order.discount_amount,
    v_order.shipping_cost,
    v_order.shipping_cost_pending,
    v_order.shipping_method,
    v_order.payment_method,
    v_order.payment_channel,
    v_order.msi_months,
    v_existing_acc
  );

  PERFORM private.enter_order_rpc_context(v_admin_id, 'update_pending_manual_order_atomic');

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

  -- Registrar evento inmutable `line_removed` para cada línea de ensamble retirada
  -- ANTES de quitar su puntero activo y su fila en `order_items`. Las versiones en
  -- `order_assembly_snapshot_history` jamás se eliminan y sobreviven al retiro.
  FOR v_removed_item IN
    SELECT oi.id, oi.assembly_quote_id, oi.name, oi.qty, oi.line_total
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'assembly'
      AND NOT (oi.id = ANY(v_kept_item_ids))
    ORDER BY oi.sort_order ASC, oi.id ASC
  LOOP
    SELECT h.id, h.assembly_quote_id, h.version_number
    INTO v_last_hist
    FROM public.order_assembly_snapshot_history h
    WHERE h.order_id = p_order_id
      AND h.line_identity_id = v_removed_item.id
    ORDER BY h.version_number DESC
    LIMIT 1;

    -- No fabricar historial retroactivo si era una línea heredada sin versiones previas
    IF FOUND THEN
      INSERT INTO public.order_assembly_snapshot_events (
        order_id,
        line_identity_id,
        event_type,
        from_version_id,
        to_version_id,
        from_assembly_quote_id,
        to_assembly_quote_id,
        from_item_type,
        to_item_type,
        reason,
        actor_user_id,
        actor_name,
        actor_email,
        metadata
      )
      VALUES (
        p_order_id,
        v_removed_item.id,
        'line_removed',
        v_last_hist.id,
        NULL,
        v_last_hist.assembly_quote_id,
        NULL,
        'assembly',
        NULL,
        v_commercial_change_reason,
        v_actor.actor_user_id,
        v_actor.actor_name,
        v_actor.actor_email,
        jsonb_build_object(
          'last_version_number', v_last_hist.version_number,
          'removed_line_name', v_removed_item.name,
          'removed_qty', v_removed_item.qty,
          'removed_line_total', v_removed_item.line_total
        )
      );
      v_events_recorded_count := v_events_recorded_count + 1;
    END IF;
  END LOOP;

  -- Eliminar únicamente los punteros activos de líneas removidas (el historial inmutable
  -- en `order_assembly_snapshot_history` permanece íntegro para siempre) y luego las líneas.
  DELETE FROM public.order_assembly_snapshots oas
  WHERE oas.order_id = p_order_id
    AND NOT (oas.order_item_id = ANY(v_kept_item_ids));

  DELETE FROM public.order_items oi
  WHERE oi.order_id = p_order_id
    AND NOT (oi.id = ANY(v_kept_item_ids));

  -- Reconciliar in-place cada línea conservando `order_items.id` y preservando todas las versiones
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_prepared.normalized_items) LOOP
    v_line_id := nullif(v_line ->> 'id', '')::uuid;

    IF v_line_id IS NOT NULL THEN
      SELECT *
      INTO v_existing_item
      FROM public.order_items oi
      WHERE oi.id = v_line_id
        AND oi.order_id = p_order_id;

      v_next_quote_id := nullif(v_line ->> 'assembly_quote_id', '')::uuid;
      v_quote_replaced :=
        v_existing_item.item_type = 'assembly'
        AND (v_line ->> 'item_type') = 'assembly'
        AND v_existing_item.assembly_quote_id IS DISTINCT FROM v_next_quote_id;

      -- Con la llave foránea compuesta `ON UPDATE RESTRICT ON DELETE RESTRICT`,
      -- eliminar el puntero vigente anterior ANTES de mutar `item_type` o `assembly_quote_id`
      -- en `order_items` (las versiones previas en `order_assembly_snapshot_history` quedan intactas).
      IF v_existing_item.item_type = 'assembly'
         AND ((v_line ->> 'item_type') <> 'assembly' OR v_quote_replaced) THEN
        DELETE FROM public.order_assembly_snapshots WHERE order_item_id = v_line_id;
        IF (v_line ->> 'item_type') <> 'assembly' THEN
          v_removed_assembly_count := v_removed_assembly_count + 1;
          v_converted_assembly_count := v_converted_assembly_count + 1;
        END IF;
      END IF;

      -- Conservar intacta cualquier línea histórica de ensamble con `assembly_quote_id IS NULL`
      -- que no fue modificada comercialmente (evita disparar la restricción NOT VALID en filas heredadas).
      IF v_existing_item.item_type = 'assembly' AND v_existing_item.assembly_quote_id IS NULL THEN
        CONTINUE;
      END IF;

      UPDATE public.order_items
      SET
        item_type = v_line ->> 'item_type',
        product_id = nullif(v_line ->> 'product_id', '')::uuid,
        service_id = nullif(v_line ->> 'service_id', '')::uuid,
        assembly_quote_id = v_next_quote_id,
        product_slug = nullif(v_line ->> 'product_slug', ''),
        sku = nullif(v_line ->> 'sku', ''),
        name = v_line ->> 'name',
        image_url = nullif(v_line ->> 'image_url', ''),
        inventory_mode_snapshot = nullif(v_line ->> 'inventory_mode_snapshot', ''),
        requires_sourcing = coalesce((v_line ->> 'requires_sourcing')::boolean, false),
        qty = (v_line ->> 'qty')::integer,
        unit_price = (v_line ->> 'unit_price')::numeric,
        discount_amount = (v_line ->> 'discount_amount')::numeric,
        line_total = (v_line ->> 'line_total')::numeric,
        notes = nullif(v_line ->> 'notes', ''),
        sort_order = (v_line ->> 'sort_order')::integer
      WHERE id = v_line_id
        AND order_id = p_order_id;

      -- Si una línea de ensamble fue convertida a otro tipo de artículo, conservar todo su historial
      -- y registrar el evento `line_converted` (sin fabricar versiones si no existía historial previo).
      IF v_existing_item.item_type = 'assembly' AND (v_line ->> 'item_type') <> 'assembly' THEN
        SELECT h.id, h.assembly_quote_id, h.version_number
        INTO v_last_hist
        FROM public.order_assembly_snapshot_history h
        WHERE h.order_id = p_order_id
          AND h.line_identity_id = v_line_id
        ORDER BY h.version_number DESC
        LIMIT 1;

        IF FOUND THEN
          INSERT INTO public.order_assembly_snapshot_events (
            order_id,
            line_identity_id,
            event_type,
            from_version_id,
            to_version_id,
            from_assembly_quote_id,
            to_assembly_quote_id,
            from_item_type,
            to_item_type,
            reason,
            actor_user_id,
            actor_name,
            actor_email,
            metadata
          )
          VALUES (
            p_order_id,
            v_line_id,
            'line_converted',
            v_last_hist.id,
            NULL,
            v_last_hist.assembly_quote_id,
            NULL,
            'assembly',
            v_line ->> 'item_type',
            v_commercial_change_reason,
            v_actor.actor_user_id,
            v_actor.actor_name,
            v_actor.actor_email,
            jsonb_build_object(
              'last_version_number', v_last_hist.version_number,
              'new_item_type', v_line ->> 'item_type',
              'new_line_name', v_line ->> 'name'
            )
          );
          v_events_recorded_count := v_events_recorded_count + 1;
        END IF;
      END IF;

      IF (v_line ->> 'item_type') = 'assembly' THEN
        v_item_is_commercial_change :=
          v_existing_item.item_type IS DISTINCT FROM 'assembly'
          OR v_existing_item.assembly_quote_id IS DISTINCT FROM v_next_quote_id
          OR v_existing_item.qty IS DISTINCT FROM (v_line ->> 'qty')::integer
          OR round(v_existing_item.unit_price, 2) IS DISTINCT FROM round((v_line ->> 'unit_price')::numeric, 2)
          OR round(coalesce(v_existing_item.discount_amount, 0), 2) IS DISTINCT FROM round(coalesce((v_line ->> 'discount_amount')::numeric, 0), 2)
          OR coalesce((v_line ->> 'refresh_assembly_snapshot')::boolean, false);

        -- En cambios puramente financieros sin alteración comercial del ensamble,
        -- las versiones históricas de ensambles y su puntero activo permanecen intactos.
        IF v_item_is_commercial_change THEN
          SELECT s
          INTO v_snap
          FROM jsonb_array_elements(v_prepared.assembly_snapshots) AS s
          WHERE (s ->> 'sort_order')::integer = (v_line ->> 'sort_order')::integer
          LIMIT 1;

          SELECT *
          INTO v_existing_snap
          FROM public.order_assembly_snapshots oas
          WHERE oas.order_item_id = v_line_id;

          SELECT *
          INTO v_last_hist
          FROM public.order_assembly_snapshot_history h
          WHERE h.order_id = p_order_id
            AND h.line_identity_id = v_line_id
          ORDER BY h.version_number DESC
          LIMIT 1;

          IF v_last_hist.id IS NULL THEN
            v_next_version := 1;
            v_prev_version_id := NULL;
            v_prev_quote_id := NULL;
            v_version_event_type := 'created';
          ELSE
            v_next_version := v_last_hist.version_number + 1;
            v_prev_version_id := v_last_hist.id;
            v_prev_quote_id := v_last_hist.assembly_quote_id;
            IF v_quote_replaced OR v_last_hist.assembly_quote_id IS DISTINCT FROM (v_snap ->> 'assembly_quote_id')::uuid THEN
              v_version_event_type := 'quote_substituted';
            ELSIF coalesce((v_line ->> 'refresh_assembly_snapshot')::boolean, false)
                  OR v_existing_item.item_type IS DISTINCT FROM 'assembly' THEN
              v_version_event_type := 'snapshot_refreshed';
            ELSE
              v_version_event_type := 'commercial_updated';
            END IF;
          END IF;

          IF v_version_event_type = 'commercial_updated' THEN
            v_new_line_cost := round((round(v_last_hist.unit_cost_total_with_iva * 100)::bigint * (v_line ->> 'qty')::integer) / 100.0, 2);
            v_new_line_profit := round((v_line ->> 'line_total')::numeric - v_new_line_cost, 2);
            v_new_line_margin := CASE
              WHEN (v_line ->> 'line_total')::numeric > 0
                THEN round((v_new_line_profit / (v_line ->> 'line_total')::numeric) * 100.0, 4)
              ELSE NULL
            END;

            INSERT INTO public.order_assembly_snapshot_history (
              schema_version, order_id, line_identity_id, assembly_quote_id,
              version_number, previous_version_id, event_type, change_reason,
              quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
              quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
              components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
              line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
              line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
              captured_by, captured_by_name, captured_by_email
            )
            VALUES (
              2, p_order_id, v_line_id, v_last_hist.assembly_quote_id,
              v_next_version, v_prev_version_id, 'commercial_updated', v_commercial_change_reason,
              v_last_hist.quote_folio, v_last_hist.quote_project_name, v_last_hist.quote_customer_name,
              v_last_hist.quote_customer_contact, v_last_hist.quote_validity_days, v_last_hist.quote_notes,
              v_last_hist.quote_created_at, v_last_hist.quote_updated_at, v_last_hist.components,
              v_last_hist.unit_cost_total_with_iva, v_last_hist.quoted_gain_percent,
              v_last_hist.quoted_unit_profit, v_last_hist.quoted_unit_total,
              (v_line ->> 'qty')::integer, (v_line ->> 'unit_price')::numeric,
              (v_line ->> 'discount_amount')::numeric, (v_line ->> 'line_total')::numeric,
              v_new_line_cost, v_new_line_profit, v_new_line_margin,
              v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email
            )
            RETURNING id, captured_at INTO v_new_version_id, v_new_version_captured_at;

            INSERT INTO public.order_assembly_snapshot_events (
              order_id, line_identity_id, event_type, from_version_id, to_version_id,
              from_assembly_quote_id, to_assembly_quote_id, from_item_type, to_item_type,
              reason, actor_user_id, actor_name, actor_email, metadata
            )
            VALUES (
              p_order_id, v_line_id, 'commercial_updated', v_prev_version_id, v_new_version_id,
              v_prev_quote_id, v_last_hist.assembly_quote_id, 'assembly', 'assembly',
              v_commercial_change_reason, v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email,
              jsonb_build_object(
                'from_version_number', v_last_hist.version_number,
                'to_version_number', v_next_version,
                'previous_qty', v_last_hist.line_qty,
                'new_qty', (v_line ->> 'qty')::integer,
                'previous_agreed_total', v_last_hist.line_agreed_total,
                'new_agreed_total', (v_line ->> 'line_total')::numeric
              )
            );

            IF v_existing_snap.id IS NULL THEN
              INSERT INTO public.order_assembly_snapshots (
                schema_version, order_id, order_item_id, order_item_type, assembly_quote_id,
                current_version_id, version_number, change_reason,
                quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
                quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
                components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
                line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
                line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
                captured_by, captured_by_name, captured_by_email, captured_at
              )
              VALUES (
                2, p_order_id, v_line_id, 'assembly', v_last_hist.assembly_quote_id,
                v_new_version_id, v_next_version, v_commercial_change_reason,
                v_last_hist.quote_folio, v_last_hist.quote_project_name, v_last_hist.quote_customer_name,
                v_last_hist.quote_customer_contact, v_last_hist.quote_validity_days, v_last_hist.quote_notes,
                v_last_hist.quote_created_at, v_last_hist.quote_updated_at, v_last_hist.components,
                v_last_hist.unit_cost_total_with_iva, v_last_hist.quoted_gain_percent,
                v_last_hist.quoted_unit_profit, v_last_hist.quoted_unit_total,
                (v_line ->> 'qty')::integer, (v_line ->> 'unit_price')::numeric,
                (v_line ->> 'discount_amount')::numeric, (v_line ->> 'line_total')::numeric,
                v_new_line_cost, v_new_line_profit, v_new_line_margin,
                v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email, v_new_version_captured_at
              );
            ELSE
              UPDATE public.order_assembly_snapshots
              SET
                current_version_id = v_new_version_id,
                version_number = v_next_version,
                change_reason = v_commercial_change_reason,
                line_qty = (v_line ->> 'qty')::integer,
                agreed_unit_price = (v_line ->> 'unit_price')::numeric,
                line_discount_amount = (v_line ->> 'discount_amount')::numeric,
                line_agreed_total = (v_line ->> 'line_total')::numeric,
                line_cost_total_with_iva = v_new_line_cost,
                line_gross_profit = v_new_line_profit,
                line_gross_margin_pct = v_new_line_margin,
                captured_by = v_actor.actor_user_id,
                captured_by_name = v_actor.actor_name,
                captured_by_email = v_actor.actor_email,
                captured_at = v_new_version_captured_at
              WHERE order_item_id = v_line_id;
            END IF;

            v_updated_assembly_count := v_updated_assembly_count + 1;
            v_versions_created_count := v_versions_created_count + 1;
            v_events_recorded_count := v_events_recorded_count + 1;
          ELSE
            INSERT INTO public.order_assembly_snapshot_history (
              schema_version, order_id, line_identity_id, assembly_quote_id,
              version_number, previous_version_id, event_type, change_reason,
              quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
              quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
              components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
              line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
              line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
              captured_by, captured_by_name, captured_by_email
            )
            VALUES (
              2, p_order_id, v_line_id, (v_snap ->> 'assembly_quote_id')::uuid,
              v_next_version, v_prev_version_id, v_version_event_type, v_commercial_change_reason,
              v_snap ->> 'quote_folio', v_snap ->> 'quote_project_name', v_snap ->> 'quote_customer_name',
              coalesce(v_snap ->> 'quote_customer_contact', ''), (v_snap ->> 'quote_validity_days')::integer,
              coalesce(v_snap ->> 'quote_notes', ''), (v_snap ->> 'quote_created_at')::timestamptz,
              (v_snap ->> 'quote_updated_at')::timestamptz, v_snap -> 'components',
              (v_snap ->> 'unit_cost_total_with_iva')::numeric, (v_snap ->> 'quoted_gain_percent')::numeric,
              (v_snap ->> 'quoted_unit_profit')::numeric, (v_snap ->> 'quoted_unit_total')::numeric,
              (v_snap ->> 'line_qty')::integer, (v_snap ->> 'agreed_unit_price')::numeric,
              (v_snap ->> 'line_discount_amount')::numeric, (v_snap ->> 'line_agreed_total')::numeric,
              (v_snap ->> 'line_cost_total_with_iva')::numeric, (v_snap ->> 'line_gross_profit')::numeric,
              CASE WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL ELSE (v_snap ->> 'line_gross_margin_pct')::numeric END,
              v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email
            )
            RETURNING id, captured_at INTO v_new_version_id, v_new_version_captured_at;

            INSERT INTO public.order_assembly_snapshot_events (
              order_id, line_identity_id, event_type, from_version_id, to_version_id,
              from_assembly_quote_id, to_assembly_quote_id, from_item_type, to_item_type,
              reason, actor_user_id, actor_name, actor_email, metadata
            )
            VALUES (
              p_order_id,
              v_line_id,
              v_version_event_type,
              v_prev_version_id,
              v_new_version_id,
              v_prev_quote_id,
              (v_snap ->> 'assembly_quote_id')::uuid,
              CASE WHEN v_version_event_type = 'created' THEN v_existing_item.item_type ELSE 'assembly' END,
              'assembly',
              v_commercial_change_reason,
              v_actor.actor_user_id,
              v_actor.actor_name,
              v_actor.actor_email,
              jsonb_build_object(
                'from_version_number', v_last_hist.version_number,
                'to_version_number', v_next_version,
                'quote_folio', v_snap ->> 'quote_folio',
                'line_agreed_total', (v_snap ->> 'line_agreed_total')::numeric
              )
            );

            IF v_existing_snap.id IS NULL THEN
              INSERT INTO public.order_assembly_snapshots (
                schema_version, order_id, order_item_id, order_item_type, assembly_quote_id,
                current_version_id, version_number, change_reason,
                quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
                quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
                components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
                line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
                line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
                captured_by, captured_by_name, captured_by_email, captured_at
              )
              VALUES (
                2, p_order_id, v_line_id, 'assembly', (v_snap ->> 'assembly_quote_id')::uuid,
                v_new_version_id, v_next_version, v_commercial_change_reason,
                v_snap ->> 'quote_folio', v_snap ->> 'quote_project_name', v_snap ->> 'quote_customer_name',
                coalesce(v_snap ->> 'quote_customer_contact', ''), (v_snap ->> 'quote_validity_days')::integer,
                coalesce(v_snap ->> 'quote_notes', ''), (v_snap ->> 'quote_created_at')::timestamptz,
                (v_snap ->> 'quote_updated_at')::timestamptz, v_snap -> 'components',
                (v_snap ->> 'unit_cost_total_with_iva')::numeric, (v_snap ->> 'quoted_gain_percent')::numeric,
                (v_snap ->> 'quoted_unit_profit')::numeric, (v_snap ->> 'quoted_unit_total')::numeric,
                (v_snap ->> 'line_qty')::integer, (v_snap ->> 'agreed_unit_price')::numeric,
                (v_snap ->> 'line_discount_amount')::numeric, (v_snap ->> 'line_agreed_total')::numeric,
                (v_snap ->> 'line_cost_total_with_iva')::numeric, (v_snap ->> 'line_gross_profit')::numeric,
                CASE WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL ELSE (v_snap ->> 'line_gross_margin_pct')::numeric END,
                v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email, v_new_version_captured_at
              );
            ELSE
              UPDATE public.order_assembly_snapshots
              SET
                current_version_id = v_new_version_id,
                version_number = v_next_version,
                change_reason = v_commercial_change_reason,
                quote_folio = v_snap ->> 'quote_folio',
                quote_project_name = v_snap ->> 'quote_project_name',
                quote_customer_name = v_snap ->> 'quote_customer_name',
                quote_customer_contact = coalesce(v_snap ->> 'quote_customer_contact', ''),
                quote_validity_days = (v_snap ->> 'quote_validity_days')::integer,
                quote_notes = coalesce(v_snap ->> 'quote_notes', ''),
                quote_created_at = (v_snap ->> 'quote_created_at')::timestamptz,
                quote_updated_at = (v_snap ->> 'quote_updated_at')::timestamptz,
                components = v_snap -> 'components',
                unit_cost_total_with_iva = (v_snap ->> 'unit_cost_total_with_iva')::numeric,
                quoted_gain_percent = (v_snap ->> 'quoted_gain_percent')::numeric,
                quoted_unit_profit = (v_snap ->> 'quoted_unit_profit')::numeric,
                quoted_unit_total = (v_snap ->> 'quoted_unit_total')::numeric,
                line_qty = (v_snap ->> 'line_qty')::integer,
                agreed_unit_price = (v_snap ->> 'agreed_unit_price')::numeric,
                line_discount_amount = (v_snap ->> 'line_discount_amount')::numeric,
                line_agreed_total = (v_snap ->> 'line_agreed_total')::numeric,
                line_cost_total_with_iva = (v_snap ->> 'line_cost_total_with_iva')::numeric,
                line_gross_profit = (v_snap ->> 'line_gross_profit')::numeric,
                line_gross_margin_pct = CASE WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL ELSE (v_snap ->> 'line_gross_margin_pct')::numeric END,
                captured_by = v_actor.actor_user_id,
                captured_by_name = v_actor.actor_name,
                captured_by_email = v_actor.actor_email,
                captured_at = v_new_version_captured_at
              WHERE order_item_id = v_line_id;
            END IF;

            IF v_version_event_type IN ('quote_substituted', 'snapshot_refreshed') THEN
              v_refreshed_snapshot_count := v_refreshed_snapshot_count + 1;
            ELSE
              v_added_assembly_count := v_added_assembly_count + 1;
            END IF;
            v_versions_created_count := v_versions_created_count + 1;
            v_events_recorded_count := v_events_recorded_count + 1;
          END IF;
        END IF;
      END IF;
    ELSE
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
      )
      RETURNING id INTO v_new_order_item_id;

      IF (v_line ->> 'item_type') = 'assembly' THEN
        SELECT s
        INTO v_snap
        FROM jsonb_array_elements(v_prepared.assembly_snapshots) AS s
        WHERE (s ->> 'sort_order')::integer = (v_line ->> 'sort_order')::integer
        LIMIT 1;

        INSERT INTO public.order_assembly_snapshot_history (
          schema_version, order_id, line_identity_id, assembly_quote_id,
          version_number, previous_version_id, event_type, change_reason,
          quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
          quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
          components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
          line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
          line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
          captured_by, captured_by_name, captured_by_email
        )
        VALUES (
          2, p_order_id, v_new_order_item_id, (v_snap ->> 'assembly_quote_id')::uuid,
          1, NULL, 'created', v_commercial_change_reason,
          v_snap ->> 'quote_folio', v_snap ->> 'quote_project_name', v_snap ->> 'quote_customer_name',
          coalesce(v_snap ->> 'quote_customer_contact', ''), (v_snap ->> 'quote_validity_days')::integer,
          coalesce(v_snap ->> 'quote_notes', ''), (v_snap ->> 'quote_created_at')::timestamptz,
          (v_snap ->> 'quote_updated_at')::timestamptz, v_snap -> 'components',
          (v_snap ->> 'unit_cost_total_with_iva')::numeric, (v_snap ->> 'quoted_gain_percent')::numeric,
          (v_snap ->> 'quoted_unit_profit')::numeric, (v_snap ->> 'quoted_unit_total')::numeric,
          (v_snap ->> 'line_qty')::integer, (v_snap ->> 'agreed_unit_price')::numeric,
          (v_snap ->> 'line_discount_amount')::numeric, (v_snap ->> 'line_agreed_total')::numeric,
          (v_snap ->> 'line_cost_total_with_iva')::numeric, (v_snap ->> 'line_gross_profit')::numeric,
          CASE WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL ELSE (v_snap ->> 'line_gross_margin_pct')::numeric END,
          v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email
        )
        RETURNING id, captured_at INTO v_new_version_id, v_new_version_captured_at;

        INSERT INTO public.order_assembly_snapshot_events (
          order_id, line_identity_id, event_type, from_version_id, to_version_id,
          from_assembly_quote_id, to_assembly_quote_id, from_item_type, to_item_type,
          reason, actor_user_id, actor_name, actor_email, metadata
        )
        VALUES (
          p_order_id, v_new_order_item_id, 'created', NULL, v_new_version_id,
          NULL, (v_snap ->> 'assembly_quote_id')::uuid, NULL, 'assembly',
          v_commercial_change_reason, v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email,
          jsonb_build_object(
            'version_number', 1,
            'quote_folio', v_snap ->> 'quote_folio',
            'line_qty', (v_snap ->> 'line_qty')::integer,
            'line_agreed_total', (v_snap ->> 'line_agreed_total')::numeric
          )
        );

        INSERT INTO public.order_assembly_snapshots (
          schema_version, order_id, order_item_id, order_item_type, assembly_quote_id,
          current_version_id, version_number, change_reason,
          quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
          quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
          components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
          line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
          line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
          captured_by, captured_by_name, captured_by_email, captured_at
        )
        VALUES (
          2, p_order_id, v_new_order_item_id, 'assembly', (v_snap ->> 'assembly_quote_id')::uuid,
          v_new_version_id, 1, v_commercial_change_reason,
          v_snap ->> 'quote_folio', v_snap ->> 'quote_project_name', v_snap ->> 'quote_customer_name',
          coalesce(v_snap ->> 'quote_customer_contact', ''), (v_snap ->> 'quote_validity_days')::integer,
          coalesce(v_snap ->> 'quote_notes', ''), (v_snap ->> 'quote_created_at')::timestamptz,
          (v_snap ->> 'quote_updated_at')::timestamptz, v_snap -> 'components',
          (v_snap ->> 'unit_cost_total_with_iva')::numeric, (v_snap ->> 'quoted_gain_percent')::numeric,
          (v_snap ->> 'quoted_unit_profit')::numeric, (v_snap ->> 'quoted_unit_total')::numeric,
          (v_snap ->> 'line_qty')::integer, (v_snap ->> 'agreed_unit_price')::numeric,
          (v_snap ->> 'line_discount_amount')::numeric, (v_snap ->> 'line_agreed_total')::numeric,
          (v_snap ->> 'line_cost_total_with_iva')::numeric, (v_snap ->> 'line_gross_profit')::numeric,
          CASE WHEN nullif(v_snap ->> 'line_gross_margin_pct', '') IS NULL THEN NULL ELSE (v_snap ->> 'line_gross_margin_pct')::numeric END,
          v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email, v_new_version_captured_at
        );

        v_added_assembly_count := v_added_assembly_count + 1;
        v_versions_created_count := v_versions_created_count + 1;
        v_events_recorded_count := v_events_recorded_count + 1;
      END IF;
    END IF;
  END LOOP;

  -- Verificar que toda línea activa de ensamble nueva o con historial tenga su puntero vigente coherente
  -- (sin exigir ni fabricar snapshots sintéticos en líneas heredadas previas no alteradas).
  SELECT count(*)
  INTO v_missing_snapshots
  FROM public.order_items oi
  LEFT JOIN public.order_assembly_snapshots oas ON oas.order_item_id = oi.id
  WHERE oi.order_id = p_order_id
    AND oi.item_type = 'assembly'
    AND oas.id IS NULL
    AND NOT (oi.id = ANY(v_preserved_legacy_no_snap_item_ids));

  IF v_missing_snapshots > 0 THEN
    RAISE EXCEPTION 'Incoherencia transaccional: % líneas de ensamble quedaron sin snapshot histórico vigente',
      v_missing_snapshots
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.order_admin_accounting
  SET
    discount_reason = v_discount_reason,
    admin_notes = v_admin_notes,
    payment_base_fee_pct = v_eff_base_fee,
    payment_additional_msi_pct = v_eff_add_msi,
    payment_fixed_fee_mxn = v_eff_fixed_fee,
    payment_fee_iva_pct = v_eff_iva_pct,
    payment_channel_snapshot = v_payment_channel,
    internal_commission_pct = v_eff_total_pct,
    internal_commission_amount = v_eff_comm_amount,
    estimated_net_amount = v_eff_est_net,
    modality_key_snapshot = v_modality_key,
    original_amount = v_eff_orig_amount,
    agreed_final_amount = v_eff_agreed_amount,
    commission_absorption_mode = v_eff_abs_mode,
    merchant_absorption_pct = v_eff_merch_pct,
    customer_absorption_pct = v_eff_cust_pct,
    customer_absorbed_commission_amount = v_eff_cust_abs,
    merchant_absorbed_commission_amount = v_eff_merch_abs
  WHERE order_id = p_order_id
  RETURNING * INTO v_updated_acc;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Registrar snapshot financiero anterior y posterior en el historial privado inmutable
  v_new_acc_snapshot := private.build_order_accounting_snapshot_json(
    v_total,
    v_prepared.subtotal_mxn,
    v_discount_amount,
    v_shipping_cost,
    v_shipping_cost_pending,
    v_shipping_method,
    v_payment_method,
    v_payment_channel,
    v_msi_months,
    v_updated_acc
  );

  SELECT h.id, h.version_number
  INTO v_last_acc_hist
  FROM public.order_accounting_history h
  WHERE h.order_id = p_order_id
  ORDER BY h.version_number DESC
  LIMIT 1;

  IF NOT FOUND THEN
    v_next_acc_version := 1;
    v_prev_version_id := NULL;
  ELSE
    v_next_acc_version := v_last_acc_hist.version_number + 1;
    v_prev_version_id := v_last_acc_hist.id;
  END IF;

  v_acc_event_type := CASE
    WHEN v_has_commercial_change AND (v_has_financial_change OR v_rate_policy = 'use_current')
      THEN 'commercial_and_financial_updated'
    WHEN v_has_financial_change OR v_rate_policy = 'use_current'
      THEN 'financial_updated'
    ELSE 'commercial_updated'
  END;

  v_acc_reason := coalesce(
    v_financial_change_reason,
    v_commercial_change_reason,
    'Ajuste comercial en artículos sin cambio de total del pedido pendiente'
  );

  INSERT INTO public.order_accounting_history (
    order_id,
    version_number,
    previous_version_id,
    event_type,
    change_categories,
    rate_policy_applied,
    reason,
    previous_snapshot,
    new_snapshot,
    delta_summary,
    actor_user_id,
    actor_name,
    actor_email
  )
  VALUES (
    p_order_id,
    v_next_acc_version,
    v_prev_version_id,
    v_acc_event_type,
    v_change_categories,
    v_rate_policy,
    v_acc_reason,
    v_prev_acc_snapshot,
    v_new_acc_snapshot,
    jsonb_build_object(
      'total_delta', round(v_total - v_order.total, 2),
      'commission_delta', round(v_eff_comm_amount - coalesce(v_existing_acc.internal_commission_amount, 0), 2),
      'estimated_net_delta', round(v_eff_est_net - coalesce(v_existing_acc.estimated_net_amount, 0), 2),
      'rate_policy_applied', v_rate_policy
    ),
    v_actor.actor_user_id,
    v_actor.actor_name,
    v_actor.actor_email
  );
  v_acc_version_recorded := v_next_acc_version;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, summary, metadata
  )
  VALUES (
    p_order_id,
    'edited',
    'pending',
    'pending',
    v_admin_id,
    CASE
      WHEN v_has_assembly_commercial_change AND (v_has_financial_change OR v_rate_policy = 'use_current')
        THEN 'Pedido pendiente editado con confirmación comercial en ensambles y confirmación financiera expresa.'
      WHEN v_has_assembly_commercial_change
        THEN 'Pedido pendiente editado con confirmación comercial expresa sobre ensambles.'
      WHEN v_has_financial_change OR v_rate_policy = 'use_current'
        THEN 'Pedido pendiente editado con confirmación financiera expresa (historial de tarifas registrado).'
      ELSE 'Pedido pendiente editado en artículos (snapshots y tarifas históricas protegidos).'
    END,
    jsonb_build_object(
      'previous_total', v_order.total,
      'new_total', v_total,
      'previous_internal_commission_amount', v_existing_acc.internal_commission_amount,
      'new_internal_commission_amount', v_eff_comm_amount,
      'previous_estimated_net_amount', v_existing_acc.estimated_net_amount,
      'new_estimated_net_amount', v_eff_est_net,
      'modality_key_snapshot', v_modality_key,
      'commission_absorption_mode', v_eff_abs_mode,
      'commission_rate_policy', v_rate_policy,
      'is_historical_sale', v_is_historical,
      'edit_scope', CASE
        WHEN v_has_assembly_commercial_change THEN 'commercial_express'
        WHEN v_has_financial_change OR v_rate_policy = 'use_current' THEN 'financial_express'
        ELSE 'commercial_general'
      END,
      'change_categories', to_jsonb(v_change_categories),
      'confirmed_commercial_assembly_change', v_has_assembly_commercial_change,
      'commercial_assembly_change_reason', v_commercial_change_reason,
      'confirmed_financial_change', v_requires_financial_confirmation,
      'financial_change_reason', v_financial_change_reason,
      'accounting_version_recorded', v_acc_version_recorded,
      'added_assembly_lines', v_added_assembly_count,
      'removed_assembly_lines', v_removed_assembly_count,
      'converted_assembly_lines', v_converted_assembly_count,
      'updated_assembly_lines', v_updated_assembly_count,
      'refreshed_assembly_snapshots', v_refreshed_snapshot_count,
      'assembly_versions_created', v_versions_created_count,
      'assembly_events_recorded', v_events_recorded_count
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'status', 'pending',
    'total', v_total,
    'accounting_version_recorded', v_acc_version_recorded
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9B. Actualización atómica de `public.update_order_operational_fields_atomic`
--     Preserva intactos los snapshots históricos de comisiones estimadas y
--     registra la conciliación administrativa en `public.order_accounting_history`
--     sin alterar importes al cliente ni permitir mutaciones fuera de conciliación.
-- -----------------------------------------------------------------------------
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
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_actor record;
  v_order record;
  v_existing_acc public.order_admin_accounting%ROWTYPE;
  v_updated_acc public.order_admin_accounting%ROWTYPE;
  v_actual_comm numeric(12,2) := NULL;
  v_actual_net numeric(12,2) := NULL;
  v_has_reconciliation boolean := (p_actual_commission_amount IS NOT NULL OR p_actual_net_amount IS NOT NULL);
  v_reconciled_at timestamptz := NULL;
  v_prev_acc_snapshot jsonb;
  v_new_acc_snapshot jsonb;
  v_last_acc_hist record;
  v_next_acc_version integer;
  v_prev_version_id uuid;
  v_has_existing_acc boolean := false;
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

  SELECT *
  INTO v_existing_acc
  FROM public.order_admin_accounting
  WHERE order_id = p_order_id
  FOR UPDATE;

  v_has_existing_acc := FOUND;

  IF v_has_reconciliation AND NOT v_has_existing_acc THEN
    RAISE EXCEPTION 'Este pedido histórico carece de registro contable original (order_admin_accounting); no puede conciliarse sin fabricar tarifas inexistentes.'
      USING ERRCODE = '22023';
  END IF;

  IF v_has_reconciliation THEN
    IF v_order.status = 'pending' THEN
      RAISE EXCEPTION 'La conciliación de comisión real sólo puede registrarse después de confirmar el pago del pedido'
        USING ERRCODE = '22023';
    END IF;

    IF p_actual_commission_amount IS NOT NULL THEN
      IF NOT private.is_finite_numeric(p_actual_commission_amount) THEN
        RAISE EXCEPTION 'La comisión real confirmada debe ser un número finito válido'
          USING ERRCODE = '22023';
      END IF;
      v_actual_comm := round(p_actual_commission_amount, 2);
      IF v_actual_comm < 0 OR v_actual_comm > 9999999.99 THEN
        RAISE EXCEPTION 'La comisión real confirmada debe ser mayor o igual a 0 y estar dentro del rango permitido'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    IF p_actual_net_amount IS NOT NULL THEN
      IF NOT private.is_finite_numeric(p_actual_net_amount) THEN
        RAISE EXCEPTION 'El neto real confirmado debe ser un número finito válido'
          USING ERRCODE = '22023';
      END IF;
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

  IF v_has_existing_acc THEN
    v_prev_acc_snapshot := private.build_order_accounting_snapshot_json(
      v_order.total,
      v_order.subtotal,
      v_order.discount_amount,
      v_order.shipping_cost,
      v_order.shipping_cost_pending,
      v_order.shipping_method,
      v_order.payment_method,
      v_order.payment_channel,
      v_order.msi_months,
      v_existing_acc
    );
  END IF;

  PERFORM private.enter_order_rpc_context(v_admin_id, 'update_order_operational_fields_atomic');

  UPDATE public.orders
  SET
    shipping_carrier = nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
    tracking_number = nullif(btrim(coalesce(p_tracking_number, '')), ''),
    payment_reference = nullif(btrim(coalesce(p_payment_reference, '')), ''),
    notes = nullif(btrim(coalesce(p_notes, '')), '')
  WHERE id = p_order_id;

  IF v_has_existing_acc THEN
    UPDATE public.order_admin_accounting
    SET
      admin_notes = nullif(btrim(coalesce(p_admin_notes, '')), ''),
      actual_commission_amount = CASE WHEN v_has_reconciliation THEN v_actual_comm ELSE actual_commission_amount END,
      actual_net_amount = CASE WHEN v_has_reconciliation THEN v_actual_net ELSE actual_net_amount END,
      commission_reconciled_at = CASE WHEN v_has_reconciliation THEN v_reconciled_at ELSE commission_reconciled_at END
    WHERE order_id = p_order_id
    RETURNING * INTO v_updated_acc;
  END IF;

  IF v_has_reconciliation AND v_has_existing_acc THEN
    SELECT *
    INTO v_actor
    FROM private.resolve_admin_actor_identity(v_admin_id);

    v_new_acc_snapshot := private.build_order_accounting_snapshot_json(
      v_order.total,
      v_order.subtotal,
      v_order.discount_amount,
      v_order.shipping_cost,
      v_order.shipping_cost_pending,
      v_order.shipping_method,
      v_order.payment_method,
      v_order.payment_channel,
      v_order.msi_months,
      v_updated_acc
    );

    SELECT h.id, h.version_number
    INTO v_last_acc_hist
    FROM public.order_accounting_history h
    WHERE h.order_id = p_order_id
    ORDER BY h.version_number DESC
    LIMIT 1;

    IF NOT FOUND THEN
      v_next_acc_version := 1;
      v_prev_version_id := NULL;
    ELSE
      v_next_acc_version := v_last_acc_hist.version_number + 1;
      v_prev_version_id := v_last_acc_hist.id;
    END IF;

    INSERT INTO public.order_accounting_history (
      order_id,
      version_number,
      previous_version_id,
      event_type,
      change_categories,
      rate_policy_applied,
      reason,
      previous_snapshot,
      new_snapshot,
      delta_summary,
      actor_user_id,
      actor_name,
      actor_email
    )
    VALUES (
      p_order_id,
      v_next_acc_version,
      v_prev_version_id,
      'reconciled',
      ARRAY['reconciliation']::text[],
      'reconciliation_only',
      'Conciliación administrativa de comisión real e ingreso neto confirmado',
      v_prev_acc_snapshot,
      v_new_acc_snapshot,
      jsonb_build_object(
        'estimated_vs_actual_commission_delta', round(v_actual_comm - coalesce(v_existing_acc.internal_commission_amount, 0), 2),
        'estimated_vs_actual_net_delta', round(v_actual_net - coalesce(v_existing_acc.estimated_net_amount, 0), 2),
        'actual_commission_amount', v_actual_comm,
        'actual_net_amount', v_actual_net
      ),
      v_actor.actor_user_id,
      v_actor.actor_name,
      v_actor.actor_email
    );
  END IF;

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
        'Datos operativos y conciliación de comisión real actualizados (sin modificar el total del cliente ni las tasas históricas).'
      ELSE
        'Datos operativos del pedido actualizados (guía, paquetería, referencia u observaciones).'
    END,
    jsonb_build_object(
      'shipping_carrier', nullif(btrim(coalesce(p_shipping_carrier, '')), ''),
      'tracking_number', nullif(btrim(coalesce(p_tracking_number, '')), ''),
      'payment_reference', nullif(btrim(coalesce(p_payment_reference, '')), ''),
      'actual_commission_amount', v_actual_comm,
      'actual_net_amount', v_actual_net,
      'reconciliation_recorded', v_has_reconciliation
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
-- 9C. Endurecimiento de concurrencia, bloqueos deterministas, contexto firmado
--     e idempotencia con validación de contenido en confirm/cancel/transition
--     (Bloque 3.5.4-G — aditivo en Migración 08 sin alterar Migraciones 01..07)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_manual_order_payment_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_payment_reference text DEFAULT NULL,
  p_admin_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_payment_ref text := nullif(btrim(coalesce(p_payment_reference, '')), '');
  v_admin_notes text := nullif(btrim(coalesce(p_admin_notes, '')), '');
  v_payload_hash text;
  v_prev_event record;
  v_order record;
  v_acc record;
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

  v_payload_hash := md5(
    jsonb_build_object(
      'order_id', p_order_id,
      'payment_reference', v_payment_ref,
      'admin_notes', v_admin_notes
    )::text
  );

  -- Nivel 1: serializar por clave de operación antes de bloquear filas de negocio
  PERFORM pg_advisory_xact_lock(hashtext('pcforever:order_op:' || v_op_key));

  -- Verificar idempotencia global por operation_key (rechaza reutilización en otro pedido, evento o parámetros)
  SELECT e.order_id, e.event_type, e.metadata
  INTO v_prev_event
  FROM public.order_events e
  WHERE e.operation_key = v_op_key
  LIMIT 1;

  IF FOUND THEN
    IF v_prev_event.order_id IS DISTINCT FROM p_order_id
       OR v_prev_event.event_type IS DISTINCT FROM 'payment_confirmed'
       OR (
         (v_prev_event.metadata ->> 'payload_hash') IS NOT NULL
         AND (v_prev_event.metadata ->> 'payload_hash') IS DISTINCT FROM v_payload_hash
       )
       OR (
         (v_prev_event.metadata ->> 'payload_hash') IS NULL
         AND (v_prev_event.metadata ->> 'payment_reference') IS DISTINCT FROM v_payment_ref
       ) THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para una confirmación de pago o pedido distinto'
        USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'payment_confirmed_at', v_order.payment_confirmed_at
    );
  END IF;

  -- Jerarquía global determinista: orders -> order_admin_accounting -> order_items -> products (ORDER BY id ASC)
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_acc FROM public.order_admin_accounting WHERE order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status <> 'pending' THEN
    RAISE EXCEPTION 'No se puede confirmar el pago porque el pedido ya se encuentra en estado "%"',
      v_order.status
      USING ERRCODE = '42501';
  END IF;

  PERFORM oi.id
  FROM public.order_items oi
  WHERE oi.order_id = p_order_id
  ORDER BY oi.id ASC
  FOR UPDATE;

  IF NOT EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = p_order_id) THEN
    RAISE EXCEPTION 'El pedido no contiene artículos registrados' USING ERRCODE = '22023';
  END IF;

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

  PERFORM private.enter_order_rpc_context(v_admin_id, 'confirm_manual_order_payment_atomic');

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
      UPDATE public.order_items
      SET inventory_mode_snapshot = 'untracked', requires_sourcing = false
      WHERE id = v_item.id;
    END IF;
  END LOOP;

  UPDATE public.orders
  SET
    status = 'paid',
    payment_confirmed_at = v_confirmed_at,
    payment_reference = coalesce(v_payment_ref, payment_reference)
  WHERE id = p_order_id;

  UPDATE public.order_admin_accounting
  SET
    paid_by = v_admin_id,
    admin_notes = CASE
      WHEN v_admin_notes IS NOT NULL
        THEN coalesce(admin_notes || E'\n', '') || v_admin_notes
      ELSE admin_notes
    END
  WHERE order_id = p_order_id;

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
      'payment_reference', v_payment_ref,
      'admin_notes', v_admin_notes,
      'payload_hash', v_payload_hash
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

CREATE OR REPLACE FUNCTION public.cancel_manual_order_atomic(
  p_order_id uuid,
  p_operation_key text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_payload_hash text;
  v_prev_event record;
  v_order record;
  v_acc record;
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

  v_payload_hash := md5(
    jsonb_build_object(
      'order_id', p_order_id,
      'reason', v_reason
    )::text
  );

  PERFORM pg_advisory_xact_lock(hashtext('pcforever:order_op:' || v_op_key));

  SELECT e.order_id, e.event_type, e.metadata
  INTO v_prev_event
  FROM public.order_events e
  WHERE e.operation_key = v_op_key
  LIMIT 1;

  IF FOUND THEN
    IF v_prev_event.order_id IS DISTINCT FROM p_order_id
       OR v_prev_event.event_type IS DISTINCT FROM 'cancelled'
       OR (
         (v_prev_event.metadata ->> 'payload_hash') IS NOT NULL
         AND (v_prev_event.metadata ->> 'payload_hash') IS DISTINCT FROM v_payload_hash
       )
       OR (
         (v_prev_event.metadata ->> 'payload_hash') IS NULL
         AND (v_prev_event.metadata ->> 'reason') IS DISTINCT FROM v_reason
       ) THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para una cancelación o pedido distinto'
        USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status,
      'cancelled_at', v_order.cancelled_at
    );
  END IF;

  -- Jerarquía global determinista: orders -> order_admin_accounting -> products (ORDER BY product_id ASC)
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_acc FROM public.order_admin_accounting WHERE order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting para el pedido %', p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'El pedido ya fue cancelado previamente' USING ERRCODE = '42501';
  END IF;

  IF v_order.status IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'No se puede cancelar un pedido ya enviado o entregado en el flujo ordinario sin comprobar devolución física'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.enter_order_rpc_context(v_admin_id, 'cancel_manual_order_atomic');

  IF v_order.status = 'paid' THEN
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
      'restored_units', v_restored_units,
      'payload_hash', v_payload_hash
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
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_carrier text := nullif(btrim(coalesce(p_shipping_carrier, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking_number, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_payload_hash text;
  v_order record;
  v_prev_event record;
  v_has_acc boolean := false;
BEGIN
  IF v_op_key IS NULL OR length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'Se requiere una clave de operación válida' USING ERRCODE = '22023';
  END IF;

  IF p_to_status NOT IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'Usa las funciones dedicadas para confirmar pago o cancelar; esta función sólo admite shipped o delivered'
      USING ERRCODE = '22023';
  END IF;

  v_payload_hash := md5(
    jsonb_build_object(
      'order_id', p_order_id,
      'to_status', p_to_status,
      'shipping_carrier', v_carrier,
      'tracking_number', v_tracking,
      'notes', v_notes
    )::text
  );

  PERFORM pg_advisory_xact_lock(hashtext('pcforever:order_op:' || v_op_key));

  SELECT e.order_id, e.event_type, e.to_status, e.metadata
  INTO v_prev_event
  FROM public.order_events e
  WHERE e.operation_key = v_op_key
  LIMIT 1;

  IF FOUND THEN
    IF v_prev_event.order_id IS DISTINCT FROM p_order_id
       OR v_prev_event.event_type IS DISTINCT FROM 'status_changed'
       OR v_prev_event.to_status IS DISTINCT FROM p_to_status
       OR (
         (v_prev_event.metadata ->> 'payload_hash') IS NOT NULL
         AND (v_prev_event.metadata ->> 'payload_hash') IS DISTINCT FROM v_payload_hash
       ) THEN
      RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue usada para una transición o pedido distinto'
        USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'status', v_order.status
    );
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  PERFORM a.order_id FROM public.order_admin_accounting a WHERE a.order_id = p_order_id FOR UPDATE;
  v_has_acc := FOUND;

  IF p_to_status = 'shipped' AND v_order.status <> 'paid' THEN
    RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido en estado pagado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;
  IF p_to_status = 'delivered' AND v_order.status NOT IN ('paid', 'shipped') THEN
    RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido pagado o enviado (actual: %)', v_order.status
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.enter_order_rpc_context(v_admin_id, 'transition_manual_order_status_atomic');

  UPDATE public.orders
  SET
    status = p_to_status,
    shipping_carrier = coalesce(v_carrier, shipping_carrier),
    tracking_number = coalesce(v_tracking, tracking_number)
  WHERE id = p_order_id;

  IF v_notes IS NOT NULL AND v_has_acc THEN
    UPDATE public.order_admin_accounting
    SET admin_notes = coalesce(admin_notes || E'\n', '') || v_notes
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
      'shipping_carrier', v_carrier,
      'tracking_number', v_tracking,
      'notes', v_notes,
      'payload_hash', v_payload_hash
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

-- -----------------------------------------------------------------------------
-- 9D. Reconstrucción histórica verificable para líneas de ensamble anteriores a
--     la Migración 08 (`public.reconstruct_legacy_assembly_snapshot_atomic`)
--     - Solo para líneas históricas sin ninguna versión previa en historial.
--     - Exige evidencia verificable (10..500 chars), confirmación expresa,
--       motivo claro (5..400 chars) y componentes/costos explícitos basados en
--       dicha evidencia (JAMÁS consulta `product_pricing` ni `assembly_quotes`
--       actuales para fabricar costos).
--     - Idempotencia estricta por `p_operation_key` con validación de hash de
--       contenido (`payload_hash`), bloqueo determinista (`advisory -> orders ->
--       order_items -> assembly_quotes FOR SHARE`) y cero mutación de importes
--       originales del pedido ni de `order_items`.
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.reconstruct_legacy_assembly_snapshot_atomic(
  uuid, uuid, text, text, boolean, jsonb, text, text, text, numeric, numeric, text
);

CREATE OR REPLACE FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(
  p_order_id uuid,
  p_order_item_id uuid,
  p_evidence_reference text,
  p_reason text,
  p_confirm_reconstruction boolean,
  p_components jsonb,
  p_quote_folio text DEFAULT NULL,
  p_quote_project_name text DEFAULT NULL,
  p_quote_customer_name text DEFAULT NULL,
  p_quoted_gain_percent numeric DEFAULT 0,
  p_quoted_unit_total numeric DEFAULT NULL,
  p_quote_notes text DEFAULT NULL,
  p_operation_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $$
DECLARE
  v_admin_id uuid := private.require_admin_actor();
  v_actor record;
  v_order record;
  v_item record;
  v_op_key text := nullif(btrim(coalesce(p_operation_key, '')), '');
  v_lock_key text;
  v_payload_hash text;
  v_prev_event record;
  v_evidence text := nullif(btrim(coalesce(p_evidence_reference, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_comp_result record;
  v_unit_cost_total numeric(12,2);
  v_line_cost_total numeric(12,2);
  v_line_agreed_total numeric(12,2);
  v_line_gross_profit numeric(12,2);
  v_line_gross_margin_pct numeric(16,4);
  v_quote_folio text;
  v_quote_project_name text;
  v_quote_customer_name text;
  v_quoted_gain_pct numeric(8,4);
  v_quoted_unit_total numeric(12,2);
  v_quoted_unit_profit numeric(12,2);
  v_expected_line_total numeric(12,2);
  v_new_version_id uuid;
  v_new_version_captured_at timestamptz;
BEGIN
  IF v_op_key IS NOT NULL AND length(v_op_key) > 120 THEN
    RAISE EXCEPTION 'La clave de operación de idempotencia excede el límite permitido (120 caracteres)'
      USING ERRCODE = '22023';
  END IF;

  IF p_confirm_reconstruction IS NOT TRUE THEN
    RAISE EXCEPTION 'Registrar una reconstrucción histórica requiere confirmación expresa (p_confirm_reconstruction = true)'
      USING ERRCODE = '22023';
  END IF;

  IF v_evidence IS NULL OR length(v_evidence) < 10 OR length(v_evidence) > 500 THEN
    RAISE EXCEPTION 'La reconstrucción histórica exige una referencia de evidencia verificable clara (entre 10 y 500 caracteres)'
      USING ERRCODE = '22023';
  END IF;

  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 400 THEN
    RAISE EXCEPTION 'La reconstrucción histórica exige un motivo claro (entre 5 y 400 caracteres)'
      USING ERRCODE = '22023';
  END IF;

  IF p_components IS NULL OR jsonb_typeof(p_components) <> 'array' OR jsonb_array_length(p_components) = 0 THEN
    RAISE EXCEPTION 'Debes proporcionar la lista explícita de componentes y costos históricos sustentados en la evidencia verificable'
      USING ERRCODE = '22023';
  END IF;

  IF NOT private.is_finite_numeric(coalesce(p_quoted_gain_percent, 0))
     OR coalesce(p_quoted_gain_percent, 0) < 0
     OR coalesce(p_quoted_gain_percent, 0) > 1000 THEN
    RAISE EXCEPTION 'El porcentaje cotizado de referencia (%) debe ser un número finito entre 0 y 1000',
      p_quoted_gain_percent
      USING ERRCODE = '22023';
  END IF;

  IF p_quoted_unit_total IS NOT NULL AND (
    NOT private.is_finite_numeric(p_quoted_unit_total)
    OR p_quoted_unit_total < 0
    OR p_quoted_unit_total > 9999999.99
  ) THEN
    RAISE EXCEPTION 'El precio unitario cotizado de referencia (%) es inválido o está fuera de rango',
      p_quoted_unit_total
      USING ERRCODE = '22023';
  END IF;

  -- Validar componentes estrictamente ANTES de adquirir bloqueos
  SELECT *
  INTO v_comp_result
  FROM private.validate_and_normalize_snapshot_components(
    p_components,
    'la reconstrucción histórica',
    'recon'
  );

  v_quoted_gain_pct := round(coalesce(p_quoted_gain_percent, 0), 4);
  v_payload_hash := md5(
    jsonb_build_object(
      'order_id', p_order_id,
      'order_item_id', p_order_item_id,
      'evidence_reference', v_evidence,
      'reason', v_reason,
      'components', v_comp_result.normalized_components,
      'quote_folio', nullif(btrim(coalesce(p_quote_folio, '')), ''),
      'quote_project_name', nullif(btrim(coalesce(p_quote_project_name, '')), ''),
      'quote_customer_name', nullif(btrim(coalesce(p_quote_customer_name, '')), ''),
      'quoted_gain_percent', v_quoted_gain_pct,
      'quoted_unit_total', CASE WHEN p_quoted_unit_total IS NOT NULL THEN round(p_quoted_unit_total, 2) ELSE NULL END,
      'quote_notes', nullif(btrim(coalesce(p_quote_notes, '')), '')
    )::text
  );

  -- Nivel 1 de bloqueo global: serializar por clave de operación o por identidad de línea
  v_lock_key := coalesce(v_op_key, 'recon-item:' || p_order_id::text || ':' || p_order_item_id::text);
  PERFORM pg_advisory_xact_lock(hashtext('pcforever:order_op:' || v_lock_key));

  -- Verificación de idempotencia estricta con detección de conflicto de payload o pedido
  IF v_op_key IS NOT NULL THEN
    SELECT
      e.order_id,
      e.event_type,
      e.metadata,
      o.order_number,
      o.status
    INTO v_prev_event
    FROM public.order_events e
    JOIN public.orders o ON o.id = e.order_id
    WHERE e.operation_key = v_op_key
    LIMIT 1;

    IF FOUND THEN
      IF v_prev_event.order_id IS DISTINCT FROM p_order_id
         OR v_prev_event.event_type IS DISTINCT FROM 'operational_updated'
         OR (v_prev_event.metadata ->> 'action') IS DISTINCT FROM 'legacy_assembly_reconstruction'
         OR (v_prev_event.metadata ->> 'order_item_id') IS DISTINCT FROM p_order_item_id::text
         OR (v_prev_event.metadata ->> 'payload_hash') IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'Conflicto de idempotencia: la clave de operación ya fue utilizada con parámetros o pedido distintos'
          USING ERRCODE = '22023';
      END IF;

      RETURN jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'order_id', v_prev_event.order_id,
        'order_number', v_prev_event.order_number,
        'order_item_id', p_order_item_id,
        'history_version_id', (v_prev_event.metadata ->> 'history_version_id')::uuid,
        'record_origin', 'reconstructed',
        'is_original_snapshot', false,
        'evidence_reference', v_prev_event.metadata ->> 'evidence_reference',
        'status', v_prev_event.status
      );
    END IF;
  END IF;

  -- Nivel 2..4 de bloqueo global: orders -> order_items -> assembly_quotes (FOR SHARE)
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
  INTO v_item
  FROM public.order_items oi
  WHERE oi.id = p_order_item_id
    AND oi.order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La línea % no pertenece al pedido %', p_order_item_id, p_order_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_item.item_type IS DISTINCT FROM 'assembly' THEN
    RAISE EXCEPTION 'Sólo las líneas de tipo ensamble admiten reconstrucción de snapshot histórico'
      USING ERRCODE = '22023';
  END IF;

  IF v_item.assembly_quote_id IS NOT NULL THEN
    PERFORM aq.id
    FROM public.assembly_quotes aq
    WHERE aq.id = v_item.assembly_quote_id
    FOR SHARE;
  END IF;

  IF v_item.qty IS NULL OR v_item.qty < 1 OR v_item.qty > 100 THEN
    RAISE EXCEPTION 'La línea histórica (%) tiene una cantidad fuera de rango (%) que impide la reconstrucción automática',
      p_order_item_id, v_item.qty
      USING ERRCODE = '22023';
  END IF;

  IF NOT private.is_finite_numeric(v_item.unit_price)
     OR NOT private.is_finite_numeric(coalesce(v_item.discount_amount, 0))
     OR NOT private.is_finite_numeric(v_item.line_total)
     OR v_item.unit_price < 0
     OR coalesce(v_item.discount_amount, 0) < 0
     OR v_item.line_total < 0 THEN
    RAISE EXCEPTION 'La línea histórica (%) contiene importes no válidos que deben revisarse manualmente',
      p_order_item_id
      USING ERRCODE = '22023';
  END IF;

  v_expected_line_total := round((round(v_item.unit_price, 2) * v_item.qty) - round(coalesce(v_item.discount_amount, 0), 2), 2);
  IF abs(round(v_item.line_total, 2) - v_expected_line_total) > 0.01 THEN
    RAISE EXCEPTION 'Incoherencia en los importes originales de la línea (%) (line_total=% vs esperado=%): no puede reconstruirse automáticamente sin conciliación previa',
      p_order_item_id, v_item.line_total, v_expected_line_total
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.order_assembly_snapshot_history h
    WHERE h.order_id = p_order_id
      AND h.line_identity_id = p_order_item_id
  ) OR EXISTS (
    SELECT 1
    FROM public.order_assembly_snapshots oas
    WHERE oas.order_item_id = p_order_item_id
  ) THEN
    RAISE EXCEPTION 'La línea de ensamble (%) ya cuenta con snapshot histórico registrado y no puede reconstruirse ni sobrescribirse',
      p_order_item_id
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor FROM private.resolve_admin_actor_identity(v_admin_id);

  v_unit_cost_total := v_comp_result.unit_cost_total;
  v_line_cost_total := round((v_comp_result.unit_cost_cents * v_item.qty) / 100.0, 2);
  v_line_agreed_total := round(v_item.line_total, 2);
  v_line_gross_profit := round(v_line_agreed_total - v_line_cost_total, 2);
  v_line_gross_margin_pct := CASE
    WHEN v_line_agreed_total > 0 THEN round((v_line_gross_profit / v_line_agreed_total) * 100.0, 4)
    ELSE NULL
  END;

  v_quote_folio := coalesce(nullif(btrim(p_quote_folio), ''), nullif(btrim(v_item.sku), ''), 'RECON-' || left(v_item.id::text, 8));
  v_quote_project_name := coalesce(nullif(btrim(p_quote_project_name), ''), v_item.name);
  v_quote_customer_name := coalesce(nullif(btrim(p_quote_customer_name), ''), v_order.customer_name);
  v_quoted_unit_total := round(coalesce(p_quoted_unit_total, v_item.unit_price), 2);
  v_quoted_unit_profit := round(v_quoted_unit_total - v_unit_cost_total, 2);

  PERFORM private.enter_order_rpc_context(v_admin_id, 'reconstruct_legacy_assembly_snapshot_atomic');

  INSERT INTO public.order_assembly_snapshot_history (
    schema_version, order_id, line_identity_id, assembly_quote_id,
    version_number, previous_version_id, event_type, record_origin, evidence_reference, change_reason,
    quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
    quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
    components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
    line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
    line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
    captured_by, captured_by_name, captured_by_email
  )
  VALUES (
    6, p_order_id, p_order_item_id, v_item.assembly_quote_id,
    1, NULL, 'reconstructed', 'reconstructed', v_evidence, v_reason,
    v_quote_folio, v_quote_project_name, v_quote_customer_name, coalesce(v_order.customer_phone, ''),
    1, coalesce(nullif(btrim(p_quote_notes), ''), 'Reconstrucción histórica posterior sustentada en evidencia verificable.'),
    v_order.created_at, v_order.created_at,
    v_comp_result.normalized_components, v_unit_cost_total, v_quoted_gain_pct, v_quoted_unit_profit, v_quoted_unit_total,
    v_item.qty, v_item.unit_price, coalesce(v_item.discount_amount, 0), v_line_agreed_total,
    v_line_cost_total, v_line_gross_profit, v_line_gross_margin_pct,
    v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email
  )
  RETURNING id, captured_at INTO v_new_version_id, v_new_version_captured_at;

  INSERT INTO public.order_assembly_snapshot_events (
    order_id, line_identity_id, event_type, from_version_id, to_version_id,
    from_assembly_quote_id, to_assembly_quote_id, from_item_type, to_item_type,
    reason, actor_user_id, actor_name, actor_email, metadata
  )
  VALUES (
    p_order_id, p_order_item_id, 'reconstructed', NULL, v_new_version_id,
    NULL, v_item.assembly_quote_id, 'assembly', 'assembly',
    v_reason, v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email,
    jsonb_build_object(
      'record_origin', 'reconstructed',
      'is_original_snapshot', false,
      'evidence_reference', v_evidence,
      'order_status_at_reconstruction', v_order.status,
      'unit_cost_total_with_iva', v_unit_cost_total,
      'line_cost_total_with_iva', v_line_cost_total,
      'line_gross_profit', v_line_gross_profit,
      'operation_key', v_op_key,
      'payload_hash', v_payload_hash
    )
  );

  -- Crear puntero vigente únicamente si la línea histórica conserva una cotización válida (`assembly_quote_id`).
  -- Si la línea heredada tenía `assembly_quote_id IS NULL`, la reconstrucción verificada queda registrada
  -- exclusivamente en el historial append-only sin alterar ni fabricar referencias en `order_items`.
  IF v_item.assembly_quote_id IS NOT NULL THEN
    INSERT INTO public.order_assembly_snapshots (
      schema_version, order_id, order_item_id, order_item_type, assembly_quote_id,
      current_version_id, version_number, record_origin, evidence_reference, change_reason,
      quote_folio, quote_project_name, quote_customer_name, quote_customer_contact,
      quote_validity_days, quote_notes, quote_created_at, quote_updated_at,
      components, unit_cost_total_with_iva, quoted_gain_percent, quoted_unit_profit, quoted_unit_total,
      line_qty, agreed_unit_price, line_discount_amount, line_agreed_total,
      line_cost_total_with_iva, line_gross_profit, line_gross_margin_pct,
      captured_by, captured_by_name, captured_by_email, captured_at
    )
    VALUES (
      6, p_order_id, p_order_item_id, 'assembly', v_item.assembly_quote_id,
      v_new_version_id, 1, 'reconstructed', v_evidence, v_reason,
      v_quote_folio, v_quote_project_name, v_quote_customer_name, coalesce(v_order.customer_phone, ''),
      1, coalesce(nullif(btrim(p_quote_notes), ''), 'Reconstrucción histórica posterior sustentada en evidencia verificable.'),
      v_order.created_at, v_order.created_at,
      v_comp_result.normalized_components, v_unit_cost_total, v_quoted_gain_pct, v_quoted_unit_profit, v_quoted_unit_total,
      v_item.qty, v_item.unit_price, coalesce(v_item.discount_amount, 0), v_line_agreed_total,
      v_line_cost_total, v_line_gross_profit, v_line_gross_margin_pct,
      v_actor.actor_user_id, v_actor.actor_name, v_actor.actor_email, v_new_version_captured_at
    );
  END IF;

  INSERT INTO public.order_events (
    order_id, event_type, from_status, to_status, admin_user_id, operation_key, summary, metadata
  )
  VALUES (
    p_order_id,
    'operational_updated',
    v_order.status,
    v_order.status,
    v_admin_id,
    v_op_key,
    'Reconstrucción histórica posterior registrada para línea de ensamble anterior a Migración 08 (no sustituye registro original ni modifica totales del pedido).',
    jsonb_build_object(
      'action', 'legacy_assembly_reconstruction',
      'order_item_id', p_order_item_id,
      'history_version_id', v_new_version_id,
      'record_origin', 'reconstructed',
      'is_original_snapshot', false,
      'evidence_reference', v_evidence,
      'reason', v_reason,
      'payload_hash', v_payload_hash
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'order_id', p_order_id,
    'order_number', v_order.order_number,
    'order_item_id', p_order_item_id,
    'history_version_id', v_new_version_id,
    'record_origin', 'reconstructed',
    'is_original_snapshot', false,
    'evidence_reference', v_evidence,
    'status', v_order.status
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 10. Verificación en tiempo real del esquema definitivo, privilegios efectivos,
--     protección anti-TRUNCATE, SECURITY DEFINER/search_path y versión de RPCs
--     (`public.get_assembly_history_protection_status`)
--     Contrato actualizado al Bloque 3.5.4-G:
--       schema_version = 6, rpc_version = '3.5.4-g', security_atomicity_enforced = true
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_catalog, pg_temp
AS $$
DECLARE
  v_tables_ready boolean := false;
  v_triggers_ready boolean := false;
  v_rpcs_ready boolean := false;
  v_numeric_ready boolean := false;
  v_security_ready boolean := false;
  v_create_def text;
  v_update_def text;
  v_oper_def text;
  v_reconstruct_def text;
  v_confirm_def text;
  v_cancel_def text;
  v_transition_def text;
  v_validate_lines_def text;
  v_snapshot_guard_def text;
  v_accounting_guard_def text;
  v_table_privs_safe boolean := false;
  v_func_privs_safe boolean := false;
  v_truncate_guards_ready boolean := false;
  v_secdef_search_path_safe boolean := false;
BEGIN
  PERFORM private.require_admin_actor();

  -- 1) Verificar existencia, RLS activo y columnas definitivas de las 4 tablas históricas/puntero
  SELECT
    (
      SELECT count(*)
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relrowsecurity = true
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
    ) = 10
    AND (
      SELECT count(*)
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'order_assembly_snapshots'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('current_version_id', 'version_number', 'record_origin', 'evidence_reference', 'change_reason', 'captured_by_name')
    ) = 6
    AND (
      SELECT count(*)
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'order_assembly_snapshot_history'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('line_identity_id', 'version_number', 'previous_version_id', 'event_type', 'record_origin', 'evidence_reference', 'change_reason', 'captured_by_name')
    ) = 8
    AND (
      SELECT count(*)
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'order_assembly_snapshot_events'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('line_identity_id', 'event_type', 'from_version_id', 'to_version_id', 'reason', 'actor_user_id', 'actor_name')
    ) = 7
    AND (
      SELECT count(*)
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'order_accounting_history'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('version_number', 'previous_version_id', 'event_type', 'rate_policy_applied', 'reason', 'previous_snapshot', 'new_snapshot', 'actor_user_id', 'actor_name')
    ) = 9
  INTO v_tables_ready;

  -- 2) Verificar triggers de inmutabilidad append-only, contabilidad e integridad activos
  SELECT (
    SELECT count(*)
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
      AND (c.relname, t.tgname) IN (
        ('orders', 'trg_orders_validate_integrity'),
        ('order_assembly_snapshot_history', 'trg_order_assembly_snapshot_history_immutable'),
        ('order_assembly_snapshot_events', 'trg_order_assembly_snapshot_events_immutable'),
        ('order_assembly_snapshots', 'trg_order_assembly_snapshots_guard'),
        ('order_accounting_history', 'trg_order_accounting_history_immutable'),
        ('order_admin_accounting', 'trg_order_accounting_validate_integrity'),
        ('assembly_quotes', 'trg_assembly_quotes_guard_delete'),
        ('assembly_quotes', 'trg_assembly_quotes_guard_archived_readonly'),
        ('order_items', 'trg_order_items_guard_history')
      )
  ) = 9
  INTO v_triggers_ready;

  -- 3) Verificar versión efectiva en catálogo de TODAS las RPCs transaccionales de pedidos
  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_create_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'create_manual_order_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_payload jsonb, p_operation_key text';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_update_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'update_pending_manual_order_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_payload jsonb';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_oper_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'update_order_operational_fields_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_expected_updated_at timestamp with time zone, p_shipping_carrier text, p_tracking_number text, p_payment_reference text, p_notes text, p_admin_notes text, p_actual_commission_amount numeric, p_actual_net_amount numeric';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_reconstruct_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'reconstruct_legacy_assembly_snapshot_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_order_item_id uuid, p_evidence_reference text, p_reason text, p_confirm_reconstruction boolean, p_components jsonb, p_quote_folio text, p_quote_project_name text, p_quote_customer_name text, p_quoted_gain_percent numeric, p_quoted_unit_total numeric, p_quote_notes text, p_operation_key text';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_confirm_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'confirm_manual_order_payment_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_operation_key text, p_payment_reference text, p_admin_notes text';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_cancel_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'cancel_manual_order_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_operation_key text, p_reason text';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_transition_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'transition_manual_order_status_atomic'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_to_status text, p_operation_key text, p_shipping_carrier text, p_tracking_number text, p_notes text';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_validate_lines_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'private'
    AND p.proname = 'validate_and_prepare_order_lines_v2'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_raw_items jsonb, p_existing_order_id uuid';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_snapshot_guard_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'private'
    AND p.proname = 'guard_order_assembly_snapshots_mutation';

  SELECT pg_catalog.pg_get_functiondef(p.oid)
  INTO v_accounting_guard_def
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'private'
    AND p.proname = 'validate_order_accounting_integrity';

  v_rpcs_ready :=
    v_create_def IS NOT NULL
    AND position('order_assembly_snapshot_history' IN v_create_def) > 0
    AND position('order_assembly_snapshot_events' IN v_create_def) > 0
    AND position('order_accounting_history' IN v_create_def) > 0
    AND position('current_version_id' IN v_create_def) > 0
    AND position('parse_strict_finite_numeric' IN v_create_def) > 0
    AND position('enter_order_rpc_context' IN v_create_def) > 0
    AND v_update_def IS NOT NULL
    AND position('order_assembly_snapshot_history' IN v_update_def) > 0
    AND position('order_assembly_snapshot_events' IN v_update_def) > 0
    AND position('order_accounting_history' IN v_update_def) > 0
    AND position('commercial_assembly_change_reason' IN v_update_def) > 0
    AND position('commission_rate_policy' IN v_update_def) > 0
    AND position('confirm_financial_change' IN v_update_def) > 0
    AND position('financial_change_reason' IN v_update_def) > 0
    AND position('compute_commission_from_frozen_rates' IN v_update_def) > 0
    AND position('current_version_id' IN v_update_def) > 0
    AND position('v_preserved_legacy_no_snap_item_ids' IN v_update_def) > 0
    AND position('parse_strict_finite_numeric' IN v_update_def) > 0
    AND position('enter_order_rpc_context' IN v_update_def) > 0
    AND v_oper_def IS NOT NULL
    AND position('order_accounting_history' IN v_oper_def) > 0
    AND position('is_finite_numeric' IN v_oper_def) > 0
    AND position('enter_order_rpc_context' IN v_oper_def) > 0
    AND v_reconstruct_def IS NOT NULL
    AND position('reconstructed' IN v_reconstruct_def) > 0
    AND position('validate_and_normalize_snapshot_components' IN v_reconstruct_def) > 0
    AND position('enter_order_rpc_context' IN v_reconstruct_def) > 0
    AND position('payload_hash' IN v_reconstruct_def) > 0
    AND v_confirm_def IS NOT NULL
    AND position('enter_order_rpc_context' IN v_confirm_def) > 0
    AND position('payload_hash' IN v_confirm_def) > 0
    AND v_cancel_def IS NOT NULL
    AND position('enter_order_rpc_context' IN v_cancel_def) > 0
    AND position('payload_hash' IN v_cancel_def) > 0
    AND v_transition_def IS NOT NULL
    AND position('enter_order_rpc_context' IN v_transition_def) > 0
    AND position('payload_hash' IN v_transition_def) > 0
    AND v_validate_lines_def IS NOT NULL
    AND position('validate_and_normalize_snapshot_components' IN v_validate_lines_def) > 0
    AND v_snapshot_guard_def IS NOT NULL
    AND position('is_authorized_order_rpc_context' IN v_snapshot_guard_def) > 0
    AND position('v_ver.components IS DISTINCT FROM NEW.components' IN v_snapshot_guard_def) > 0
    AND v_accounting_guard_def IS NOT NULL
    AND position('is_authorized_order_rpc_context' IN v_accounting_guard_def) > 0
    AND position('merchant_absorbed_commission_amount + NEW.customer_absorbed_commission_amount' IN v_accounting_guard_def) > 0;

  -- 4) Verificar precisión numérica ampliada (numeric(8,4) y numeric(16,4)) y helpers estrictos
  SELECT
    (
      SELECT count(*)
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND (c.relname, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod)) IN (
          ('order_assembly_snapshot_history', 'quoted_gain_percent', 'numeric(8,4)'),
          ('order_assembly_snapshots', 'quoted_gain_percent', 'numeric(8,4)'),
          ('order_assembly_snapshot_history', 'line_gross_margin_pct', 'numeric(16,4)'),
          ('order_assembly_snapshots', 'line_gross_margin_pct', 'numeric(16,4)')
        )
    ) = 4
    AND (
      SELECT count(DISTINCT p.proname)
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private'
        AND p.proname IN (
          'is_valid_uuid_text',
          'is_finite_numeric',
          'parse_strict_uuid',
          'parse_strict_boolean',
          'parse_strict_integer',
          'parse_strict_finite_numeric',
          'validate_and_normalize_snapshot_components'
        )
    ) = 7
  INTO v_numeric_ready;

  -- 5) Verificación efectiva de privilegios (has_table_privilege / has_function_privilege),
  --    triggers BEFORE TRUNCATE y SECURITY DEFINER + search_path seguro (Bloque 3.5.4-G)
  SELECT NOT EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'public.orders',
      'public.order_items',
      'public.order_admin_accounting',
      'public.order_inventory_movements',
      'public.order_events',
      'public.order_assembly_snapshots',
      'public.order_assembly_snapshot_history',
      'public.order_assembly_snapshot_events',
      'public.order_accounting_history',
      'public.assembly_quotes'
    ]) AS t(tbl)
    WHERE pg_catalog.has_table_privilege('anon', t.tbl, 'SELECT')
       OR pg_catalog.has_table_privilege('anon', t.tbl, 'INSERT')
       OR pg_catalog.has_table_privilege('anon', t.tbl, 'UPDATE')
       OR pg_catalog.has_table_privilege('anon', t.tbl, 'DELETE')
       OR pg_catalog.has_table_privilege('anon', t.tbl, 'TRUNCATE')
  )
  AND NOT EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'public.orders',
      'public.order_items',
      'public.order_admin_accounting',
      'public.order_inventory_movements',
      'public.order_events',
      'public.order_assembly_snapshots',
      'public.order_assembly_snapshot_history',
      'public.order_assembly_snapshot_events',
      'public.order_accounting_history'
    ]) AS t(tbl)
    WHERE pg_catalog.has_table_privilege('authenticated', t.tbl, 'INSERT')
       OR pg_catalog.has_table_privilege('authenticated', t.tbl, 'UPDATE')
       OR pg_catalog.has_table_privilege('authenticated', t.tbl, 'DELETE')
       OR pg_catalog.has_table_privilege('authenticated', t.tbl, 'TRUNCATE')
  )
  AND NOT pg_catalog.has_table_privilege('authenticated', 'public.assembly_quotes', 'TRUNCATE')
  AND NOT pg_catalog.has_sequence_privilege('anon', 'public.orders_number_seq', 'USAGE')
  AND NOT pg_catalog.has_sequence_privilege('authenticated', 'public.orders_number_seq', 'USAGE')
  INTO v_table_privs_safe;

  -- Privilegios efectivos de funciones públicas (authenticated sí, anon jamás) y privadas (ni anon ni authenticated)
  SELECT
    (
      SELECT count(*)
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          'create_manual_order_atomic',
          'update_pending_manual_order_atomic',
          'update_order_operational_fields_atomic',
          'reconstruct_legacy_assembly_snapshot_atomic',
          'confirm_manual_order_payment_atomic',
          'cancel_manual_order_atomic',
          'transition_manual_order_status_atomic',
          'get_assembly_history_protection_status'
        )
        AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
        AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
    ) = 8
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private'
        AND p.proname IN (
          'is_valid_uuid_text',
          'is_finite_numeric',
          'parse_strict_uuid',
          'parse_strict_boolean',
          'parse_strict_integer',
          'parse_strict_finite_numeric',
          'validate_and_normalize_snapshot_components',
          'rpc_context_secret',
          'enter_order_rpc_context',
          'is_authorized_order_rpc_context',
          'forbid_historical_table_truncate',
          'guard_order_assembly_snapshot_history_immutable',
          'guard_order_assembly_snapshot_events_immutable',
          'guard_order_assembly_snapshots_mutation',
          'guard_order_accounting_history_mutation',
          'validate_order_accounting_integrity',
          'validate_order_integrity'
        )
        AND (
          pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
          OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
        )
    )
  INTO v_func_privs_safe;

  -- Triggers BEFORE TRUNCATE habilitados en las 9 tablas protegidas
  SELECT (
    SELECT count(*)
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
      AND (c.relname, t.tgname) IN (
        ('orders', 'trg_orders_forbid_truncate'),
        ('order_items', 'trg_order_items_forbid_truncate'),
        ('order_admin_accounting', 'trg_order_admin_accounting_forbid_truncate'),
        ('order_inventory_movements', 'trg_order_inventory_movements_forbid_truncate'),
        ('order_events', 'trg_order_events_forbid_truncate'),
        ('order_assembly_snapshots', 'trg_order_assembly_snapshots_forbid_truncate'),
        ('order_assembly_snapshot_history', 'trg_order_assembly_snapshot_history_forbid_truncate'),
        ('order_assembly_snapshot_events', 'trg_order_assembly_snapshot_events_forbid_truncate'),
        ('order_accounting_history', 'trg_order_accounting_history_forbid_truncate')
      )
  ) = 9
  INTO v_truncate_guards_ready;

  -- Todas las RPCs públicas y guardias privadas deben ser SECURITY DEFINER con search_path fijo incluyendo pg_temp
  SELECT NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE (
      (n.nspname = 'public' AND p.proname IN (
        'create_manual_order_atomic',
        'update_pending_manual_order_atomic',
        'update_order_operational_fields_atomic',
        'reconstruct_legacy_assembly_snapshot_atomic',
        'confirm_manual_order_payment_atomic',
        'cancel_manual_order_atomic',
        'transition_manual_order_status_atomic',
        'get_assembly_history_protection_status'
      ))
      OR (n.nspname = 'private' AND p.proname IN (
        'rpc_context_secret',
        'enter_order_rpc_context',
        'is_authorized_order_rpc_context',
        'forbid_historical_table_truncate',
        'guard_order_assembly_snapshot_history_immutable',
        'guard_order_assembly_snapshot_events_immutable',
        'guard_order_assembly_snapshots_mutation',
        'guard_order_accounting_history_mutation',
        'validate_order_accounting_integrity',
        'validate_order_integrity'
      ))
    )
    AND (
      NOT p.prosecdef
      OR p.proconfig IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM unnest(p.proconfig) AS cfg
        WHERE cfg LIKE 'search_path=%'
          AND position('pg_temp' IN cfg) > 0
      )
    )
  )
  INTO v_secdef_search_path_safe;

  v_security_ready :=
    coalesce(v_table_privs_safe, false)
    AND coalesce(v_func_privs_safe, false)
    AND coalesce(v_truncate_guards_ready, false)
    AND coalesce(v_secdef_search_path_safe, false);

  RETURN jsonb_build_object(
    'ready', (v_tables_ready AND v_triggers_ready AND v_rpcs_ready AND v_numeric_ready AND v_security_ready),
    'schema_version', 6,
    'rpc_version', '3.5.4-g',
    'append_only_enforced', (v_tables_ready AND v_triggers_ready),
    'financial_history_enforced', (v_tables_ready AND v_triggers_ready AND v_rpcs_ready),
    'legacy_compatibility_enforced', (v_tables_ready AND v_triggers_ready AND v_rpcs_ready),
    'numeric_validation_enforced', (v_tables_ready AND v_triggers_ready AND v_rpcs_ready AND v_numeric_ready),
    'security_atomicity_enforced', (v_tables_ready AND v_triggers_ready AND v_rpcs_ready AND v_numeric_ready AND v_security_ready),
    'tables_ready', v_tables_ready,
    'triggers_ready', v_triggers_ready,
    'rpcs_ready', v_rpcs_ready,
    'numeric_ready', v_numeric_ready,
    'security_ready', v_security_ready,
    'table_privileges_safe', coalesce(v_table_privs_safe, false),
    'function_privileges_safe', coalesce(v_func_privs_safe, false),
    'truncate_guards_ready', coalesce(v_truncate_guards_ready, false),
    'security_definer_search_path_safe', coalesce(v_secdef_search_path_safe, false)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 11. Reafirmación explícita de privilegios mínimos sobre TODAS las RPCs de pedidos
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_manual_order_atomic(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_order_atomic(jsonb, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_order_operational_fields_atomic(
  uuid, timestamptz, text, text, text, text, text, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_order_operational_fields_atomic(
  uuid, timestamptz, text, text, text, text, text, numeric, numeric
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(
  uuid, uuid, text, text, boolean, jsonb, text, text, text, numeric, numeric, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(
  uuid, uuid, text, text, boolean, jsonb, text, text, text, numeric, numeric, text, text
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.confirm_manual_order_payment_atomic(
  uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_manual_order_payment_atomic(
  uuid, text, text, text
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_manual_order_atomic(
  uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_manual_order_atomic(
  uuid, text, text
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transition_manual_order_status_atomic(
  uuid, text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_manual_order_status_atomic(
  uuid, text, text, text, text, text
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_assembly_history_protection_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_assembly_history_protection_status() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_assembly_history_protection_status() TO authenticated, service_role;

COMMIT;
