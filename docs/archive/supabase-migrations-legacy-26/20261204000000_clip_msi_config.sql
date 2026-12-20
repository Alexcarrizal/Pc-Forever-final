-- =============================================================================
-- PC Forever (PCForeverMX) — Migración Etapa 1: Configuración CLIP y MSI
-- =============================================================================
-- Propósito:
--   1. Reutilizar `public.pricing_settings` (protegida por RLS exclusivo de
--      administradores) para almacenar de forma persistente:
--      - Comisión base CLIP (`clip_fee`, ampliada a numeric(10,6) para
--        conservar precisión decimal completa, valor inicial 3.60%).
--      - IVA sobre comisiones (`clip_fee_iva`, valor inicial 16%).
--      - Activación general de MSI (`clip_msi_enabled`, valor inicial true).
--      - Compra mínima para MSI (`clip_msi_min_amount`, valor inicial $500 MXN).
--      - Comisiones adicionales por plazo (`clip_msi_rates`, JSONB con precisión
--        decimal completa para 3, 6, 9, 12, 18 y 24 MSI).
--   2. Validar en base de datos que comisión base, comisiones adicionales MSI e
--      IVA no sean negativos y que la comisión total incluyendo IVA sea siempre
--      estrictamente menor a 100% (tanto en pago único como en los 6 plazos MSI).
--   3. Reutilizar `public.site_settings.msi_enabled_months` ampliando sus
--      restricciones para soportar 24 MSI de forma verdaderamente idempotente
--      (re-ejecutar esta migración jamás sobrescribe configuraciones previas ni
--      reactiva 24 MSI si el administrador lo desactivó).
--   4. Actualizar `public.orders` y `private.validate_order_integrity()` para:
--      - Incorporar 24 MSI conservando y reforzando todas las protecciones.
--      - Impedir marcar manualmente como pagado (`paid`) cualquier pedido con
--        `payment_method` = `clip` o `clip_msi` (reservado al servidor tras
--        confirmación auténtica con CLIP), impedir cancelar o degradar pedidos
--        CLIP ya pagados/enviados/entregados (incluso mediante `service_role` o
--        webhooks tardíos/desordenados), permitir `paid -> shipped -> delivered`
--        y entrega directa `paid -> delivered`, y conservar la gestión legítima
--        de pagos en `efectivo`, `transferencia` y `convenir`.
--      - Garantizar mediante `pg_trigger.tgtype` que `trg_orders_validate_integrity`
--        sea exactamente `BEFORE INSERT OR UPDATE FOR EACH ROW`, habilitado para
--        operaciones normales y sin triggers duplicados.
--      - Prevenir pagos duplicados mediante índices únicos parciales en
--        `clip_checkout_id` y `clip_payment_id` (con verificación previa de
--        duplicados y validación estricta en `pg_index`/`pg_get_indexdef()` sin
--        eliminar ni alterar pedidos históricos).
--      - Proteger `clip_checkout_id`, `clip_payment_id` y `clip_payload` con
--        privilegios SELECT/UPDATE a nivel de columna para `authenticated`,
--        manteniendo acceso completo sólo para `service_role` y conservando
--        todas las políticas RLS existentes.
--   5. Verificar y reafirmar la protección RLS exclusiva de administradores en
--      `public.pricing_settings` y `public.product_pricing`.
--
-- Garantías de seguridad e idempotencia:
--   - Ejecución atómica dentro de BEGIN ... COMMIT.
--   - Verdaderamente idempotente: ejecutarla varias veces conserva intactas
--     todas las configuraciones personalizadas y los datos existentes.
--   - No elimina registros, tablas, columnas ni políticas de seguridad.
--   - No otorga permisos públicos sobre información privada.
--
-- Instrucciones:
--   Ejecutar manualmente en Supabase Dashboard -> SQL Editor (proyecto PCForeverMX).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Ampliar `public.pricing_settings` y `public.site_settings` con idempotencia real
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_first_install boolean;
BEGIN
  -- Detecta ANTES de agregar las nuevas columnas si es la primera ejecución de esta migración.
  SELECT NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pricing_settings'
      AND column_name = 'clip_msi_rates'
  ) INTO v_first_install;

  -- Ampliar precisión de `clip_fee` sólo si aún no tiene escala >= 6 (conserva valor actual)
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pricing_settings'
      AND column_name = 'clip_fee'
      AND (numeric_precision IS NULL OR numeric_precision < 10 OR numeric_scale IS NULL OR numeric_scale < 6)
  ) THEN
    ALTER TABLE public.pricing_settings
      ALTER COLUMN clip_fee TYPE numeric(10,6);
  END IF;

  ALTER TABLE public.pricing_settings
    ALTER COLUMN clip_fee SET DEFAULT 3.6;

  ALTER TABLE public.pricing_settings
    ADD COLUMN IF NOT EXISTS clip_fee_iva numeric(10,6) NOT NULL DEFAULT 16,
    ADD COLUMN IF NOT EXISTS clip_msi_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS clip_msi_min_amount numeric(12,2) NOT NULL DEFAULT 500,
    ADD COLUMN IF NOT EXISTS clip_msi_rates jsonb NOT NULL DEFAULT
      '{"3": 4.57, "6": 7.57, "9": 11.07, "12": 12.77, "18": 19.27, "24": 27.17}'::jsonb;

  -- Garantizar que las filas singleton existan sin alterar valores existentes
  INSERT INTO public.pricing_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.site_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

  -- Actualizar restricciones de `public.site_settings.msi_enabled_months` para incluir 24 MSI
  ALTER TABLE public.site_settings
    ALTER COLUMN msi_enabled_months SET DEFAULT ARRAY[3, 6, 9, 12, 18, 24]::integer[];

  ALTER TABLE public.site_settings
    DROP CONSTRAINT IF EXISTS site_settings_msi_months_valid;

  ALTER TABLE public.site_settings
    ADD CONSTRAINT site_settings_msi_months_valid
    CHECK (msi_enabled_months <@ ARRAY[3, 6, 9, 12, 18, 24]::integer[]);

  -- SÓLO en la primera ejecución de esta migración, si `site_settings` conserva
  -- exactamente el arreglo inicial previo (3,6,9,12,18), incorporar 24 MSI.
  -- En ejecuciones posteriores (`v_first_install = false`), jamás modifica
  -- `msi_enabled_months`, por lo que desactivar 24 MSI se respeta permanentemente.
  IF v_first_install THEN
    UPDATE public.site_settings
    SET msi_enabled_months = ARRAY[3, 6, 9, 12, 18, 24]::integer[]
    WHERE id = true
      AND msi_enabled_months = ARRAY[3, 6, 9, 12, 18]::integer[];
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Validaciones CHECK en `public.pricing_settings`
--    - Sin valores negativos en comisión base, comisiones adicionales MSI ni IVA
--    - Comisión total incluyendo IVA estrictamente < 100% en pago único y en cada plazo MSI
-- -----------------------------------------------------------------------------
ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_clip_fee_range;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_clip_fee_range
  CHECK (clip_fee >= 0 AND clip_fee <= 50);

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_clip_fee_iva_range;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_clip_fee_iva_range
  CHECK (clip_fee_iva >= 0 AND clip_fee_iva <= 50);

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_clip_msi_min_amount_range;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_clip_msi_min_amount_range
  CHECK (clip_msi_min_amount >= 0 AND clip_msi_min_amount <= 9999999.99);

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_clip_msi_rates_valid;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_clip_msi_rates_valid
  CHECK (
    jsonb_typeof(clip_msi_rates) = 'object'
    AND clip_msi_rates ?& ARRAY['3', '6', '9', '12', '18', '24']
    AND (clip_msi_rates - ARRAY['3', '6', '9', '12', '18', '24']) = '{}'::jsonb
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '3') = 'number'
        THEN (clip_msi_rates ->> '3')::numeric >= 0 AND (clip_msi_rates ->> '3')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '6') = 'number'
        THEN (clip_msi_rates ->> '6')::numeric >= 0 AND (clip_msi_rates ->> '6')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '9') = 'number'
        THEN (clip_msi_rates ->> '9')::numeric >= 0 AND (clip_msi_rates ->> '9')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '12') = 'number'
        THEN (clip_msi_rates ->> '12')::numeric >= 0 AND (clip_msi_rates ->> '12')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '18') = 'number'
        THEN (clip_msi_rates ->> '18')::numeric >= 0 AND (clip_msi_rates ->> '18')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '24') = 'number'
        THEN (clip_msi_rates ->> '24')::numeric >= 0 AND (clip_msi_rates ->> '24')::numeric < 100 ELSE false END
  );

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_clip_total_fee_below_100;

ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_clip_total_fee_below_100
  CHECK (
    (clip_fee * (1 + clip_fee_iva / 100.0)) < 100
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '3') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '3')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '6') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '6')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '9') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '9')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '12') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '12')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '18') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '18')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(clip_msi_rates -> '24') = 'number'
        THEN ((clip_fee + (clip_msi_rates ->> '24')::numeric) * (1 + clip_fee_iva / 100.0)) < 100 ELSE false END
  );

