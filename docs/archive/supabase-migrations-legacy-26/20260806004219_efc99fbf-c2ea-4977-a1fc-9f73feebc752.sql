CREATE TABLE public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.services TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.services TO authenticated;
GRANT ALL ON public.services TO service_role;

ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Servicios activos visibles para todos" ON public.services
  FOR SELECT USING (is_active = true);
CREATE POLICY "Admins ven todos los servicios" ON public.services
  FOR SELECT TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Admins crean servicios" ON public.services
  FOR INSERT TO authenticated WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Admins actualizan servicios" ON public.services
  FOR UPDATE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Admins eliminan servicios" ON public.services
  FOR DELETE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));

CREATE TRIGGER update_services_updated_at BEFORE UPDATE ON public.services
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.services (slug, name, description, price, sort_order) VALUES
('mantenimiento-preventivo','Mantenimiento preventivo','Limpieza profunda, cambio de pasta térmica y optimización de flujo de aire.','Desde $499',1),
('mantenimiento-correctivo','Mantenimiento correctivo','Diagnóstico a nivel componente y reparación con refacciones originales.','Desde $650',2),
('cambio-ssd','Cambio de SSD','Migración de sistema sin perder tus datos, con clonado 1:1.','Desde $350',3),
('cambio-ram','Cambio o ampliación de RAM','Validación de compatibilidad y pruebas de estabilidad incluidas.','Desde $250',4),
('instalacion-windows','Instalación de Windows','Licencia original, drivers actualizados y suite base configurada.','Desde $450',5),
('respaldo-informacion','Respaldo de información','Copia segura y verificada de tus archivos antes de cualquier intervención.','Desde $400',6),
('recuperacion-datos','Recuperación de datos','Rescate de unidades dañadas en sala limpia. Diagnóstico sin costo.','Cotización',7),
('armado-pc-gamer','Armado de PC Gamer','Selección de piezas, ensamble profesional y 24 h de pruebas de estrés.','Desde $1,200',8),
('cotizacion-personalizada','Cotización personalizada','Proyectos para empresa, escuelas y estudios de contenido.','Sin costo',9);