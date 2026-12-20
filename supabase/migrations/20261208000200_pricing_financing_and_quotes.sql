-- =============================================================================
-- PCForeverMX — Migración Canónica 02: Precios, Financiamiento y Cotizaciones
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.3.C).
-- Incluye:
--   - Tablas privadas (solo admin): `public.pricing_margins`,
--     `public.pricing_settings` (con columnas renombradas `payment_fee`,
--     `payment_fee_iva`, `msi_enabled`, `msi_min_amount`, `msi_rates`),
--     `public.product_pricing`, `public.assembly_quotes` + secuencia de folio.
--   - Vínculo `public.categories.pricing_margin_id`.
--   - Motor atómico de precios en centavos enteros sin recursividad:
--     `private.is_admin_or_service()`, `public.cost_in_mxn()`,
--     `public.round_catalog_price()`, `public.category_margins_for()`,
--     `private.sync_product_pricing()`, `public.recalc_product_sale_price()`,
--     `public.set_daily_usd_exchange_rate()` y sus 8 triggers coordinados.
-- Conserva exactamente las tasas, comisiones, redondeo y fórmulas comerciales.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Grupos de márgenes (`public.pricing_margins`) y enlace en categorías
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pricing_margins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  margin numeric(6,2) NOT NULL DEFAULT 30,
  wholesale_margin numeric(6,2),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pricing_margins_margin_range CHECK (margin >= 0 AND margin <= 95),
  CONSTRAINT pricing_margins_wholesale_margin_range CHECK (wholesale_margin IS NULL OR (wholesale_margin >= 0 AND wholesale_margin <= 95))
);

DROP TRIGGER IF EXISTS update_pricing_margins_updated_at ON public.pricing_margins;
CREATE TRIGGER update_pricing_margins_updated_at
  BEFORE UPDATE ON public.pricing_margins
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS pricing_margin_id uuid REFERENCES public.pricing_margins(id) ON DELETE SET NULL;

