-- =============================================================================
-- PCForeverMX — Script SQL Complementario 1: Bloque Pre-24 (Etapa 4C.2.B.1)
-- =============================================================================
-- CUÁNDO EJECUTAR (ORDEN ESTRICTO):
--   Ejecutar DESPUÉS de aplicar las migraciones 01 a 23 de `supabase/migrations/`
--   (20260805173142 ... 20260930002231) y ANTES de ejecutar la migración 24
--   (`20261204000000_clip_msi_config.sql`).
--
-- PROPÓSITO:
--   1. Verificar precondiciones de las migraciones 01–23 (aborta si faltan).
--   2. Crear únicamente el bucket privado necesario (`imagenes-productos`,
--      `public = false`). Excluye `videos-productos` (videos se administran
--      por enlace externo) y `fichas-tecnicas` (retirado sin referencias activas).
--   3. Agregar columnas estructurales faltantes requeridas por la migración 24
--      y por la aplicación (`site_settings.msi_enabled_months`,
--      `products.free_shipping`, campos USD/manuales en `pricing_settings` y
--      `product_pricing`) verificando tipos compatibles.
--   4. Crear la tabla privada `public.assembly_quotes` con su secuencia de
--      folio, restricciones, RLS exclusivo de administradores y trigger.
--   5. Instalar las 5 funciones de precios/tipo de cambio esperadas por
--      `src/integrations/supabase/types.ts` y los triggers atómicos sin
--      recursividad (`cost_in_mxn`, `round_catalog_price`,
--      `category_margins_for`, `recalc_product_sale_price`,
--      `set_daily_usd_exchange_rate`).
--
-- GARANTÍAS:
--   - Atómico (`BEGIN; ... COMMIT;`) e idempotente.
--   - NO modifica precios, márgenes ni tasas comerciales (no fija tipo de
--     cambio USD por defecto; queda NULL hasta captura diaria del propietario).
--   - NO elimina productos ni pedidos existentes.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Verificación de precondiciones (migraciones 01–23 aplicadas)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing text := '';
BEGIN
  IF to_regclass('public.categories') IS NULL THEN v_missing := v_missing || ' public.categories'; END IF;
  IF to_regclass('public.brands') IS NULL THEN v_missing := v_missing || ' public.brands'; END IF;
  IF to_regclass('public.products') IS NULL THEN v_missing := v_missing || ' public.products'; END IF;
  IF to_regclass('public.pricing_margins') IS NULL THEN v_missing := v_missing || ' public.pricing_margins'; END IF;
  IF to_regclass('public.pricing_settings') IS NULL THEN v_missing := v_missing || ' public.pricing_settings'; END IF;
  IF to_regclass('public.product_pricing') IS NULL THEN v_missing := v_missing || ' public.product_pricing'; END IF;
  IF to_regclass('public.site_settings') IS NULL THEN v_missing := v_missing || ' public.site_settings'; END IF;
  IF to_regclass('public.services') IS NULL THEN v_missing := v_missing || ' public.services'; END IF;
  IF to_regclass('public.orders') IS NULL THEN v_missing := v_missing || ' public.orders'; END IF;

  IF to_regprocedure('private.has_role(uuid, public.app_role)') IS NULL THEN
    v_missing := v_missing || ' private.has_role(uuid,public.app_role)';
  END IF;

  IF to_regprocedure('public.update_updated_at_column()') IS NULL THEN
    v_missing := v_missing || ' public.update_updated_at_column()';
  END IF;

  IF v_missing <> '' THEN
    RAISE EXCEPTION 'Precondición incumplida para 01-pre-24.sql. Faltan objetos de migraciones 01–23:%', v_missing;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Bucket privado de Storage requerido por la tienda (`imagenes-productos`)
--    - Solo se crea `imagenes-productos` con `public = false`.
--    - El catálogo sirve imágenes vía `/api/public/img/$name` (`supabaseAdmin`).
--    - `videos-productos` y `fichas-tecnicas` NO se crean por decisión de diseño.
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'imagenes-productos',
  'imagenes-productos',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- 3. Columnas faltantes y verificación estricta de tipos en tablas base
-- -----------------------------------------------------------------------------

-- 3.1 `public.site_settings`: columna requerida por migración 24 y permisos reales
DO $$
DECLARE
  v_udt text;
  v_post24_installed boolean;
BEGIN
  SELECT udt_name INTO v_udt
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'site_settings'
    AND column_name = 'msi_enabled_months';

  IF v_udt IS NULL THEN
    ALTER TABLE public.site_settings
      ADD COLUMN msi_enabled_months integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18]::integer[];
  ELSIF v_udt <> '_int4' THEN
    RAISE EXCEPTION 'Tipo incompatible en public.site_settings.msi_enabled_months (actual=%, esperado=_int4)', v_udt;
  END IF;

  -- Verifica si la migración 24 ya fue aplicada antes de ajustar la restricción previa
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pricing_settings'
      AND column_name = 'clip_msi_rates'
  ) INTO v_post24_installed;

  IF NOT v_post24_installed THEN
    ALTER TABLE public.site_settings
      DROP CONSTRAINT IF EXISTS site_settings_msi_months_valid;
    ALTER TABLE public.site_settings
      ADD CONSTRAINT site_settings_msi_months_valid
      CHECK (msi_enabled_months <@ ARRAY[3, 6, 9, 12, 18]::integer[]);
  END IF;
END
$$;

-- Ampliar permisos SELECT y otorgar escritura admin sobre `public.site_settings`
REVOKE SELECT ON TABLE public.site_settings FROM anon, authenticated;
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

-- 3.2 `public.products.free_shipping`
DO $$
DECLARE
  v_udt text;
