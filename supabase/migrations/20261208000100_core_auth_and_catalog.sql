-- =============================================================================
-- PCForeverMX — Migración Canónica 01: Autenticación, Roles y Catálogo Base
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.3.C).
-- Incluye:
--   - Extensión `pgcrypto`, esquema privado `private`, enum `public.app_role`.
--   - Tablas `public.user_roles`, `public.profiles`, `public.categories`,
--     `public.brands`, `public.products`, `public.banners`, `public.services`,
--     `public.site_settings`.
--   - Funciones y triggers base: `public.update_updated_at_column()`,
--     `private.has_role(uuid, public.app_role)`, `public.handle_new_user()`,
--     `public.validate_category_parent()`.
-- Sin productos demo ni infraestructura de pagos directos CLIP / OTP / Resend.
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS private;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'app_role'
  ) THEN
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. Función común de marca de actualización `updated_at`
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Roles de usuario (`public.user_roles`) y verificador privado (`private.has_role`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_roles_user_id_role_key UNIQUE (user_id, role)
);

CREATE INDEX IF NOT EXISTS user_roles_user_id_idx ON public.user_roles (user_id);

CREATE OR REPLACE FUNCTION private.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. Perfiles de usuario (`public.profiles`) sincronizados con `auth.users`
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS update_profiles_updated_at ON public.profiles;
CREATE TRIGGER update_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name'),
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

-- -----------------------------------------------------------------------------
-- 4. Categorías jerárquicas (`public.categories`) y validación anti-ciclos
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  sort_order integer NOT NULL DEFAULT 0,
  parent_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_categories_parent_id ON public.categories (parent_id);

CREATE OR REPLACE FUNCTION public.validate_category_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  ancestor uuid;
  depth int := 0;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'Una categoria no puede ser su propio padre';
  END IF;
  ancestor := NEW.parent_id;
  WHILE ancestor IS NOT NULL AND depth < 10 LOOP
    IF ancestor = NEW.id THEN
      RAISE EXCEPTION 'Referencia circular entre categorias';
    END IF;
    SELECT parent_id INTO ancestor FROM public.categories WHERE id = ancestor;
    depth := depth + 1;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_categories_parent ON public.categories;
CREATE TRIGGER validate_categories_parent
  BEFORE INSERT OR UPDATE ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_category_parent();

