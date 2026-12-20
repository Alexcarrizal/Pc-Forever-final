-- =============================================================================
-- PCForeverMX — Migración Canónica 05: Storage de Imágenes de Productos
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.3.C).
-- Garantiza:
--   - Crea únicamente el bucket privado `imagenes-productos` (`public = false`).
--   - Las imágenes públicas del catálogo se sirven de forma controlada mediante
--     la ruta del servidor `/api/public/img/$name` (`supabaseAdmin`).
--   - Solo administradores autenticados pueden gestionar objetos del bucket.
--   - NO crea `videos-productos` (videos gestionados mediante enlaces externos).
--   - NO crea `fichas-tecnicas` (retirado sin referencias activas).
-- =============================================================================

BEGIN;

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

DROP POLICY IF EXISTS "Admins manage product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins select product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins insert product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins update product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins delete product images" ON storage.objects;

CREATE POLICY "Admins select product images"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'imagenes-productos'
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY "Admins insert product images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'imagenes-productos'
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY "Admins update product images"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'imagenes-productos'
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  )
  WITH CHECK (
    bucket_id = 'imagenes-productos'
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

CREATE POLICY "Admins delete product images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'imagenes-productos'
    AND private.has_role(auth.uid(), 'admin'::public.app_role)
  );

COMMIT;
