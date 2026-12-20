DROP VIEW IF EXISTS public.site_settings_public;

CREATE POLICY "Configuracion publica visible"
ON public.site_settings FOR SELECT TO anon, authenticated
USING (true);

REVOKE SELECT ON public.site_settings FROM anon, authenticated;
GRANT SELECT (maintenance_mode, maintenance_title, maintenance_message)
  ON public.site_settings TO anon, authenticated;