ALTER TABLE public.products ALTER COLUMN sku DROP NOT NULL;
UPDATE public.products SET sku = NULL WHERE sku = '';