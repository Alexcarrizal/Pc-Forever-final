-- =============================================================================
-- PCForeverMX — Migración Canónica 04: RLS y Privilegios Mínimos
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.4.A).
-- Garantiza:
--   - RLS habilitado en las 17 tablas activas de `public.*` (0 tablas en `private`).
--   - Separación estricta de roles (`anon` vs `authenticated` vs `service_role`).
--   - Ninguna política dirigida a `anon` o `PUBLIC` invoca `private.has_role(...)`.
--   - `public.orders` y `public.order_items` visibles solo para el cliente dueño
--     (`auth.uid() = user_id`; los pedidos invitados con `user_id IS NULL` nunca
--     son visibles públicamente ni por coincidencia de correo o teléfono) y admins.
--   - `public.order_admin_accounting`, `public.order_inventory_movements` y
--     `public.order_events` son estrictamente solo-lectura para administradores
--     y solo-escritura a través de los RPCs transaccionales validados.
--   - Cero privilegios `INSERT`/`UPDATE`/`DELETE` directos de `authenticated` sobre
--     las tablas de pedidos, movimientos de inventario o eventos de auditoría.
--   - Cero privilegios por defecto heredados para objetos futuros en `public`/`private`.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Habilitar Row Level Security en las 17 tablas activas de `public`
-- -----------------------------------------------------------------------------
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_admin_accounting ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_margins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assembly_quotes ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. Políticas RLS (separando explícitamente lectura pública y gestión admin)
-- -----------------------------------------------------------------------------

-- 2.1 `public.categories`
DROP POLICY IF EXISTS "Categorias visibles para todos" ON public.categories;
DROP POLICY IF EXISTS "Admins gestionan categorias" ON public.categories;
CREATE POLICY "Categorias visibles para todos"
  ON public.categories FOR SELECT TO anon, authenticated
  USING (true);
CREATE POLICY "Admins gestionan categorias"
  ON public.categories FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.2 `public.brands`
DROP POLICY IF EXISTS "Marcas visibles para todos" ON public.brands;
DROP POLICY IF EXISTS "Admins gestionan marcas" ON public.brands;
CREATE POLICY "Marcas visibles para todos"
  ON public.brands FOR SELECT TO anon, authenticated
  USING (true);
CREATE POLICY "Admins gestionan marcas"
  ON public.brands FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.3 `public.products`
DROP POLICY IF EXISTS "Productos activos visibles para todos" ON public.products;
DROP POLICY IF EXISTS "Admins gestionan productos" ON public.products;
CREATE POLICY "Productos activos visibles para todos"
  ON public.products FOR SELECT TO anon, authenticated
  USING (is_active = true);
CREATE POLICY "Admins gestionan productos"
  ON public.products FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.4 `public.banners`
DROP POLICY IF EXISTS "Banners activos visibles para todos" ON public.banners;
DROP POLICY IF EXISTS "Admins ven todos los banners" ON public.banners;
DROP POLICY IF EXISTS "Admins crean banners" ON public.banners;
DROP POLICY IF EXISTS "Admins actualizan banners" ON public.banners;
DROP POLICY IF EXISTS "Admins eliminan banners" ON public.banners;
CREATE POLICY "Banners activos visibles para todos"
  ON public.banners FOR SELECT TO anon, authenticated
  USING (is_active = true);
CREATE POLICY "Admins ven todos los banners"
  ON public.banners FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins crean banners"
  ON public.banners FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins actualizan banners"
  ON public.banners FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins eliminan banners"
  ON public.banners FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.5 `public.services`
DROP POLICY IF EXISTS "Servicios activos visibles para todos" ON public.services;
DROP POLICY IF EXISTS "Admins ven todos los servicios" ON public.services;
DROP POLICY IF EXISTS "Admins crean servicios" ON public.services;
DROP POLICY IF EXISTS "Admins actualizan servicios" ON public.services;
DROP POLICY IF EXISTS "Admins eliminan servicios" ON public.services;
CREATE POLICY "Servicios activos visibles para todos"
  ON public.services FOR SELECT TO anon, authenticated
  USING (is_active = true);
CREATE POLICY "Admins ven todos los servicios"
  ON public.services FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins crean servicios"
  ON public.services FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins actualizan servicios"
  ON public.services FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins eliminan servicios"
  ON public.services FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.6 `public.site_settings` (singleton público de lectura; escritura exclusiva admin)