-- -----------------------------------------------------------------------------
-- 2. Configuración privada singleton de precios y financiamiento (`public.pricing_settings`)
--    - Columnas renombradas (Etapa 4C.3.C):
--      `payment_fee`, `payment_fee_iva`, `msi_enabled`, `msi_min_amount`, `msi_rates`
--    - `usd_exchange_rate` inicia NULL hasta captura diaria del propietario.
-- -----------------------------------------------------------------------------
-- Validador inmutable de la estructura interna de `pricing_settings.payment_channel_rates`
-- Garantiza claves estrictas por canal (`terminal_fisica`, `enlace_manual`), rangos válidos,
-- ausencia de tasas negativas/inválidas y comisión total con IVA estrictamente < 100%.
CREATE OR REPLACE FUNCTION private.is_valid_payment_channel_rates(
  p_channel_rates jsonb,
  p_base_fee numeric,
  p_fee_iva numeric,
  p_base_msi_rates jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_channel text;
  v_cfg jsonb;
  v_eff_base numeric;
  v_fixed numeric;
  v_msi_obj jsonb;
  v_term text;
  v_eff_msi numeric;
BEGIN
  IF p_channel_rates IS NULL OR jsonb_typeof(p_channel_rates) <> 'object' THEN
    RETURN false;
  END IF;

  IF (p_channel_rates - ARRAY['terminal_fisica', 'enlace_manual']) <> '{}'::jsonb THEN
    RETURN false;
  END IF;

  IF p_base_fee IS NULL OR p_base_fee < 0 OR p_base_fee > 50 THEN
    RETURN false;
  END IF;

  IF p_fee_iva IS NULL OR p_fee_iva < 0 OR p_fee_iva > 50 THEN
    RETURN false;
  END IF;

  IF p_base_msi_rates IS NULL OR jsonb_typeof(p_base_msi_rates) <> 'object' THEN
    RETURN false;
  END IF;

  FOREACH v_channel IN ARRAY ARRAY['terminal_fisica', 'enlace_manual'] LOOP
    IF NOT (p_channel_rates ? v_channel) THEN
      CONTINUE;
    END IF;

    v_cfg := p_channel_rates -> v_channel;
    IF jsonb_typeof(v_cfg) <> 'object' THEN
      RETURN false;
    END IF;

    -- Claves permitidas estrictas por canal (IVA permanece global en `payment_fee_iva`)
    IF (v_cfg - ARRAY['payment_fee', 'payment_fixed_fee', 'msi_rates']) <> '{}'::jsonb THEN
      RETURN false;
    END IF;

    v_eff_base := p_base_fee;
    IF v_cfg ? 'payment_fee' AND v_cfg -> 'payment_fee' <> 'null'::jsonb THEN
      IF jsonb_typeof(v_cfg -> 'payment_fee') <> 'number' THEN
        RETURN false;
      END IF;
      v_eff_base := (v_cfg ->> 'payment_fee')::numeric;
      IF v_eff_base < 0 OR v_eff_base > 50 THEN
        RETURN false;
      END IF;
    END IF;

    IF v_cfg ? 'payment_fixed_fee' AND v_cfg -> 'payment_fixed_fee' <> 'null'::jsonb THEN
      IF jsonb_typeof(v_cfg -> 'payment_fixed_fee') <> 'number' THEN
        RETURN false;
      END IF;
      v_fixed := (v_cfg ->> 'payment_fixed_fee')::numeric;
      IF v_fixed < 0 OR v_fixed > 9999.99 THEN
        RETURN false;
      END IF;
    END IF;

    IF (v_eff_base * (1 + p_fee_iva / 100.0)) >= 100 THEN
      RETURN false;
    END IF;

    v_msi_obj := NULL;
    IF v_cfg ? 'msi_rates' AND v_cfg -> 'msi_rates' <> 'null'::jsonb THEN
      v_msi_obj := v_cfg -> 'msi_rates';
      IF jsonb_typeof(v_msi_obj) <> 'object' THEN
        RETURN false;
      END IF;
      IF (v_msi_obj - ARRAY['3', '6', '9', '12', '18', '24']) <> '{}'::jsonb THEN
        RETURN false;
      END IF;
    END IF;

    FOREACH v_term IN ARRAY ARRAY['3', '6', '9', '12', '18', '24'] LOOP
      IF v_msi_obj IS NOT NULL AND v_msi_obj ? v_term THEN
        IF jsonb_typeof(v_msi_obj -> v_term) <> 'number' THEN
          RETURN false;
        END IF;
        v_eff_msi := (v_msi_obj ->> v_term)::numeric;
      ELSE
        IF jsonb_typeof(p_base_msi_rates -> v_term) <> 'number' THEN
          RETURN false;
        END IF;
        v_eff_msi := (p_base_msi_rates ->> v_term)::numeric;
      END IF;

      IF v_eff_msi < 0 OR v_eff_msi >= 100 THEN
        RETURN false;
      END IF;

      IF ((v_eff_base + v_eff_msi) * (1 + p_fee_iva / 100.0)) >= 100 THEN
        RETURN false;
      END IF;
    END LOOP;
  END LOOP;

  RETURN true;
END;
$$;

CREATE TABLE IF NOT EXISTS public.pricing_settings (
  id boolean PRIMARY KEY DEFAULT true,
  rounding text NOT NULL DEFAULT 'peso',
  min_margin numeric(6,2) NOT NULL DEFAULT 10,
  card_fee numeric(6,2) NOT NULL DEFAULT 3.6,
  payment_fee numeric(10,6) NOT NULL DEFAULT 3.6,
  payment_fixed_fee numeric(10,2) NOT NULL DEFAULT 0,
  payment_fee_iva numeric(10,6) NOT NULL DEFAULT 16,
  msi_enabled boolean NOT NULL DEFAULT true,
  msi_min_amount numeric(12,2) NOT NULL DEFAULT 500,
  msi_rates jsonb NOT NULL DEFAULT '{"3": 4.57, "6": 7.57, "9": 11.07, "12": 12.77, "18": 19.27, "24": 27.17}'::jsonb,
  payment_channel_rates jsonb NOT NULL DEFAULT '{}'::jsonb,
  financing_tariff_reference text,
  financing_tariff_updated_at timestamptz,
  other_fee numeric(6,2) NOT NULL DEFAULT 0,
  green_threshold numeric(6,2) NOT NULL DEFAULT 25,
  yellow_threshold numeric(6,2) NOT NULL DEFAULT 15,
  wholesale_mode text NOT NULL DEFAULT 'discount',
  usd_exchange_rate numeric(10,4),
  exchange_rate_updated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pricing_settings_singleton CHECK (id),
  CONSTRAINT pricing_settings_rounding_valid CHECK (rounding IN ('none', 'peso', 'five', 'ten', '99', '00')),
  CONSTRAINT pricing_settings_min_margin_range CHECK (min_margin >= 0 AND min_margin <= 95),
  CONSTRAINT pricing_settings_card_fee_range CHECK (card_fee >= 0 AND card_fee <= 50),
  CONSTRAINT pricing_settings_other_fee_range CHECK (other_fee >= 0 AND other_fee <= 50),
  CONSTRAINT pricing_settings_thresholds_valid CHECK (
    yellow_threshold >= 0 AND yellow_threshold <= 95
    AND green_threshold >= yellow_threshold AND green_threshold <= 95
  ),
  CONSTRAINT pricing_settings_wholesale_mode_valid CHECK (wholesale_mode IN ('discount', 'margin')),
  CONSTRAINT pricing_settings_usd_rate_valid CHECK (
    usd_exchange_rate IS NULL OR (usd_exchange_rate > 0 AND usd_exchange_rate <= 1000)
  ),
  CONSTRAINT pricing_settings_payment_fee_range CHECK (payment_fee >= 0 AND payment_fee <= 50),
  CONSTRAINT pricing_settings_payment_fixed_fee_range CHECK (payment_fixed_fee >= 0 AND payment_fixed_fee <= 9999.99),
  CONSTRAINT pricing_settings_payment_fee_iva_range CHECK (payment_fee_iva >= 0 AND payment_fee_iva <= 50),
  CONSTRAINT pricing_settings_msi_min_amount_range CHECK (msi_min_amount >= 0 AND msi_min_amount <= 9999999.99),
  CONSTRAINT pricing_settings_tariff_reference_len CHECK (
    financing_tariff_reference IS NULL OR char_length(financing_tariff_reference) <= 240
  ),
  CONSTRAINT pricing_settings_msi_rates_valid CHECK (
    jsonb_typeof(msi_rates) = 'object'
    AND msi_rates ?& ARRAY['3', '6', '9', '12', '18', '24']
    AND (msi_rates - ARRAY['3', '6', '9', '12', '18', '24']) = '{}'::jsonb
    AND CASE WHEN jsonb_typeof(msi_rates -> '3') = 'number'
        THEN (msi_rates ->> '3')::numeric >= 0 AND (msi_rates ->> '3')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '6') = 'number'
        THEN (msi_rates ->> '6')::numeric >= 0 AND (msi_rates ->> '6')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '9') = 'number'
        THEN (msi_rates ->> '9')::numeric >= 0 AND (msi_rates ->> '9')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '12') = 'number'
        THEN (msi_rates ->> '12')::numeric >= 0 AND (msi_rates ->> '12')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '18') = 'number'
        THEN (msi_rates ->> '18')::numeric >= 0 AND (msi_rates ->> '18')::numeric < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '24') = 'number'
        THEN (msi_rates ->> '24')::numeric >= 0 AND (msi_rates ->> '24')::numeric < 100 ELSE false END
  ),
  CONSTRAINT pricing_settings_payment_total_fee_below_100 CHECK (
    (payment_fee * (1 + payment_fee_iva / 100.0)) < 100
    AND CASE WHEN jsonb_typeof(msi_rates -> '3') = 'number'
        THEN ((payment_fee + (msi_rates ->> '3')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '6') = 'number'
        THEN ((payment_fee + (msi_rates ->> '6')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '9') = 'number'
        THEN ((payment_fee + (msi_rates ->> '9')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '12') = 'number'
        THEN ((payment_fee + (msi_rates ->> '12')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '18') = 'number'
        THEN ((payment_fee + (msi_rates ->> '18')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
    AND CASE WHEN jsonb_typeof(msi_rates -> '24') = 'number'
        THEN ((payment_fee + (msi_rates ->> '24')::numeric) * (1 + payment_fee_iva / 100.0)) < 100 ELSE false END
  )
);

ALTER TABLE public.pricing_settings
  DROP CONSTRAINT IF EXISTS pricing_settings_payment_channel_rates_valid;
ALTER TABLE public.pricing_settings
  ADD CONSTRAINT pricing_settings_payment_channel_rates_valid CHECK (
    private.is_valid_payment_channel_rates(payment_channel_rates, payment_fee, payment_fee_iva, msi_rates)
  );

DROP TRIGGER IF EXISTS update_pricing_settings_updated_at ON public.pricing_settings;
CREATE TRIGGER update_pricing_settings_updated_at
  BEFORE UPDATE ON public.pricing_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 3. Costos privados de proveedor por producto (`public.product_pricing`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_pricing (
  product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  cost_price numeric(12,2),
  cost_currency text NOT NULL DEFAULT 'MXN',
  cost_amount numeric(12,2),
  exchange_rate numeric(10,4),
  add_iva boolean NOT NULL DEFAULT false,
  target_margin numeric(6,2),
  margin_manual boolean NOT NULL DEFAULT false,
  price_manual boolean NOT NULL DEFAULT false,
  profit_amount numeric(12,2),
  real_margin numeric(6,2),
  minimum_price numeric(12,2),
  supplier_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_pricing_cost_price_range CHECK (cost_price IS NULL OR (cost_price >= 0 AND cost_price <= 9999999.99)),
  CONSTRAINT product_pricing_cost_amount_range CHECK (cost_amount IS NULL OR (cost_amount >= 0 AND cost_amount <= 9999999.99)),
  CONSTRAINT product_pricing_currency_valid CHECK (cost_currency IN ('MXN', 'USD')),
  CONSTRAINT product_pricing_exchange_rate_valid CHECK (exchange_rate IS NULL OR (exchange_rate >= 0 AND exchange_rate <= 1000)),
  CONSTRAINT product_pricing_target_margin_range CHECK (target_margin IS NULL OR (target_margin >= 0 AND target_margin <= 95)),
  CONSTRAINT product_pricing_minimum_price_non_negative CHECK (minimum_price IS NULL OR minimum_price >= 0),
  CONSTRAINT product_pricing_supplier_url_valid CHECK (supplier_url IS NULL OR supplier_url ~* '^https?://')
);

CREATE INDEX IF NOT EXISTS product_pricing_currency_idx ON public.product_pricing (cost_currency);

DROP TRIGGER IF EXISTS update_product_pricing_updated_at ON public.product_pricing;
CREATE TRIGGER update_product_pricing_updated_at
  BEFORE UPDATE ON public.product_pricing
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 4. Cotizaciones privadas de ensamble (`public.assembly_quotes`)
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
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assembly_quotes_project_not_blank CHECK (char_length(btrim(project_name)) > 0),
  CONSTRAINT assembly_quotes_customer_not_blank CHECK (char_length(btrim(customer_name)) > 0),
  CONSTRAINT assembly_quotes_validity_range CHECK (validity_days >= 1 AND validity_days <= 365),
  CONSTRAINT assembly_quotes_gain_range CHECK (gain_percent >= 0 AND gain_percent <= 1000),
  CONSTRAINT assembly_quotes_items_is_array CHECK (jsonb_typeof(items) = 'array'),
  CONSTRAINT assembly_quotes_totals_non_negative CHECK (cost_total >= 0 AND total >= 0)
);

CREATE INDEX IF NOT EXISTS assembly_quotes_total_created_idx
  ON public.assembly_quotes (total ASC, created_at ASC);

DROP TRIGGER IF EXISTS update_assembly_quotes_updated_at ON public.assembly_quotes;
CREATE TRIGGER update_assembly_quotes_updated_at
  BEFORE UPDATE ON public.assembly_quotes
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 5. Motor atómico de precios en centavos enteros (sin recursividad)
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
  v_min_margin numeric;
  v_transfer_enabled boolean;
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

    SELECT rounding, min_margin, wholesale_mode
    INTO v_ps
    FROM public.pricing_settings
    WHERE id = true;

    SELECT transfer_enabled, transfer_discount, wholesale_discount
    INTO v_ss
    FROM public.site_settings
    WHERE id = true;

    v_rounding := coalesce(v_ps.rounding, 'peso');
    v_min_margin := coalesce(v_ps.min_margin, 10);
    v_wholesale_mode := coalesce(v_ps.wholesale_mode, 'discount');
    v_transfer_enabled := coalesce(v_ss.transfer_enabled, false);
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

      -- Política vigente: nunca se traslada recargo por tarjeta ni MSI al precio público (`card_price = price`).
      -- El precio diferenciado por transferencia permanece inactivo (`NULL`) mientras `transfer_enabled` sea falso.
      v_transfer := CASE
        WHEN v_transfer_enabled AND v_sale > 0 THEN round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2)
        ELSE NULL
      END;

      v_card := v_sale;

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

    -- Caso C: Producto sin costo capturado (sincroniza precios derivados al cambiar precio manual o mayoreo)
    ELSIF coalesce(v_prod.price, 0) > 0 AND NOT p_recalc_sale THEN
      v_sale := v_prod.price;
      v_sale_cents := round(v_sale * 100);
      v_transfer := CASE
        WHEN v_transfer_enabled THEN round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2)
        ELSE NULL
      END;
      v_card := v_sale;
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

DROP TRIGGER IF EXISTS trg_product_pricing_before_normalize ON public.product_pricing;
CREATE TRIGGER trg_product_pricing_before_normalize
  BEFORE INSERT OR UPDATE ON public.product_pricing
  FOR EACH ROW
  EXECUTE FUNCTION private.before_product_pricing_normalize();

DROP TRIGGER IF EXISTS trg_product_pricing_after_recalc ON public.product_pricing;
CREATE TRIGGER trg_product_pricing_after_recalc
  AFTER INSERT OR UPDATE ON public.product_pricing
  FOR EACH ROW
  EXECUTE FUNCTION private.after_product_pricing_recalc();

CREATE OR REPLACE FUNCTION private.before_products_price_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private, pg_temp
AS $$
DECLARE
  v_is_zero boolean;
  v_transfer_enabled boolean;
  v_transfer_disc numeric;
  v_sale_cents numeric;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  -- Nunca almacenar un precio de tarjeta superior al precio público general
  IF NEW.card_price IS NOT NULL AND NEW.card_price > NEW.price THEN
    NEW.card_price := NEW.price;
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
        SELECT coalesce(transfer_enabled, false), coalesce(transfer_discount, 3)
        INTO v_transfer_enabled, v_transfer_disc
        FROM public.site_settings
        WHERE id = true;
        v_sale_cents := round(NEW.price * 100);

        IF NOT v_transfer_enabled THEN
          NEW.transfer_price := NULL;
        ELSIF NEW.transfer_price IS NOT DISTINCT FROM OLD.transfer_price AND NEW.transfer_price IS NOT NULL THEN
          NEW.transfer_price := round(round(v_sale_cents * (1 - v_transfer_disc / 100.0)) / 100.0, 2);
        END IF;

        IF NEW.card_price IS NOT DISTINCT FROM OLD.card_price AND NEW.card_price IS NOT NULL THEN
          NEW.card_price := NEW.price;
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

DROP TRIGGER IF EXISTS trg_products_before_price_guard ON public.products;
CREATE TRIGGER trg_products_before_price_guard
  BEFORE INSERT OR UPDATE OF price, transfer_price, card_price, wholesale_price ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION private.before_products_price_guard();

DROP TRIGGER IF EXISTS trg_products_after_sync ON public.products;
CREATE TRIGGER trg_products_after_sync
  AFTER UPDATE OF price, category_id ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION private.after_products_sync();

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
  v_derived_changed := (NEW.min_margin IS DISTINCT FROM OLD.min_margin)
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

  IF NEW.transfer_enabled IS NOT DISTINCT FROM OLD.transfer_enabled
     AND NEW.transfer_discount IS NOT DISTINCT FROM OLD.transfer_discount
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
  AFTER UPDATE OF transfer_enabled, transfer_discount, wholesale_discount ON public.site_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.after_site_settings_sync();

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

COMMIT;