-- -----------------------------------------------------------------------------
-- 3. Integridad de pedidos (`public.orders`) y prevención de pagos duplicados
--    - Incorpora soporte para 24 MSI
--    - Verifica ausencia de duplicados en `clip_checkout_id` y `clip_payment_id`
--      antes de crear los índices únicos parciales (sin eliminar ni alterar datos)
--    - Bloquea confirmación manual de pago (`paid`) en pedidos CLIP/CLIP MSI,
--      conservando la gestión legítima de efectivo/transferencia/convenir y las
--      transiciones legítimas de envío y entrega
--    - Asegura que `trg_orders_validate_integrity` esté habilitado y sin duplicados
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_msi_months_valid;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_msi_months_valid
  CHECK (msi_months IS NULL OR msi_months IN (3, 6, 9, 12, 18, 24));

-- Verificación previa de duplicados sin eliminar ni modificar pedidos históricos
DO $$
DECLARE
  v_dup_checkout text;
  v_dup_payment text;
BEGIN
  SELECT string_agg(clip_checkout_id, ', ')
  INTO v_dup_checkout
  FROM (
    SELECT clip_checkout_id
    FROM public.orders
    WHERE clip_checkout_id IS NOT NULL
    GROUP BY clip_checkout_id
    HAVING count(*) > 1
    LIMIT 10
  ) dup;

  IF v_dup_checkout IS NOT NULL THEN
    RAISE EXCEPTION 'No se puede crear el índice único: existen clip_checkout_id duplicados en public.orders (%). Revísalos manualmente sin eliminar pedidos.',
      v_dup_checkout
      USING ERRCODE = '23505';
  END IF;

  SELECT string_agg(clip_payment_id, ', ')
  INTO v_dup_payment
  FROM (
    SELECT clip_payment_id
    FROM public.orders
    WHERE clip_payment_id IS NOT NULL
    GROUP BY clip_payment_id
    HAVING count(*) > 1
    LIMIT 10
  ) dup;

  IF v_dup_payment IS NOT NULL THEN
    RAISE EXCEPTION 'No se puede crear el índice único: existen clip_payment_id duplicados en public.orders (%). Revísalos manualmente sin eliminar pedidos.',
      v_dup_payment
      USING ERRCODE = '23505';
  END IF;