DROP POLICY IF EXISTS "Configuracion publica visible" ON public.site_settings;
DROP POLICY IF EXISTS "Admins crean configuracion" ON public.site_settings;
DROP POLICY IF EXISTS "Admins actualizan configuracion" ON public.site_settings;
CREATE POLICY "Configuracion publica visible"
  ON public.site_settings FOR SELECT TO anon, authenticated
  USING (true);
CREATE POLICY "Admins crean configuracion"
  ON public.site_settings FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins actualizan configuracion"
  ON public.site_settings FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.7 `public.profiles` (propietario autenticado + consulta de admins para asignar cliente registrado)
DROP POLICY IF EXISTS "Usuarios ven su propio perfil" ON public.profiles;
DROP POLICY IF EXISTS "Admins ven todos los perfiles" ON public.profiles;
DROP POLICY IF EXISTS "Usuarios crean su propio perfil" ON public.profiles;
DROP POLICY IF EXISTS "Usuarios actualizan su propio perfil" ON public.profiles;
CREATE POLICY "Usuarios ven su propio perfil"
  ON public.profiles FOR SELECT TO authenticated
  USING (auth.uid() = id);
CREATE POLICY "Admins ven todos los perfiles"
  ON public.profiles FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Usuarios crean su propio perfil"
  ON public.profiles FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = id);
CREATE POLICY "Usuarios actualizan su propio perfil"
  ON public.profiles FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- 2.8 `public.user_roles` (usuario ve sus propios roles; solo admin muta roles)
DROP POLICY IF EXISTS "Ver mis propios roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins ven todos los roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins asignan roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins actualizan roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins eliminan roles" ON public.user_roles;
CREATE POLICY "Ver mis propios roles"
  ON public.user_roles FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Admins ven todos los roles"
  ON public.user_roles FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins asignan roles"
  ON public.user_roles FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins actualizan roles"
  ON public.user_roles FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins eliminan roles"
  ON public.user_roles FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.9 `public.orders` (cero acceso a `anon`; solo SELECT en tabla: mutaciones únicamente vía RPCs atómicos)
DROP POLICY IF EXISTS "Usuarios ven sus propios pedidos" ON public.orders;
DROP POLICY IF EXISTS "Admins ven todos los pedidos" ON public.orders;
DROP POLICY IF EXISTS "Admins actualizan pedidos" ON public.orders;
CREATE POLICY "Usuarios ven sus propios pedidos"
  ON public.orders FOR SELECT TO authenticated
  USING (user_id IS NOT NULL AND auth.uid() = user_id);
CREATE POLICY "Admins ven todos los pedidos"
  ON public.orders FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.10 `public.order_items` (cero acceso a `anon`; cliente solo ve líneas de sus pedidos; admin ve todas)
DROP POLICY IF EXISTS "Usuarios ven articulos de sus pedidos" ON public.order_items;
DROP POLICY IF EXISTS "Admins ven todos los articulos de pedidos" ON public.order_items;
CREATE POLICY "Usuarios ven articulos de sus pedidos"
  ON public.order_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_items.order_id
        AND o.user_id IS NOT NULL
        AND o.user_id = auth.uid()
    )
  );
CREATE POLICY "Admins ven todos los articulos de pedidos"
  ON public.order_items FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.11 Tablas privadas de contabilidad, inventario e historial de pedidos (solo SELECT admin; mutaciones vía RPCs)
DROP POLICY IF EXISTS "Admins ven contabilidad de pedidos" ON public.order_admin_accounting;
CREATE POLICY "Admins ven contabilidad de pedidos"
  ON public.order_admin_accounting FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins ven movimientos de inventario de pedidos" ON public.order_inventory_movements;
CREATE POLICY "Admins ven movimientos de inventario de pedidos"
  ON public.order_inventory_movements FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins ven historial de eventos de pedidos" ON public.order_events;
CREATE POLICY "Admins ven historial de eventos de pedidos"
  ON public.order_events FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- 2.12 Tablas privadas comerciales (exclusivas de administradores autenticados)
DROP POLICY IF EXISTS "Admins gestionan margenes" ON public.pricing_margins;
CREATE POLICY "Admins gestionan margenes"
  ON public.pricing_margins FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "pricing_settings_admin_all" ON public.pricing_settings;
CREATE POLICY "pricing_settings_admin_all"
  ON public.pricing_settings FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "product_pricing_admin_all" ON public.product_pricing;
CREATE POLICY "product_pricing_admin_all"
  ON public.product_pricing FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "assembly_quotes_admin_all" ON public.assembly_quotes;
