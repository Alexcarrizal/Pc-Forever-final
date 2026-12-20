CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  sku text NOT NULL,
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  brand_id uuid REFERENCES public.brands(id) ON DELETE SET NULL,
  price numeric(12,2) NOT NULL,
  old_price numeric(12,2),
  stock integer NOT NULL DEFAULT 0,
  rating numeric(2,1) NOT NULL DEFAULT 0,
  badge text,
  description text NOT NULL DEFAULT '',
  processor text,
  ram text,
  storage text,
  image_url text,
  specs jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_featured boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX products_category_idx ON public.products(category_id);
CREATE INDEX products_brand_idx ON public.products(brand_id);
CREATE INDEX products_price_idx ON public.products(price);

GRANT SELECT ON public.categories TO anon, authenticated;
GRANT ALL ON public.categories TO service_role;
GRANT SELECT ON public.brands TO anon, authenticated;
GRANT ALL ON public.brands TO service_role;
GRANT SELECT ON public.products TO anon, authenticated;
GRANT ALL ON public.products TO service_role;

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Categorias visibles para todos" ON public.categories FOR SELECT USING (true);
CREATE POLICY "Marcas visibles para todos" ON public.brands FOR SELECT USING (true);
CREATE POLICY "Productos activos visibles para todos" ON public.products FOR SELECT USING (is_active = true);

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE TRIGGER update_categories_updated_at BEFORE UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_brands_updated_at BEFORE UPDATE ON public.brands FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.categories (slug, name, description, sort_order) VALUES
('computadoras','Computadoras','Equipos de escritorio',1),
('laptops','Laptops','Portátiles y ultrabooks',2),
('mini-pc','Mini PC','Formato compacto',3),
('monitores','Monitores','Alta tasa de refresco',4),
('gaming','Gaming','Setups de alto FPS',5),
('componentes','Componentes','CPU, GPU, RAM, SSD',6),
('impresoras','Impresoras','Láser y tinta continua',7),
('redes','Redes','Routers y switches',8),
('accesorios','Accesorios','Periféricos premium',9),
('software','Software','Licencias originales',10),
('streaming','Streaming','Audio, video y captura',11),
('servicios','Servicios técnicos','Soporte certificado',12);

INSERT INTO public.brands (slug, name) VALUES
('hp','HP'),('dell','Dell'),('lenovo','Lenovo'),('asus','ASUS'),('msi','MSI'),
('kingston','Kingston'),('adata','ADATA'),('amd','AMD'),('intel','Intel'),
('gigabyte','Gigabyte'),('corsair','Corsair'),('yeyian','Yeyian');

INSERT INTO public.products (slug, name, sku, category_id, brand_id, price, old_price, stock, rating, badge, description, processor, ram, storage, specs, is_featured)
VALUES
('pc-gamer-forge-rtx4070','PC Gamer Forge R7 · RTX 4070 Super','FRG-4070-R7',
  (SELECT id FROM public.categories WHERE slug='gaming'),(SELECT id FROM public.brands WHERE slug='gigabyte'),
  32499,37999,7,4.9,'Más vendido',
  'Equipo armado en taller propio con gestión de cables profesional, pruebas de estrés de 24 horas y perfiles de ventilación optimizados. Listo para 1440p a alto refresco.',
  'Ryzen 7','32 GB','1 TB SSD',
  '[{"label":"Procesador","value":"AMD Ryzen 7 7800X3D"},{"label":"Tarjeta de video","value":"NVIDIA RTX 4070 Super 12 GB"},{"label":"Memoria","value":"32 GB DDR5 6000 MHz"},{"label":"Almacenamiento","value":"1 TB NVMe Gen4"},{"label":"Fuente","value":"750 W 80 Plus Gold"},{"label":"Garantía","value":"2 años en armado, 3 años en componentes"}]'::jsonb,
  true),
('laptop-asus-rog-strix-g16','ASUS ROG Strix G16 · RTX 4060','ROG-G16-4060',
  (SELECT id FROM public.categories WHERE slug='laptops'),(SELECT id FROM public.brands WHERE slug='asus'),
  28990,32500,4,4.8,'Oferta',
  'Portátil gamer de 16" con panel 165 Hz, chasis reforzado y sistema de disipación de triple ventilador.',
  'Core i7','16 GB','1 TB SSD',
  '[{"label":"Procesador","value":"Intel Core i7-13650HX"},{"label":"Pantalla","value":"16\" QHD+ 165 Hz"},{"label":"Memoria","value":"16 GB DDR5"},{"label":"Almacenamiento","value":"1 TB NVMe"},{"label":"Sistema","value":"Windows 11 Home"},{"label":"Garantía","value":"1 año directa con fabricante"}]'::jsonb,
  true),
