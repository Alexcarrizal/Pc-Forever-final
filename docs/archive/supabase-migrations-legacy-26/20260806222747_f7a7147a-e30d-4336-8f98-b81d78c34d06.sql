ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS graphics_card text,
  ADD COLUMN IF NOT EXISTS extras text;