BEGIN
  SELECT udt_name INTO v_udt
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'products'
    AND column_name = 'free_shipping';

  IF v_udt IS NULL THEN
    ALTER TABLE public.products
      ADD COLUMN free_shipping boolean NOT NULL DEFAULT false;
  ELSIF v_udt <> 'bool' THEN
    RAISE EXCEPTION 'Tipo incompatible en public.products.free_shipping (actual=%, esperado=bool)', v_udt;
  END IF;
END
$$;

-- 3.3 `public.pricing_settings`: tipo de cambio compartido USD/MXN (inicia NULL)
DO $$
DECLARE
  v_rate_type text;
  v_ts_type text;
BEGIN
  SELECT data_type INTO v_rate_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'pricing_settings'
    AND column_name = 'usd_exchange_rate';

  IF v_rate_type IS NULL THEN
    ALTER TABLE public.pricing_settings
      ADD COLUMN usd_exchange_rate numeric(10,4);
  ELSIF v_rate_type <> 'numeric' THEN
    RAISE EXCEPTION 'Tipo incompatible en public.pricing_settings.usd_exchange_rate (actual=%, esperado=numeric)', v_rate_type;
  END IF;

  SELECT data_type INTO v_ts_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'pricing_settings'
    AND column_name = 'exchange_rate_updated_at';

  IF v_ts_type IS NULL THEN
    ALTER TABLE public.pricing_settings
      ADD COLUMN exchange_rate_updated_at timestamptz;
  ELSIF v_ts_type <> 'timestamp with time zone' THEN
    RAISE EXCEPTION 'Tipo incompatible en public.pricing_settings.exchange_rate_updated_at (actual=%, esperado=timestamptz)', v_ts_type;
  END IF;
END
$$;

-- 3.4 `public.product_pricing`: columnas USD, IVA, banderas manuales y link distribuidor
DO $$
DECLARE
  v_col record;
  v_type text;
BEGIN
  FOR v_col IN
    SELECT * FROM (VALUES
      ('cost_currency', 'text'),
      ('cost_amount', 'numeric'),
      ('exchange_rate', 'numeric'),
      ('add_iva', 'boolean'),
      ('margin_manual', 'boolean'),
      ('price_manual', 'boolean'),
      ('supplier_url', 'text')
    ) AS specs(col_name, expected_type)
  LOOP
    SELECT data_type INTO v_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'product_pricing'
      AND column_name = v_col.col_name;

    IF v_type IS NOT NULL AND v_type <> v_col.expected_type THEN
      RAISE EXCEPTION 'Tipo incompatible en public.product_pricing.% (actual=%, esperado=%)',
        v_col.col_name, v_type, v_col.expected_type;
    END IF;
  END LOOP;
END
$$;

ALTER TABLE public.product_pricing
  ADD COLUMN IF NOT EXISTS cost_currency text NOT NULL DEFAULT 'MXN',
  ADD COLUMN IF NOT EXISTS cost_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS exchange_rate numeric(10,4),
  ADD COLUMN IF NOT EXISTS add_iva boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS margin_manual boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS price_manual boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS supplier_url text;

CREATE INDEX IF NOT EXISTS product_pricing_currency_idx
  ON public.product_pricing (cost_currency);

