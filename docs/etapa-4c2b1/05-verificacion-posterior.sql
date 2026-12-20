-- =============================================================================
-- PCForeverMX — Script de Verificación Posterior a la Instalación (Etapa 4C.2.B.1)
-- =============================================================================
-- REGLA OBLIGATORIA:
--   Este archivo contiene ÚNICAMENTE sentencias SELECT estrictamente de solo
--   lectura. Ejecutar al concluir la Fase E (`02-post-26.sql`) para auditar la
--   estructura real, RLS, privilegios mínimos, buckets y conteos iniciales.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Inventario de tablas obligatorias (esperado: 13 en public + 6 en private)
-- -----------------------------------------------------------------------------
SELECT
  table_schema,
  table_name
FROM information_schema.tables
WHERE table_schema IN ('public', 'private')
  AND table_type = 'BASE TABLE'
ORDER BY table_schema, table_name;

-- -----------------------------------------------------------------------------
-- 2. Columnas críticas agregadas por Pre-24 y migraciones 24–26
-- -----------------------------------------------------------------------------
SELECT
  table_name,
  column_name,
  data_type,
  udt_name,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'site_settings' AND column_name = 'msi_enabled_months')
    OR (table_name = 'products' AND column_name IN ('free_shipping', 'inventory_mode'))
    OR (table_name = 'pricing_settings' AND column_name IN ('usd_exchange_rate', 'exchange_rate_updated_at', 'clip_fee', 'clip_fee_iva', 'clip_msi_enabled', 'clip_msi_min_amount', 'clip_msi_rates'))
    OR (table_name = 'product_pricing' AND column_name IN ('cost_currency', 'cost_amount', 'exchange_rate', 'add_iva', 'margin_manual', 'price_manual', 'supplier_url'))
    OR (table_name = 'orders' AND column_name IN ('idempotency_key', 'request_fingerprint', 'public_status_token_hash', 'fulfillment_status', 'inventory_deduction_status'))
  )
ORDER BY table_name, column_name;

-- -----------------------------------------------------------------------------
-- 3. Conteos iniciales exactos autorizados (0 productos; datos base intactos)
--    Esperado:
--      categories = 12, brands = 12, pricing_margins = 20, services = 9,
--      products = 0, product_pricing = 0, orders = 0, assembly_quotes = 0
-- -----------------------------------------------------------------------------
SELECT 'categories' AS tabla, count(*) AS total FROM public.categories
UNION ALL SELECT 'brands', count(*) FROM public.brands
UNION ALL SELECT 'pricing_margins', count(*) FROM public.pricing_margins
UNION ALL SELECT 'services', count(*) FROM public.services
UNION ALL SELECT 'products', count(*) FROM public.products
UNION ALL SELECT 'product_pricing', count(*) FROM public.product_pricing
UNION ALL SELECT 'orders', count(*) FROM public.orders
UNION ALL SELECT 'assembly_quotes', count(*) FROM public.assembly_quotes
UNION ALL SELECT 'banners', count(*) FROM public.banners
UNION ALL SELECT 'profiles', count(*) FROM public.profiles
UNION ALL SELECT 'user_roles', count(*) FROM public.user_roles
UNION ALL SELECT 'private.inventory_reservations', count(*) FROM private.inventory_reservations
UNION ALL SELECT 'private.order_inventory_allocations', count(*) FROM private.order_inventory_allocations
UNION ALL SELECT 'private.clip_webhook_events', count(*) FROM private.clip_webhook_events
UNION ALL SELECT 'private.order_alerts', count(*) FROM private.order_alerts
UNION ALL SELECT 'private.recovery_rate_limits', count(*) FROM private.recovery_rate_limits
UNION ALL SELECT 'private.guest_order_verification_challenges', count(*) FROM private.guest_order_verification_challenges;

-- -----------------------------------------------------------------------------
-- 4. Configuración singleton sin datos comerciales ni tasas USD ficticias
-- -----------------------------------------------------------------------------
SELECT
  id,
  maintenance_mode,
  transfer_enabled,
  wholesale_enabled,
  msi_enabled_months
FROM public.site_settings;

SELECT
  id,
  rounding,
  min_margin,
  clip_fee,
  clip_fee_iva,
  clip_msi_enabled,
  clip_msi_min_amount,
  usd_exchange_rate,
  exchange_rate_updated_at
FROM public.pricing_settings;

-- -----------------------------------------------------------------------------
-- 5. Verificación de esquema `private`, RLS, funciones SECURITY DEFINER y RPCs
-- -----------------------------------------------------------------------------
SELECT
  r.rolname AS role_name,
  has_schema_privilege(r.rolname, 'private', 'USAGE') AS usage_private_schema
FROM pg_roles r
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY r.rolname;

SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'private')
  AND c.relkind = 'r'
ORDER BY n.nspname, c.relname;

SELECT
  schemaname,
  tablename,
  policyname,
  roles,
  cmd
FROM pg_policies
WHERE schemaname IN ('public', 'private', 'storage')
ORDER BY schemaname, tablename, policyname;

-- Confirmar que ninguna política RLS de tablas privadas expone datos a anon/public
SELECT
  schemaname,
  tablename,
  policyname,
  roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'orders', 'profiles', 'user_roles', 'pricing_settings',
    'product_pricing', 'pricing_margins', 'assembly_quotes'
  )
  AND ('anon' = ANY(roles) OR 'public' = ANY(roles));

-- Confirmar privilegios en `public.site_settings` y `public.orders`
SELECT
  grantee,
  table_name,
  column_name,
  privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('site_settings', 'orders')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_name, grantee, column_name, privilege_type;

-- Confirmar funciones SECURITY DEFINER con `search_path` fijo y aislamiento RPC
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, p.proname;

-- -----------------------------------------------------------------------------
-- 6. Triggers activos en `orders`, `product_pricing`, `products` y `auth.users`
-- -----------------------------------------------------------------------------
SELECT
  n.nspname AS table_schema,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS trigger_enabled,
  pg_get_triggerdef(t.oid) AS trigger_definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal
  AND (
    n.nspname IN ('public', 'private')
    OR (n.nspname = 'auth' AND c.relname = 'users')
  )
ORDER BY n.nspname, c.relname, t.tgname;

-- -----------------------------------------------------------------------------
-- 7. Supabase Storage (solo `imagenes-productos` con `public = false`)
-- -----------------------------------------------------------------------------
SELECT
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
FROM storage.buckets
ORDER BY id;
