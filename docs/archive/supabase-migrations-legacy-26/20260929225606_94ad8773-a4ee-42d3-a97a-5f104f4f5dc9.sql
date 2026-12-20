CREATE TABLE public.pricing_margins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  margin numeric(6,2) NOT NULL DEFAULT 30,
  wholesale_margin numeric(6,2),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pricing_margins TO authenticated;
GRANT ALL ON public.pricing_margins TO service_role;
ALTER TABLE public.pricing_margins ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins gestionan margenes" ON public.pricing_margins FOR ALL TO authenticated
  USING (private.has_role(auth.uid(),'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(),'admin'::app_role));
CREATE TRIGGER update_pricing_margins_updated_at BEFORE UPDATE ON public.pricing_margins FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.pricing_margins (name, margin, sort_order) VALUES
('Mouse / Teclado',30,1),('Audífonos',30,2),('Accesorios',35,3),('Cables / Adaptadores',40,4),('Memorias USB',30,5),
('RAM',25,6),('SSD',22,7),('HDD',20,8),('Tarjetas de video',15,9),('Procesadores',15,10),('Tarjetas madre',18,11),
('Fuentes de poder',20,12),('Gabinetes',25,13),('Monitores',18,14),('Impresoras',15,15),('Laptops',15,16),
('PC Armada',20,17),('PC Gamer',20,18),('Accesorios Gamer',30,19),('Otros',30,20);

ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS pricing_margin_id uuid REFERENCES public.pricing_margins(id) ON DELETE SET NULL;
UPDATE public.categories c SET pricing_margin_id = m.id FROM public.pricing_margins m
 WHERE (c.slug='accesorios' AND m.name='Accesorios') OR (c.slug='tarjetas-de-video' AND m.name='Tarjetas de video')
    OR (c.slug='monitores' AND m.name='Monitores') OR (c.slug='impresoras' AND m.name='Impresoras')
    OR (c.slug='laptops' AND m.name='Laptops') OR (c.slug='gamer' AND m.name='Accesorios Gamer');

CREATE TABLE public.product_pricing (
  product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  cost_price numeric(12,2),
  target_margin numeric(6,2),
  profit_amount numeric(12,2),
  real_margin numeric(6,2),
  minimum_price numeric(12,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_pricing TO authenticated;
GRANT ALL ON public.product_pricing TO service_role;
ALTER TABLE public.product_pricing ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins gestionan costos" ON public.product_pricing FOR ALL TO authenticated
  USING (private.has_role(auth.uid(),'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(),'admin'::app_role));
CREATE TRIGGER update_product_pricing_updated_at BEFORE UPDATE ON public.product_pricing FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS transfer_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS card_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS wholesale_price numeric(12,2);

CREATE TABLE public.pricing_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  rounding text NOT NULL DEFAULT 'peso',
  min_margin numeric(6,2) NOT NULL DEFAULT 10,
  card_fee numeric(6,2) NOT NULL DEFAULT 3.6,
  clip_fee numeric(6,2) NOT NULL DEFAULT 3.6,
  other_fee numeric(6,2) NOT NULL DEFAULT 0,
  green_threshold numeric(6,2) NOT NULL DEFAULT 25,
  yellow_threshold numeric(6,2) NOT NULL DEFAULT 15,
  wholesale_mode text NOT NULL DEFAULT 'discount',
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.pricing_settings TO authenticated;
GRANT ALL ON public.pricing_settings TO service_role;
ALTER TABLE public.pricing_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins gestionan config precios" ON public.pricing_settings FOR ALL TO authenticated
  USING (private.has_role(auth.uid(),'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(),'admin'::app_role));
CREATE TRIGGER update_pricing_settings_updated_at BEFORE UPDATE ON public.pricing_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
INSERT INTO public.pricing_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE public.site_settings
  ADD COLUMN IF NOT EXISTS transfer_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS transfer_discount numeric(6,2) NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS wholesale_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS wholesale_discount numeric(6,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS wholesale_min_qty integer NOT NULL DEFAULT 3;