END
$$;

-- Índices únicos parciales para evitar sesiones o cobros duplicados en CLIP Checkout
CREATE UNIQUE INDEX IF NOT EXISTS orders_clip_checkout_id_unique_idx
  ON public.orders (clip_checkout_id)
  WHERE clip_checkout_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS orders_clip_payment_id_unique_idx
  ON public.orders (clip_payment_id)
  WHERE clip_payment_id IS NOT NULL;

-- Validación estricta de la definición real de ambos índices únicos parciales
-- (tabla, columna, unicidad, validez operativa y condición parcial IS NOT NULL).
-- Si existiera una definición incompatible, aborta la migración sin modificar pedidos históricos.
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
      RAISE EXCEPTION 'El índice único requerido public.% no existe o no es un índice válido.',
        v_spec.idx_name;
    END IF;

    v_def := pg_get_indexdef(v_idx.index_oid);
    v_pred := coalesce(pg_get_expr(v_idx.indpred, v_idx.indrelid), '');

    IF v_idx.indrelid <> 'public.orders'::regclass THEN
      RAISE EXCEPTION 'El índice public.% no pertenece a public.orders (definición actual: %).',
        v_spec.idx_name, v_def;
    END IF;

    IF NOT v_idx.indisunique THEN
      RAISE EXCEPTION 'El índice public.% no es UNIQUE (definición actual: %).',
        v_spec.idx_name, v_def;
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
      RAISE EXCEPTION 'El índice public.% no cumple la condición parcial requerida "WHERE % IS NOT NULL" (predicado actual: %, definición: %).',
        v_spec.idx_name, v_spec.col_name, v_pred, v_def;
    END IF;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION private.validate_order_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
