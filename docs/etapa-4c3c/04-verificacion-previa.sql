-- =============================================================================
-- PCForeverMX — Script de Verificación Previa (100% SOLO LECTURA) — Etapa 4C.3.C
-- =============================================================================
-- Propósito:
--   Ejecutar en Supabase Dashboard -> SQL Editor ANTES de aplicar las 6
--   migraciones canónicas (`20261208000100` a `20261208000600`) en una base de
--   datos completamente nueva.
--
-- Garantías:
--   - Contiene exclusivamente consultas `SELECT` (cero DDL, cero DML).
--   - No crea, modifica ni elimina ningún objeto ni dato.
-- =============================================================================

-- 1. Versión de PostgreSQL, base activa y usuario de ejecución
SELECT
  current_database() AS database_name,
  current_user AS executing_user,
  version() AS postgres_version,
  now() AS checked_at;

-- 2. Verificar presencia de esquemas y tablas de infraestructura Supabase (`auth` y `storage`)
SELECT
  to_regclass('auth.users') IS NOT NULL AS has_auth_users,
  to_regclass('storage.buckets') IS NOT NULL AS has_storage_buckets,
  to_regclass('storage.objects') IS NOT NULL AS has_storage_objects,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AS has_role_anon,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') AS has_role_authenticated,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') AS has_role_service_role;

-- 3. Disponibilidad de extensión `pgcrypto` (necesaria para `gen_random_uuid()`)
SELECT
  name,
  default_version,
  installed_version
FROM pg_available_extensions
WHERE name IN ('pgcrypto', 'uuid-ossp')
ORDER BY name;

-- 4. Verificar si la base de datos realmente está limpia en `public` y `private`
--    En una instalación nueva se esperan 0 tablas previas en `public` y `private`.
SELECT
  schemaname,
  tablename
FROM pg_tables
WHERE schemaname IN ('public', 'private')
ORDER BY schemaname, tablename;

-- 5. Verificar si existen funciones o tipos previos en `public` o `private`
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, p.proname;

-- 6. Verificar si existen buckets previos en `storage.buckets`
--    En una instalación nueva no deben existir `videos-productos` ni `fichas-tecnicas`.
SELECT
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
FROM storage.buckets
ORDER BY id;

-- 7. Verificar si ya existen usuarios creados en `auth.users`
SELECT
  count(*) AS existing_auth_users
FROM auth.users;

-- 8. Verificar si existen objetos legados de pagos directos CLIP / OTP / Resend
--    Todos los contadores deben ser 0 en una base nueva limpia.
SELECT
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'private' AND tablename IN (
    'inventory_reservations',
    'order_inventory_allocations',
    'clip_webhook_events',
    'order_alerts',
    'recovery_rate_limits',
    'guest_order_verification_challenges'
  )) AS legacy_private_clip_otp_tables,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname IN (
    'create_clip_order_atomic',
    'attach_clip_checkout_atomic',
    'release_clip_order_atomic',
    'confirm_clip_order_payment_atomic',
    'resolve_order_inventory_issue_atomic',
    'register_clip_webhook_event_atomic',
    'complete_clip_webhook_event_atomic',
    'record_order_alert_atomic',
    'check_recovery_rate_limit_atomic',
    'create_guest_order_verification_challenge_atomic',
    'verify_guest_order_verification_challenge_atomic'
  )) AS legacy_clip_otp_rpcs;
