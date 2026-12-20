CREATE POLICY "Admins manage product images"
ON storage.objects FOR ALL
TO authenticated
USING (bucket_id = 'imagenes-productos' AND private.has_role(auth.uid(), 'admin'::public.app_role))
WITH CHECK (bucket_id = 'imagenes-productos' AND private.has_role(auth.uid(), 'admin'::public.app_role));