AS $$
DECLARE
  v_elem jsonb;
  v_qty integer;
  v_total_units integer := 0;
  v_price numeric;
  v_calc_cents numeric := 0;
  v_calc_subtotal numeric;
  v_calc_total numeric;
  v_is_privileged boolean;
BEGIN
  v_is_privileged :=
    coalesce(auth.role(), '') = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin');

  -- En INSERT, únicamente el servidor (service_role) o roles de mantenimiento pueden crear pedidos
  IF TG_OP = 'INSERT' AND NOT v_is_privileged THEN
    RAISE EXCEPTION 'Los pedidos sólo pueden crearse desde el servidor con validación de catálogo'
      USING ERRCODE = '42501';
  END IF;

  -- En UPDATE hecho por un admin (no service_role), proteger inmutabilidad de montos,
  -- artículos, referencias de pago y reglas estrictas de transición de `status`
  IF TG_OP = 'UPDATE' AND NOT v_is_privileged THEN
    IF NEW.order_number IS DISTINCT FROM OLD.order_number
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.items IS DISTINCT FROM OLD.items
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.fee IS DISTINCT FROM OLD.fee
       OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.shipping_method IS DISTINCT FROM OLD.shipping_method
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
       OR NEW.msi_months IS DISTINCT FROM OLD.msi_months
       OR NEW.clip_checkout_id IS DISTINCT FROM OLD.clip_checkout_id
       OR NEW.clip_payment_id IS DISTINCT FROM OLD.clip_payment_id
       OR NEW.clip_payload IS DISTINCT FROM OLD.clip_payload THEN
      RAISE EXCEPTION 'Los importes, artículos y referencias de pago de un pedido son inmutables tras su creación'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      -- Proteger pedidos históricos ya entregados contra alteraciones de estado
      IF OLD.status = 'delivered' THEN
        RAISE EXCEPTION 'Un pedido ya entregado no puede cambiar de estado manualmente'
          USING ERRCODE = '42501';
      END IF;

      -- Pedidos CLIP / CLIP MSI: sólo el servidor (service_role) tras verificación
      -- auténtica con CLIP puede marcar `paid`. La cancelación manual únicamente
      -- procede antes de confirmar el pago (no sustituye un reembolso verificado).
      IF OLD.payment_method IN ('clip', 'clip_msi') THEN
        IF NEW.status = 'paid' THEN
          RAISE EXCEPTION 'Los pedidos con CLIP sólo pueden marcarse como pagados mediante confirmación verificada del servidor'
            USING ERRCODE = '42501';
        END IF;

        IF NEW.status = 'cancelled' THEN
          IF OLD.status NOT IN ('pending', 'payment_created', 'rejected', 'clip_error', 'failed', 'expired') THEN
            RAISE EXCEPTION 'No se puede cancelar manualmente un pedido CLIP en estado (%); los pedidos ya pagados, enviados o entregados requieren flujo de reembolso verificado',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
        ELSIF NEW.status = 'shipped' THEN
          IF OLD.status <> 'paid' THEN
            RAISE EXCEPTION 'Sólo se puede marcar como enviado un pedido CLIP cuyo pago haya sido confirmado (estado actual: %)',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
        ELSIF NEW.status = 'delivered' THEN
          -- Permite `paid -> delivered` (entrega directa en tienda sin envío tras pago confirmado)
          -- y `shipped -> delivered` (entrega posterior al envío).
          IF OLD.status NOT IN ('paid', 'shipped') THEN
            RAISE EXCEPTION 'Sólo se puede marcar como entregado un pedido CLIP previamente pagado o enviado (estado actual: %)',
              OLD.status
              USING ERRCODE = '42501';
          END IF;
        ELSE
          RAISE EXCEPTION 'Estado (%) no permitido para actualización manual en pedidos CLIP',
            NEW.status
            USING ERRCODE = '42501';
        END IF;
      ELSE
        -- Pedidos en efectivo, transferencia o a convenir: gestión legítima de pago,
        -- envío, entrega y cancelación por administrador autorizado.
        IF NEW.status NOT IN ('paid', 'cancelled', 'shipped', 'delivered') THEN
          RAISE EXCEPTION 'Estado (%) no permitido para actualización manual',
            NEW.status
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- En UPDATE privilegiado (`service_role` / mantenimiento) sobre pedidos CLIP / CLIP MSI:
  -- impedir que webhooks tardíos, duplicados o desordenados degraden pedidos ya pagados,
  -- enviados, entregados o cancelados, o que omitan la confirmación de pago.
  -- Las actualizaciones idempotentes (`NEW.status IS NOT DISTINCT FROM OLD.status`) se permiten.
  IF TG_OP = 'UPDATE'
     AND v_is_privileged
     AND OLD.payment_method IN ('clip', 'clip_msi')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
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
      IF NEW.status NOT IN ('payment_created', 'clip_error', 'rejected', 'failed', 'expired', 'cancelled', 'paid') THEN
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

  -- Validar datos básicos obligatorios y método de envío/pago permitidos
  IF coalesce(btrim(NEW.order_number), '') = ''
     OR coalesce(btrim(NEW.customer_name), '') = ''
     OR coalesce(btrim(NEW.customer_email), '') = '' THEN
    RAISE EXCEPTION 'El pedido requiere número de orden, nombre y correo del cliente'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.shipping_method NOT IN ('convenir', 'uber', 'paqueteria') THEN
    RAISE EXCEPTION 'Método de envío inválido (%)', NEW.shipping_method
      USING ERRCODE = '22023';
  END IF;

  IF NEW.payment_method NOT IN ('clip', 'clip_msi', 'convenir', 'transferencia', 'efectivo') THEN
    RAISE EXCEPTION 'Método de pago inválido (%)', NEW.payment_method
      USING ERRCODE = '22023';
  END IF;

  -- Validar consistencia del plazo MSI y la comisión con el método de pago (incluye 24 MSI)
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

  -- En INSERT o cambio de artículos/importes por service_role, verificar estructura,
  -- cantidades, precios unitarios (ya con descuentos de servidor), subtotal, fee y total.
  -- Nota de esquema: `public.orders` no suma costo de envío en `total` (envío se acuerda/cotiza aparte)
  -- y los descuentos aplicables (p. ej. mayoreo) ya vienen reflejados en el precio unitario validado en `items`.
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

