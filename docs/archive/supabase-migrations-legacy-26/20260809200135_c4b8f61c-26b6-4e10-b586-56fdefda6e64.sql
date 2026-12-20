DROP POLICY IF EXISTS "Fichas tecnicas visibles para todos" ON storage.objects;

CREATE POLICY "Admins ven fichas tecnicas"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'fichas-tecnicas' AND private.has_role(auth.uid(), 'admin'::app_role));