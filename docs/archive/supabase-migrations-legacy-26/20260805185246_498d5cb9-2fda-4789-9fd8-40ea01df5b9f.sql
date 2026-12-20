ALTER TABLE public.categories
  ADD COLUMN parent_id uuid REFERENCES public.categories(id) ON DELETE SET NULL;

CREATE INDEX idx_categories_parent_id ON public.categories(parent_id);

CREATE OR REPLACE FUNCTION public.validate_category_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  ancestor uuid;
  depth int := 0;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'Una categoria no puede ser su propio padre';
  END IF;
  ancestor := NEW.parent_id;
  WHILE ancestor IS NOT NULL AND depth < 10 LOOP
    IF ancestor = NEW.id THEN
      RAISE EXCEPTION 'Referencia circular entre categorias';
    END IF;
    SELECT parent_id INTO ancestor FROM public.categories WHERE id = ancestor;
    depth := depth + 1;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_categories_parent
BEFORE INSERT OR UPDATE ON public.categories
FOR EACH ROW EXECUTE FUNCTION public.validate_category_parent();