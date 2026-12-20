DROP POLICY IF EXISTS "Configuracion visible para todos" ON public.site_settings;

CREATE POLICY "Admins ven configuracion"
ON public.site_settings FOR SELECT TO authenticated
USING (private.has_role(auth.uid(), 'admin'::app_role));

REVOKE ALL ON public.site_settings FROM anon;

CREATE OR REPLACE VIEW public.site_settings_public
WITH (security_invoker = false) AS
SELECT maintenance_mode, maintenance_title, maintenance_message
FROM public.site_settings;

GRANT SELECT ON public.site_settings_public TO anon, authenticated;