DROP TRIGGER IF EXISTS update_categories_updated_at ON public.categories;
CREATE TRIGGER update_categories_updated_at
  BEFORE UPDATE ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 5. Marcas (`public.brands`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS update_brands_updated_at ON public.brands;
CREATE TRIGGER update_brands_updated_at
  BEFORE UPDATE ON public.brands
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 6. Productos (`public.products`) — solo información pública del catálogo
--    (costos y márgenes viven exclusivamente en `public.product_pricing`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  sku text,
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  brand_id uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  price numeric(12,2) NOT NULL,
  old_price numeric(12,2),
  transfer_price numeric(12,2),
  card_price numeric(12,2),
  wholesale_price numeric(12,2),
  stock integer NOT NULL DEFAULT 0,
  inventory_mode text NOT NULL DEFAULT 'backorder',
  free_shipping boolean NOT NULL DEFAULT false,
  rating numeric(2,1) NOT NULL DEFAULT 0,
  badge text,
  description text NOT NULL DEFAULT '',
  processor text,
  ram text,
  storage text,
  motherboard text,
  graphics_card text,
  pc_case text,
  power_supply text,
  operating_system text,
  warranty text,
  extras text,
  image_url text,
  gallery jsonb NOT NULL DEFAULT '[]'::jsonb,
  video_url text,
  specs jsonb NOT NULL DEFAULT '[]'::jsonb,
  weight_kg numeric NOT NULL DEFAULT 1,
  length_cm numeric NOT NULL DEFAULT 30,
  width_cm numeric NOT NULL DEFAULT 30,
  height_cm numeric NOT NULL DEFAULT 30,
  is_featured boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_inventory_mode_valid CHECK (inventory_mode IN ('tracked', 'backorder', 'untracked')),
  CONSTRAINT products_price_range CHECK (price >= 0 AND price <= 9999999.99),
  CONSTRAINT products_old_price_range CHECK (old_price IS NULL OR (old_price >= 0 AND old_price <= 9999999.99)),
  CONSTRAINT products_transfer_price_consistent CHECK (transfer_price IS NULL OR (transfer_price >= 0 AND transfer_price <= price)),
  CONSTRAINT products_card_price_consistent CHECK (card_price IS NULL OR card_price >= price),
  CONSTRAINT products_wholesale_price_non_negative CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
  CONSTRAINT products_stock_non_negative CHECK (stock >= 0),
  CONSTRAINT products_dimensions_non_negative CHECK (weight_kg >= 0 AND length_cm >= 0 AND width_cm >= 0 AND height_cm >= 0)
);

CREATE INDEX IF NOT EXISTS products_category_idx ON public.products (category_id);
CREATE INDEX IF NOT EXISTS products_brand_idx ON public.products (brand_id);
CREATE INDEX IF NOT EXISTS products_price_idx ON public.products (price);

DROP TRIGGER IF EXISTS update_products_updated_at ON public.products;
CREATE TRIGGER update_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 7. Banners promocionales (`public.banners`)
-- -----------------------------------------------------------------------------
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

DROP TRIGGER IF EXISTS update_banners_updated_at ON public.banners;
CREATE TRIGGER update_banners_updated_at
  BEFORE UPDATE ON public.banners
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 8. Servicios técnicos (`public.services`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS update_services_updated_at ON public.services;
CREATE TRIGGER update_services_updated_at
  BEFORE UPDATE ON public.services
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- -----------------------------------------------------------------------------
-- 9. Configuración pública singleton del sitio (`public.site_settings`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.site_settings (
  id boolean PRIMARY KEY DEFAULT true,
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_title text NOT NULL DEFAULT 'Sitio en construcción',
  maintenance_message text NOT NULL DEFAULT 'Estamos actualizando nuestra página. Vuelve pronto.',
  transfer_enabled boolean NOT NULL DEFAULT false,
  transfer_discount numeric(6,2) NOT NULL DEFAULT 3,
  wholesale_enabled boolean NOT NULL DEFAULT false,
  wholesale_discount numeric(6,2) NOT NULL DEFAULT 5,
  wholesale_min_qty integer NOT NULL DEFAULT 3,
  msi_enabled_months integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18, 24]::integer[],
  enabled_payment_methods text[] NOT NULL DEFAULT ARRAY[
    'efectivo',
    'transferencia',
    'tarjeta_debito',
    'tarjeta_credito',
    'msi',
    'enlace_pago',
    'apartado',
    'convenir'
  ]::text[],
  layaway_enabled boolean NOT NULL DEFAULT true,
  layaway_info_text text NOT NULL DEFAULT 'Consulta disponibilidad y condiciones de apartado directamente por WhatsApp. El apartado se coordina de forma personalizada y no reserva inventario automáticamente.',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_settings_singleton CHECK (id),
  CONSTRAINT site_settings_transfer_discount_range CHECK (transfer_discount >= 0 AND transfer_discount <= 50),
  CONSTRAINT site_settings_wholesale_discount_range CHECK (wholesale_discount >= 0 AND wholesale_discount <= 80),
  CONSTRAINT site_settings_wholesale_min_qty_range CHECK (wholesale_min_qty >= 1 AND wholesale_min_qty <= 9999),
  CONSTRAINT site_settings_msi_months_valid CHECK (msi_enabled_months <@ ARRAY[3, 6, 9, 12, 18, 24]::integer[]),
  CONSTRAINT site_settings_payment_methods_valid CHECK (
    cardinality(enabled_payment_methods) >= 1
    AND enabled_payment_methods <@ ARRAY[
      'efectivo',
      'transferencia',
      'tarjeta_debito',
      'tarjeta_credito',
      'msi',
      'enlace_pago',
      'apartado',
      'convenir'
    ]::text[]
  ),
  CONSTRAINT site_settings_layaway_info_valid CHECK (
    char_length(btrim(layaway_info_text)) >= 10
    AND char_length(layaway_info_text) <= 600
  )
);

DROP TRIGGER IF EXISTS update_site_settings_updated_at ON public.site_settings;
CREATE TRIGGER update_site_settings_updated_at
  BEFORE UPDATE ON public.site_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

COMMIT;