CREATE POLICY "assembly_quotes_admin_all"
  ON public.assembly_quotes FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- -----------------------------------------------------------------------------
-- 3. Privilegios mínimos explícitos (REVOKE ALL -> GRANT mínimo)
-- -----------------------------------------------------------------------------

-- 3.1 Esquema `private` (0 tablas; `anon` jamás tiene USAGE)
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- 3.2 Tablas del catálogo público (lectura `anon`, gestión `authenticated` filtrada por RLS admin)
REVOKE ALL ON TABLE
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services
TO anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services
TO authenticated;

GRANT ALL ON TABLE
  public.categories,
  public.brands,
  public.products,
  public.banners,
  public.services
TO service_role;

-- 3.3 `public.site_settings` (privilegios SELECT explícitos por columna + escritura admin)
REVOKE ALL ON TABLE public.site_settings FROM PUBLIC, anon, authenticated;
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
  enabled_payment_methods,
  layaway_enabled,
  layaway_info_text,
  updated_at
) ON TABLE public.site_settings TO anon, authenticated;
GRANT INSERT, UPDATE ON TABLE public.site_settings TO authenticated;
GRANT ALL ON TABLE public.site_settings TO service_role;

-- 3.4 `public.profiles` y `public.user_roles` (cero acceso a `anon`)
REVOKE ALL ON TABLE public.profiles, public.user_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.profiles, public.user_roles TO service_role;

-- 3.5 Tablas de pedidos manuales (cero acceso a `anon`; `authenticated` SOLO SELECT, cero escrituras directas)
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

-- 3.6 Tablas privadas comerciales (cero acceso a `anon`; `authenticated` filtrado por RLS admin)
REVOKE ALL ON TABLE
  public.pricing_margins,
  public.pricing_settings,
  public.product_pricing,
  public.assembly_quotes
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.pricing_margins,
  public.pricing_settings,
  public.product_pricing,
  public.assembly_quotes
TO authenticated;

GRANT ALL ON TABLE
  public.pricing_margins,
  public.pricing_settings,
  public.product_pricing,
  public.assembly_quotes
TO service_role;

REVOKE ALL ON SEQUENCE public.assembly_quotes_folio_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.assembly_quotes_folio_seq TO authenticated, service_role;
GRANT ALL ON SEQUENCE public.assembly_quotes_folio_seq TO service_role;

-- 3.7 Funciones: revocar PUBLIC/anon/authenticated y otorgar EXECUTE mínimo explícito
REVOKE ALL ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_category_parent() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cost_in_mxn(numeric, text, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.round_catalog_price(numeric, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.category_margins_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recalc_product_sale_price(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_daily_usd_exchange_rate(numeric) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.list_admin_registered_customers() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_manual_order_atomic(jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION private.has_role(uuid, public.app_role) FROM PUBLIC, anon, authenticated;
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
REVOKE ALL ON FUNCTION private.block_immutable_order_audit_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.validate_order_integrity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.require_admin_actor() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.compute_order_internal_commission(numeric, text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.validate_and_prepare_order_lines(jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_admin_or_service() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.sync_product_pricing(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cost_in_mxn(numeric, text, numeric, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.round_catalog_price(numeric, numeric, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.category_margins_for(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recalc_product_sale_price(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_daily_usd_exchange_rate(numeric) TO authenticated, service_role;

-- RPCs transaccionales de pedidos: solo `authenticated` (validación interna estricta de rol admin) y `service_role`
GRANT EXECUTE ON FUNCTION public.list_admin_registered_customers() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_manual_order_atomic(jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_category_parent() TO service_role;
GRANT EXECUTE ON FUNCTION private.before_product_pricing_normalize() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_product_pricing_recalc() TO service_role;
GRANT EXECUTE ON FUNCTION private.before_products_price_guard() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_products_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_settings_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_pricing_margins_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_categories_margin_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.after_site_settings_sync() TO service_role;
GRANT EXECUTE ON FUNCTION private.block_immutable_order_audit_mutation() TO service_role;
GRANT EXECUTE ON FUNCTION private.validate_order_integrity() TO service_role;
GRANT EXECUTE ON FUNCTION private.require_admin_actor() TO service_role;
GRANT EXECUTE ON FUNCTION private.compute_order_internal_commission(numeric, text, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION private.validate_and_prepare_order_lines(jsonb) TO service_role;

-- 3.8 Endurecer privilegios por defecto para futuros objetos en `public` y `private`
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

COMMIT;