-- Validación estricta del trigger mediante `pg_trigger.tgtype`, función invocada,
-- ausencia de condiciones/columnas parciales y habilitación para operaciones normales.
-- Si la definición existente es incompatible, aborta la migración por completo.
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
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no invoca private.validate_order_integrity() (definición actual: %)',
      v_trg_def;
  END IF;

  -- Máscara pg_trigger.tgtype exacta para BEFORE INSERT OR UPDATE FOR EACH ROW:
  --   bit 1  (1)  = FOR EACH ROW
  --   bit 2  (2)  = BEFORE
  --   bit 4  (4)  = INSERT
  --   bit 16 (16) = UPDATE
  --   sin DELETE (8), sin TRUNCATE (32), sin INSTEAD OF (64)
  IF NOT (
    (v_trg.tgtype & 1) <> 0
    AND (v_trg.tgtype & 2) <> 0
    AND (v_trg.tgtype & 4) <> 0
    AND (v_trg.tgtype & 16) <> 0
    AND (v_trg.tgtype & 8) = 0
    AND (v_trg.tgtype & 32) = 0
    AND (v_trg.tgtype & 64) = 0
  ) THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity tiene tgtype incompatible (tgtype=%, definición actual: %). Debe ser exactamente BEFORE INSERT OR UPDATE FOR EACH ROW.',
      v_trg.tgtype, v_trg_def;
  END IF;

  IF v_trg.tgqual IS NOT NULL
     OR coalesce(btrim(v_trg.tgattr::text), '') <> '' THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no debe tener cláusula WHEN ni restricción UPDATE OF por columnas (definición actual: %).',
      v_trg_def;
  END IF;

  IF v_trg.tgenabled NOT IN ('O', 'A') THEN
    RAISE EXCEPTION 'El trigger trg_orders_validate_integrity no quedó habilitado para operaciones normales (tgenabled=%, definición actual: %).',
      v_trg.tgenabled, v_trg_def;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 4. Protección de columnas privadas en `public.orders` (sin borrar políticas RLS)
