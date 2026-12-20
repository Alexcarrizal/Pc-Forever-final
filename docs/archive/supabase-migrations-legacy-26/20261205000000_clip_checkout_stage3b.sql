-- =============================================================================
-- PCForeverMX — Etapa 3B (Endurecida 3B.1): Integración segura de CLIP Checkout v2
--
-- Alcance:
--   1. Modelo explícito de disponibilidad e inventario en `public.products`
--      (`inventory_mode`: 'tracked' | 'backorder' | 'untracked') sin asumir
--      que `stock = 0` equivale automáticamente a "bajo pedido".
--   2. Columnas de idempotencia, token de estado, conciliación CLIP, estado
--      separado de surtido (`fulfillment_status`, `inventory_deduction_status`)
--      y snapshot financiero interno en `public.orders`.
--   3. Actualización segura e idempotente de restricciones CHECK preexistentes:
--      - `orders_shipping_method_valid` (incorpora `recoger_tienda`)
--      - `orders_status_valid` (incorpora `clip_uncertain`)
--   4. Validación estricta mediante catálogos de PostgreSQL de los 3 índices
--      únicos parciales (`orders_idempotency_key_unique_idx`,
--      `orders_clip_checkout_id_unique_idx`, `orders_clip_payment_id_unique_idx`)
--      y del trigger `trg_orders_validate_integrity` (sin duplicados).
--   5. Tablas privadas en esquema `private`:
--      - `private.inventory_reservations` (reservas transaccionales temporales)
--      - `private.order_inventory_allocations` (registro auditable por artículo
--        de descuentos completos, parciales, faltantes y prevención de doble descuento)
--      - `private.clip_webhook_events` (deduplicación concurrente con lease y
--        recuperación de eventos fallidos sin regresión de eventos finalizados)
--      - `private.order_alerts` (alertas administrativas con deduplicación)
--   6. Funciones RPC atómicas exclusivas de `service_role` con validación real
--      del invocador (`auth.role()`, `session_user` y `current_setting('role', true)`,
--      sin confiar en `current_user` dentro de `SECURITY DEFINER`).
--   7. Conservación estricta de privilegios mínimos de `authenticated` en
--      `public.orders` (solo las 18 columnas SELECT de Etapa 1 y UPDATE
--      exclusivamente en `status`), sin permisos para `anon`.
--
-- Garantías:
--   - 100% idempotente (puede re-ejecutarse sin errores ni pérdida de datos).
--   - No modifica precios, costos, márgenes, tipo de cambio ni pedidos históricos.
--   - No debilita ninguna política RLS ni revoca protecciones existentes.
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

-- -----------------------------------------------------------------------------
-- 0. Helper de verificación de identidad real del invocador para funciones
--    SECURITY DEFINER (jamás confía en `current_user`, que en SECURITY DEFINER
--    corresponde al propietario de la función y no al llamante real).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assert_service_role_caller()
RETURNS void
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_active_role text;
BEGIN
  v_jwt_role := coalesce(auth.role(), '');
  v_active_role := coalesce(nullif(nullif(current_setting('role', true), 'none'), ''), session_user);

  IF NOT (
    v_jwt_role = 'service_role'
    OR (
      v_jwt_role = ''
      AND session_user IN ('postgres', 'supabase_admin', 'service_role')
      AND v_active_role IN ('postgres', 'supabase_admin', 'service_role')
    )
  ) THEN
    RAISE EXCEPTION 'Permiso denegado: operación exclusiva de service_role'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.assert_service_role_caller() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.assert_service_role_caller() TO service_role;

-- -----------------------------------------------------------------------------
-- 1. Modelo explícito de inventario en `public.products`
--    Distingue:
--      - 'tracked'   : existencia física controlada con stock y reservas
--      - 'backorder' : disponible bajo pedido (mientras price > 0 e is_active)
--      - 'untracked' : sin control de inventario (servicios / digitales / ilimitado)
--    Nota: un producto 'tracked' con stock = 0 se considera AGOTADO, jamás
--    se convierte automáticamente en 'backorder'. Precio <= 0 o is_active = false
--    siempre es no disponible/agotado sin importar `inventory_mode`.
-- -----------------------------------------------------------------------------
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS inventory_mode text;

-- Clasificación inicial retrocompatible únicamente en filas donde inventory_mode IS NULL:
--   stock > 0 -> 'tracked' (ya tienen existencia física controlada)
--   stock = 0 -> 'backorder' (mantiene el comportamiento actual del catálogo;
--                             productos con price = 0 siguen estrictamente agotados)
UPDATE public.products
SET inventory_mode = CASE
  WHEN stock > 0 THEN 'tracked'
  ELSE 'backorder'
END
WHERE inventory_mode IS NULL;

ALTER TABLE public.products
  ALTER COLUMN inventory_mode SET DEFAULT 'backorder',
  ALTER COLUMN inventory_mode SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_inventory_mode_valid'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_inventory_mode_valid
      CHECK (inventory_mode IN ('tracked', 'backorder', 'untracked'));
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Columnas de idempotencia, conciliación CLIP, surtido e inventario en `public.orders`
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS request_fingerprint text,
  ADD COLUMN IF NOT EXISTS public_status_token_hash text,
  ADD COLUMN IF NOT EXISTS clip_checkout_url text,
  ADD COLUMN IF NOT EXISTS clip_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS clip_receipt_no text,
  ADD COLUMN IF NOT EXISTS clip_installments_applied integer,
  ADD COLUMN IF NOT EXISTS internal_clip_commission_cents integer,
  ADD COLUMN IF NOT EXISTS internal_clip_net_cents integer,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS stock_deducted_at timestamptz,
  ADD COLUMN IF NOT EXISTS inventory_alert text,
  ADD COLUMN IF NOT EXISTS fulfillment_status text,
  ADD COLUMN IF NOT EXISTS inventory_deduction_status text;

-- Inicialización segura de `fulfillment_status` e `inventory_deduction_status` en filas históricas
UPDATE public.orders
SET fulfillment_status = CASE
  WHEN status = 'delivered' THEN 'delivered'
  WHEN status = 'shipped' THEN 'shipped'
  WHEN status = 'paid' THEN 'ready_to_fulfill'
  WHEN status = 'cancelled' THEN 'cancelled'
  ELSE 'pending'
END
WHERE fulfillment_status IS NULL;

UPDATE public.orders
SET inventory_deduction_status = CASE
  WHEN status IN ('paid', 'shipped', 'delivered') THEN 'legacy'
  ELSE 'none'
END
WHERE inventory_deduction_status IS NULL;

ALTER TABLE public.orders
  ALTER COLUMN fulfillment_status SET DEFAULT 'pending',
  ALTER COLUMN fulfillment_status SET NOT NULL,
  ALTER COLUMN inventory_deduction_status SET DEFAULT 'none',
  ALTER COLUMN inventory_deduction_status SET NOT NULL;

-- -----------------------------------------------------------------------------
-- 2.1 Actualización segura e idempotente de restricciones CHECK en `public.orders`
--     - Valida primero todos los pedidos históricos.
--     - Actualiza `orders_shipping_method_valid` (incorpora `recoger_tienda`).
--     - Actualiza `orders_status_valid` (incorpora `clip_uncertain`).
--     - Detecta restricciones CHECK duplicadas o incompatibles sobre estas columnas.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad_shipping text;
  v_bad_status text;
  v_extra_constraints text;
  v_cur_def text;
