ALTER TABLE public.products ADD COLUMN IF NOT EXISTS datasheet_url text;

CREATE POLICY "Fichas tecnicas visibles para todos"
ON storage.objects FOR SELECT
TO anon, authenticated
USING (bucket_id = 'fichas-tecnicas');

CREATE POLICY "Admins suben fichas tecnicas"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'fichas-tecnicas' AND private.has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins actualizan fichas tecnicas"
ON storage.objects FOR UPDATE
TO authenticated
USING (bucket_id = 'fichas-tecnicas' AND private.has_role(auth.uid(), 'admin'::app_role))
WITH CHECK (bucket_id = 'fichas-tecnicas' AND private.has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins eliminan fichas tecnicas"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'fichas-tecnicas' AND private.has_role(auth.uid(), 'admin'::app_role));