('monitor-msi-optix-27','Monitor MSI Optix 27" QHD 180 Hz','MSI-OPT27-180',
  (SELECT id FROM public.categories WHERE slug='monitores'),(SELECT id FROM public.brands WHERE slug='msi'),
  6499,7899,12,4.7,'Oferta',
  'Panel Rapid IPS de 27 pulgadas con 1 ms GtG, cobertura sRGB 120% y soporte ergonómico completo.',
  NULL,NULL,NULL,
  '[{"label":"Resolución","value":"2560 x 1440"},{"label":"Refresco","value":"180 Hz"},{"label":"Panel","value":"Rapid IPS 1 ms"},{"label":"Puertos","value":"2x HDMI 2.0, 1x DisplayPort 1.4"},{"label":"Garantía","value":"3 años"}]'::jsonb,
  true),
('ssd-kingston-nv3-2tb','SSD Kingston NV3 2 TB NVMe Gen4','KNG-NV3-2TB',
  (SELECT id FROM public.categories WHERE slug='componentes'),(SELECT id FROM public.brands WHERE slug='kingston'),
  2199,NULL,34,4.9,'Nuevo',
  'Unidad de estado sólido Gen4 con lecturas de hasta 6000 MB/s. Instalación y clonado gratis en tienda.',
  NULL,NULL,'2 TB SSD',
  '[{"label":"Capacidad","value":"2 TB"},{"label":"Interfaz","value":"PCIe 4.0 NVMe M.2 2280"},{"label":"Lectura","value":"Hasta 6000 MB/s"},{"label":"Escritura","value":"Hasta 5000 MB/s"},{"label":"Garantía","value":"5 años"}]'::jsonb,
  true),
('laptop-hp-victus-15','HP Victus 15 · RTX 3050','HP-VIC15-3050',
  (SELECT id FROM public.categories WHERE slug='laptops'),(SELECT id FROM public.brands WHERE slug='hp'),
  16499,18999,9,4.5,'Oferta',
  'La entrada más equilibrada al gaming en 1080p, con teclado numérico y pantalla de 144 Hz.',
  'Core i5','16 GB','512 GB SSD',
  '[{"label":"Procesador","value":"Intel Core i5-13420H"},{"label":"Pantalla","value":"15.6\" FHD 144 Hz"},{"label":"Memoria","value":"16 GB DDR4"},{"label":"Almacenamiento","value":"512 GB NVMe"},{"label":"Garantía","value":"1 año"}]'::jsonb,
  true),
('mini-pc-intel-nuc-i5','Mini PC Intel NUC i5 · 16 GB / 512 GB','NUC-I5-16-512',
  (SELECT id FROM public.categories WHERE slug='mini-pc'),(SELECT id FROM public.brands WHERE slug='intel'),
  12990,NULL,6,4.6,NULL,
  'Potencia de escritorio en menos de un litro. Ideal para oficinas, puntos de venta y digital signage.',
  'Core i5','16 GB','512 GB SSD',
  '[{"label":"Procesador","value":"Intel Core i5-1340P"},{"label":"Memoria","value":"16 GB DDR4"},{"label":"Almacenamiento","value":"512 GB NVMe"},{"label":"Conectividad","value":"Wi-Fi 6E, Bluetooth 5.3, 2.5 GbE"},{"label":"Garantía","value":"3 años"}]'::jsonb,
  false),
('teclado-corsair-k70-pro','Teclado Corsair K70 RGB Pro','CRS-K70-PRO',
  (SELECT id FROM public.categories WHERE slug='accesorios'),(SELECT id FROM public.brands WHERE slug='corsair'),
  3299,3899,18,4.8,'Oferta',
  'Switches OPX ópticos, chasis de aluminio cepillado y polling de 8000 Hz para respuesta instantánea.',
  NULL,NULL,NULL,
  '[{"label":"Switches","value":"Corsair OPX ópticos"},{"label":"Chasis","value":"Aluminio anodizado"},{"label":"Polling","value":"8000 Hz"},{"label":"Garantía","value":"2 años"}]'::jsonb,
  false),
('router-asus-ax5400','Router ASUS RT-AX5400 Wi-Fi 6','ASUS-AX5400',
  (SELECT id FROM public.categories WHERE slug='redes'),(SELECT id FROM public.brands WHERE slug='asus'),
  3499,NULL,11,4.6,'Nuevo',
  'Cobertura doble banda para hogares y oficinas medianas, con QoS para gaming y seguridad AiProtection.',
  NULL,NULL,NULL,
  '[{"label":"Estándar","value":"Wi-Fi 6 AX5400"},{"label":"Puertos","value":"4x Gigabit LAN, 1x WAN"},{"label":"Cobertura","value":"Hasta 220 m²"},{"label":"Garantía","value":"3 años"}]'::jsonb,
  false);