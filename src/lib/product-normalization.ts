import { isSupportedExternalVideoUrl } from "@/lib/video-embed";

export type ProductSpecEntry = { label: string; value: string };

/**
 * Detecta textos residuales serializados como `"null"` o `"undefined"` (con o sin espacios/mayúsculas).
 * Nunca marca contenido legítimo que incluya la palabra dentro de una frase (p. ej. "Cable null-modem").
 */
export function isNullishLiteralString(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "null" || normalized === "undefined";
}

/**
 * Normaliza un campo textual opcional para persistencia o modelo de dominio.
 * Convierte `null`, `undefined`, cadenas vacías/espacios y literales residuales `"null"`/`"undefined"` en `null`.
 */
export function normalizeOptionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || isNullishLiteralString(trimmed)) return null;
  return trimmed;
}

/** Normaliza un campo textual para inicializar inputs y textareas controlados (nunca devuelve "null"). */
export function normalizeTextForInput(value: unknown): string {
  return normalizeOptionalText(value) ?? "";
}

/** Normaliza un campo textual no nulo en esquema (como `description` o `specs` en texto libre). */
export function normalizeRequiredText(value: unknown, fallback = ""): string {
  return normalizeOptionalText(value) ?? fallback;
}

/**
 * Normaliza un número opcional preservando el `0` legítimo y descartando `null`, `undefined`,
 * `""`, `NaN`, `Infinity` y literales residuales `"null"` / `"undefined"` / `"NaN"`.
 */
export function normalizeOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || isNullishLiteralString(trimmed) || trimmed.toLowerCase() === "nan") {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Formatea un número opcional para un `<input>` controlado.
 * Conserva `"0"` para cero real y devuelve `""` para `null`, `undefined`, `NaN` o `"null"`.
 */
export function formatOptionalNumberForInput(value: unknown): string {
  const parsed = normalizeOptionalNumber(value);
  return parsed === null ? "" : String(parsed);
}

/**
 * Formatea un número obligatorio con valor de respaldo seguro para `<input>`.
 * Conserva `0` cuando es válido y nunca devuelve `"null"`, `"undefined"` ni `"NaN"`.
 */
export function formatNumberWithFallbackForInput(value: unknown, fallback: number): string {
  const parsed = normalizeOptionalNumber(value);
  return String(parsed === null ? fallback : parsed);
}

/** Normaliza un número positivo con respaldo (usado en dimensiones y peso del empaque). */
export function normalizePositiveNumberWithDefault(value: unknown, fallback: number): number {
  const parsed = normalizeOptionalNumber(value);
  if (parsed === null || parsed <= 0) return fallback;
  return parsed;
}

/** Normaliza un booleano preservando explícitamente `false`. */
export function normalizeBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Valida que una referencia de imagen sea una URL http(s) o una ruta interna segura que inicie con `/`. */
export function isValidImageRef(value: string): boolean {
  return /^https?:\/\//i.test(value) || (value.startsWith("/") && !value.startsWith("//"));
}

/** Valida que una cadena sea una URL externa válida con protocolo `http:` o `https:`. */
export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Normaliza una referencia opcional de imagen.
 * Con `strict: true` (catálogo público y previsualización) descarta también cadenas que no sean una URL/ruta válida.
 */
export function normalizeOptionalImageRef(
  value: unknown,
  options?: { strict?: boolean },
): string | null {
  const clean = normalizeOptionalText(value);
  if (!clean) return null;
  if (options?.strict && !isValidImageRef(clean)) return null;
  return clean;
}

/**
 * Normaliza una URL externa opcional (p. ej. `supplier_url`).
 * Con `strict: true` descarta valores que no correspondan a una URL `http(s)` válida.
 */
export function normalizeOptionalExternalUrl(
  value: unknown,
  options?: { strict?: boolean },
): string | null {
  const clean = normalizeOptionalText(value);
  if (!clean) return null;
  if (options?.strict && !isValidHttpUrl(clean)) return null;
  return clean;
}

/**
 * Normaliza una URL externa de video opcional.
 * Con `strict: true` valida además que pertenezca a YouTube, TikTok, Facebook, Instagram o Vimeo.
 */
export function normalizeOptionalVideoUrl(
  value: unknown,
  options?: { strict?: boolean },
): string | null {
  const clean = normalizeOptionalText(value);
  if (!clean) return null;
  if (options?.strict && !isSupportedExternalVideoUrl(clean)) return null;
  return clean;
}

/**
 * Normaliza una galería de imágenes desde arreglo JSONB, texto multilínea/separado por comas o nulo.
 * Descarta elementos `null`, `undefined`, vacíos, `"null"`, `"undefined"`, deduplica y respeta el límite máximo.
 */
export function normalizeProductGallery(
  value: unknown,
  options?: { strict?: boolean; max?: number },
): string[] {
  const max = options?.max ?? 12;
  const strict = options?.strict ?? false;
  let candidates: unknown[] = [];

  if (Array.isArray(value)) {
    candidates = value;
  } else if (typeof value === "string") {
    const clean = normalizeOptionalText(value);
    if (!clean) return [];
    if (clean.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(clean);
        if (Array.isArray(parsed)) {
          candidates = parsed;
        } else {
          return [];
        }
      } catch {
        candidates = clean.split(/[\n,]/);
      }
    } else {
      candidates = clean.split(/[\n,]/);
    }
  } else {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of candidates) {
    const ref = normalizeOptionalImageRef(item, { strict });
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    normalized.push(ref);
    if (normalized.length >= max) break;
  }
  return normalized;
}

