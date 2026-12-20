-- =============================================================================
-- PC Forever (PCForeverMX) — Esquema SQL Auditado y Endurecido para Supabase
-- =============================================================================
-- Propósito:
--   Instalar desde cero una base de datos limpia, segura e independiente para
--   la tienda PC Forever en el proyecto Supabase PCForeverMX.
--
-- Garantías de esta instalación:
--   1. Ejecución atómica envuelta en BEGIN ... COMMIT.
--   2. Totalmente compatible con las 3 tablas existentes (categories, brands,
--      products): conserva su estructura, agrega columnas faltantes sin destruir
--      datos y elimina únicamente políticas RLS antiguas incompatibles.
--   3. Políticas RLS estrictamente separadas entre lectura pública (anon) y
--      administradores (authenticated). Ninguna política de anon invoca
--      private.has_role().
--   4. Permisos explícitos REVOKE / GRANT bajo el principio de privilegios
--      mínimos para anon, authenticated y service_role.
--   5. Costos de proveedor, márgenes, ganancias, precios mínimos, tipo de cambio
--      y cotizaciones de ensamble son estrictamente privados para administradores.
--   6. Motor de precios sin recursividad ni cálculos duplicados (guarda
--      transaccional pcforever.in_pricing_sync), con actualización automática
--      al cambiar costos, IVA, márgenes, comisiones, descuentos o tipo de cambio
--      USD/MXN, respetando precios manuales explícitos y forzando precio $0
--      cuando el costo de proveedor es 0.
--   7. Validaciones CHECK y triggers de integridad en precios, costos, márgenes,
--      comisiones, descuentos, cotizaciones y pedidos.
--   8. Los pedidos sólo pueden ser insertados por el servidor (service_role)
--      con precios y cantidades verificados contra el catálogo en BD.
--   9. Los 3 buckets de Storage permanecen privados (imagenes-productos,
--      videos-productos, fichas-tecnicas); el catálogo público los sirve a
--      través de rutas proxy/URLs firmadas del servidor sin exponer service_role.
--  10. Catálogo 100% vacío: cero productos, categorías, marcas, usuarios ni
--      registros de ejemplo o importados.
--
-- Instrucciones de instalación manual:
--   1. Abre Supabase Dashboard -> SQL Editor en tu proyecto PCForeverMX.
--   2. Pega y ejecuta este script completo.
--   3. Registra tu cuenta en /auth y ejecuta el bloque comentado al final del
--      archivo para asignarte el rol 'admin'.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0. Extensiones, esquemas y tipos base
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS private;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'app_role'
      AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. Tablas (13 tablas compatibles con toda la aplicación)
-- -----------------------------------------------------------------------------

-- 1.1 user_roles (privada; sólo lectura de roles propios para authenticated)
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);

-- 1.2 profiles (privada; cada usuario lee/edita sólo su perfil)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1.3 pricing_margins (privada; exclusiva de administradores)
CREATE TABLE IF NOT EXISTS public.pricing_margins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  margin numeric(6,2) NOT NULL DEFAULT 30,
  wholesale_margin numeric(6,2),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1.4 pricing_settings (singleton privada; exclusiva de administradores)
CREATE TABLE IF NOT EXISTS public.pricing_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  rounding text NOT NULL DEFAULT 'peso',
  min_margin numeric(6,2) NOT NULL DEFAULT 10,
  card_fee numeric(6,2) NOT NULL DEFAULT 3.6,
  clip_fee numeric(6,2) NOT NULL DEFAULT 3.6,
  other_fee numeric(6,2) NOT NULL DEFAULT 0,
  green_threshold numeric(6,2) NOT NULL DEFAULT 25,
  yellow_threshold numeric(6,2) NOT NULL DEFAULT 15,
  wholesale_mode text NOT NULL DEFAULT 'discount',
  usd_exchange_rate numeric(10,4),
  exchange_rate_updated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1.5 categories (compatible con tabla preexistente en PCForeverMX)
CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  parent_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  pricing_margin_id uuid REFERENCES public.pricing_margins(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS parent_id uuid,
  ADD COLUMN IF NOT EXISTS pricing_margin_id uuid,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS categories_slug_unique_idx ON public.categories (slug);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_parent_id_fkey'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_parent_id_fkey
      FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_pricing_margin_id_fkey'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_pricing_margin_id_fkey
      FOREIGN KEY (pricing_margin_id) REFERENCES public.pricing_margins(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- 1.6 brands (compatible con tabla preexistente en PCForeverMX)
CREATE TABLE IF NOT EXISTS public.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.brands
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS brands_slug_unique_idx ON public.brands (slug);

-- 1.7 products (compatible con tabla preexistente en PCForeverMX; NUNCA guarda costos)
CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  sku text,
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  brand_id uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  price numeric(12,2) NOT NULL DEFAULT 0,
  old_price numeric(12,2),
  transfer_price numeric(12,2),
  card_price numeric(12,2),
  wholesale_price numeric(12,2),
  stock integer NOT NULL DEFAULT 0,
  rating numeric(3,2) NOT NULL DEFAULT 5,
  badge text,
  description text NOT NULL DEFAULT '',
  processor text,
  ram text,
  storage text,
  motherboard text,
  pc_case text,
  power_supply text,
  graphics_card text,
  operating_system text,
  warranty text,
  extras text,
  specs jsonb NOT NULL DEFAULT '[]'::jsonb,
  image_url text,
  gallery jsonb NOT NULL DEFAULT '[]'::jsonb,
  video_url text,
  datasheet_url text,
  weight_kg numeric(8,2) NOT NULL DEFAULT 0,
  length_cm numeric(8,2) NOT NULL DEFAULT 0,
  width_cm numeric(8,2) NOT NULL DEFAULT 0,
  height_cm numeric(8,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  is_featured boolean NOT NULL DEFAULT false,
  free_shipping boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS sku text,
  ADD COLUMN IF NOT EXISTS category_id uuid,
  ADD COLUMN IF NOT EXISTS brand_id uuid,
  ADD COLUMN IF NOT EXISTS price numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS old_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS transfer_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS card_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS wholesale_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS stock integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rating numeric(3,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS badge text,
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS processor text,
  ADD COLUMN IF NOT EXISTS ram text,
  ADD COLUMN IF NOT EXISTS storage text,
  ADD COLUMN IF NOT EXISTS motherboard text,
  ADD COLUMN IF NOT EXISTS pc_case text,
  ADD COLUMN IF NOT EXISTS power_supply text,
  ADD COLUMN IF NOT EXISTS graphics_card text,
  ADD COLUMN IF NOT EXISTS operating_system text,
  ADD COLUMN IF NOT EXISTS warranty text,
  ADD COLUMN IF NOT EXISTS extras text,
  ADD COLUMN IF NOT EXISTS specs jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS gallery jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS video_url text,
  ADD COLUMN IF NOT EXISTS datasheet_url text,
  ADD COLUMN IF NOT EXISTS weight_kg numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS length_cm numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS width_cm numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS height_cm numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_featured boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS free_shipping boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS products_slug_unique_idx ON public.products (slug);
CREATE INDEX IF NOT EXISTS products_active_price_idx ON public.products (is_active, price);
CREATE INDEX IF NOT EXISTS products_category_id_idx ON public.products (category_id);
CREATE INDEX IF NOT EXISTS products_brand_id_idx ON public.products (brand_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'products_category_id_fkey'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_category_id_fkey
      FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'products_brand_id_fkey'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_brand_id_fkey
      FOREIGN KEY (brand_id) REFERENCES public.brands(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- 1.8 product_pricing (estrictamente privada; costos, márgenes, ganancias, precio manual y precio mínimo)
CREATE TABLE IF NOT EXISTS public.product_pricing (
  product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  cost_price numeric(12,2),
  cost_amount numeric(12,2),
  cost_currency text NOT NULL DEFAULT 'MXN',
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
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.product_pricing
  ADD COLUMN IF NOT EXISTS price_manual boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS product_pricing_currency_idx ON public.product_pricing (cost_currency);

-- 1.9 site_settings (singleton pública de sólo lectura para tienda; escritura admin)
CREATE TABLE IF NOT EXISTS public.site_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_title text NOT NULL DEFAULT 'Sitio en construcción',
  maintenance_message text NOT NULL DEFAULT 'Estamos actualizando nuestra página. Vuelve pronto.',
  transfer_enabled boolean NOT NULL DEFAULT false,
  transfer_discount numeric(6,2) NOT NULL DEFAULT 3,
  wholesale_enabled boolean NOT NULL DEFAULT false,
  wholesale_discount numeric(6,2) NOT NULL DEFAULT 5,
  wholesale_min_qty integer NOT NULL DEFAULT 3,
  msi_enabled_months integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18],
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.site_settings
  ADD COLUMN IF NOT EXISTS msi_enabled_months integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18];

-- 1.10 banners
CREATE TABLE IF NOT EXISTS public.banners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  subtitle text,
  image_url text,
  link_url text,
  cta_label text,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1.11 services
CREATE TABLE IF NOT EXISTS public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  price text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1.12 orders (inserción exclusiva del servidor con service_role)
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_phone text,
  shipping_address text,
  shipping_method text NOT NULL DEFAULT 'convenir',
  payment_method text NOT NULL DEFAULT 'clip',
  msi_months integer,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12,2) NOT NULL DEFAULT 0,
  fee numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL DEFAULT 0,
  notes text,
  status text NOT NULL DEFAULT 'pending',
  clip_checkout_id text,
  clip_payment_id text,
  clip_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON public.orders (user_id);
CREATE INDEX IF NOT EXISTS orders_created_at_idx ON public.orders (created_at DESC);
CREATE INDEX IF NOT EXISTS orders_clip_checkout_id_idx ON public.orders (clip_checkout_id)
  WHERE clip_checkout_id IS NOT NULL;

-- 1.13 assembly_quotes (privada; exclusiva de administradores)
CREATE TABLE IF NOT EXISTS public.assembly_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folio text NOT NULL UNIQUE DEFAULT ('COT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
  project_name text NOT NULL,
  customer_name text NOT NULL DEFAULT 'Cliente de mostrador',
  customer_contact text NOT NULL DEFAULT '',
  validity_days integer NOT NULL DEFAULT 3,
  gain_percent numeric(6,2) NOT NULL DEFAULT 25,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text NOT NULL DEFAULT '',
  cost_total numeric(12,2) NOT NULL DEFAULT 0,
  profit_total numeric(12,2) NOT NULL DEFAULT 0,
  total numeric(12,2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 2. Validaciones CHECK (idempotentes, evitan costos negativos, márgenes
--    inválidos, comisiones excesivas y precios/pedidos inconsistentes)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  -- categories
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categories_name_not_blank' AND conrelid = 'public.categories'::regclass) THEN
    ALTER TABLE public.categories ADD CONSTRAINT categories_name_not_blank CHECK (char_length(btrim(name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categories_slug_not_blank' AND conrelid = 'public.categories'::regclass) THEN
    ALTER TABLE public.categories ADD CONSTRAINT categories_slug_not_blank CHECK (char_length(btrim(slug)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categories_parent_not_self' AND conrelid = 'public.categories'::regclass) THEN
    ALTER TABLE public.categories ADD CONSTRAINT categories_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categories_sort_order_non_negative' AND conrelid = 'public.categories'::regclass) THEN
    ALTER TABLE public.categories ADD CONSTRAINT categories_sort_order_non_negative CHECK (sort_order >= 0);
  END IF;

  -- brands
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'brands_name_not_blank' AND conrelid = 'public.brands'::regclass) THEN
    ALTER TABLE public.brands ADD CONSTRAINT brands_name_not_blank CHECK (char_length(btrim(name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'brands_slug_not_blank' AND conrelid = 'public.brands'::regclass) THEN
    ALTER TABLE public.brands ADD CONSTRAINT brands_slug_not_blank CHECK (char_length(btrim(slug)) > 0);
  END IF;

  -- products
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_name_not_blank' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_name_not_blank CHECK (char_length(btrim(name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_slug_not_blank' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_slug_not_blank CHECK (char_length(btrim(slug)) > 0);
  END IF;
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_rating_range' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_rating_range CHECK (rating >= 0 AND rating <= 5);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_dimensions_non_negative' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_dimensions_non_negative CHECK (weight_kg >= 0 AND length_cm >= 0 AND width_cm >= 0 AND height_cm >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_gallery_is_array' AND conrelid = 'public.products'::regclass) THEN
    ALTER TABLE public.products ADD CONSTRAINT products_gallery_is_array CHECK (jsonb_typeof(gallery) = 'array');
  END IF;

  -- pricing_margins
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_margins_name_not_blank' AND conrelid = 'public.pricing_margins'::regclass) THEN
    ALTER TABLE public.pricing_margins ADD CONSTRAINT pricing_margins_name_not_blank CHECK (char_length(btrim(name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_margins_margin_range' AND conrelid = 'public.pricing_margins'::regclass) THEN
    ALTER TABLE public.pricing_margins ADD CONSTRAINT pricing_margins_margin_range CHECK (margin >= 0 AND margin <= 95);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_margins_wholesale_margin_range' AND conrelid = 'public.pricing_margins'::regclass) THEN
    ALTER TABLE public.pricing_margins ADD CONSTRAINT pricing_margins_wholesale_margin_range CHECK (wholesale_margin IS NULL OR (wholesale_margin >= 0 AND wholesale_margin <= 95));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_margins_sort_order_non_negative' AND conrelid = 'public.pricing_margins'::regclass) THEN
    ALTER TABLE public.pricing_margins ADD CONSTRAINT pricing_margins_sort_order_non_negative CHECK (sort_order >= 0);
  END IF;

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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_settings_clip_fee_range' AND conrelid = 'public.pricing_settings'::regclass) THEN
    ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_clip_fee_range CHECK (clip_fee >= 0 AND clip_fee <= 50);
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
    ALTER TABLE public.product_pricing ADD CONSTRAINT product_pricing_exchange_rate_valid CHECK (exchange_rate IS NULL OR (exchange_rate > 0 AND exchange_rate <= 1000));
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_settings_msi_months_valid' AND conrelid = 'public.site_settings'::regclass) THEN
    ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_msi_months_valid CHECK (msi_enabled_months <@ ARRAY[3, 6, 9, 12, 18]::integer[]);
  END IF;

  -- banners & services
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'banners_title_not_blank' AND conrelid = 'public.banners'::regclass) THEN
    ALTER TABLE public.banners ADD CONSTRAINT banners_title_not_blank CHECK (char_length(btrim(title)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'banners_dates_valid' AND conrelid = 'public.banners'::regclass) THEN
    ALTER TABLE public.banners ADD CONSTRAINT banners_dates_valid CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at >= starts_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'services_name_not_blank' AND conrelid = 'public.services'::regclass) THEN
    ALTER TABLE public.services ADD CONSTRAINT services_name_not_blank CHECK (char_length(btrim(name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'services_slug_not_blank' AND conrelid = 'public.services'::regclass) THEN
    ALTER TABLE public.services ADD CONSTRAINT services_slug_not_blank CHECK (char_length(btrim(slug)) > 0);
  END IF;

  -- orders
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_subtotal_positive' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_subtotal_positive CHECK (subtotal > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_fee_non_negative' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_fee_non_negative CHECK (fee >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_total_consistent' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_total_consistent CHECK (total > 0 AND abs(total - round(subtotal + fee, 2)) <= 0.01);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_items_non_empty_array' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_items_non_empty_array CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_shipping_method_valid' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_shipping_method_valid CHECK (shipping_method IN ('convenir', 'uber', 'paqueteria'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_payment_method_valid' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_payment_method_valid CHECK (payment_method IN ('clip', 'clip_msi', 'convenir', 'transferencia', 'efectivo'));
  END IF;
  ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_msi_months_valid;
  ALTER TABLE public.orders ADD CONSTRAINT orders_msi_months_valid CHECK (msi_months IS NULL OR msi_months IN (3, 6, 9, 12, 18));
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_status_valid' AND conrelid = 'public.orders'::regclass) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_status_valid CHECK (status IN ('pending', 'payment_created', 'paid', 'rejected', 'clip_error', 'failed', 'cancelled', 'expired', 'shipped', 'delivered'));
  END IF;

  -- assembly_quotes
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_project_not_blank' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_project_not_blank CHECK (char_length(btrim(project_name)) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_gain_range' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_gain_range CHECK (gain_percent >= 0 AND gain_percent <= 95);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_totals_non_negative' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_totals_non_negative CHECK (cost_total >= 0 AND total >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_validity_range' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_validity_range CHECK (validity_days >= 1 AND validity_days <= 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assembly_quotes_items_is_array' AND conrelid = 'public.assembly_quotes'::regclass) THEN
    ALTER TABLE public.assembly_quotes ADD CONSTRAINT assembly_quotes_items_is_array CHECK (jsonb_typeof(items) = 'array');
  END IF;
END
$$;

-- Filas singleton técnicas de configuración (sin datos de catálogo ni ejemplo)
INSERT INTO public.pricing_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.site_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Funciones auxiliares de autorización y timestamps
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  );
$$;

CREATE OR REPLACE FUNCTION private.is_admin_or_service()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, private
AS $$
  SELECT
    current_user IN ('postgres', 'supabase_admin')
    OR coalesce(auth.role(), '') = 'service_role'
    OR private.has_role(auth.uid(), 'admin'::public.app_role);
$$;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, avatar_url)
  VALUES (
    NEW.id,
    coalesce(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name'),
    NEW.raw_user_meta_data ->> 'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Triggers updated_at en todas las tablas con columna updated_at
DROP TRIGGER IF EXISTS update_profiles_updated_at ON public.profiles;
CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_categories_updated_at ON public.categories;
CREATE TRIGGER update_categories_updated_at BEFORE UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_brands_updated_at ON public.brands;
CREATE TRIGGER update_brands_updated_at BEFORE UPDATE ON public.brands FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_products_updated_at ON public.products;
CREATE TRIGGER update_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_pricing_margins_updated_at ON public.pricing_margins;
CREATE TRIGGER update_pricing_margins_updated_at BEFORE UPDATE ON public.pricing_margins FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_pricing_settings_updated_at ON public.pricing_settings;
CREATE TRIGGER update_pricing_settings_updated_at BEFORE UPDATE ON public.pricing_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_product_pricing_updated_at ON public.product_pricing;
CREATE TRIGGER update_product_pricing_updated_at BEFORE UPDATE ON public.product_pricing FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_site_settings_updated_at ON public.site_settings;
CREATE TRIGGER update_site_settings_updated_at BEFORE UPDATE ON public.site_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_banners_updated_at ON public.banners;
CREATE TRIGGER update_banners_updated_at BEFORE UPDATE ON public.banners FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_services_updated_at ON public.services;
CREATE TRIGGER update_services_updated_at BEFORE UPDATE ON public.services FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_orders_updated_at ON public.orders;
CREATE TRIGGER update_orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_assembly_quotes_updated_at ON public.assembly_quotes;
CREATE TRIGGER update_assembly_quotes_updated_at BEFORE UPDATE ON public.assembly_quotes FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 4. Motor de precios en centavos enteros (sin recursividad ni duplicados)
-- -----------------------------------------------------------------------------

-- 4.1 Conversión de costo a MXN en centavos enteros (idéntico a src/lib/pricing.ts)
CREATE OR REPLACE FUNCTION public.cost_in_mxn(
  amount numeric,
  currency text,
  rate numeric,
  with_iva boolean
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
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

-- 4.2 Precio de venta desde costo, margen y modo de redondeo (en centavos enteros)
CREATE OR REPLACE FUNCTION public.round_catalog_price(
  cost numeric,
  margin numeric,
  mode text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_cost_cents numeric;
  v_cents numeric;
  v_out numeric;
BEGIN
  IF cost IS NULL OR cost <= 0 OR margin IS NULL OR margin < 0 OR margin > 95 THEN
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

-- 4.3 Resolución de margen de categoría (propio -> padre -> nombre -> Otros -> 30%)
CREATE OR REPLACE FUNCTION public.category_margins_for(p_category_id uuid)
RETURNS TABLE(margin numeric, wholesale_margin numeric)
LANGUAGE plpgsql
STABLE
SET search_path = public, private
AS $$
DECLARE
  v_cat record;
  v_parent record;
  v_found record;
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden consultar márgenes'
      USING ERRCODE = '42501';
  END IF;

  IF p_category_id IS NOT NULL THEN
    SELECT c.id, c.name, c.parent_id, c.pricing_margin_id
    INTO v_cat
    FROM public.categories c
    WHERE c.id = p_category_id;

    IF FOUND THEN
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

      IF v_cat.parent_id IS NOT NULL THEN
        SELECT p.id, p.name, p.pricing_margin_id
        INTO v_parent
        FROM public.categories p
        WHERE p.id = v_cat.parent_id;

        IF FOUND THEN
          IF v_parent.pricing_margin_id IS NOT NULL THEN
            SELECT pm.margin, pm.wholesale_margin
            INTO v_found
            FROM public.pricing_margins pm
            WHERE pm.id = v_parent.pricing_margin_id;
            IF FOUND THEN
              RETURN QUERY SELECT v_found.margin, v_found.wholesale_margin;
              RETURN;
            END IF;
          END IF;

          SELECT pm.margin, pm.wholesale_margin
          INTO v_found
          FROM public.pricing_margins pm
          WHERE lower(regexp_replace(btrim(pm.name), '\s+', ' ', 'g'))
              = lower(regexp_replace(btrim(v_parent.name), '\s+', ' ', 'g'))
          LIMIT 1;
          IF FOUND THEN
            RETURN QUERY SELECT v_found.margin, v_found.wholesale_margin;
            RETURN;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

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

-- 4.4 Motor centralizado de sincronización de precios (única pasada, protegido
--     contra recursividad mediante pcforever.in_pricing_sync)
CREATE OR REPLACE FUNCTION private.sync_product_pricing(
  p_product_id uuid,
  p_recalc_sale boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, private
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

  -- Evita recursividad si ya estamos dentro de una sincronización del motor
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
    IF FOUND AND (v_pp.cost_amount = 0 OR v_pp.cost_price = 0) THEN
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
    -- Si price_manual = true, el precio de venta público se conserva intacto ante
    -- cambios de tipo de cambio, costo del proveedor, márgenes o redondeo.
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

    -- Caso C: Producto sin costo capturado (sólo sincroniza precios derivados si tiene precio > 0)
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

-- 4.5 RPC público protegido (firma compatible con src/integrations/supabase/types.ts)
CREATE OR REPLACE FUNCTION public.recalc_product_sale_price(p_product_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, private
AS $$
BEGIN
  IF NOT private.is_admin_or_service() THEN
    RAISE EXCEPTION 'Permiso denegado: solo administradores pueden recalcular precios'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.sync_product_pricing(p_product_id, true);
END;
$$;

-- 4.6 Triggers en product_pricing (normalización previa + recálculo posterior sin bucles)
CREATE OR REPLACE FUNCTION private.before_product_pricing_normalize()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

  -- Costo cero => agotado consistente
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

  -- Costo en USD: siempre sincronizado con el tipo de cambio compartido del día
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
SET search_path = public, private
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

-- Limpieza de posibles nombres antiguos de triggers de precios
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

-- 4.7 Triggers en products (protección de costo $0 + consistencia en precios manuales)
CREATE OR REPLACE FUNCTION private.before_products_price_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

  -- Si el producto ya tiene costo de proveedor = 0, jamás puede venderse por > $0
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.product_pricing pp
      WHERE pp.product_id = NEW.id
        AND (pp.cost_amount = 0 OR pp.cost_price = 0)
    ) INTO v_is_zero;

    IF v_is_zero THEN
      NEW.price := 0;
      NEW.transfer_price := 0;
      NEW.card_price := 0;
      NEW.wholesale_price := 0;
      RETURN NEW;
    END IF;

    -- Si cambió el precio de venta manualmente sin actualizar transfer/card,
    -- sincronizarlos antes de validar los CHECK constraints de consistencia.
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
SET search_path = public, private
AS $$
DECLARE
  v_auto_cat boolean;
BEGIN
  IF current_setting('pcforever.in_pricing_sync', true) = '1' THEN
    RETURN NEW;
  END IF;

  -- Si cambió la categoría y el producto usa margen y precio automáticos, recalcular venta;
  -- si tiene precio manual, conservar el precio de venta y refrescar sólo métricas derivadas.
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

  -- Si cambió el precio de venta manualmente, conservar ese precio y recalcular
  -- utilidad, margen real y precios derivados sin sobrescribir el precio manual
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

-- 4.8 Trigger en pricing_settings (tipo de cambio USD, redondeo, comisiones, margen mínimo, modo mayoreo)
CREATE OR REPLACE FUNCTION private.after_pricing_settings_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

  -- Paso 1: Si cambió el tipo de cambio USD/MXN, actualizar costos USD en lote
  -- con la guarda activa (evita disparo doble) y luego sincronizar cada USD una sola vez.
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

  -- Paso 2: Si cambió el redondeo, recalcular una sola vez el resto de productos con costo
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

  -- Paso 3: Si cambiaron comisiones, margen mínimo o modo de mayoreo (sin cambiar redondeo),
  -- actualizar precios derivados y precio mínimo conservando el precio de venta actual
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

-- 4.9 Trigger en pricing_margins (actualización automática al modificar un grupo de margen)
CREATE OR REPLACE FUNCTION private.after_pricing_margins_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

-- 4.10 Trigger en categories (actualización automática al reasignar grupo de margen o padre)
CREATE OR REPLACE FUNCTION private.after_categories_margin_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

-- 4.11 Trigger en site_settings (actualización automática al cambiar descuentos de transferencia/mayoreo)
CREATE OR REPLACE FUNCTION private.after_site_settings_sync()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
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

-- 4.12 RPC atómico para guardar el tipo de cambio diario USD/MXN (sólo administradores)
CREATE OR REPLACE FUNCTION public.set_daily_usd_exchange_rate(rate numeric)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, private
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

  -- Si el valor ya coincidía con el anterior, refrescar filas USD desfasadas si existieran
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

-- -----------------------------------------------------------------------------
-- 5. Integridad de pedidos a nivel base de datos
-- -----------------------------------------------------------------------------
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
BEGIN
  -- En UPDATE hecho por un admin (no service_role), impedir alteración de montos o artículos
  IF TG_OP = 'UPDATE' AND coalesce(auth.role(), '') <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    IF NEW.order_number IS DISTINCT FROM OLD.order_number
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.items IS DISTINCT FROM OLD.items
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.fee IS DISTINCT FROM OLD.fee
       OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
       OR NEW.msi_months IS DISTINCT FROM OLD.msi_months THEN
      RAISE EXCEPTION 'Los importes y artículos de un pedido son inmutables tras su creación'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Validar consistencia del plazo MSI con el método de pago
  IF NEW.payment_method = 'clip_msi' THEN
    IF NEW.msi_months IS NULL OR NEW.msi_months NOT IN (3, 6, 9, 12, 18) THEN
      RAISE EXCEPTION 'Plazo MSI inválido para pago con Clip a meses (permitidos: 3, 6, 9, 12 o 18)'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.msi_months IS NOT NULL THEN
    RAISE EXCEPTION 'Solo los pedidos con pago clip_msi pueden especificar msi_months'
      USING ERRCODE = '22023';
  END IF;

  -- En INSERT o cambio de items por service_role, verificar estructura, cantidades y sumas
  IF TG_OP = 'INSERT' OR NEW.items IS DISTINCT FROM OLD.items OR NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.total IS DISTINCT FROM OLD.total THEN
    FOR v_elem IN SELECT * FROM jsonb_array_elements(NEW.items) LOOP
      IF jsonb_typeof(v_elem) <> 'object'
         OR coalesce(btrim(v_elem ->> 'slug'), '') = ''
         OR (v_elem ->> 'qty') IS NULL
         OR (v_elem ->> 'price') IS NULL THEN
        RAISE EXCEPTION 'Artículo inválido en el pedido'
          USING ERRCODE = '22023';
      END IF;

      v_qty := (v_elem ->> 'qty')::integer;
      v_price := (v_elem ->> 'price')::numeric;

      IF v_qty < 1 OR v_qty > 20 THEN
        RAISE EXCEPTION 'Cantidad fuera de rango permitido (1 a 20 unidades por artículo)'
          USING ERRCODE = '22023';
      END IF;
      IF v_price <= 0 THEN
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
    IF abs(NEW.subtotal - v_calc_subtotal) > 0.01 THEN
      RAISE EXCEPTION 'El subtotal del pedido (%) no coincide con la suma de sus artículos (%)',
        NEW.subtotal, v_calc_subtotal
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_validate_integrity ON public.orders;
CREATE TRIGGER trg_orders_validate_integrity
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_order_integrity();

-- -----------------------------------------------------------------------------
-- 6. Limpieza quirúrgica de políticas antiguas incompatibles en las 3 tablas
--    preexistentes (categories, brands, products)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_pol record;
BEGIN
  FOR v_pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('categories', 'brands', 'products')
      AND policyname NOT IN (
        'categories_anon_select',
        'categories_authenticated_select',
        'categories_admin_all',
        'brands_anon_select',
        'brands_authenticated_select',
        'brands_admin_all',
        'products_anon_select_active',
        'products_authenticated_select_active',
        'products_admin_all'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 7. Row Level Security (RLS) estrictamente separada entre anon y authenticated
--    IMPORTANTE: Ninguna política dirigida a anon invoca private.has_role().
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_margins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assembly_quotes ENABLE ROW LEVEL SECURITY;

-- 7.1 user_roles (cero acceso a anon; usuario autenticado sólo lee sus roles)
DROP POLICY IF EXISTS "Users read own roles" ON public.user_roles;
DROP POLICY IF EXISTS user_roles_self_select ON public.user_roles;
CREATE POLICY user_roles_self_select
  ON public.user_roles
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- 7.2 profiles (cero acceso a anon; usuario propio o admin)
DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users insert own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
DROP POLICY IF EXISTS profiles_self_select ON public.profiles;
DROP POLICY IF EXISTS profiles_self_insert ON public.profiles;
DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
DROP POLICY IF EXISTS profiles_admin_select ON public.profiles;

CREATE POLICY profiles_self_select
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

CREATE POLICY profiles_self_insert
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (id = auth.uid());

CREATE POLICY profiles_self_update
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

CREATE POLICY profiles_admin_select
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.3 categories (lectura pública anon separada de lectura/gestión authenticated)
DROP POLICY IF EXISTS categories_anon_select ON public.categories;
DROP POLICY IF EXISTS categories_authenticated_select ON public.categories;
DROP POLICY IF EXISTS categories_admin_all ON public.categories;

CREATE POLICY categories_anon_select
  ON public.categories
  FOR SELECT
  TO anon
  USING (true);

CREATE POLICY categories_authenticated_select
  ON public.categories
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY categories_admin_all
  ON public.categories
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.4 brands (lectura pública anon separada de lectura/gestión authenticated)
DROP POLICY IF EXISTS brands_anon_select ON public.brands;
DROP POLICY IF EXISTS brands_authenticated_select ON public.brands;
DROP POLICY IF EXISTS brands_admin_all ON public.brands;

CREATE POLICY brands_anon_select
  ON public.brands
  FOR SELECT
  TO anon
  USING (true);

CREATE POLICY brands_authenticated_select
  ON public.brands
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY brands_admin_all
  ON public.brands
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.5 products (anon sólo lee productos activos, SIN llamar private.has_role)
DROP POLICY IF EXISTS products_anon_select_active ON public.products;
DROP POLICY IF EXISTS products_authenticated_select_active ON public.products;
DROP POLICY IF EXISTS products_admin_all ON public.products;

CREATE POLICY products_anon_select_active
  ON public.products
  FOR SELECT
  TO anon
  USING (is_active = true);

CREATE POLICY products_authenticated_select_active
  ON public.products
  FOR SELECT
  TO authenticated
  USING (is_active = true);

CREATE POLICY products_admin_all
  ON public.products
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.6 pricing_margins (estrictamente administradores)
DROP POLICY IF EXISTS "Admins manage pricing margins" ON public.pricing_margins;
DROP POLICY IF EXISTS pricing_margins_admin_all ON public.pricing_margins;

CREATE POLICY pricing_margins_admin_all
  ON public.pricing_margins
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.7 pricing_settings (estrictamente administradores)
DROP POLICY IF EXISTS "Admins manage pricing settings" ON public.pricing_settings;
DROP POLICY IF EXISTS pricing_settings_admin_all ON public.pricing_settings;

CREATE POLICY pricing_settings_admin_all
  ON public.pricing_settings
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.8 product_pricing (estrictamente administradores; protege costos, ganancias y mínimos)
DROP POLICY IF EXISTS "Admins manage product pricing" ON public.product_pricing;
DROP POLICY IF EXISTS product_pricing_admin_all ON public.product_pricing;

CREATE POLICY product_pricing_admin_all
  ON public.product_pricing
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.9 site_settings (lectura pública de la fila singleton id=true separada de admin)
DROP POLICY IF EXISTS "Public read site settings" ON public.site_settings;
DROP POLICY IF EXISTS "Admins manage site settings" ON public.site_settings;
DROP POLICY IF EXISTS site_settings_anon_select ON public.site_settings;
DROP POLICY IF EXISTS site_settings_authenticated_select ON public.site_settings;
DROP POLICY IF EXISTS site_settings_admin_all ON public.site_settings;

CREATE POLICY site_settings_anon_select
  ON public.site_settings
  FOR SELECT
  TO anon
  USING (id = true);

CREATE POLICY site_settings_authenticated_select
  ON public.site_settings
  FOR SELECT
  TO authenticated
  USING (id = true);

CREATE POLICY site_settings_admin_all
  ON public.site_settings
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.10 banners (anon sólo lee banners activos, SIN llamar private.has_role)
DROP POLICY IF EXISTS "Public read active banners" ON public.banners;
DROP POLICY IF EXISTS "Admins manage banners" ON public.banners;
DROP POLICY IF EXISTS banners_anon_select_active ON public.banners;
DROP POLICY IF EXISTS banners_authenticated_select_active ON public.banners;
DROP POLICY IF EXISTS banners_admin_all ON public.banners;

CREATE POLICY banners_anon_select_active
  ON public.banners
  FOR SELECT
  TO anon
  USING (is_active = true);

CREATE POLICY banners_authenticated_select_active
  ON public.banners
  FOR SELECT
  TO authenticated
  USING (is_active = true);

CREATE POLICY banners_admin_all
  ON public.banners
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.11 services (anon sólo lee servicios activos, SIN llamar private.has_role)
DROP POLICY IF EXISTS "Public read active services" ON public.services;
DROP POLICY IF EXISTS "Admins manage services" ON public.services;
DROP POLICY IF EXISTS services_anon_select_active ON public.services;
DROP POLICY IF EXISTS services_authenticated_select_active ON public.services;
DROP POLICY IF EXISTS services_admin_all ON public.services;

CREATE POLICY services_anon_select_active
  ON public.services
  FOR SELECT
  TO anon
  USING (is_active = true);

CREATE POLICY services_authenticated_select_active
  ON public.services
  FOR SELECT
  TO authenticated
  USING (is_active = true);

CREATE POLICY services_admin_all
  ON public.services
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.12 orders (cero acceso a anon; clientes sólo leen sus propios pedidos;
--      admins leen y actualizan estado; creación exclusiva server-side con service_role)
DROP POLICY IF EXISTS "Users read own orders" ON public.orders;
DROP POLICY IF EXISTS "Admins manage orders" ON public.orders;
DROP POLICY IF EXISTS orders_customer_select_own ON public.orders;
DROP POLICY IF EXISTS orders_admin_select ON public.orders;
DROP POLICY IF EXISTS orders_admin_update ON public.orders;

CREATE POLICY orders_customer_select_own
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (user_id IS NOT NULL AND user_id = auth.uid());

CREATE POLICY orders_admin_select
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

CREATE POLICY orders_admin_update
  ON public.orders
  FOR UPDATE
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 7.13 assembly_quotes (estrictamente administradores)
DROP POLICY IF EXISTS "Admins manage assembly quotations" ON public.assembly_quotes;
DROP POLICY IF EXISTS assembly_quotes_admin_all ON public.assembly_quotes;

CREATE POLICY assembly_quotes_admin_all
  ON public.assembly_quotes
  FOR ALL
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- -----------------------------------------------------------------------------
-- 8. Permisos explícitos REVOKE / GRANT (principio de privilegios mínimos)
-- -----------------------------------------------------------------------------

-- 8.1 Esquemas
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- 8.2 Tablas: revocar todo primero y otorgar únicamente lo mínimo indispensable
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- anon: únicamente SELECT en las 6 tablas públicas del escaparate
GRANT SELECT ON
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services,
  public.site_settings
TO anon;

-- authenticated:
--   * user_roles: sólo SELECT (imposible autoasignarse roles)
--   * profiles: SELECT, INSERT, UPDATE (sin DELETE)
--   * orders: SELECT y UPDATE (sin INSERT ni DELETE desde cliente; pedidos sólo desde servidor)
--   * catálogo, precios y cotizaciones: sujetos a RLS de administrador
GRANT SELECT ON public.user_roles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, UPDATE ON public.orders TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services,
  public.site_settings,
  public.pricing_margins,
  public.pricing_settings,
  public.product_pricing,
  public.assembly_quotes
TO authenticated;

-- service_role: acceso completo del servidor backend
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- 8.3 Funciones: revocar ejecución pública/anónima y otorgar sólo donde aplica
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_admin_or_service() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.sync_product_pricing(uuid, boolean) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cost_in_mxn(numeric, text, numeric, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.round_catalog_price(numeric, numeric, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.category_margins_for(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recalc_product_sale_price(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_daily_usd_exchange_rate(numeric) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;
GRANT EXECUTE ON FUNCTION private.before_product_pricing_normalize() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_product_pricing_recalc() TO service_role;
GRANT EXECUTE ON FUNCTION private.before_products_price_guard() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_products_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_settings_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_margins_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_categories_margin_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_site_settings_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.validate_order_integrity() TO service_role;

-- -----------------------------------------------------------------------------
-- 9. Supabase Storage: 3 buckets PRIVADOS (sin exposición de service_role)
--    * Imágenes públicas: servidas por /api/public/img/:name desde el servidor.
--    * Videos públicos: servidos por /api/public/video/:name desde el servidor.
--    * Fichas técnicas: URL firmada temporal generada en el servidor.
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'imagenes-productos',
    'imagenes-productos',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']
  ),
  (
    'videos-productos',
    'videos-productos',
    false,
    104857600,
    ARRAY['video/mp4', 'video/webm', 'video/quicktime']
  ),
  (
    'fichas-tecnicas',
    'fichas-tecnicas',
    false,
    20971520,
    ARRAY['application/pdf']
  )
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Políticas de Storage estrictamente para administradores autenticados
-- (anon no tiene acceso directo a los buckets privados)
DROP POLICY IF EXISTS "Admins read storage media" ON storage.objects;
DROP POLICY IF EXISTS "Admins upload storage media" ON storage.objects;
DROP POLICY IF EXISTS "Admins update storage media" ON storage.objects;
DROP POLICY IF EXISTS "Admins delete storage media" ON storage.objects;
DROP POLICY IF EXISTS storage_pcforever_admin_select ON storage.objects;
DROP POLICY IF EXISTS storage_pcforever_admin_insert ON storage.objects;
DROP POLICY IF EXISTS storage_pcforever_admin_update ON storage.objects;
DROP POLICY IF EXISTS storage_pcforever_admin_delete ON storage.objects;

CREATE POLICY storage_pcforever_admin_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY storage_pcforever_admin_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY storage_pcforever_admin_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  )
  WITH CHECK (
    bucket_id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY storage_pcforever_admin_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

COMMIT;

-- =============================================================================
-- PASO POSTERIOR MANUAL: Asignar tu primer usuario administrador
-- =============================================================================
-- Después de crear tu cuenta en la tienda (/auth), ejecuta este bloque en
-- Supabase SQL Editor reemplazando el correo por el tuyo:
--
-- INSERT INTO public.user_roles (user_id, role)
-- SELECT id, 'admin'::public.app_role
-- FROM auth.users
-- WHERE email = 'tu-correo-admin@pcforever.mx'
-- ON CONFLICT (user_id, role) DO NOTHING;
-- =============================================================================