--    - Revoca SELECT/UPDATE globales en `public.orders` para `authenticated` y
--      otorga permisos únicamente sobre columnas no sensibles, impidiendo que
--      clientes puedan consultar `clip_checkout_id`, `clip_payment_id` o `clip_payload`.
--    - Mantiene acceso total para `service_role` (servidor y futuras vistas admin).
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.orders FROM authenticated;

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
  status,
  notes,
  shipping_address,
  customer_phone,
  customer_name,
  customer_email
) ON TABLE public.orders TO authenticated;

GRANT ALL ON TABLE public.orders TO service_role;

-- Verificación de seguridad: confirmar que ningún permiso general SELECT invalida la protección
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.orders', 'SELECT')
     OR has_table_privilege('anon', 'public.orders', 'INSERT')
     OR has_table_privilege('anon', 'public.orders', 'UPDATE')
     OR has_table_privilege('anon', 'public.orders', 'DELETE') THEN
    RAISE EXCEPTION 'El rol anon mantiene privilegios indebidos sobre public.orders';
  END IF;

  IF has_column_privilege('authenticated', 'public.orders', 'clip_checkout_id', 'SELECT')
     OR has_column_privilege('authenticated', 'public.orders', 'clip_payment_id', 'SELECT')
     OR has_column_privilege('authenticated', 'public.orders', 'clip_payload', 'SELECT')
     OR has_column_privilege('authenticated', 'public.orders', 'clip_checkout_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.orders', 'clip_payment_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.orders', 'clip_payload', 'UPDATE') THEN
    RAISE EXCEPTION 'Persisten permisos de lectura/escritura en authenticated sobre columnas privadas CLIP de public.orders';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 5. Seguridad RLS y privilegios mínimos en `pricing_settings` y `product_pricing`
--    - Ningún usuario anónimo ni autenticado sin rol `admin` puede leer ni
--      escribir costos, márgenes, ganancias, comisiones ni enlaces de proveedores.
--    - No elimina políticas existentes; verifica que no exista acceso público.
-- -----------------------------------------------------------------------------
ALTER TABLE public.pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_pricing ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.pricing_settings FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.product_pricing FROM PUBLIC, anon;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'pricing_settings'
      AND policyname = 'pricing_settings_admin_all'
  ) THEN
    CREATE POLICY pricing_settings_admin_all
      ON public.pricing_settings
      FOR ALL
      TO authenticated
      USING (private.has_role(auth.uid(), 'admin'::public.app_role))
      WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'product_pricing'
      AND policyname = 'product_pricing_admin_all'
  ) THEN
    CREATE POLICY product_pricing_admin_all
      ON public.product_pricing
      FOR ALL
      TO authenticated
      USING (private.has_role(auth.uid(), 'admin'::public.app_role))
      WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
  END IF;

  -- Verificación de seguridad: abortar si existiera alguna política RLS que exponga
  -- tablas privadas de costos/comisiones/márgenes/cotizaciones a `anon` o `public`.
  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('pricing_settings', 'product_pricing', 'pricing_margins', 'assembly_quotes')
      AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  ) THEN
    RAISE EXCEPTION 'Política RLS insegura detectada en tablas privadas de precios/costos (exposición a anon/public)';
  END IF;
END
$$;

COMMIT;