/** Convierte una galería normalizada a texto multilínea seguro para el `<Textarea>` del formulario. */
export function formatGalleryForInput(value: unknown, options?: { strict?: boolean }): string {
  return normalizeProductGallery(value, options).join("\n");
}

/**
 * Convierte especificaciones (texto libre o arreglo heredado `{ label, value }`) en texto limpio
 * para el formulario, eliminando valores `null`, `undefined`, `"null"` y `"undefined"`.
 */
export function normalizeProductSpecsForInput(specs: unknown): string {
  if (typeof specs === "string") {
    return normalizeRequiredText(specs, "");
  }
  if (Array.isArray(specs)) {
    return specs
      .map((entry) => {
        if (!entry || typeof entry !== "object" || !("label" in entry) || !("value" in entry)) {
          return "";
        }
        const label = normalizeOptionalText((entry as { label: unknown }).label);
        const value = normalizeOptionalText((entry as { value: unknown }).value);
        if (!label || !value) return "";
        return `${label}: ${value}`;
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Construye las especificaciones normalizadas para el catálogo público,
 * omitiendo cualquier componente o renglón con valores `null`, `undefined`, `"null"` o vacíos.
 */
export function normalizeProductSpecsForPublic(
  specs: unknown,
  components: ReadonlyArray<readonly [string, unknown]>,
): string | ProductSpecEntry[] {
  const componentSpecs: ProductSpecEntry[] = [];
  for (const [label, rawValue] of components) {
    const value = normalizeOptionalText(rawValue);
    if (value) {
      componentSpecs.push({ label, value });
    }
  }

  if (typeof specs === "string") {
    const cleanSpecs = normalizeOptionalText(specs);
    if (cleanSpecs) {
      const componentText = componentSpecs.map((s) => `${s.label}: ${s.value}`).join("\n");
      return [componentText, cleanSpecs].filter(Boolean).join("\n\n");
    }
    return componentSpecs;
  }

  if (Array.isArray(specs)) {
    const arraySpecs: ProductSpecEntry[] = [];
    for (const entry of specs) {
      if (!entry || typeof entry !== "object" || !("label" in entry) || !("value" in entry)) {
        continue;
      }
      const label = normalizeOptionalText((entry as { label: unknown }).label);
      const value = normalizeOptionalText((entry as { value: unknown }).value);
      if (label && value) {
        arraySpecs.push({ label, value });
      }
    }
    return [...componentSpecs, ...arraySpecs];
  }

  return componentSpecs;
}

export type PublicCatalogProductRow = {
  slug: string;
  name: string;
  sku: string | null;
  image_url: string | null;
  gallery?: unknown;
  video_url?: string | null;
  price: number | string;
  old_price: number | string | null;
  stock: number | string | null;
  inventory_mode?: string | null;
  rating: number | string | null;
  badge: string | null;
  description?: string | null;
  processor?: string | null;
  ram?: string | null;
  storage?: string | null;
  motherboard?: string | null;
  pc_case?: string | null;
  power_supply?: string | null;
  graphics_card?: string | null;
  operating_system?: string | null;
  warranty?: string | null;
  extras?: string | null;
  specs?: unknown;
  is_featured?: boolean;
  is_offer?: boolean;
  free_shipping?: boolean;
  categories: { slug: string; name: string } | null;
  brands: { name: string } | null;
};

export type NormalizedCatalogProduct = {
  slug: string;
  name: string;
  brand: string;
  category: string;
  categoryName: string;
  sku?: string | undefined;
  price: number;
  oldPrice?: number | undefined;
  stock: number;
  inventoryMode?: string | undefined;
  rating: number;
  specs: string | ProductSpecEntry[];
  description: string;
  badge?: string | undefined;
  isOffer?: boolean | undefined;
  freeShipping?: boolean | undefined;
  processor?: string | undefined;
  ram?: string | undefined;
  storage?: string | undefined;
  imageUrl?: string | undefined;
  gallery: string[];
  videoUrl?: string | undefined;
};

/**
 * Mapea y sanitiza una fila de Supabase para el catálogo público:
 * oculta campos opcionales vacíos/nulos/residuales ("null"), evita imágenes rotas,
 * descarta enlaces de video inválidos y preserva 0 y false.
 */
export function mapCatalogProductRow(row: PublicCatalogProductRow): NormalizedCatalogProduct {
  const parsedPrice = normalizeOptionalNumber(row.price);
  const safePrice = parsedPrice !== null && parsedPrice >= 0 ? parsedPrice : 0;
  const parsedOldPrice = normalizeOptionalNumber(row.old_price);
  const safeOldPrice = parsedOldPrice !== null && parsedOldPrice >= 0 ? parsedOldPrice : undefined;
  const parsedStock = normalizeOptionalNumber(row.stock);
  const safeStock =
    parsedStock !== null && Number.isInteger(parsedStock) && parsedStock >= 0 ? parsedStock : 0;
  const parsedRating = normalizeOptionalNumber(row.rating);
  const safeRating = parsedRating !== null && parsedRating >= 0 ? parsedRating : 0;
  const imageUrl = normalizeOptionalImageRef(row.image_url, { strict: true }) ?? undefined;
  const gallery = normalizeProductGallery(row.gallery, { strict: true }).filter(
    (ref) => ref !== imageUrl,
  );

  return {
    slug: normalizeRequiredText(row.slug, ""),
    name: normalizeRequiredText(row.name, ""),
    brand: normalizeOptionalText(row.brands?.name) ?? "Genérico",
    category: normalizeRequiredText(row.categories?.slug, ""),
    categoryName: normalizeRequiredText(row.categories?.name, ""),
    sku: normalizeOptionalText(row.sku) ?? undefined,
    imageUrl,
    gallery,
    videoUrl: normalizeOptionalVideoUrl(row.video_url, { strict: true }) ?? undefined,
    price: safePrice,
    oldPrice: safeOldPrice,
    stock: safeStock,
    inventoryMode: normalizeOptionalText(row.inventory_mode) ?? undefined,
    rating: safeRating,
    badge: normalizeOptionalText(row.badge) ?? undefined,
    isOffer: normalizeBoolean(row.is_offer, false),
    freeShipping: normalizeBoolean(row.free_shipping, false),
    description: normalizeRequiredText(row.description, ""),
    processor: normalizeOptionalText(row.processor) ?? undefined,
    ram: normalizeOptionalText(row.ram) ?? undefined,
    storage: normalizeOptionalText(row.storage) ?? undefined,
    specs: normalizeProductSpecsForPublic(row.specs, [
      ["Procesador", row.processor],
      ["RAM", row.ram],
      ["Almacenamiento", row.storage],
      ["Tarjeta madre", row.motherboard],
      ["Gabinete", row.pc_case],
      ["Fuente de poder", row.power_supply],
      ["Tarjeta de video", row.graphics_card],
      ["Sistema", row.operating_system],
      ["Garantía", row.warranty],
      ["Otros", row.extras],
    ]),
  };
}
