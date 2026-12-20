ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS motherboard text,
  ADD COLUMN IF NOT EXISTS pc_case text,
  ADD COLUMN IF NOT EXISTS power_supply text,
  ADD COLUMN IF NOT EXISTS operating_system text,
  ADD COLUMN IF NOT EXISTS warranty text;