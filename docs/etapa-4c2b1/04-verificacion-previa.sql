-- =============================================================================
-- PCForeverMX — Script de Verificación Previa a la Instalación (Etapa 4C.2.B.1)
-- =============================================================================
-- REGLA OBLIGATORIA:
--   Este archivo contiene ÚNICAMENTE sentencias SELECT estrictamente de solo
--   lectura. Ejecutar ANTES de iniciar la Fase B (migraciones 01–23) para
--   confirmar que el proyecto Supabase destino está vacío y sin conflictos.
-- =============================================================================

-- 1. Identidad del proyecto y versión de PostgreSQL
SELECT
  current_database() AS database_name,
  current_user AS session_user,
  version() AS postgresql_version;

-- 2. Confirmar que el esquema `public` no contiene tablas previas (esperado: 0 filas)
SELECT
  table_schema,
  table_name
FROM information_schema.tables
WHERE table_schema IN ('public', 'private')
  AND table_type = 'BASE TABLE'
ORDER BY table_schema, table_name;

-- 3. Confirmar que no existe el esquema `private` ni funciones heredadas en `public`/`private`
SELECT
  nspname AS schema_name
FROM pg_namespace
WHERE nspname = 'private';

SELECT
  n.nspname AS schema_name,
  p.proname AS function_name
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'private')
ORDER BY n.nspname, p.proname;

-- 4. Confirmar que no hay usuarios comerciales previos en `auth.users` (esperado: 0)
SELECT count(*) AS total_auth_users
FROM auth.users;

-- 5. Confirmar que el bucket `imagenes-productos` aún no existe (o está vacío)
SELECT
  id,
  name,
  public,
  created_at
FROM storage.buckets
WHERE id IN ('imagenes-productos', 'videos-productos', 'fichas-tecnicas')
ORDER BY id;

-- 6. Verificar extensiones disponibles (pgcrypto esperada en Supabase estándar)
SELECT
  extname,
  extversion,
  extnamespace::regnamespace::text AS schema_name
FROM pg_extension
WHERE extname IN ('pgcrypto', 'uuid-ossp')
ORDER BY extname;
