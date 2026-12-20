ALTER TABLE public.products ADD COLUMN IF NOT EXISTS video_url text;

CREATE POLICY "Admins manage product videos"
ON storage.objects FOR ALL
USING (bucket_id = 'videos-productos' AND private.has_role(auth.uid(), 'admin'::public.app_role))
WITH CHECK (bucket_id = 'videos-productos' AND private.has_role(auth.uid(), 'admin'::public.app_role));