BEGIN
  SELECT string_agg(DISTINCT shipping_method, ', ')
  INTO v_bad_shipping
  FROM public.orders
  WHERE shipping_method NOT IN ('recoger_tienda', 'convenir', 'uber', 'paqueteria');

  IF v_bad_shipping IS NOT NULL THEN
    RAISE EXCEPTION 'Existen pedidos históricos con shipping_method no reconocido: %', v_bad_shipping;
  END IF;

  SELECT string_agg(DISTINCT status, ', ')
  INTO v_bad_status
  FROM public.orders
  WHERE status NOT IN (
    'pending', 'payment_created', 'clip_uncertain', 'paid',
    'rejected', 'clip_error', 'failed', 'cancelled', 'expired',
    'shipped', 'delivered'
  );

  IF v_bad_status IS NOT NULL THEN
    RAISE EXCEPTION 'Existen pedidos históricos con status no reconocido: %', v_bad_status;
  END IF;

  -- Detectar restricciones CHECK duplicadas/inesperadas sobre shipping_method o status
  SELECT string_agg(c.conname, ', ')
  INTO v_extra_constraints
  FROM pg_constraint c
  WHERE c.conrelid = 'public.orders'::regclass
    AND c.contype = 'c'
    AND c.conname NOT IN (
      'orders_shipping_method_valid',
      'orders_status_valid',
      'orders_payment_method_valid',
      'orders_fulfillment_status_valid',
      'orders_inventory_deduction_status_valid',
      'orders_clip_installments_applied_valid',
      'orders_internal_clip_commission_non_negative',
      'orders_internal_clip_net_non_negative',
      'orders_amounts_non_negative',
      'orders_subtotal_non_negative',
      'orders_fee_non_negative',
      'orders_total_non_negative',
      'orders_msi_months_valid'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_attribute a
      WHERE a.attrelid = c.conrelid
        AND a.attnum = ANY(c.conkey)
        AND a.attname IN ('shipping_method', 'status')
    );

  IF v_extra_constraints IS NOT NULL THEN
    RAISE EXCEPTION 'Se detectaron restricciones CHECK inesperadas en public.orders sobre shipping_method/status: %', v_extra_constraints;
  END IF;

  -- Actualizar `orders_shipping_method_valid` de forma idempotente
  SELECT pg_get_constraintdef(oid) INTO v_cur_def
  FROM pg_constraint
  WHERE conname = 'orders_shipping_method_valid'
    AND conrelid = 'public.orders'::regclass;

  IF v_cur_def IS NULL OR v_cur_def NOT LIKE '%recoger_tienda%' THEN
    IF v_cur_def IS NOT NULL THEN
      ALTER TABLE public.orders DROP CONSTRAINT orders_shipping_method_valid;
    END IF;
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_shipping_method_valid
      CHECK (shipping_method IN ('recoger_tienda', 'convenir', 'uber', 'paqueteria'));
  END IF;

  -- Actualizar `orders_status_valid` de forma idempotente
  SELECT pg_get_constraintdef(oid) INTO v_cur_def
  FROM pg_constraint
  WHERE conname = 'orders_status_valid'
    AND conrelid = 'public.orders'::regclass;

  IF v_cur_def IS NULL OR v_cur_def NOT LIKE '%clip_uncertain%' THEN
    IF v_cur_def IS NOT NULL THEN
      ALTER TABLE public.orders DROP CONSTRAINT orders_status_valid;
    END IF;
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_status_valid
      CHECK (status IN (
        'pending', 'payment_created', 'clip_uncertain', 'paid',
        'rejected', 'clip_error', 'failed', 'cancelled', 'expired',
        'shipped', 'delivered'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_fulfillment_status_valid'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_fulfillment_status_valid
      CHECK (fulfillment_status IN (
        'pending', 'ready_to_fulfill', 'inventory_issue',
        'requires_review', 'resolved_for_fulfillment',
        'shipped', 'delivered', 'cancelled'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_inventory_deduction_status_valid'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_inventory_deduction_status_valid
      CHECK (inventory_deduction_status IN ('none', 'complete', 'partial', 'shortage', 'legacy'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_clip_installments_applied_valid'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_clip_installments_applied_valid
      CHECK (
        clip_installments_applied IS NULL
        OR clip_installments_applied IN (1, 3, 6, 9, 12, 18, 24)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_internal_clip_commission_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_internal_clip_commission_non_negative
      CHECK (internal_clip_commission_cents IS NULL OR internal_clip_commission_cents >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_internal_clip_net_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_internal_clip_net_non_negative
      CHECK (internal_clip_net_cents IS NULL OR internal_clip_net_cents >= 0);
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2.2 Creación y verificación estricta mediante catálogos de los 3 índices únicos parciales
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_dup_count integer;
BEGIN
  SELECT count(*) INTO v_dup_count
  FROM (
    SELECT idempotency_key FROM public.orders WHERE idempotency_key IS NOT NULL
    GROUP BY idempotency_key HAVING count(*) > 1
  ) d;
  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Existen % claves idempotency_key duplicadas en public.orders', v_dup_count;
  END IF;

  SELECT count(*) INTO v_dup_count
  FROM (
    SELECT clip_checkout_id FROM public.orders WHERE clip_checkout_id IS NOT NULL
    GROUP BY clip_checkout_id HAVING count(*) > 1
  ) d;
  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Existen % valores clip_checkout_id duplicados en public.orders', v_dup_count;
  END IF;

  SELECT count(*) INTO v_dup_count
  FROM (
    SELECT clip_payment_id FROM public.orders WHERE clip_payment_id IS NOT NULL
    GROUP BY clip_payment_id HAVING count(*) > 1
  ) d;
  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Existen % valores clip_payment_id duplicados en public.orders', v_dup_count;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_idempotency_key_unique_idx
  ON public.orders (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_clip_checkout_id_unique_idx
  ON public.orders (clip_checkout_id)
  WHERE clip_checkout_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_clip_payment_id_unique_idx
  ON public.orders (clip_payment_id)
  WHERE clip_payment_id IS NOT NULL;

-- Validación estricta de definición real en pg_class / pg_index / pg_attribute / pg_get_indexdef
DO $$
DECLARE
  v_spec record;
  v_idx record;
  v_pred text;
  v_def text;
BEGIN
  FOR v_spec IN
    SELECT *
    FROM (VALUES
      ('orders_idempotency_key_unique_idx', 'idempotency_key'),
      ('orders_clip_checkout_id_unique_idx', 'clip_checkout_id'),
      ('orders_clip_payment_id_unique_idx', 'clip_payment_id')
    ) AS t(idx_name, col_name)
  LOOP
    SELECT
      c.oid AS index_oid,
      c.relkind,
      i.indrelid,
      i.indisunique,
      i.indisvalid,
      i.indisready,
      i.indislive,
      i.indnatts,
      i.indnkeyatts,
      i.indexprs,
      i.indpred,
      a.attname AS indexed_col_name,
      a.attisdropped
    INTO v_idx
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
    LEFT JOIN pg_attribute a
      ON a.attrelid = i.indrelid
     AND a.attnum = i.indkey[0]
    WHERE n.nspname = 'public'
      AND c.relname = v_spec.idx_name;

    IF NOT FOUND OR v_idx.relkind <> 'i' OR v_idx.indrelid IS NULL THEN
      RAISE EXCEPTION 'El índice único requerido public.% no existe o no es válido.', v_spec.idx_name;
    END IF;

    v_def := pg_get_indexdef(v_idx.index_oid);
    v_pred := coalesce(pg_get_expr(v_idx.indpred, v_idx.indrelid), '');

    IF v_idx.indrelid <> 'public.orders'::regclass THEN
      RAISE EXCEPTION 'El índice public.% no pertenece a public.orders (definición actual: %).', v_spec.idx_name, v_def;
    END IF;

    IF NOT v_idx.indisunique THEN
      RAISE EXCEPTION 'El índice public.% no es UNIQUE (definición actual: %).', v_spec.idx_name, v_def;
    END IF;

    IF NOT (v_idx.indisvalid AND v_idx.indisready AND v_idx.indislive) THEN
      RAISE EXCEPTION 'El índice public.% no está válido u operativo (valid=%, ready=%, live=%).',
        v_spec.idx_name, v_idx.indisvalid, v_idx.indisready, v_idx.indislive;
    END IF;

    IF v_idx.indnatts <> 1
       OR v_idx.indnkeyatts <> 1
       OR v_idx.indexprs IS NOT NULL
       OR v_idx.attisdropped IS DISTINCT FROM false
       OR v_idx.indexed_col_name IS DISTINCT FROM v_spec.col_name THEN
      RAISE EXCEPTION 'El índice public.% no indexa exactamente la columna % de public.orders (definición actual: %).',
        v_spec.idx_name, v_spec.col_name, v_def;
    END IF;

    IF v_idx.indpred IS NULL
       OR btrim(regexp_replace(v_pred, '\s+', ' ', 'g')) NOT IN (
         '(' || v_spec.col_name || ' IS NOT NULL)',
         v_spec.col_name || ' IS NOT NULL'
       )
       OR v_def NOT LIKE 'CREATE UNIQUE INDEX %'
       OR position('WHERE ' IN v_def) = 0 THEN
      RAISE EXCEPTION 'El índice public.% no cumple la condición parcial "WHERE % IS NOT NULL" (predicado: %, definición: %).',
        v_spec.idx_name, v_spec.col_name, v_pred, v_def;
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. Tablas privadas de reservas, asignaciones de inventario, webhooks y alertas
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.inventory_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty > 0 AND qty <= 20),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'released')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  released_at timestamptz,
  release_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, product_id)
);

CREATE INDEX IF NOT EXISTS inventory_reservations_active_product_idx
  ON private.inventory_reservations (product_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS inventory_reservations_active_order_idx
  ON private.inventory_reservations (order_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS inventory_reservations_active_expires_idx
  ON private.inventory_reservations (expires_at)
  WHERE status = 'active';

-- Registro auditable por artículo para garantizar cero doble descuento y
-- distinguir descuentos completos, parciales, faltantes, eliminados o cambio de modo.
CREATE TABLE IF NOT EXISTS private.order_inventory_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  product_slug text NOT NULL,
  expected_inventory_mode text,
  actual_inventory_mode text,
  requested_qty integer NOT NULL CHECK (requested_qty > 0),
  deducted_qty integer NOT NULL DEFAULT 0 CHECK (deducted_qty >= 0 AND deducted_qty <= requested_qty),
  missing_qty integer NOT NULL DEFAULT 0 CHECK (missing_qty >= 0 AND missing_qty <= requested_qty),
  other_reserved_qty integer NOT NULL DEFAULT 0 CHECK (other_reserved_qty >= 0),
  allocation_status text NOT NULL
    CHECK (allocation_status IN ('fulfilled', 'partial', 'shortage', 'missing_product', 'mode_changed', 'not_tracked')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, item_key)
);

CREATE INDEX IF NOT EXISTS order_inventory_allocations_order_idx
  ON private.order_inventory_allocations (order_id);

CREATE TABLE IF NOT EXISTS private.clip_webhook_events (
  webhook_id text PRIMARY KEY,
  checkout_id text NOT NULL,
  event_type text,
  status text NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'processed', 'ignored', 'alerted', 'failed')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  lease_expires_at timestamptz NOT NULL DEFAULT (now() + interval '60 seconds'),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE private.clip_webhook_events
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz NOT NULL DEFAULT (now() + interval '60 seconds');

-- Asegurar que el CHECK de clip_webhook_events acepte `processing` en instalaciones previas
DO $$
DECLARE
  v_conname text;
  v_condef text;
BEGIN
  SELECT c.conname, pg_get_constraintdef(c.oid)
  INTO v_conname, v_condef
  FROM pg_constraint c
  WHERE c.conrelid = 'private.clip_webhook_events'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%received%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE private.clip_webhook_events DROP CONSTRAINT %I', v_conname);
    UPDATE private.clip_webhook_events SET status = 'processing' WHERE status = 'received';
    ALTER TABLE private.clip_webhook_events
      ADD CONSTRAINT clip_webhook_events_status_valid
      CHECK (status IN ('processing', 'processed', 'ignored', 'alerted', 'failed'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS clip_webhook_events_checkout_idx
  ON private.clip_webhook_events (checkout_id, received_at DESC);

CREATE TABLE IF NOT EXISTS private.order_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  order_number text,
  clip_checkout_id text,
  alert_type text NOT NULL,
  severity text NOT NULL DEFAULT 'high' CHECK (severity IN ('medium', 'high', 'critical')),
  message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE private.order_alerts
  ADD COLUMN IF NOT EXISTS dedupe_key text,
  ADD COLUMN IF NOT EXISTS occurrence_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS resolved_by uuid,
  ADD COLUMN IF NOT EXISTS resolution_note text;

CREATE INDEX IF NOT EXISTS order_alerts_order_idx
  ON private.order_alerts (order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS order_alerts_unresolved_idx
  ON private.order_alerts (created_at DESC)
  WHERE resolved_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS order_alerts_open_dedupe_unique_idx
  ON private.order_alerts (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL;

REVOKE ALL ON TABLE private.inventory_reservations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.order_inventory_allocations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.clip_webhook_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.order_alerts FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE private.inventory_reservations TO service_role;
GRANT ALL ON TABLE private.order_inventory_allocations TO service_role;
GRANT ALL ON TABLE private.clip_webhook_events TO service_role;
GRANT ALL ON TABLE private.order_alerts TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Refuerzo de `private.validate_order_integrity()` (SECURITY INVOKER)
--    Espejo exacto de `src/lib/order-state.ts`:
--      - `v_is_privileged` valida JWT `service_role` o sesión administrativa directa sin JWT cliente.
--      - Inmutabilidad total para roles no privilegiados sobre columnas financieras,
--        artículos, datos de cliente, referencias CLIP y estado de surtido.
--      - Bloqueo de cancelación manual de pedidos CLIP cuando existe un checkout
--        activo (`clip_checkout_id IS NOT NULL` en `payment_created`/`clip_uncertain`)
--        para impedir saltarse la conciliación del servidor.
--      - Bloqueo de cancelación manual sobre cualquier pedido pagado/enviado/entregado.
--      - Bloqueo de envío o entrega (`shipped`/`delivered`) cuando el pedido tiene
--        incidencias de inventario o revisión pendiente (`fulfillment_status IN ('inventory_issue', 'requires_review')`).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.validate_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_is_privileged boolean;
  v_elem jsonb;
  v_qty integer;
  v_price numeric;
  v_total_units integer := 0;
  v_calc_cents bigint := 0;
  v_calc_subtotal numeric(12,2);
  v_calc_total numeric(12,2);
BEGIN
  v_jwt_role := coalesce(auth.role(), '');
  v_is_privileged :=
    v_jwt_role = 'service_role'
    OR (
      v_jwt_role = ''
      AND current_user IN ('postgres', 'supabase_admin', 'service_role')
    );

  -- Solo el servidor (`service_role`) puede crear pedidos
  IF TG_OP = 'INSERT' AND NOT v_is_privileged THEN
    RAISE EXCEPTION 'Solo el servidor autorizado puede crear pedidos'
      USING ERRCODE = '42501';
  END IF;

  -- En UPDATE de roles no privilegiados (`authenticated` / admin desde cliente):
  -- impedir alteración de artículos, importes, métodos, datos del pedido,
  -- referencias CLIP y controles internos; aplicar reglas estrictas de transición.
  IF TG_OP = 'UPDATE' AND NOT v_is_privileged THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.order_number IS DISTINCT FROM OLD.order_number
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
       OR NEW.customer_email IS DISTINCT FROM OLD.customer_email
       OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone
       OR NEW.shipping_address IS DISTINCT FROM OLD.shipping_address
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.items IS DISTINCT FROM OLD.items
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.fee IS DISTINCT FROM OLD.fee
       OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.shipping_method IS DISTINCT FROM OLD.shipping_method
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
       OR NEW.msi_months IS DISTINCT FROM OLD.msi_months
       OR NEW.clip_checkout_id IS DISTINCT FROM OLD.clip_checkout_id
       OR NEW.clip_payment_id IS DISTINCT FROM OLD.clip_payment_id
       OR NEW.clip_payload IS DISTINCT FROM OLD.clip_payload
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
       OR NEW.public_status_token_hash IS DISTINCT FROM OLD.public_status_token_hash
       OR NEW.clip_checkout_url IS DISTINCT FROM OLD.clip_checkout_url
       OR NEW.clip_expires_at IS DISTINCT FROM OLD.clip_expires_at
       OR NEW.clip_receipt_no IS DISTINCT FROM OLD.clip_receipt_no
       OR NEW.clip_installments_applied IS DISTINCT FROM OLD.clip_installments_applied
       OR NEW.internal_clip_commission_cents IS DISTINCT FROM OLD.internal_clip_commission_cents
       OR NEW.internal_clip_net_cents IS DISTINCT FROM OLD.internal_clip_net_cents
       OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
       OR NEW.stock_deducted_at IS DISTINCT FROM OLD.stock_deducted_at
       OR NEW.inventory_alert IS DISTINCT FROM OLD.inventory_alert
       OR NEW.fulfillment_status IS DISTINCT FROM OLD.fulfillment_status
       OR NEW.inventory_deduction_status IS DISTINCT FROM OLD.inventory_deduction_status THEN
      RAISE EXCEPTION 'Los importes, artículos, referencias de pago y controles internos de un pedido son inmutables tras su creación'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'delivered' THEN
        RAISE EXCEPTION 'Un pedido ya entregado no puede cambiar de estado manualmente'
          USING ERRCODE = '42501';
      END IF;

      -- Ningún pedido ya pagado, enviado o entregado puede cancelarse manualmente
      -- sin un procedimiento autorizado de devolución/reembolso.
      IF NEW.status = 'cancelled' AND OLD.status IN ('paid', 'shipped', 'delivered') THEN
        RAISE EXCEPTION 'Los pedidos pagados, enviados o entregados no pueden cancelarse manualmente sin un procedimiento de devolución autorizado (estado actual: %)',
          OLD.status
          USING ERRCODE = '42501';
      END IF;

      -- Impedir envío o entrega si el pedido tiene incidencias de inventario sin resolver.
      IF NEW.status IN ('shipped', 'delivered')
         AND OLD.fulfillment_status IN ('inventory_issue', 'requires_review') THEN
        RAISE EXCEPTION 'No se puede enviar ni entregar un pedido con incidencias de inventario sin resolución administrativa previa (fulfillment_status: %)',
          OLD.fulfillment_status
          USING ERRCODE = '42501';
      END IF;

      IF OLD.payment_method IN ('clip', 'clip_msi') THEN
        IF NEW.status = 'paid' THEN
          RAISE EXCEPTION 'Los pedidos con CLIP sólo pueden marcarse como pagados mediante confirmación verificada del servidor'
            USING ERRCODE = '42501';
        END IF;

        IF NEW.status = 'cancelled' THEN
          -- Si el pedido CLIP tiene un checkout activo o incierto, exigir flujo de conciliación
          -- vía servidor (`service_role`), jamás cancelación directa desde cliente.
          IF OLD.clip_checkout_id IS NOT NULL
             AND OLD.status IN ('payment_created', 'clip_uncertain') THEN
            RAISE EXCEPTION 'No se puede cancelar directamente un pedido CLIP con checkout activo; requiere conciliación verificada desde el servidor'
              USING ERRCODE = '42501';
          END IF;

          IF OLD.status NOT IN ('pending', 'rejected', 'clip_error', 'failed', 'expired') THEN
            RAISE EXCEPTION 'No se puede cancelar manualmente un pedido CLIP en estado (%)',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
        ELSIF NEW.status = 'shipped' THEN
          IF OLD.status <> 'paid' THEN
            RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido CLIP cuyo pago haya sido confirmado (estado actual: %)',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
          NEW.fulfillment_status := 'shipped';
        ELSIF NEW.status = 'delivered' THEN
          IF OLD.status NOT IN ('paid', 'shipped') THEN
            RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido CLIP previamente pagado o enviado (estado actual: %)',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
          NEW.fulfillment_status := 'delivered';
        ELSE
          RAISE EXCEPTION 'Estado (%) no permitido para actualización manual en pedidos CLIP',
            NEW.status
            USING ERRCODE = '42501';
        END IF;
      ELSE
        -- Pedidos en efectivo, transferencia o a convenir: gestión legítima
        IF NEW.status NOT IN ('paid', 'cancelled', 'shipped', 'delivered') THEN
          RAISE EXCEPTION 'Estado (%) no permitido para actualización manual',
            NEW.status
            USING ERRCODE = '42501';
        END IF;

        IF NEW.status = 'shipped' THEN
          NEW.fulfillment_status := 'shipped';
        ELSIF NEW.status = 'delivered' THEN
          NEW.fulfillment_status := 'delivered';
        ELSIF NEW.status = 'cancelled' THEN
          NEW.fulfillment_status := 'cancelled';
        ELSIF NEW.status = 'paid' AND OLD.fulfillment_status = 'pending' THEN
          NEW.fulfillment_status := 'ready_to_fulfill';
        END IF;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- En UPDATE privilegiado (`service_role`) sobre pedidos CLIP / CLIP MSI:
  -- impedir degradación de pedidos pagados/enviados/entregados/cancelados y
  -- bloquear envío/entrega si existen incidencias de inventario sin resolver.
  IF TG_OP = 'UPDATE'
     AND v_is_privileged
     AND OLD.payment_method IN ('clip', 'clip_msi')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status IN ('shipped', 'delivered')
       AND NEW.fulfillment_status IN ('inventory_issue', 'requires_review') THEN
      RAISE EXCEPTION 'No se puede avanzar a % mientras existan incidencias de inventario sin resolver (fulfillment_status: %)',
        NEW.status, NEW.fulfillment_status
        USING ERRCODE = '42501';
    END IF;

    IF OLD.status = 'delivered' THEN
      RAISE EXCEPTION 'Un pedido CLIP ya entregado no puede cambiar ni degradar su estado a (%)',
        NEW.status
        USING ERRCODE = '42501';
    ELSIF OLD.status = 'shipped' THEN
      IF NEW.status <> 'delivered' THEN
        RAISE EXCEPTION 'Un pedido CLIP enviado sólo puede avanzar a delivered, no a (%)',
          NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status = 'paid' THEN
      IF NEW.status NOT IN ('shipped', 'delivered') THEN
        RAISE EXCEPTION 'Un pedido CLIP pagado no puede regresar ni cancelarse al estado (%); sólo puede avanzar a shipped o delivered',
          NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'Un pedido CLIP cancelado no puede transicionar al estado (%)',
        NEW.status
        USING ERRCODE = '42501';
    ELSIF OLD.status = 'pending' THEN
      IF NEW.status NOT IN ('payment_created', 'clip_uncertain', 'clip_error', 'rejected', 'failed', 'expired', 'cancelled', 'paid') THEN
        RAISE EXCEPTION 'Transición inválida en pedido CLIP desde pending hacia (%)',
          NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status = 'payment_created' THEN
      IF NEW.status NOT IN ('paid', 'rejected', 'failed', 'expired', 'cancelled') THEN
        RAISE EXCEPTION 'Transición inválida en pedido CLIP desde payment_created hacia (%)',
          NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status = 'clip_uncertain' THEN
      IF NEW.status NOT IN ('payment_created', 'clip_error', 'paid', 'rejected', 'failed', 'expired', 'cancelled') THEN
        RAISE EXCEPTION 'Transición inválida en pedido CLIP desde clip_uncertain hacia (%)',
          NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSIF OLD.status IN ('rejected', 'failed', 'clip_error', 'expired') THEN
      IF NEW.status NOT IN ('paid', 'rejected', 'failed', 'expired', 'cancelled') THEN
        RAISE EXCEPTION 'Transición inválida en pedido CLIP desde (%) hacia (%)',
          OLD.status, NEW.status
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Estado de origen no reconocido (%) para transición de pedido CLIP hacia (%)',
        OLD.status, NEW.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Validar datos básicos obligatorios y métodos de envío/pago permitidos
  IF coalesce(btrim(NEW.order_number), '') = ''
     OR coalesce(btrim(NEW.customer_name), '') = ''
     OR coalesce(btrim(NEW.customer_email), '') = '' THEN
    RAISE EXCEPTION 'El pedido requiere número de orden, nombre y correo del cliente'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.shipping_method NOT IN ('recoger_tienda', 'convenir', 'uber', 'paqueteria') THEN
    RAISE EXCEPTION 'Método de envío inválido (%)', NEW.shipping_method
      USING ERRCODE = '22023';
  END IF;

  IF NEW.payment_method NOT IN ('clip', 'clip_msi', 'convenir', 'transferencia', 'efectivo') THEN
    RAISE EXCEPTION 'Método de pago inválido (%)', NEW.payment_method
      USING ERRCODE = '22023';
  END IF;

  IF NEW.payment_method = 'clip_msi' THEN
    IF NEW.msi_months IS NULL OR NEW.msi_months NOT IN (3, 6, 9, 12, 18, 24) THEN
      RAISE EXCEPTION 'Plazo MSI inválido para pago con Clip a meses (permitidos: 3, 6, 9, 12, 18 o 24)'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.msi_months IS NOT NULL THEN
    RAISE EXCEPTION 'Solo los pedidos con pago clip_msi pueden especificar msi_months'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.fee IS NULL OR NEW.fee < 0 THEN
    RAISE EXCEPTION 'La comisión del pedido no puede ser negativa'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.payment_method IN ('convenir', 'transferencia', 'efectivo') AND NEW.fee <> 0 THEN
    RAISE EXCEPTION 'Los pagos por transferencia, efectivo o a convenir no deben incluir comisión'
      USING ERRCODE = '22023';
  END IF;

  -- Validar estructura y coherencia matemática de artículos, subtotal, fee y total
  IF TG_OP = 'INSERT'
     OR NEW.items IS DISTINCT FROM OLD.items
     OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
     OR NEW.fee IS DISTINCT FROM OLD.fee
     OR NEW.total IS DISTINCT FROM OLD.total THEN

    IF NEW.items IS NULL OR jsonb_typeof(NEW.items) <> 'array' OR jsonb_array_length(NEW.items) = 0 THEN
      RAISE EXCEPTION 'El pedido debe contener al menos un artículo válido'
        USING ERRCODE = '22023';
    END IF;

    FOR v_elem IN SELECT * FROM jsonb_array_elements(NEW.items) LOOP
      IF jsonb_typeof(v_elem) <> 'object'
         OR coalesce(btrim(v_elem ->> 'slug'), '') = ''
         OR (v_elem ->> 'qty') IS NULL
         OR (v_elem ->> 'price') IS NULL
         OR (v_elem ->> 'qty') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Artículo inválido en el pedido'
          USING ERRCODE = '22023';
      END IF;

      v_qty := (v_elem ->> 'qty')::integer;
      v_price := (v_elem ->> 'price')::numeric;

      IF v_qty < 1 OR v_qty > 20 THEN
        RAISE EXCEPTION 'Cantidad fuera de rango permitido (1 a 20 unidades por artículo)'
          USING ERRCODE = '22023';
      END IF;
      IF v_price <= 0 OR v_price > 9999999.99 THEN
        RAISE EXCEPTION 'Precio de artículo inválido en el pedido'
          USING ERRCODE = '22023';
      END IF;

      v_total_units := v_total_units + v_qty;
      v_calc_cents := v_calc_cents + round(v_price * 100) * v_qty;
    END LOOP;

    IF v_total_units > 100 THEN
      RAISE EXCEPTION 'Un pedido no puede superar las 100 unidades totales'
        USING ERRCODE = '22023';
    END IF;

    v_calc_subtotal := round(v_calc_cents / 100.0, 2);
    IF NEW.subtotal IS NULL OR NEW.subtotal <= 0 OR abs(NEW.subtotal - v_calc_subtotal) > 0.01 THEN
      RAISE EXCEPTION 'El subtotal del pedido (%) no coincide con la suma de sus artículos (%)',
        NEW.subtotal, v_calc_subtotal
        USING ERRCODE = '22023';
    END IF;

    v_calc_total := round(NEW.subtotal + NEW.fee, 2);
    IF NEW.total IS NULL OR NEW.total <= 0 OR abs(NEW.total - v_calc_total) > 0.01 THEN
      RAISE EXCEPTION 'El total del pedido (%) no coincide con subtotal + comisión (%)',
        NEW.total, v_calc_total
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Verificar ausencia de triggers duplicados, crear sólo si falta y habilitar explícitamente
DO $$
DECLARE
  v_other_triggers text;
BEGIN
  SELECT string_agg(t.tgname, ', ')
  INTO v_other_triggers
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE t.tgrelid = 'public.orders'::regclass
    AND NOT t.tgisinternal
    AND n.nspname = 'private'
    AND p.proname = 'validate_order_integrity'
    AND t.tgname <> 'trg_orders_validate_integrity';

  IF v_other_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'Se detectaron triggers duplicados en public.orders que invocan private.validate_order_integrity(): %',
      v_other_triggers;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'trg_orders_validate_integrity'
      AND tgrelid = 'public.orders'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_orders_validate_integrity
      BEFORE INSERT OR UPDATE ON public.orders
      FOR EACH ROW
      EXECUTE FUNCTION private.validate_order_integrity();
  END IF;
END
$$;

ALTER TABLE public.orders ENABLE TRIGGER trg_orders_validate_integrity;

-- Validación estricta completa del trigger (mismas garantías que Etapa 1)
DO $$
DECLARE
  v_trg record;
  v_trg_def text;
BEGIN
  SELECT
    t.oid,
    t.tgtype,
    t.tgenabled,
    t.tgqual,
    t.tgattr,
    n.nspname AS fn_schema,
    p.proname AS fn_name,
    p.pronargs AS fn_nargs
  INTO v_trg
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE t.tgrelid = 'public.orders'::regclass
    AND t.tgname = 'trg_orders_validate_integrity'
    AND NOT t.tgisinternal;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no existe sobre public.orders';
  END IF;

  v_trg_def := pg_get_triggerdef(v_trg.oid);

  IF v_trg.fn_schema <> 'private'
     OR v_trg.fn_name <> 'validate_order_integrity'
     OR v_trg.fn_nargs <> 0 THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no invoca private.validate_order_integrity() (definición: %)',
      v_trg_def;
  END IF;

  -- Máscara exacta BEFORE INSERT OR UPDATE FOR EACH ROW (sin DELETE, TRUNCATE ni INSTEAD OF)
  IF NOT (
    (v_trg.tgtype & 1) <> 0
    AND (v_trg.tgtype & 2) <> 0
    AND (v_trg.tgtype & 4) <> 0
    AND (v_trg.tgtype & 16) <> 0
    AND (v_trg.tgtype & 8) = 0
    AND (v_trg.tgtype & 32) = 0
    AND (v_trg.tgtype & 64) = 0
  ) THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity tiene tgtype incompatible (tgtype=%, definición: %). Debe ser exactamente BEFORE INSERT OR UPDATE FOR EACH ROW.',
      v_trg.tgtype, v_trg_def;
  END IF;

  IF v_trg.tgqual IS NOT NULL
     OR coalesce(btrim(v_trg.tgattr::text), '') <> '' THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no debe tener cláusula WHEN ni restricción UPDATE OF por columnas (definición: %).',
      v_trg_def;
  END IF;

  IF v_trg.tgenabled NOT IN ('O', 'A') THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no quedó habilitado (tgenabled=%, definición: %).',
      v_trg.tgenabled, v_trg_def;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 5. Funciones RPC atómicas exclusivas de `service_role`
-- -----------------------------------------------------------------------------

-- 5.1 Crear pedido CLIP con idempotencia estricta, snapshot de product_id/inventory_mode
--     y reserva atómica de inventario físico (`tracked`).
CREATE OR REPLACE FUNCTION public.create_clip_order_atomic(
  p_idempotency_key text,
  p_request_fingerprint text,
  p_order_number text,
  p_user_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_shipping_address text,
  p_shipping_method text,
  p_payment_method text,
  p_msi_months integer,
  p_items jsonb,
  p_subtotal numeric,
  p_fee numeric,
  p_total numeric,
  p_notes text,
  p_public_status_token_hash text,
  p_internal_clip_commission_cents integer,
  p_internal_clip_net_cents integer,
  p_reservation_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_order_id uuid;
  v_prod record;
  v_slug text;
  v_qty integer;
  v_active_reserved integer;
  v_available integer;
  v_item_slugs text[];
  v_qty_by_slug jsonb := '{}'::jsonb;
  v_meta_by_slug jsonb := '{}'::jsonb;
  v_enriched_items jsonb := '[]'::jsonb;
  v_elem jsonb;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF coalesce(btrim(p_idempotency_key), '') = '' THEN
    RAISE EXCEPTION 'Se requiere idempotency_key para crear el pedido' USING ERRCODE = '22023';
  END IF;

  -- Serializar solicitudes concurrentes con la misma clave de idempotencia
  PERFORM pg_advisory_xact_lock(hashtextextended('clip_idempotency:' || p_idempotency_key, 0));

  SELECT * INTO v_existing
  FROM public.orders
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_fingerprint IS DISTINCT FROM p_request_fingerprint
       OR v_existing.user_id IS DISTINCT FROM p_user_id
       OR lower(btrim(v_existing.customer_email)) IS DISTINCT FROM lower(btrim(p_customer_email)) THEN
      RAISE EXCEPTION 'La clave de idempotencia corresponde a un cliente o contenido de pedido diferente'
        USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'action', 'existing',
      'id', v_existing.id,
      'order_number', v_existing.order_number,
      'status', v_existing.status,
      'total', v_existing.total,
      'clip_checkout_id', v_existing.clip_checkout_id,
      'clip_checkout_url', v_existing.clip_checkout_url,
      'clip_expires_at', v_existing.clip_expires_at
    );
  END IF;

  -- Consolidar cantidades por slug
  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_slug := btrim(v_elem ->> 'slug');
    v_qty := (v_elem ->> 'qty')::integer;
    v_qty_by_slug := jsonb_set(
      v_qty_by_slug,
      ARRAY[v_slug],
      to_jsonb(coalesce((v_qty_by_slug ->> v_slug)::integer, 0) + v_qty),
      true
    );
  END LOOP;

  SELECT array_agg(key ORDER BY key) INTO v_item_slugs
  FROM jsonb_object_keys(v_qty_by_slug) AS key;

  IF v_item_slugs IS NULL OR coalesce(array_length(v_item_slugs, 1), 0) = 0 THEN
    RAISE EXCEPTION 'El pedido debe contener al menos un artículo válido.'
      USING ERRCODE = '22023';
  END IF;

  -- Bloquear productos en orden determinístico (ORDER BY id) para evitar deadlocks
  FOR v_prod IN
    SELECT id, slug, name, price, stock, inventory_mode, is_active
    FROM public.products
    WHERE slug = ANY(v_item_slugs)
    ORDER BY id
    FOR UPDATE
  LOOP
    v_qty := (v_qty_by_slug ->> v_prod.slug)::integer;

    IF NOT v_prod.is_active THEN
      RAISE EXCEPTION 'El producto "%" ya no está disponible.', v_prod.name
        USING ERRCODE = 'P0001';
    END IF;

    IF v_prod.price IS NULL OR v_prod.price <= 0 THEN
      RAISE EXCEPTION 'El producto "%" está agotado.', v_prod.name
        USING ERRCODE = 'P0001';
    END IF;

    IF v_prod.inventory_mode = 'tracked' THEN
      -- Considera TODAS las reservas activas (no libera por reloj mientras el checkout pueda cobrarse)
      SELECT coalesce(sum(qty), 0)::integer
      INTO v_active_reserved
      FROM private.inventory_reservations
      WHERE product_id = v_prod.id
        AND status = 'active';

      v_available := greatest(0, v_prod.stock - v_active_reserved);
      IF v_qty > v_available THEN
        IF v_available = 0 THEN
          RAISE EXCEPTION 'El producto "%" no tiene unidades disponibles en este momento (existencias reservadas o agotadas).',
            v_prod.name
            USING ERRCODE = 'P0001';
        ELSE
          RAISE EXCEPTION 'Sólo hay % unidad(es) disponible(s) de "%" en este momento.',
            v_available, v_prod.name
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;

    v_meta_by_slug := jsonb_set(
      v_meta_by_slug,
      ARRAY[v_prod.slug],
      jsonb_build_object(
        'product_id', v_prod.id::text,
        'inventory_mode', v_prod.inventory_mode
      ),
      true
    );
  END LOOP;

  IF (SELECT count(*) FROM public.products WHERE slug = ANY(v_item_slugs)) <> array_length(v_item_slugs, 1) THEN
    RAISE EXCEPTION 'Uno o más productos del pedido ya no existen en el catálogo.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Preservar snapshot estable de `product_id` e `inventory_mode` en `orders.items`
  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_slug := btrim(v_elem ->> 'slug');
    v_enriched_items := v_enriched_items || jsonb_build_array(
      v_elem || (v_meta_by_slug -> v_slug)
    );
  END LOOP;

  INSERT INTO public.orders (
    order_number,
    user_id,
    customer_name,
    customer_email,
    customer_phone,
    shipping_address,
    shipping_method,
    payment_method,
    msi_months,
    items,
    subtotal,
    fee,
    total,
    notes,
    status,
    fulfillment_status,
    inventory_deduction_status,
    idempotency_key,
    request_fingerprint,
    public_status_token_hash,
    internal_clip_commission_cents,
    internal_clip_net_cents,
    clip_expires_at
  ) VALUES (
    p_order_number,
    p_user_id,
    p_customer_name,
    p_customer_email,
    p_customer_phone,
    p_shipping_address,
    p_shipping_method,
    p_payment_method,
    p_msi_months,
    v_enriched_items,
    p_subtotal,
    p_fee,
    p_total,
    p_notes,
    'pending',
    'pending',
    'none',
    p_idempotency_key,
    p_request_fingerprint,
    p_public_status_token_hash,
    p_internal_clip_commission_cents,
    p_internal_clip_net_cents,
    p_reservation_expires_at
  )
  RETURNING id INTO v_order_id;

  -- Insertar reservas temporales activas únicamente para productos `tracked`
  INSERT INTO private.inventory_reservations (
    order_id,
    product_id,
    qty,
    status,
    expires_at
  )
  SELECT
    v_order_id,
    p.id,
    (v_qty_by_slug ->> p.slug)::integer,
    'active',
    p_reservation_expires_at
  FROM public.products p
  WHERE p.slug = ANY(v_item_slugs)
    AND p.inventory_mode = 'tracked';

  RETURN jsonb_build_object(
    'action', 'created',
    'id', v_order_id,
    'order_number', p_order_number,
    'status', 'pending',
    'total', p_total
  );
END;
$$;

-- 5.2 Asociar checkout CLIP creado (jamás sobrescribe silenciosamente un checkout diferente)
CREATE OR REPLACE FUNCTION public.attach_clip_checkout_atomic(
  p_order_id uuid,
  p_clip_checkout_id text,
  p_clip_checkout_url text,
  p_clip_expires_at timestamptz,
  p_clip_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF coalesce(btrim(p_clip_checkout_id), '') = '' THEN
    RAISE EXCEPTION 'Se requiere p_clip_checkout_id válido' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado (%)' , p_order_id USING ERRCODE = 'P0001';
  END IF;

  -- Prohibir sobrescritura silenciosa de un checkout previamente asociado
  IF v_order.clip_checkout_id IS NOT NULL THEN
    IF v_order.clip_checkout_id <> p_clip_checkout_id THEN
      RAISE EXCEPTION 'El pedido % ya tiene asociado el checkout CLIP %; no se permite sustituirlo por %',
        v_order.order_number, v_order.clip_checkout_id, p_clip_checkout_id
        USING ERRCODE = '23505';
    END IF;

    -- Mismo checkout_id: operación idempotente sin degradar estados avanzados
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'id', p_order_id,
      'status', v_order.status,
      'clip_checkout_id', v_order.clip_checkout_id
    );
  END IF;

  IF v_order.status NOT IN ('pending', 'clip_uncertain') THEN
    RAISE EXCEPTION 'No se puede asociar un checkout CLIP a un pedido en estado %', v_order.status
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
  SET
    clip_checkout_id = p_clip_checkout_id,
    clip_checkout_url = p_clip_checkout_url,
    clip_expires_at = coalesce(p_clip_expires_at, clip_expires_at),
    clip_payload = p_clip_payload,
    status = 'payment_created',
    updated_at = now()
  WHERE id = p_order_id;

  IF p_clip_expires_at IS NOT NULL THEN
    UPDATE private.inventory_reservations
    SET
      expires_at = p_clip_expires_at + interval '10 minutes',
      updated_at = now()
    WHERE order_id = p_order_id
      AND status = 'active';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'id', p_order_id,
    'status', 'payment_created',
    'clip_checkout_id', p_clip_checkout_id
  );
END;
$$;

-- 5.3 Liberar reservas y marcar estado no pagado definitivo con verificación de origen
CREATE OR REPLACE FUNCTION public.release_clip_order_atomic(
  p_order_id uuid,
  p_new_status text,
  p_reason text,
  p_clip_payload jsonb DEFAULT NULL,
  p_verified_source text DEFAULT 'clip_verified_expired'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_released_count integer := 0;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF p_new_status NOT IN ('clip_error', 'expired', 'cancelled') THEN
    RAISE EXCEPTION 'Estado de liberación inválido (%)' , p_new_status USING ERRCODE = '22023';
  END IF;

  IF p_verified_source NOT IN (
    'clip_create_definitive_error',
    'clip_verified_expired',
    'clip_verified_cancelled',
    'admin_verified_no_active_checkout'
  ) THEN
    RAISE EXCEPTION 'Origen de liberación no autorizado (%)' , p_verified_source USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'not_found');
  END IF;

  -- Jamás degradar pedidos pagados, enviados o entregados
  IF v_order.status IN ('paid', 'shipped', 'delivered') THEN
    RETURN jsonb_build_object(
      'updated', false,
      'already_fulfilled', true,
      'status', v_order.status
    );
  END IF;

  -- Impedir liberar un pedido con checkout CLIP asociado sin verificación explícita de CLIP
  IF v_order.clip_checkout_id IS NOT NULL
     AND p_verified_source IN ('clip_create_definitive_error', 'admin_verified_no_active_checkout')
     AND v_order.status IN ('payment_created', 'clip_uncertain') THEN
    RAISE EXCEPTION 'No se puede liberar el pedido % mientras exista el checkout CLIP % sin confirmación de expiración o cancelación por parte de CLIP',
      v_order.order_number, v_order.clip_checkout_id
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
  SET
    status = p_new_status,
    fulfillment_status = CASE WHEN p_new_status = 'cancelled' THEN 'cancelled' ELSE fulfillment_status END,
    clip_payload = coalesce(p_clip_payload, clip_payload),
    updated_at = now()
  WHERE id = p_order_id;

  UPDATE private.inventory_reservations
  SET
    status = 'released',
    released_at = now(),
    release_reason = p_verified_source || ':' || coalesce(p_reason, ''),
    updated_at = now()
  WHERE order_id = p_order_id
    AND status = 'active';

  GET DIAGNOSTICS v_released_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'updated', true,
    'status', p_new_status,
    'released_reservations', v_released_count
  );
END;
$$;

-- 5.4 Confirmar pago CLIP verificado respetando reservas activas de OTROS pedidos,
--     usando identificadores estables (`product_id`) y modo de inventario snapshot,
--     sin descuentos dobles, sin existencias negativas y separando estado financiero vs surtido.
CREATE OR REPLACE FUNCTION public.confirm_clip_order_payment_atomic(
  p_order_id uuid,
  p_clip_payment_id text,
  p_clip_receipt_no text,
  p_clip_installments integer,
  p_clip_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_conflict_order_number text;
  v_elem jsonb;
  v_slug text;
  v_product_id_text text;
  v_product_id uuid;
  v_expected_mode text;
  v_item_key text;
  v_qty integer;
  v_grouped jsonb := '{}'::jsonb;
  v_entry jsonb;
  v_key text;
  v_prod record;
  v_existing_alloc private.order_inventory_allocations%ROWTYPE;
  v_other_reserved integer;
  v_uncommitted integer;
  v_deductible integer;
  v_missing integer;
  v_alloc_status text;
  v_alloc_note text;
  v_issues text[] := ARRAY[]::text[];
  v_any_deducted boolean := false;
  v_any_missing boolean := false;
  v_any_issue boolean := false;
  v_deduction_status text;
  v_fulfillment_status text;
  v_alert_text text := NULL;
  v_dedupe_key text;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF coalesce(btrim(p_clip_payment_id), '') = '' THEN
    RAISE EXCEPTION 'Se requiere un identificador único de pago CLIP verificado (p_clip_payment_id)'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('action', 'not_found');
  END IF;

  -- Idempotencia estricta: si ya fue pagado/enviado/entregado, jamás volver a descontar stock
  IF v_order.status IN ('paid', 'shipped', 'delivered') THEN
    RETURN jsonb_build_object(
      'action', 'already_paid',
      'status', v_order.status,
      'fulfillment_status', v_order.fulfillment_status,
      'stock_deducted', false
    );
  END IF;

  -- Verificar que el `clip_payment_id` no pertenezca ya a otro pedido distinto
  SELECT order_number INTO v_conflict_order_number
  FROM public.orders
  WHERE clip_payment_id = p_clip_payment_id
    AND id <> v_order.id
  LIMIT 1;

  IF v_conflict_order_number IS NOT NULL THEN
    v_dedupe_key := format('DUP_PAY:%s:%s', v_order.id, p_clip_payment_id);
    INSERT INTO private.order_alerts (
      order_id, order_number, clip_checkout_id, alert_type, severity, message, details, dedupe_key
    ) VALUES (
      v_order.id,
      v_order.order_number,
      v_order.clip_checkout_id,
      'DUPLICATE_PAYMENT_ID_CONFLICT',
      'critical',
      format('El identificador de pago CLIP %s ya está asociado al pedido %s.', p_clip_payment_id, v_conflict_order_number),
      jsonb_build_object(
        'clip_payment_id', p_clip_payment_id,
        'clip_receipt_no', p_clip_receipt_no,
        'conflicting_order_number', v_conflict_order_number
      ),
      v_dedupe_key
    )
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
    DO UPDATE SET occurrence_count = private.order_alerts.occurrence_count + 1, last_seen_at = now();

    RETURN jsonb_build_object(
      'action', 'duplicate_payment_conflict',
      'status', v_order.status,
      'conflicting_order_number', v_conflict_order_number
    );
  END IF;

  -- Pago tardío verificado sobre un pedido previamente cancelado: registrar alerta deduplicada
  -- y marcar `fulfillment_status = 'requires_review'` para conciliación, surtido o reembolso.
  IF v_order.status = 'cancelled' THEN
    v_dedupe_key := format('LATE_CANCEL:%s:%s', v_order.id, p_clip_payment_id);
    INSERT INTO private.order_alerts (
      order_id, order_number, clip_checkout_id, alert_type, severity, message, details, dedupe_key
    ) VALUES (
      v_order.id,
      v_order.order_number,
      v_order.clip_checkout_id,
      'LATE_PAYMENT_ON_CANCELLED_ORDER',
      'critical',
      'Se confirmó un pago verificado en CLIP sobre un pedido previamente cancelado. Requiere revisión administrativa inmediata para conciliación financiera, surtido o reembolso.',
      jsonb_build_object(
        'clip_payment_id', p_clip_payment_id,
        'clip_receipt_no', p_clip_receipt_no,
        'clip_installments', p_clip_installments,
        'order_total', v_order.total
      ),
      v_dedupe_key
    )
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
    DO UPDATE SET occurrence_count = private.order_alerts.occurrence_count + 1, last_seen_at = now();

    UPDATE public.orders
    SET
      fulfillment_status = 'requires_review',
      inventory_alert = coalesce(inventory_alert, 'Pago tardío verificado sobre pedido cancelado: requiere revisión administrativa.'),
      clip_payload = p_clip_payload,
      updated_at = now()
    WHERE id = v_order.id;

    RETURN jsonb_build_object(
      'action', 'cancelled_conflict',
      'status', 'cancelled',
      'fulfillment_status', 'requires_review',
      'alert_created', true
    );
  END IF;

  -- Consolidar artículos por clave estable (`id:<uuid>` si existe snapshot `product_id`, sino `slug:<slug>`)
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_order.items) LOOP
    v_slug := btrim(v_elem ->> 'slug');
    v_product_id_text := nullif(btrim(coalesce(v_elem ->> 'product_id', '')), '');
    v_expected_mode := nullif(btrim(coalesce(v_elem ->> 'inventory_mode', '')), '');
    v_qty := (v_elem ->> 'qty')::integer;
    v_item_key := CASE WHEN v_product_id_text IS NOT NULL THEN 'id:' || v_product_id_text ELSE 'slug:' || v_slug END;

    IF v_grouped ? v_item_key THEN
      v_entry := v_grouped -> v_item_key;
      v_entry := jsonb_set(v_entry, ARRAY['qty'], to_jsonb(((v_entry ->> 'qty')::integer) + v_qty), true);
    ELSE
      v_entry := jsonb_build_object(
        'item_key', v_item_key,
        'product_id', v_product_id_text,
        'slug', v_slug,
        'expected_mode', v_expected_mode,
        'qty', v_qty
      );
    END IF;
    v_grouped := jsonb_set(v_grouped, ARRAY[v_item_key], v_entry, true);
  END LOOP;

  -- Procesar en orden determinístico por `item_key` (evita deadlocks)
  FOR v_key IN SELECT key FROM jsonb_object_keys(v_grouped) AS key ORDER BY key LOOP
    v_entry := v_grouped -> v_key;
    v_slug := v_entry ->> 'slug';
    v_product_id_text := nullif(v_entry ->> 'product_id', '');
    v_expected_mode := nullif(v_entry ->> 'expected_mode', '');
    v_qty := (v_entry ->> 'qty')::integer;
    v_product_id := CASE
      WHEN v_product_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN v_product_id_text::uuid
      ELSE NULL
    END;

    -- Prevención estricta de doble descuento por artículo
    SELECT * INTO v_existing_alloc
    FROM private.order_inventory_allocations
    WHERE order_id = v_order.id
      AND item_key = v_key;

    IF FOUND THEN
      IF v_existing_alloc.deducted_qty > 0 THEN v_any_deducted := true; END IF;
      IF v_existing_alloc.missing_qty > 0 THEN v_any_missing := true; END IF;
      IF v_existing_alloc.allocation_status NOT IN ('fulfilled', 'not_tracked') THEN
        v_any_issue := true;
      END IF;
      CONTINUE;
    END IF;

    -- Buscar y bloquear producto por `product_id` estable (fallback a `slug` solo en pedidos heredados)
    IF v_product_id IS NOT NULL THEN
      SELECT id, slug, name, stock, inventory_mode, is_active
      INTO v_prod
      FROM public.products
      WHERE id = v_product_id
      FOR UPDATE;
    ELSE
      SELECT id, slug, name, stock, inventory_mode, is_active
      INTO v_prod
      FROM public.products
      WHERE slug = v_slug
      FOR UPDATE;
    END IF;

    -- Producto eliminado o inexistente al momento del pago
    IF NOT FOUND THEN
      v_any_missing := true;
      v_any_issue := true;
      v_issues := array_append(v_issues, format('Producto inexistente o eliminado (%s, qty=%s)', v_slug, v_qty));

      INSERT INTO private.order_inventory_allocations (
        order_id, item_key, product_id, product_slug, expected_inventory_mode, actual_inventory_mode,
        requested_qty, deducted_qty, missing_qty, other_reserved_qty, allocation_status, notes
      ) VALUES (
        v_order.id, v_key, NULL, v_slug, v_expected_mode, NULL,
        v_qty, 0, v_qty, 0, 'missing_product', 'Producto eliminado o no localizado al confirmar el pago.'
      );
      CONTINUE;
    END IF;

    -- Detectar cambio de modo de inventario entre creación del pedido y confirmación del pago
    IF v_expected_mode IS NOT NULL AND v_expected_mode IS DISTINCT FROM v_prod.inventory_mode THEN
      v_any_issue := true;
      v_issues := array_append(
        v_issues,
        format('%s cambió de modo de inventario (%s -> %s)', v_prod.name, v_expected_mode, v_prod.inventory_mode)
      );
    END IF;

    -- Determinar si requiere descuento físico según el modo preservado del pedido o el actual `tracked`
    IF coalesce(v_expected_mode, v_prod.inventory_mode) = 'tracked' OR v_prod.inventory_mode = 'tracked' THEN
      -- Respetar estrictamente las reservas activas pertenecientes a OTROS pedidos
      SELECT coalesce(sum(qty), 0)::integer
      INTO v_other_reserved
      FROM private.inventory_reservations
      WHERE product_id = v_prod.id
        AND status = 'active'
        AND order_id <> v_order.id;

      v_uncommitted := greatest(0, v_prod.stock - v_other_reserved);
      v_deductible := least(v_qty, v_uncommitted);
      v_missing := v_qty - v_deductible;

      IF v_deductible > 0 THEN
        UPDATE public.products
        SET stock = stock - v_deductible, updated_at = now()
        WHERE id = v_prod.id;
        v_any_deducted := true;
      END IF;

      IF v_missing = 0 THEN
        v_alloc_status := CASE
          WHEN v_expected_mode IS NOT NULL AND v_expected_mode IS DISTINCT FROM v_prod.inventory_mode THEN 'mode_changed'
          ELSE 'fulfilled'
        END;
        v_alloc_note := NULL;

        UPDATE private.inventory_reservations
        SET status = 'consumed', consumed_at = now(), updated_at = now()
        WHERE order_id = v_order.id
          AND product_id = v_prod.id
          AND status = 'active';
      ELSE
        v_any_missing := true;
        v_any_issue := true;
        v_alloc_status := CASE WHEN v_deductible > 0 THEN 'partial' ELSE 'shortage' END;
        v_alloc_note := format(
          'Descontado: %s/%s; faltante: %s (stock físico: %s, reservado por otros pedidos: %s)',
          v_deductible, v_qty, v_missing, v_prod.stock, v_other_reserved
        );
        v_issues := array_append(v_issues, format('%s — %s', v_prod.name, v_alloc_note));

        UPDATE private.inventory_reservations
        SET
          status = 'released',
          released_at = now(),
          release_reason = 'partial_or_shortage_on_paid',
          updated_at = now()
        WHERE order_id = v_order.id
          AND product_id = v_prod.id
          AND status = 'active';
      END IF;

      INSERT INTO private.order_inventory_allocations (
        order_id, item_key, product_id, product_slug, expected_inventory_mode, actual_inventory_mode,
        requested_qty, deducted_qty, missing_qty, other_reserved_qty, allocation_status, notes
      ) VALUES (
        v_order.id, v_key, v_prod.id, v_prod.slug, v_expected_mode, v_prod.inventory_mode,
        v_qty, v_deductible, v_missing, v_other_reserved, v_alloc_status, v_alloc_note
      );
    ELSE
      -- backorder o untracked sin cambio a tracked
      INSERT INTO private.order_inventory_allocations (
        order_id, item_key, product_id, product_slug, expected_inventory_mode, actual_inventory_mode,
        requested_qty, deducted_qty, missing_qty, other_reserved_qty, allocation_status, notes
      ) VALUES (
        v_order.id, v_key, v_prod.id, v_prod.slug, v_expected_mode, v_prod.inventory_mode,
        v_qty, 0, 0, 0,
        CASE WHEN v_expected_mode IS NOT NULL AND v_expected_mode IS DISTINCT FROM v_prod.inventory_mode THEN 'mode_changed' ELSE 'not_tracked' END,
        NULL
      );
    END IF;
  END LOOP;

  -- Separar estado financiero (`status = 'paid'`) y estado de surtido/inventario
  IF v_any_issue THEN
    v_fulfillment_status := 'inventory_issue';
    v_deduction_status := CASE
      WHEN v_any_missing AND v_any_deducted THEN 'partial'
      WHEN v_any_missing THEN 'shortage'
      ELSE 'complete'
    END;
    v_alert_text := 'Pago verificado con incidencia de inventario: ' || array_to_string(v_issues, ' | ');
    v_dedupe_key := format('INV_ISSUE:%s:%s', v_order.id, p_clip_payment_id);

    INSERT INTO private.order_alerts (
      order_id, order_number, clip_checkout_id, alert_type, severity, message, details, dedupe_key
    ) VALUES (
      v_order.id,
      v_order.order_number,
      v_order.clip_checkout_id,
      'PAYMENT_INVENTORY_INCIDENT',
      'critical',
      v_alert_text,
      jsonb_build_object(
        'issues', to_jsonb(v_issues),
        'deduction_status', v_deduction_status,
        'clip_payment_id', p_clip_payment_id,
        'clip_receipt_no', p_clip_receipt_no
      ),
      v_dedupe_key
    )
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
    DO UPDATE SET occurrence_count = private.order_alerts.occurrence_count + 1, last_seen_at = now();
  ELSE
    v_fulfillment_status := 'ready_to_fulfill';
    v_deduction_status := 'complete';
  END IF;

  -- Jamás marcar `stock_deducted_at` como completado cuando existan faltantes
  UPDATE public.orders
  SET
    status = 'paid',
    fulfillment_status = v_fulfillment_status,
    inventory_deduction_status = v_deduction_status,
    clip_payment_id = coalesce(p_clip_payment_id, clip_payment_id),
    clip_receipt_no = coalesce(p_clip_receipt_no, clip_receipt_no),
    clip_installments_applied = coalesce(
      CASE WHEN p_clip_installments IN (1, 3, 6, 9, 12, 18, 24) THEN p_clip_installments ELSE NULL END,
      clip_installments_applied
    ),
    clip_payload = p_clip_payload,
    paid_at = coalesce(paid_at, now()),
    stock_deducted_at = CASE
      WHEN NOT v_any_missing THEN coalesce(stock_deducted_at, now())
      ELSE stock_deducted_at
    END,
    inventory_alert = coalesce(v_alert_text, inventory_alert),
    updated_at = now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'action', 'confirmed',
    'status', 'paid',
    'fulfillment_status', v_fulfillment_status,
    'inventory_deduction_status', v_deduction_status,
    'stock_deducted', (NOT v_any_missing),
    'stock_shortage', v_any_missing,
    'inventory_issue', v_any_issue,
    'inventory_alert', v_alert_text
  );
END;
$$;

-- 5.5 Resolución administrativa auditada de incidencias de inventario antes de habilitar envío
CREATE OR REPLACE FUNCTION public.resolve_order_inventory_issue_atomic(
  p_order_id uuid,
  p_resolved_by uuid,
  p_resolution_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF coalesce(btrim(p_resolution_note), '') = '' THEN
    RAISE EXCEPTION 'Se requiere una nota administrativa de resolución' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado (%)' , p_order_id USING ERRCODE = 'P0001';
  END IF;

  IF v_order.fulfillment_status NOT IN ('inventory_issue', 'requires_review') THEN
    RETURN jsonb_build_object(
      'resolved', false,
      'fulfillment_status', v_order.fulfillment_status
    );
  END IF;

  UPDATE public.orders
  SET
    fulfillment_status = 'resolved_for_fulfillment',
    updated_at = now()
  WHERE id = p_order_id;

  UPDATE private.order_alerts
  SET
    resolved_at = now(),
    resolved_by = p_resolved_by,
    resolution_note = btrim(p_resolution_note)
  WHERE order_id = p_order_id
    AND resolved_at IS NULL;

  RETURN jsonb_build_object(
    'resolved', true,
    'order_id', p_order_id,
    'fulfillment_status', 'resolved_for_fulfillment'
  );
END;
$$;

-- 5.6 Deduplicación concurrente de webhooks con lease (evita carreras simultáneas,
--     permite recuperar fallos/leases vencidos e impide regresión de eventos finalizados)
CREATE OR REPLACE FUNCTION public.register_clip_webhook_event_atomic(
  p_webhook_id text,
  p_checkout_id text,
  p_event_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_existing private.clip_webhook_events%ROWTYPE;
BEGIN
  PERFORM private.assert_service_role_caller();

  IF coalesce(btrim(p_webhook_id), '') = '' THEN
    RAISE EXCEPTION 'Se requiere p_webhook_id' USING ERRCODE = '22023';
  END IF;

  -- Serializar solicitudes simultáneas con el mismo x-webhook-id
  PERFORM pg_advisory_xact_lock(hashtextextended('clip_webhook:' || p_webhook_id, 0));

  SELECT * INTO v_existing
  FROM private.clip_webhook_events
  WHERE webhook_id = p_webhook_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO private.clip_webhook_events (
      webhook_id, checkout_id, event_type, status, attempts, lease_expires_at
    ) VALUES (
      p_webhook_id, p_checkout_id, p_event_type, 'processing', 1, now() + interval '60 seconds'
    );
    RETURN jsonb_build_object('action', 'process', 'duplicate', false, 'status', 'processing', 'attempts', 1);
  END IF;

  -- Eventos ya finalizados jamás regresan a procesamiento
  IF v_existing.status IN ('processed', 'ignored', 'alerted') THEN
    RETURN jsonb_build_object('action', 'duplicate', 'duplicate', true, 'status', v_existing.status);
  END IF;

  -- Evento actualmente en curso por otra solicitud simultánea dentro de su lease
  IF v_existing.status = 'processing' AND v_existing.lease_expires_at > now() THEN
    RETURN jsonb_build_object('action', 'in_progress', 'duplicate', true, 'status', 'processing');
  END IF;

  -- Evento fallido o cuyo worker cayó (lease vencido): recuperar atómicamente
  UPDATE private.clip_webhook_events
  SET
    status = 'processing',
    attempts = v_existing.attempts + 1,
    lease_expires_at = now() + interval '60 seconds',
    received_at = now(),
    event_type = coalesce(p_event_type, event_type)
  WHERE webhook_id = p_webhook_id;

  RETURN jsonb_build_object(
    'action', 'recover',
    'duplicate', false,
    'status', 'processing',
    'attempts', v_existing.attempts + 1
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_clip_webhook_event_atomic(
  p_webhook_id text,
  p_status text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
BEGIN
  PERFORM private.assert_service_role_caller();

  IF p_status NOT IN ('processed', 'ignored', 'alerted', 'failed') THEN
    RAISE EXCEPTION 'Estado final de webhook inválido (%)' , p_status USING ERRCODE = '22023';
  END IF;

  -- Los eventos ya finalizados (`processed`, `ignored`, `alerted`) nunca regresan a estados anteriores
  UPDATE private.clip_webhook_events
  SET
    status = p_status,
    processed_at = now(),
    details = coalesce(p_details, '{}'::jsonb)
  WHERE webhook_id = p_webhook_id
    AND status NOT IN ('processed', 'ignored', 'alerted');
END;
$$;

-- 5.7 Registro centralizado de alertas con deduplicación (y estado `clip_uncertain` opcional)
CREATE OR REPLACE FUNCTION public.record_order_alert_atomic(
  p_order_id uuid,
  p_order_number text,
  p_clip_checkout_id text,
  p_alert_type text,
  p_severity text,
  p_message text,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_mark_uncertain boolean DEFAULT false,
  p_dedupe_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_alert_id uuid;
  v_effective_key text;
BEGIN
  PERFORM private.assert_service_role_caller();

  v_effective_key := coalesce(
    nullif(btrim(p_dedupe_key), ''),
    format('%s:%s:%s', coalesce(p_order_id::text, 'none'), btrim(p_alert_type), coalesce(p_clip_checkout_id, 'none'))
  );

  INSERT INTO private.order_alerts (
    order_id, order_number, clip_checkout_id, alert_type, severity, message, details, dedupe_key
  ) VALUES (
    p_order_id,
    p_order_number,
    p_clip_checkout_id,
    p_alert_type,
    coalesce(p_severity, 'high'),
    p_message,
    coalesce(p_details, '{}'::jsonb),
    v_effective_key
  )
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL
  DO UPDATE SET
    occurrence_count = private.order_alerts.occurrence_count + 1,
    last_seen_at = now(),
    details = coalesce(EXCLUDED.details, private.order_alerts.details)
  RETURNING id INTO v_alert_id;

  IF p_mark_uncertain AND p_order_id IS NOT NULL THEN
    UPDATE public.orders
    SET
      status = 'clip_uncertain',
      fulfillment_status = 'requires_review',
      updated_at = now()
    WHERE id = p_order_id
      AND status = 'pending';
  END IF;

  RETURN v_alert_id;
END;
$$;

-- Revocar ejecución pública/autenticada en todas las funciones RPC de Etapa 3B
REVOKE ALL ON FUNCTION public.create_clip_order_atomic(
  text, text, text, uuid, text, text, text, text, text, text, integer, jsonb, numeric, numeric, numeric, text, text, integer, integer, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_clip_order_atomic(
  text, text, text, uuid, text, text, text, text, text, text, integer, jsonb, numeric, numeric, numeric, text, text, integer, integer, timestamptz
) TO service_role;

REVOKE ALL ON FUNCTION public.attach_clip_checkout_atomic(uuid, text, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_clip_checkout_atomic(uuid, text, text, timestamptz, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.release_clip_order_atomic(uuid, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_clip_order_atomic(uuid, text, text, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_clip_order_payment_atomic(uuid, text, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_clip_order_payment_atomic(uuid, text, text, integer, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_order_inventory_issue_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_order_inventory_issue_atomic(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.register_clip_webhook_event_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_clip_webhook_event_atomic(text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.complete_clip_webhook_event_atomic(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_clip_webhook_event_atomic(text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.record_order_alert_atomic(uuid, text, text, text, text, text, jsonb, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_order_alert_atomic(uuid, text, text, text, text, text, jsonb, boolean, text) TO service_role;

-- Limpiar firmas antiguas si existieran de versiones previas (idempotente)
DROP FUNCTION IF EXISTS public.release_clip_order_atomic(uuid, text, text, jsonb);
DROP FUNCTION IF EXISTS public.record_order_alert_atomic(uuid, text, text, text, text, text, jsonb, boolean);

-- -----------------------------------------------------------------------------
-- 6. Privilegios mínimos estrictos en `public.orders` (sin ampliar permisos de Etapa 1)
--    - `anon` y `PUBLIC`: CERO privilegios de tabla ni columna.
--    - `authenticated`: SELECT únicamente en las 18 columnas aprobadas en Etapa 1
--      y UPDATE exclusivamente en `status` (mínimo privilegio requerido por el panel).
--    - `service_role`: acceso total en servidor.
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  order_number,
  user_id,
  customer_name,
  customer_email,
  customer_phone,
  shipping_address,
  shipping_method,
  payment_method,
  msi_months,
  items,
  subtotal,
  fee,
  total,
  notes,
  status,
  created_at,
  updated_at
) ON TABLE public.orders TO authenticated;

GRANT UPDATE (
  status
) ON TABLE public.orders TO authenticated;

GRANT ALL ON TABLE public.orders TO service_role;

-- -----------------------------------------------------------------------------
-- 7. Autocomprobación exhaustiva de privilegios efectivos, RLS y RPCs
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_col text;
  v_allowed_select_cols text[] := ARRAY[
    'id', 'order_number', 'user_id', 'customer_name', 'customer_email',
    'customer_phone', 'shipping_address', 'shipping_method', 'payment_method',
    'msi_months', 'items', 'subtotal', 'fee', 'total', 'notes', 'status',
    'created_at', 'updated_at'
  ];
  v_rpc_sig text;
  v_rpcs text[] := ARRAY[
    'public.create_clip_order_atomic(text,text,text,uuid,text,text,text,text,text,text,integer,jsonb,numeric,numeric,numeric,text,text,integer,integer,timestamptz)',
    'public.attach_clip_checkout_atomic(uuid,text,text,timestamptz,jsonb)',
    'public.release_clip_order_atomic(uuid,text,text,jsonb,text)',
    'public.confirm_clip_order_payment_atomic(uuid,text,text,integer,jsonb)',
    'public.resolve_order_inventory_issue_atomic(uuid,uuid,text)',
    'public.register_clip_webhook_event_atomic(text,text,text)',
    'public.complete_clip_webhook_event_atomic(text,text,jsonb)',
    'public.record_order_alert_atomic(uuid,text,text,text,text,text,jsonb,boolean,text)'
  ];
BEGIN
  -- 7.1 Verificar que RLS sigue habilitado y sin políticas expuestas a anon/public
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.orders'::regclass AND relrowsecurity = true
  ) THEN
    RAISE EXCEPTION 'RLS no está habilitado en public.orders';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'orders'
      AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  ) THEN
    RAISE EXCEPTION 'Se detectó una política RLS insegura en public.orders expuesta a anon/public';
  END IF;

  -- 7.2 Verificar que `anon` no tiene privilegios de tabla ni columna en public.orders
  IF has_table_privilege('anon', 'public.orders', 'SELECT')
     OR has_table_privilege('anon', 'public.orders', 'INSERT')
     OR has_table_privilege('anon', 'public.orders', 'UPDATE')
     OR has_table_privilege('anon', 'public.orders', 'DELETE') THEN
    RAISE EXCEPTION 'El rol anon mantiene privilegios de tabla indebidos sobre public.orders';
  END IF;

  -- 7.3 Verificar privilegios efectivos columna por columna en `public.orders`
  FOR v_col IN
    SELECT a.attname
    FROM pg_attribute a
    WHERE a.attrelid = 'public.orders'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    IF has_column_privilege('anon', 'public.orders', v_col, 'SELECT')
       OR has_column_privilege('anon', 'public.orders', v_col, 'UPDATE')
       OR has_column_privilege('anon', 'public.orders', v_col, 'INSERT') THEN
      RAISE EXCEPTION 'El rol anon mantiene privilegio de columna sobre public.orders.%', v_col;
    END IF;

    IF NOT (v_col = ANY(v_allowed_select_cols))
       AND has_column_privilege('authenticated', 'public.orders', v_col, 'SELECT') THEN
      RAISE EXCEPTION 'El rol authenticated mantiene privilegio SELECT indebido sobre columna privada public.orders.%', v_col;
    END IF;

    IF v_col <> 'status'
       AND has_column_privilege('authenticated', 'public.orders', v_col, 'UPDATE') THEN
      RAISE EXCEPTION 'El rol authenticated mantiene privilegio UPDATE indebido sobre public.orders.% (sólo status permitido)', v_col;
    END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.orders', 'INSERT')
     OR has_table_privilege('authenticated', 'public.orders', 'DELETE') THEN
    RAISE EXCEPTION 'El rol authenticated no debe tener INSERT ni DELETE sobre public.orders';
  END IF;

  -- 7.4 Verificar acceso exclusivo de service_role a todas las RPC privadas de pagos
  FOREACH v_rpc_sig IN ARRAY v_rpcs LOOP
    IF has_function_privilege('anon', v_rpc_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_rpc_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Privilegio EXECUTE indebido para anon/authenticated en función %', v_rpc_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_rpc_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Falta privilegio EXECUTE para service_role en función %', v_rpc_sig;
    END IF;
  END LOOP;
END
$$;

COMMIT;
