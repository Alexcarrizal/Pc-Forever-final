-- =============================================================================
-- PCForeverMX — Migración Canónica 06: Datos Iniciales Autorizados (Catálogo Limpio)
-- =============================================================================
-- Paquete limpio de instalación para base de datos nueva en Supabase (Etapa 4C.3.C).
-- Siembra exclusivamente los catálogos estructurales autorizados por el propietario:
--   - 1 fila singleton en `public.site_settings` (incluye 24 MSI habilitado).
--   - 1 fila singleton en `public.pricing_settings` (`usd_exchange_rate` = NULL,
--     tasas/comisiones/redondeo comerciales vigentes intactos).
--   - 12 categorías base.
--   - 12 marcas base.
--   - 20 grupos de márgenes + vínculos iniciales con categorías.
--   - 9 servicios plantilla.
-- NO siembra productos demo, clientes, pedidos, ventas, cotizaciones ni usuarios.
-- Verdaderamente idempotente (`ON CONFLICT DO NOTHING`): no sobrescribe cambios.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Configuraciones singleton iniciales (`site_settings` y `pricing_settings`)
-- -----------------------------------------------------------------------------
INSERT INTO public.site_settings (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pricing_settings (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. 12 categorías iniciales autorizadas
-- -----------------------------------------------------------------------------
INSERT INTO public.categories (slug, name, description, sort_order) VALUES
  ('computadoras', 'Computadoras', 'Equipos de escritorio', 1),
  ('laptops', 'Laptops', 'Portátiles y ultrabooks', 2),
  ('mini-pc', 'Mini PC', 'Formato compacto', 3),
  ('monitores', 'Monitores', 'Alta tasa de refresco', 4),
  ('gaming', 'Gaming', 'Setups de alto FPS', 5),
  ('componentes', 'Componentes', 'CPU, GPU, RAM, SSD', 6),
  ('impresoras', 'Impresoras', 'Láser y tinta continua', 7),
  ('redes', 'Redes', 'Routers y switches', 8),
  ('accesorios', 'Accesorios', 'Periféricos premium', 9),
  ('software', 'Software', 'Licencias originales', 10),
  ('streaming', 'Streaming', 'Audio, video y captura', 11),
  ('servicios', 'Servicios técnicos', 'Soporte certificado', 12)
ON CONFLICT (slug) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. 12 marcas iniciales autorizadas
-- -----------------------------------------------------------------------------
INSERT INTO public.brands (slug, name) VALUES
  ('hp', 'HP'),
  ('dell', 'Dell'),
  ('lenovo', 'Lenovo'),
  ('asus', 'ASUS'),
  ('msi', 'MSI'),
  ('kingston', 'Kingston'),
  ('adata', 'ADATA'),
  ('amd', 'AMD'),
  ('intel', 'Intel'),
  ('gigabyte', 'Gigabyte'),
  ('corsair', 'Corsair'),
  ('yeyian', 'Yeyian')
ON CONFLICT (slug) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4. 20 grupos de márgenes autorizados y vinculación inicial de categorías
-- -----------------------------------------------------------------------------
INSERT INTO public.pricing_margins (name, margin, sort_order) VALUES
  ('Mouse / Teclado', 30, 1),
  ('Audífonos', 30, 2),
  ('Accesorios', 35, 3),
  ('Cables / Adaptadores', 40, 4),
  ('Memorias USB', 30, 5),
  ('RAM', 25, 6),
  ('SSD', 22, 7),
  ('HDD', 20, 8),
  ('Tarjetas de video', 15, 9),
  ('Procesadores', 15, 10),
  ('Tarjetas madre', 18, 11),
  ('Fuentes de poder', 20, 12),
  ('Gabinetes', 25, 13),
  ('Monitores', 18, 14),
  ('Impresoras', 15, 15),
  ('Laptops', 15, 16),
  ('PC Armada', 20, 17),
  ('PC Gamer', 20, 18),
  ('Accesorios Gamer', 30, 19),
  ('Otros', 30, 20)
ON CONFLICT (name) DO NOTHING;

UPDATE public.categories c
SET pricing_margin_id = m.id
FROM public.pricing_margins m
WHERE c.pricing_margin_id IS NULL
  AND (
    (c.slug = 'accesorios' AND m.name = 'Accesorios')
    OR (c.slug = 'monitores' AND m.name = 'Monitores')
    OR (c.slug = 'impresoras' AND m.name = 'Impresoras')
    OR (c.slug = 'laptops' AND m.name = 'Laptops')
  );

-- -----------------------------------------------------------------------------
-- 5. 9 servicios técnicos plantilla autorizados
-- -----------------------------------------------------------------------------
INSERT INTO public.services (slug, name, description, price, sort_order) VALUES
  ('mantenimiento-preventivo', 'Mantenimiento preventivo', 'Limpieza profunda, cambio de pasta térmica y optimización de flujo de aire.', 'Desde $499', 1),
  ('mantenimiento-correctivo', 'Mantenimiento correctivo', 'Diagnóstico a nivel componente y reparación con refacciones originales.', 'Desde $650', 2),
  ('cambio-ssd', 'Cambio de SSD', 'Migración de sistema sin perder tus datos, con clonado 1:1.', 'Desde $350', 3),
  ('cambio-ram', 'Cambio o ampliación de RAM', 'Validación de compatibilidad y pruebas de estabilidad incluidas.', 'Desde $250', 4),
  ('instalacion-windows', 'Instalación de Windows', 'Licencia original, drivers actualizados y suite base configurada.', 'Desde $450', 5),
  ('respaldo-informacion', 'Respaldo de información', 'Copia segura y verificada de tus archivos antes de cualquier intervención.', 'Desde $400', 6),
  ('recuperacion-datos', 'Recuperación de datos', 'Rescate de unidades dañadas en sala limpia. Diagnóstico sin costo.', 'Cotización', 7),
  ('armado-pc-gamer', 'Armado de PC Gamer', 'Selección de piezas, ensamble profesional y 24 h de pruebas de estrés.', 'Desde $1,200', 8),
  ('cotizacion-personalizada', 'Cotización personalizada', 'Proyectos para empresa, escuelas y estudios de contenido.', 'Sin costo', 9)
ON CONFLICT (slug) DO NOTHING;

COMMIT;