-- Validaciones CHECK estructurales en `pricing_settings`, `product_pricing`, `products` y `site_settings`
DO $$
BEGIN
  -- pricing_settings
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_rounding_valid' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_rounding_valid CHECK (rounding IN ('none', 'peso', 'five', 'ten', '99', '00'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_min_margin_range' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_min_margin_range CHECK (min_margin >= 0 AND min_margin <= 95);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_card_fee_range' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_card_fee_range CHECK (card_fee >= 0 AND card_fee <= 50);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_other_fee_range' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_other_fee_range CHECK (other_fee >= 0 AND other_fee <= 50);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_thresholds_valid' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_thresholds_valid CHECK (yellow_threshold >= 0 AND yellow_threshold <= 95 AND green_threshold >= yellow_threshold AND green_threshold <= 95);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_wholesale_mode_valid' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_wholesale_mode_valid CHECK (wholesale_mode IN ('discount', 'margin'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_usd_rate_valid' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_usd_rate_valid CHECK (usd_exchange_rate IS NULL OR (usd_exchange_rate > 0 AND usd_exchange_rate <= 1000));
  END IF;

  -- product_pricing
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_cost_price_range' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_cost_price_range CHECK (cost_price IS NULL OR (cost_price >= 0 AND cost_price <= 9999999.99));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_cost_amount_range' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_cost_amount_range CHECK (cost_amount IS NULL OR (cost_amount >= 0 AND cost_amount <= 9999999.99));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_currency_valid' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_currency_valid CHECK (cost_currency IN ('MXN', 'USD'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_exchange_rate_valid' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_exchange_rate_valid CHECK (exchange_rate IS NULL OR (exchange_rate >= 0 AND exchange_rate <= 1000));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_target_margin_range' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_target_margin_range CHECK (target_margin IS NULL OR (target_margin >= 0 AND target_margin <= 95));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_minimum_price_non_negative' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_minimum_price_non_negative CHECK (minimum_price IS NULL OR minimum_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_pricing_supplier_url_valid' AND conrelid = 'public.product_pricing'::regclass) THEN
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_supplier_url_valid CHECK (supplier_url IS NULL OR supplier_url ~* '^https?://');
  END IF;

  -- products
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_price_range' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_price_range CHECK (price >= 0 AND price <= 9999999.99);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_old_price_range' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_old_price_range CHECK (old_price IS NULL OR (old_price >= 0 AND old_price <= 9999999.99));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_transfer_price_consistent' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_transfer_price_consistent CHECK (transfer_price IS NULL OR (transfer_price >= 0 AND transfer_price <= price));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_card_price_consistent' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_card_price_consistent CHECK (card_price IS NULL OR card_price >= price);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_wholesale_price_non_negative' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_wholesale_price_non_negative CHECK (wholesale_price IS NULL OR wholesale_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_stock_non_negative' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_stock_non_negative CHECK (stock >= 0);
  END IF;

  -- site_settings
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_settings_transfer_discount_range' AND conrelid = 'public.site_settings'::regclass) THEN
    ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_transfer_discount_range CHECK (transfer_discount >= 0 AND transfer_discount <= 50);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_settings_wholesale_discount_range' AND conrelid = 'public.site_settings'::regclass) THEN
    ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_wholesale_discount_range CHECK (wholesale_discount >= 0 AND wholesale_discount <= 80);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_settings_wholesale_min_qty_range' AND conrelid = 'public.site_settings'::regclass) THEN
    ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_wholesale_min_qty_range CHECK (wholesale_min_qty >= 1 AND wholesale_min_qty <= 9999);
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 4. Tabla privada `public.assembly_quotes` (cotizaciones de ensamble)
-- -----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.assembly_quotes_folio_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

CREATE TABLE IF NOT EXISTS public.assembly_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folio text NOT NULL UNIQUE DEFAULT ('COT-' || lpad(nextval('public.assembly_quotes_folio_seq')::text, 4, '0')),
  project_name text NOT NULL,
  customer_name text NOT NULL DEFAULT 'Cliente de mostrador',
  customer_contact text NOT NULL DEFAULT '',
  validity_days integer NOT NULL DEFAULT 3,
  gain_percent numeric(6,2) NOT NULL DEFAULT 20,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  cost_total numeric(12,2) NOT NULL DEFAULT 0,
  profit_total numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_project_not_blank' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_project_not_blank CHECK (char_length(btrim(project_name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_customer_not_blank' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_customer_not_blank CHECK (char_length(btrim(customer_name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_validity_range' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_validity_range CHECK (validity_days >= 1 AND validity_days <= 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_gain_range' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_gain_range CHECK (gain_percent >= 0 AND gain_percent <= 1000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_items_is_array' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_items_is_array CHECK (jsonb_typeof(items) = 'array');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_totals_non_negative' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_totals_non_negative CHECK (cost_total >= 0 AND total >= 0);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS assembly_quotes_total_created_idx
  ON public.assembly_quotes (total ASC, created_at ASC);

REVOKE ALL ON TABLE public.assembly_quotes FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.assembly_quotes TO authenticated;
GRANT ALL ON TABLE public.assembly_quotes TO service_role;

REVOKE ALL ON SEQUENCE public.assembly_quotes_folio_seq FROM PUBLIC, anon;
GRANT USAGE, SELECT ON SEQUENCE public.assembly_quotes_folio_seq TO authenticated, service_role;
GRANT ALL ON SEQUENCE public.assembly_quotes_folio_seq TO service_role;

ALTER TABLE public.assembly_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assembly_quotes_admin_all ON public.assembly_quotes;
CREATE POLICY assembly_quotes_admin_all
  ON public.assembly_quotes
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP TRIGGER IF EXISTS update_assembly_quotes_updated_at ON public.assembly_quotes;
CREATE TRIGGER update_assembly_quotes_updated_at
  BEFORE UPDATE ON public.assembly_quotes
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 5. Motor de precios en centavos enteros (sin recursividad, compatible con
--    src/lib/pricing.ts, src/lib/pricing.functions.ts y types.ts)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.is_admin_or_service()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, private, pg_temp
AS $$
  SELECT
    current_user IN ('postgres', 'supabase_admin')
    OR coalesce(auth.role(), '') = 'service_role'
    OR private.has_role(auth.uid(), 'admin'::public.app_role);
$$;

-- 5.1 Conversión de costo a MXN en centavos enteros (idéntico a costInMxn)
CREATE OR REPLACE FUNCTION public.cost_in_mxn(
  amount numeric,
  currency text,
  rate numeric,
  with_iva boolean
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cents numeric;
BEGIN
  IF amount IS NULL OR amount < 0 THEN
    RETURN NULL;
  END IF;
  IF amount = 0 THEN
    RETURN 0;
  END IF;
  IF currency = 'USD' AND (rate IS NULL OR rate <= 0) THEN
    RETURN NULL;
  END IF;

  v_cents := round(amount * CASE WHEN currency = 'USD' THEN rate ELSE 1 END * 100);
  IF coalesce(with_iva, false) THEN
    v_cents := round(v_cents * 116.0 / 100.0);
  END IF;
  RETURN round(v_cents / 100.0, 2);
END;
$$;

-- 5.2 Precio de venta desde costo, margen y modo de redondeo (en centavos enteros)
CREATE OR REPLACE FUNCTION public.round_catalog_price(
  cost numeric,
  margin numeric,
  mode text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cost_cents numeric;
  v_cents numeric;
  v_out numeric;
BEGIN
  IF cost IS NULL OR cost <= 0 OR margin IS NULL OR margin < 0 OR margin >= 100 THEN
    RETURN 0;
  END IF;

  v_cost_cents := round(cost * 100);
  v_cents := round(v_cost_cents / (1 - margin / 100.0));

  CASE coalesce(mode, 'peso')
    WHEN 'peso' THEN
      v_out := ceil(v_cents / 100.0) * 100;
    WHEN 'five' THEN
      v_out := ceil(v_cents / 500.0) * 500;
    WHEN 'ten' THEN
      v_out := ceil(v_cents / 1000.0) * 1000;
    WHEN '99' THEN
      v_out := floor(v_cents / 100.0) * 100 + 99;
      IF v_out < v_cents THEN
        v_out := v_out + 100;
      END IF;
    WHEN '00' THEN
      v_out := round(v_cents / 100.0) * 100;
    ELSE
      v_out := v_cents;
  END CASE;

  RETURN round(v_out / 100.0, 2);
END;
$$;

-- 5.3 Resolución de margen de categoría (hasta 4 niveles padre -> Otros -> 30%)
CREATE OR REPLACE FUNCTION public.category_margins_for(p_category_id uuid)
RETURNS TABLE(margin numeric, wholesale_margin numeric)
LANGUAGE plpgsql
STABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_cat_id uuid := p_category_id;
  v_depth integer := 0;
  v_cat record;
  v_found record;
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden consultar márgenes'
      USING ERRCODE = '42501';
  END IF;

  WHILE v_cat_id IS NOT NULL AND v_depth < 4 LOOP
    SELECT c.id, c.name, c.parent_id, c.pricing_margin_id
    INTO v_cat
    FROM public.categories c
    WHERE c.id = v_cat_id;

    EXIT WHEN NOT FOUND;

    IF v_cat.pricing_margin_id IS NOT NULL THEN
      SELECT pm.margin, pm.wholesale_margin
      INTO v_found
      FROM public.pricing_margins pm
      WHERE pm.id = v_cat.pricing_margin_id;
      IF FOUND THEN
        RETURN QUERY SELECT v_found.margin, v_found.wholesale_margin;
        RETURN;
      END IF;
    END IF;

    SELECT pm.margin, pm.wholesale_margin
    INTO v_found
    FROM public.pricing_margins pm
    WHERE lower(regexp_replace(btrim(pm.name), '\s+', ' ', 'g'))
        = lower(regexp_replace(btrim(v_cat.name), '\s+', ' ', 'g'))
    LIMIT 1;
    IF FOUND THEN
      RETURN QUERY SELECT v_found.margin, v_found.wholesale_margin;
      RETURN;
    END IF;

    v_cat_id := v_cat.parent_id;
    v_depth := v_depth + 1;
  END LOOP;

  SELECT pm.margin, pm.wholesale_margin
  INTO v_found
  FROM public.pricing_margins pm
  WHERE lower(btrim(pm.name)) = 'otros'
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT v_found.margin, v_found.wholesale_margin;
    RETURN;
  END IF;

  RETURN QUERY SELECT 30::numeric, NULL::numeric;
END;
$$;

-- 5.4 Motor centralizado de sincronización de precios (guarda anti-recursividad)
CREATE OR REPLACE FUNCTION private.sync_product_pricing(
  p_product_id uuid,
  p_recalc_sale boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_prod record;
  v_pp record;
  v_ps record;
  v_ss record;
  v_cm record;
  v_margin numeric;
  v_sale numeric;
  v_sale_cents numeric;
  v_cost_cents numeric;
  v_transfer numeric;
  v_card numeric;
  v_wholesale numeric;
  v_min_price numeric;
  v_profit numeric;
  v_real_margin numeric;
  v_card_fee numeric;
  v_min_margin numeric;
  v_transfer_disc numeric;
  v_wholesale_disc numeric;
  v_wholesale_mode text;
  v_rounding text;
  v_effective_recalc boolean;
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden sincronizar precios'
      USING ERRCODE = '42501';
  END IF;

  IF p_product_id IS NULL THEN
    RETURN;
  END IF;

  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN;
  END IF;

  PERFORM set_config('pcforever.in_pricing_sync', '1', true);

  BEGIN
    SELECT id, category_id, price, transfer_price, card_price, wholesale_price
    INTO v_prod
    FROM public.products
    WHERE id = p_product_id;

    IF NOT FOUND THEN
      PERFORM set_config('pcforever.in_pricing_sync', '0', true);
      RETURN;
    END IF;

    SELECT rounding, min_margin, card_fee, wholesale_mode
    INTO v_ps
    FROM public.pricing_settings
    WHERE id = true;

    SELECT transfer_discount, wholesale_discount
    INTO v_ss
    FROM public.site_settings
    WHERE id = true;

    v_rounding := coalesce(v_ps.rounding, 'peso');
    v_min_margin := coalesce(v_ps.min_margin, 10);
    v_card_fee := coalesce(v_ps.card_fee, 3.6);
    v_wholesale_mode := coalesce(v_ps.wholesale_mode, 'discount');
    v_transfer_disc := coalesce(v_ss.transfer_discount, 3);
    v_wholesale_disc := coalesce(v_ss.wholesale_discount, 5);

    SELECT product_id, cost_price, cost_amount, target_margin, margin_manual,
           price_manual, profit_amount, real_margin, minimum_price
    INTO v_pp
    FROM public.product_pricing
    WHERE product_id = p_product_id;

    -- Caso A: Costo de proveedor igual a 0 -> agotado ($0 en todos los precios)
    IF FOUND AND (v_pp.cost_amount = 0 OR (v_pp.cost_amount IS NULL AND v_pp.cost_price = 0)) THEN
      IF v_prod.price IS DISTINCT FROM 0
         OR v_prod.transfer_price IS DISTINCT FROM 0
         OR v_prod.card_price IS DISTINCT FROM 0
         OR v_prod.wholesale_price IS DISTINCT FROM 0 THEN
        UPDATE public.products
        SET price = 0,
            transfer_price = 0,
            card_price = 0,
            wholesale_price = 0
        WHERE id = p_product_id;
      END IF;

      IF v_pp.cost_price IS DISTINCT FROM 0
         OR v_pp.profit_amount IS DISTINCT FROM 0
         OR v_pp.real_margin IS DISTINCT FROM 0
         OR v_pp.minimum_price IS DISTINCT FROM 0 THEN
        UPDATE public.product_pricing
        SET cost_price = 0,
            profit_amount = 0,
            real_margin = 0,
            minimum_price = 0
        WHERE product_id = p_product_id;
      END IF;

    -- Caso B: Producto con costo positivo en product_pricing
    ELSIF FOUND AND v_pp.cost_price IS NOT NULL AND v_pp.cost_price > 0 THEN
      SELECT m.margin, m.wholesale_margin
      INTO v_cm
      FROM public.category_margins_for(v_prod.category_id) m;

      IF coalesce(v_pp.margin_manual, false) AND v_pp.target_margin IS NOT NULL THEN
        v_margin := v_pp.target_margin;
      ELSE
        v_margin := coalesce(v_cm.margin, v_pp.target_margin, 30);
      END IF;

      v_effective_recalc := p_recalc_sale AND NOT coalesce(v_pp.price_manual, false);

      IF v_effective_recalc THEN
        v_sale := public.round_catalog_price(v_pp.cost_price, v_margin, v_rounding);
      ELSE
        v_sale := coalesce(v_prod.price, 0);
      END IF;

      v_sale_cents := round(v_sale * 100);
      v_cost_cents := round(v_pp.cost_price * 100);

      v_transfer := CASE
        WHEN v_sale > 0 THEN round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2)
        ELSE 0
      END;

      v_card := CASE
        WHEN v_sale > 0 AND v_card_fee < 95 THEN round(round(v_sale_cents / (1 - v_card_fee / 100.0)) / 100.0, 2)
        ELSE 0
      END;

      IF v_wholesale_mode = 'margin' AND v_cm.wholesale_margin IS NOT NULL AND v_cm.wholesale_margin <= 95 THEN
        v_wholesale := round(round(v_cost_cents / (1 - v_cm.wholesale_margin / 100.0)) / 100.0, 2);
      ELSIF v_sale > 0 THEN
        v_wholesale := round(round(v_sale_cents * (1 - v_wholesale_disc / 100.0)) / 100.0, 2);
      ELSE
        v_wholesale := 0;
      END IF;

      v_min_price := CASE
        WHEN v_min_margin <= 95 THEN round(round(v_cost_cents / (1 - v_min_margin / 100.0)) / 100.0, 2)
        ELSE 0
      END;

      v_profit := round((v_sale_cents - v_cost_cents) / 100.0, 2);
      v_real_margin := CASE
        WHEN v_sale_cents > 0 THEN round(((v_sale_cents - v_cost_cents)::numeric / v_sale_cents::numeric) * 100, 2)
        ELSE 0
      END;

      IF v_prod.price IS DISTINCT FROM v_sale
         OR v_prod.transfer_price IS DISTINCT FROM v_transfer
         OR v_prod.card_price IS DISTINCT FROM v_card
         OR v_prod.wholesale_price IS DISTINCT FROM v_wholesale THEN
        UPDATE public.products
        SET price = v_sale,
            transfer_price = v_transfer,
            card_price = v_card,
            wholesale_price = v_wholesale
        WHERE id = p_product_id;
      END IF;

      IF v_pp.target_margin IS DISTINCT FROM v_margin
         OR v_pp.profit_amount IS DISTINCT FROM v_profit
         OR v_pp.real_margin IS DISTINCT FROM v_real_margin
         OR v_pp.minimum_price IS DISTINCT FROM v_min_price THEN
        UPDATE public.product_pricing
        SET target_margin = v_margin,
            profit_amount = v_profit,
            real_margin = v_real_margin,
            minimum_price = v_min_price
        WHERE product_id = p_product_id;
      END IF;

    -- Caso C: Producto sin costo capturado (sincroniza precios derivados cuando cambia precio manual o descuentos)
    ELSIF coalesce(v_prod.price, 0) > 0 AND NOT p_recalc_sale THEN
      v_sale := v_prod.price;
      v_sale_cents := round(v_sale * 100);
      v_transfer := round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2);
      v_card := CASE
        WHEN v_card_fee < 95 THEN round(round(v_sale_cents / (1 - v_card_fee / 100.0)) / 100.0, 2)
        ELSE v_sale
      END;
      v_wholesale := round(round(v_sale_cents * (1 - v_wholesale_disc / 100.0)) / 100.0, 2);

      IF v_prod.transfer_price IS DISTINCT FROM v_transfer
         OR v_prod.card_price IS DISTINCT FROM v_card
         OR v_prod.wholesale_price IS DISTINCT FROM v_wholesale THEN
        UPDATE public.products
        SET transfer_price = v_transfer,
            card_price = v_card,
            wholesale_price = v_wholesale
        WHERE id = p_product_id;
      END IF;
    END IF;

    PERFORM set_config('pcforever.in_pricing_sync', '0', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('pcforever.in_pricing_sync', '0', true);
      RAISE;
  END;
END;
$$;

-- 5.5 RPC público protegido (firma compatible con types.ts)
CREATE OR REPLACE FUNCTION public.recalc_product_sale_price(p_product_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden recalcular precios'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.sync_product_pricing(p_product_id, true);
END;
$$;

-- 5.6 Triggers en `public.product_pricing`
CREATE OR REPLACE FUNCTION private.before_product_pricing_normalize()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_rate numeric;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.cost_currency IS NULL THEN
    NEW.cost_currency := 'MXN';
  END IF;

  IF NEW.cost_amount = 0 OR (NEW.cost_amount IS NULL AND NEW.cost_price = 0) THEN
    NEW.cost_price := 0;
    NEW.profit_amount := 0;
    NEW.real_margin := 0;
    NEW.minimum_price := 0;
    IF NEW.cost_currency = 'MXN' THEN
      NEW.exchange_rate := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.cost_currency = 'USD' AND NEW.cost_amount IS NOT NULL AND NEW.cost_amount > 0 THEN
    SELECT usd_exchange_rate INTO v_rate
    FROM public.pricing_settings
    WHERE id = true;

    IF v_rate IS NULL OR v_rate <= 0 THEN
      RAISE EXCEPTION 'Guarda primero el tipo de cambio del día en Precios y márgenes'
        USING ERRCODE = 'P0001';
    END IF;

    NEW.exchange_rate := v_rate;
    NEW.cost_price := public.cost_in_mxn(NEW.cost_amount, 'USD', v_rate, coalesce(NEW.add_iva, false));
  ELSIF NEW.cost_currency = 'MXN' AND NEW.cost_amount IS NOT NULL AND NEW.cost_amount > 0 THEN
    NEW.exchange_rate := NULL;
    NEW.cost_price := public.cost_in_mxn(NEW.cost_amount, 'MXN', 1, coalesce(NEW.add_iva, false));
  ELSIF NEW.cost_currency = 'MXN' THEN
    NEW.exchange_rate := NULL;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.after_product_pricing_recalc()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.cost_price IS NOT NULL OR NEW.cost_amount IS NOT NULL THEN
      PERFORM private.sync_product_pricing(NEW.product_id, true);
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.cost_price IS DISTINCT FROM OLD.cost_price
       OR NEW.cost_amount IS DISTINCT FROM OLD.cost_amount
       OR NEW.cost_currency IS DISTINCT FROM OLD.cost_currency
       OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
       OR NEW.add_iva IS DISTINCT FROM OLD.add_iva
       OR NEW.target_margin IS DISTINCT FROM OLD.target_margin
       OR NEW.margin_manual IS DISTINCT FROM OLD.margin_manual
       OR NEW.price_manual IS DISTINCT FROM OLD.price_manual THEN
      PERFORM private.sync_product_pricing(NEW.product_id, true);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS apply_shared_usd_cost_trigger ON public.product_pricing;
DROP TRIGGER IF EXISTS enforce_zero_cost_product_pricing ON public.product_pricing;
DROP TRIGGER IF EXISTS auto_price_on_cost_change_trigger ON public.product_pricing;
DROP TRIGGER IF EXISTS trg_product_pricing_before_normalize ON public.product_pricing;
DROP TRIGGER IF EXISTS trg_product_pricing_after_recalc ON public.product_pricing;

CREATE TRIGGER trg_product_pricing_before_normalize
  BEFORE INSERT OR UPDATE ON public.product_pricing
  FOR EACH ROW
  EXECUTE FUNCTION private.before_product_pricing_normalize();

CREATE TRIGGER trg_product_pricing_after_recalc
  AFTER INSERT OR UPDATE ON public.product_pricing
  FOR EACH ROW
  EXECUTE FUNCTION private.after_product_pricing_recalc();

-- 5.7 Triggers en `public.products`
CREATE OR REPLACE FUNCTION private.before_products_price_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_is_zero boolean;
  v_card_fee numeric;
  v_transfer_disc numeric;
  v_sale_cents numeric;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.product_pricing pp
      WHERE pp.product_id = NEW.id
        AND (pp.cost_amount = 0 OR (pp.cost_amount IS NULL AND pp.cost_price = 0))
    ) INTO v_is_zero;

    IF v_is_zero THEN
      NEW.price := 0;
      NEW.transfer_price := 0;
      NEW.card_price := 0;
      NEW.wholesale_price := 0;
      RETURN NEW;
    END IF;

    IF NEW.price IS DISTINCT FROM OLD.price THEN
      IF NEW.price = 0 THEN
        NEW.transfer_price := 0;
        NEW.card_price := 0;
        NEW.wholesale_price := 0;
      ELSE
        SELECT coalesce(card_fee, 3.6) INTO v_card_fee FROM public.pricing_settings WHERE id = true;
        SELECT coalesce(transfer_discount, 3) INTO v_transfer_disc FROM public.site_settings WHERE id = true;
        v_sale_cents := round(NEW.price * 100);

        IF NEW.transfer_price IS NOT DISTINCT FROM OLD.transfer_price AND NEW.transfer_price IS NOT NULL THEN
          NEW.transfer_price := round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2);
        END IF;
        IF NEW.card_price IS NOT DISTINCT FROM OLD.card_price AND NEW.card_price IS NOT NULL THEN
          NEW.card_price := CASE
            WHEN v_card_fee < 95 THEN round(round(v_sale_cents / (1 - v_card_fee / 100.0)) / 100.0, 2)
            ELSE NEW.price
          END;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.after_products_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_auto_cat boolean;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.product_pricing pp
      WHERE pp.product_id = NEW.id
        AND pp.cost_price IS NOT NULL
        AND pp.cost_price > 0
        AND coalesce(pp.margin_manual, false) = false
    ) INTO v_auto_cat;

    IF v_auto_cat AND NEW.price IS NOT DISTINCT FROM OLD.price THEN
      PERFORM private.sync_product_pricing(NEW.id, true);
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.price IS DISTINCT FROM OLD.price THEN
    PERFORM private.sync_product_pricing(NEW.id, false);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_zero_cost_on_products ON public.products;
DROP TRIGGER IF EXISTS trg_products_before_price_guard ON public.products;
DROP TRIGGER IF EXISTS trg_products_after_sync ON public.products;

CREATE TRIGGER trg_products_before_price_guard
  BEFORE INSERT OR UPDATE OF price, transfer_price, card_price, wholesale_price ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION private.before_products_price_guard();

CREATE TRIGGER trg_products_after_sync
  AFTER UPDATE OF price, category_id ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION private.after_products_sync();

-- 5.8 Triggers en `pricing_settings`, `pricing_margins`, `categories` y `site_settings`
CREATE OR REPLACE FUNCTION private.after_pricing_settings_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_pid uuid;
  v_rate_changed boolean;
  v_rounding_changed boolean;
  v_derived_changed boolean;
  v_updated_usd uuid[] := ARRAY[]::uuid[];
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  v_rate_changed := (NEW.usd_exchange_rate IS DISTINCT FROM OLD.usd_exchange_rate)
                    AND NEW.usd_exchange_rate IS NOT NULL
                    AND NEW.usd_exchange_rate > 0;
  v_rounding_changed := (NEW.rounding IS DISTINCT FROM OLD.rounding);
  v_derived_changed := (NEW.card_fee IS DISTINCT FROM OLD.card_fee)
                       OR (NEW.min_margin IS DISTINCT FROM OLD.min_margin)
                       OR (NEW.wholesale_mode IS DISTINCT FROM OLD.wholesale_mode);

  IF v_rate_changed THEN
    PERFORM set_config('pcforever.in_pricing_sync', '1', true);
    BEGIN
      WITH updated_rows AS (
        UPDATE public.product_pricing pp
        SET exchange_rate = NEW.usd_exchange_rate,
            cost_price = CASE
              WHEN pp.cost_amount = 0 THEN 0
              ELSE public.cost_in_mxn(pp.cost_amount, 'USD', NEW.usd_exchange_rate, coalesce(pp.add_iva, false))
            END
        WHERE pp.cost_currency = 'USD'
          AND pp.cost_amount IS NOT NULL
        RETURNING pp.product_id
      )
      SELECT coalesce(array_agg(product_id), ARRAY[]::uuid[])
      INTO v_updated_usd
      FROM updated_rows;

      PERFORM set_config('pcforever.in_pricing_sync', '0', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('pcforever.in_pricing_sync', '0', true);
        RAISE;
    END;

    FOREACH v_pid IN ARRAY v_updated_usd LOOP
      PERFORM private.sync_product_pricing(v_pid, true);
    END LOOP;
  END IF;

  IF v_rounding_changed THEN
    FOR v_pid IN
      SELECT pp.product_id
      FROM public.product_pricing pp
      WHERE pp.cost_price IS NOT NULL
        AND pp.cost_price > 0
        AND NOT (pp.product_id = ANY(v_updated_usd))
    LOOP
      PERFORM private.sync_product_pricing(v_pid, true);
    END LOOP;
  ELSIF v_derived_changed THEN
    FOR v_pid IN
      SELECT p.id
      FROM public.products p
      WHERE (p.price > 0 OR EXISTS (
        SELECT 1 FROM public.product_pricing pp
        WHERE pp.product_id = p.id AND pp.cost_price IS NOT NULL AND pp.cost_price > 0
      ))
        AND NOT (p.id = ANY(v_updated_usd))
    LOOP
      PERFORM private.sync_product_pricing(v_pid, false);
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS refresh_usd_costs_on_rate_change_trigger ON public.pricing_settings;
DROP TRIGGER IF EXISTS trg_pricing_settings_after_sync ON public.pricing_settings;

CREATE TRIGGER trg_pricing_settings_after_sync
  AFTER UPDATE ON public.pricing_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.after_pricing_settings_sync();

CREATE OR REPLACE FUNCTION private.after_pricing_margins_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_pid uuid;
  v_recalc_sale boolean;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  v_recalc_sale := (NEW.margin IS DISTINCT FROM OLD.margin)
                   OR (NEW.name IS DISTINCT FROM OLD.name);

  IF NOT v_recalc_sale AND NEW.wholesale_margin IS NOT DISTINCT FROM OLD.wholesale_margin THEN
    RETURN NEW;
  END IF;

  FOR v_pid IN
    SELECT pp.product_id
    FROM public.product_pricing pp
    JOIN public.products p ON p.id = pp.product_id
    WHERE pp.cost_price IS NOT NULL
      AND pp.cost_price > 0
      AND (NOT v_recalc_sale OR coalesce(pp.margin_manual, false) = false)
  LOOP
    PERFORM private.sync_product_pricing(v_pid, v_recalc_sale);
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pricing_margins_after_sync ON public.pricing_margins;
CREATE TRIGGER trg_pricing_margins_after_sync
  AFTER UPDATE OF name, margin, wholesale_margin ON public.pricing_margins
  FOR EACH ROW
  EXECUTE FUNCTION private.after_pricing_margins_sync();

CREATE OR REPLACE FUNCTION private.after_categories_margin_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_pid uuid;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.pricing_margin_id IS NOT DISTINCT FROM OLD.pricing_margin_id
     AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NEW.name IS NOT DISTINCT FROM OLD.name THEN
    RETURN NEW;
  END IF;

  FOR v_pid IN
    SELECT pp.product_id
    FROM public.product_pricing pp
    JOIN public.products p ON p.id = pp.product_id
    LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE pp.cost_price IS NOT NULL
      AND pp.cost_price > 0
      AND coalesce(pp.margin_manual, false) = false
      AND (p.category_id = NEW.id OR c.parent_id = NEW.id)
  LOOP
    PERFORM private.sync_product_pricing(v_pid, true);
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_categories_after_margin_sync ON public.categories;
CREATE TRIGGER trg_categories_after_margin_sync
  AFTER UPDATE OF pricing_margin_id, parent_id, name ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION private.after_categories_margin_sync();

CREATE OR REPLACE FUNCTION private.after_site_settings_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_pid uuid;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  IF NEW.transfer_discount IS NOT DISTINCT FROM OLD.transfer_discount
     AND NEW.wholesale_discount IS NOT DISTINCT FROM OLD.wholesale_discount THEN
    RETURN NEW;
  END IF;

  FOR v_pid IN
    SELECT p.id
    FROM public.products p
    WHERE p.price > 0
  LOOP
    PERFORM private.sync_product_pricing(v_pid, false);
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_site_settings_after_sync ON public.site_settings;
CREATE TRIGGER trg_site_settings_after_sync
  AFTER UPDATE OF transfer_discount, wholesale_discount ON public.site_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.after_site_settings_sync();

-- 5.9 RPC atómico para guardar tipo de cambio diario USD/MXN
CREATE OR REPLACE FUNCTION public.set_daily_usd_exchange_rate(rate numeric)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_rate numeric(10,4);
  v_prev_rate numeric(10,4);
  v_count integer := 0;
  v_pid uuid;
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden actualizar el tipo de cambio'
      USING ERRCODE = '42501';
  END IF;

  IF rate IS NULL OR rate <= 0 OR rate > 1000 THEN
    RAISE EXCEPTION 'El tipo de cambio USD/MXN debe ser mayor a 0 y menor o igual a 1000'
      USING ERRCODE = '22023';
  END IF;

  v_rate := round(rate, 4);

  SELECT usd_exchange_rate INTO v_prev_rate
  FROM public.pricing_settings
  WHERE id = true;

  INSERT INTO public.pricing_settings (id, usd_exchange_rate, exchange_rate_updated_at)
  VALUES (true, v_rate, now())
  ON CONFLICT (id) DO UPDATE
  SET usd_exchange_rate = EXCLUDED.usd_exchange_rate,
      exchange_rate_updated_at = EXCLUDED.exchange_rate_updated_at;

  IF v_prev_rate IS NOT DISTINCT FROM v_rate THEN
    PERFORM set_config('pcforever.in_pricing_sync', '1', true);
    BEGIN
      UPDATE public.product_pricing
      SET exchange_rate = v_rate,
          cost_price = CASE
            WHEN cost_amount = 0 THEN 0
            ELSE public.cost_in_mxn(cost_amount, 'USD', v_rate, coalesce(add_iva, false))
          END
      WHERE cost_currency = 'USD'
        AND cost_amount IS NOT NULL
        AND exchange_rate IS DISTINCT FROM v_rate;
      PERFORM set_config('pcforever.in_pricing_sync', '0', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('pcforever.in_pricing_sync', '0', true);
        RAISE;
    END;

    FOR v_pid IN
      SELECT product_id
      FROM public.product_pricing
      WHERE cost_currency = 'USD' AND cost_amount IS NOT NULL
    LOOP
      PERFORM private.sync_product_pricing(v_pid, true);
    END LOOP;
  END IF;

  SELECT count(*)::integer
  INTO v_count
  FROM public.product_pricing
  WHERE cost_currency = 'USD'
    AND cost_amount IS NOT NULL;

  RETURN v_count;
END;
$$;

-- 5.10 Privilegios mínimos sobre funciones de precios y triggers
REVOKE ALL ON FUNCTION private.is_admin_or_service() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.sync_product_pricing(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.before_product_pricing_normalize() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_product_pricing_recalc() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.before_products_price_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_products_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_pricing_settings_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_pricing_margins_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_categories_margin_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.after_site_settings_sync() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.cost_in_mxn(numeric, text, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.round_catalog_price(numeric, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.category_margins_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recalc_product_sale_price(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_daily_usd_exchange_rate(numeric) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.is_admin_or_service() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.sync_product_pricing(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cost_in_mxn(numeric, text, numeric, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.round_catalog_price(numeric, numeric, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.category_margins_for(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recalc_product_sale_price(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_daily_usd_exchange_rate(numeric) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.before_product_pricing_normalize() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_product_pricing_recalc() TO service_role;
GRANT EXECUTE ON FUNCTION private.before_products_price_guard() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_products_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_settings_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_margins_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_categories_margin_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_site_settings_sync() TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Autoverificación Pre-24 (listo para migraciones 24, 25 y 26)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_img_public boolean;
BEGIN
  SELECT public INTO v_img_public
  FROM storage.buckets
  WHERE id = 'imagenes-productos';

  IF NOT FOUND OR v_img_public IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'El bucket imagenes-productos debe existir con public = false';
  END IF;

  IF EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id IN ('videos-productos', 'fichas-tecnicas')
  ) THEN
    RAISE EXCEPTION 'No deben existir buckets excluidos (videos-productos / fichas-tecnicas)';
  END IF;

  IF to_regclass('public.assembly_quotes') IS NULL THEN
    RAISE EXCEPTION 'Falta la tabla public.assembly_quotes';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'assembly_quotes'
      AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  ) THEN
    RAISE EXCEPTION 'Política RLS insegura detectada en public.assembly_quotes';
  END IF;

  IF has_table_privilege('anon', 'public.assembly_quotes', 'SELECT')
     OR has_table_privilege('anon', 'public.assembly_quotes', 'INSERT') THEN
    RAISE EXCEPTION 'El rol anon no debe tener privilegios en public.assembly_quotes';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'site_settings'
      AND column_name = 'msi_enabled_months'
  ) THEN
    RAISE EXCEPTION 'Falta site_settings.msi_enabled_months requerida por la migración 24';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'products'
      AND column_name = 'free_shipping'
  ) THEN
    RAISE EXCEPTION 'Falta products.free_shipping';
  END IF;

  IF to_regprocedure('public.cost_in_mxn(numeric, text, numeric, boolean)') IS NULL
     OR to_regprocedure('public.round_catalog_price(numeric, numeric, text)') IS NULL
     OR to_regprocedure('public.category_margins_for(uuid)') IS NULL
     OR to_regprocedure('public.recalc_product_sale_price(uuid)') IS NULL
     OR to_regprocedure('public.set_daily_usd_exchange_rate(numeric)') IS NULL THEN
    RAISE EXCEPTION 'Falta al menos una de las 5 funciones de precios esperadas en public';
  END IF;
END
$$;

COMMIT;
