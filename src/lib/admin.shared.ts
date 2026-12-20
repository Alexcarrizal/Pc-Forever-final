import { z } from "zod";
import {
  INVENTORY_MODES,
  resolveInventoryMode,
  type InventoryMode,
} from "@/lib/product-availability";
import {
  formatGalleryForInput,
  formatNumberWithFallbackForInput,
  formatOptionalNumberForInput,
  normalizeBoolean,
  normalizeOptionalImageRef,
  normalizeOptionalNumber,
  normalizeOptionalText,
  normalizeOptionalVideoUrl,
  normalizePositiveNumberWithDefault,
  normalizeProductGallery,
  normalizeProductSpecsForInput,
  normalizeRequiredText,
  normalizeTextForInput,
} from "@/lib/product-normalization";
import { isSupportedExternalVideoUrl } from "@/lib/video-embed";

export {
  formatGalleryForInput,
  formatNumberWithFallbackForInput,
  formatOptionalNumberForInput,
  isValidHttpUrl,
  isValidImageRef,
  normalizeOptionalExternalUrl,
  normalizeOptionalImageRef,
  normalizeOptionalNumber,
  normalizeOptionalText,
  normalizeOptionalVideoUrl,
  normalizeProductGallery,
  normalizeProductSpecsForInput,
  normalizeTextForInput,
} from "@/lib/product-normalization";

export const ADMIN_INVENTORY_MODE_OPTIONS: ReadonlyArray<{
  value: InventoryMode;
  label: string;
  description: string;
}> = [
  {
    value: "tracked",
    label: "Controlar existencias",
    description:
      "Descuenta unidades reales al confirmar pedidos pagados. Con 0 unidades el producto aparece como Agotado.",
  },
  {
    value: "backorder",
    label: "Disponible bajo pedido",
    description:
      "Se muestra como Sobre pedido y se coordina con proveedor sin descontar existencias.",
  },
  {
    value: "untracked",
    label: "Sin control de inventario",
    description:
      "Disponible comercialmente sin llevar conteo de existencias ni descontar stock.",
  },
];

const MAX_ADMIN_STOCK = 999_999;

export function parseAdminStockInput(
  raw: string,
): { valid: true; value: number } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: "Captura una cantidad disponible entera mayor o igual a 0.",
    };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      error: "La cantidad disponible debe ser un número entero no negativo (0, 1, 2…).",
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_ADMIN_STOCK) {
    return {
      valid: false,
      error: `La cantidad disponible debe estar entre 0 y ${MAX_ADMIN_STOCK.toLocaleString("es-MX")}.`,
    };
  }
  return { valid: true, value: parsed };
}

export function resolveAdminProductInventoryPayload(input: {
  inventory_mode: InventoryMode;
  stock: string;
}):
  | { ok: true; inventory_mode: InventoryMode; stock: number }
  | { ok: false; error: string } {
  if (input.inventory_mode === "tracked") {
    const parsed = parseAdminStockInput(input.stock);
    if (!parsed.valid) {
      return { ok: false, error: parsed.error };
    }
    return { ok: true, inventory_mode: "tracked", stock: parsed.value };
  }

  const parsed = parseAdminStockInput(input.stock);
  return {
    ok: true,
    inventory_mode: input.inventory_mode,
    stock: parsed.valid ? parsed.value : 0,
  };
}

/**
 * Atributos HTML estándar y de exclusión para gestores de contraseñas en campos
 * administrativos de catálogo que nunca deben autocompletarse con credenciales.
 */
export const NO_CREDENTIAL_AUTOFILL_PROPS = {
  autoComplete: "off",
  "data-lpignore": "true",
  "data-1p-ignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
} as const;

export const INVALID_EXTERNAL_VIDEO_URL_MESSAGE =
  "El enlace de video debe ser de YouTube, TikTok, Facebook, Instagram o Vimeo";

/** Normaliza el valor de video almacenado en base de datos para inicializar el formulario. */
export function normalizeProductVideoUrl(value: string | null | undefined): string {
  return normalizeOptionalVideoUrl(value) ?? "";
}

/** Convierte el valor del campo de video a formato persistible (`null` si queda vacío o nulo residual). */
export function resolveProductVideoUrlForSave(value: string): string | null {
  return normalizeOptionalVideoUrl(value);
}

/** Valida el enlace de video opcional (YouTube, TikTok, Facebook, Instagram o Vimeo). */
export function validateOptionalProductVideoUrl(
  value: string,
): { valid: true; normalized: string | null } | { valid: false; error: string } {
  const normalized = resolveProductVideoUrlForSave(value);
  if (normalized === null) {
    return { valid: true, normalized: null };
  }
  if (!isSupportedExternalVideoUrl(normalized)) {
    return { valid: false, error: INVALID_EXTERNAL_VIDEO_URL_MESSAGE };
  }
  return { valid: true, normalized };
}

export function slugifyProductName(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type AdminProduct = {
  id: string;
  slug: string;
  name: string;
  sku: string | null;
  category_id: string;
  brand_id: string | null;
  price: number;
  old_price: number | null;
  stock: number;
  inventory_mode: InventoryMode;
  badge: string | null;
  description: string;
  processor: string | null;
  ram: string | null;
  storage: string | null;
  motherboard: string | null;
  pc_case: string | null;
  power_supply: string | null;
  graphics_card: string | null;
  operating_system: string | null;
  warranty: string | null;
  extras: string | null;
  image_url: string | null;
  gallery: string[];
  video_url: string | null;
  weight_kg: number;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  is_active: boolean;
  is_featured: boolean;
  is_offer: boolean;
  free_shipping: boolean;
  specs: string;
};

export type AdminProductFormState = {
  id?: string;
  cost_price: string;
  cost_currency: "MXN" | "USD";
  cost_amount: string;
  exchange_rate: string;
  add_iva: boolean;
  margin_manual: boolean;
  price_manual: boolean;
  target_margin: string;
  supplier_url: string;
  slug: string;
  name: string;
  sku: string;
  category_id: string;
  brand_id: string;
  price: string;
  old_price: string;
  stock: string;
  inventory_mode: InventoryMode;
  badge: string;
  description: string;
  processor: string;
  ram: string;
  storage: string;
  motherboard: string;
  pc_case: string;
  power_supply: string;
  graphics_card: string;
  operating_system: string;
  warranty: string;
  extras: string;
  image_url: string;
  gallery: string;
  video_url: string;
  weight_kg: string;
  length_cm: string;
  width_cm: string;
  height_cm: string;
  specs: string;
  is_featured: boolean;
  is_active: boolean;
  is_offer: boolean;
  free_shipping: boolean;
};

export type AdminProductCostLike = {
  cost_price?: number | string | null;
  cost_currency?: "MXN" | "USD" | string | null;
  cost_amount?: number | string | null;
  exchange_rate?: number | string | null;
  add_iva?: boolean | null;
  margin_manual?: boolean | null;
  price_manual?: boolean | null;
  target_margin?: number | string | null;
  supplier_url?: string | null;
};

export const EMPTY_ADMIN_PRODUCT_FORM: AdminProductFormState = {
  slug: "",
  name: "",
  sku: "",
  category_id: "",
  brand_id: "",
  price: "0",
  old_price: "",
  stock: "0",
  inventory_mode: "backorder",
  badge: "",
  description: "",
  processor: "",
  ram: "",
  storage: "",
  motherboard: "",
  pc_case: "",
  power_supply: "",
  graphics_card: "",
  operating_system: "",
  warranty: "",
  extras: "",
  image_url: "",
  gallery: "",
  video_url: "",
  weight_kg: "1",
  length_cm: "30",
  width_cm: "30",
  height_cm: "30",
  specs: "",
  cost_price: "",
  cost_currency: "MXN",
  cost_amount: "",
  exchange_rate: "",
  add_iva: false,
  margin_manual: false,
  price_manual: false,
  target_margin: "",
  supplier_url: "",
  is_featured: false,
  is_active: true,
  is_offer: false,
  free_shipping: false,
};

/** Normaliza los costos privados de un producto para inicializar la sección de precios sin "null" ni "NaN". */
export function normalizeProductCostForForm(cost: AdminProductCostLike | undefined) {
  const marginManual = normalizeBoolean(cost?.margin_manual, false);
  const resolvedAmount =
    normalizeOptionalNumber(cost?.cost_amount) ?? normalizeOptionalNumber(cost?.cost_price);
  return {
    cost_price: formatOptionalNumberForInput(cost?.cost_price),
    cost_currency: (cost?.cost_currency === "USD" ? "USD" : "MXN") as "MXN" | "USD",
    cost_amount: formatOptionalNumberForInput(resolvedAmount),
    exchange_rate: formatOptionalNumberForInput(cost?.exchange_rate),
    add_iva: normalizeBoolean(cost?.add_iva, false),
    margin_manual: marginManual,
    price_manual: normalizeBoolean(cost?.price_manual, false),
    target_margin: marginManual ? formatOptionalNumberForInput(cost?.target_margin) : "",
    supplier_url: normalizeTextForInput(cost?.supplier_url),
  };
}

export function normalizeAdminProductRow<
  T extends {
    id?: unknown;
    slug?: unknown;
    name?: unknown;
    sku?: unknown;
    category_id?: unknown;
    brand_id?: unknown;
    price: number | string | null | undefined;
    old_price: number | string | null | undefined;
    stock?: number | string | null | undefined;
    inventory_mode?: string | null | undefined;
    badge?: unknown;
    description?: unknown;
    processor?: unknown;
    ram?: unknown;
    storage?: unknown;
    motherboard?: unknown;
    pc_case?: unknown;
    power_supply?: unknown;
    graphics_card?: unknown;
    operating_system?: unknown;
    warranty?: unknown;
    extras?: unknown;
    image_url?: unknown;
    gallery?: unknown;
    video_url?: unknown;
    weight_kg?: unknown;
    length_cm?: unknown;
    width_cm?: unknown;
    height_cm?: unknown;
    is_active?: unknown;
    is_featured?: unknown;
    is_offer?: unknown;
    free_shipping?: unknown;
    specs?: unknown;
  },
>(row: T): AdminProduct {
  const parsedStock = normalizeOptionalNumber(row.stock);
  const safeStock =
    parsedStock !== null && Number.isInteger(parsedStock) && parsedStock >= 0 ? parsedStock : 0;
  const parsedPrice = normalizeOptionalNumber(row.price);
  const safePrice = parsedPrice !== null && parsedPrice >= 0 ? parsedPrice : 0;
  const parsedOldPrice = normalizeOptionalNumber(row.old_price);
  const safeOldPrice = parsedOldPrice !== null && parsedOldPrice >= 0 ? parsedOldPrice : null;

  return {
    ...row,
    id: normalizeRequiredText(row.id, ""),
    slug: normalizeRequiredText(row.slug, ""),
    name: normalizeRequiredText(row.name, ""),
    sku: normalizeOptionalText(row.sku),
    category_id: normalizeRequiredText(row.category_id, ""),
    brand_id: normalizeOptionalText(row.brand_id),
    price: safePrice,
    old_price: safeOldPrice,
    stock: safeStock,
    inventory_mode: resolveInventoryMode(normalizeOptionalText(row.inventory_mode), safeStock),
    badge: normalizeOptionalText(row.badge),
    description: normalizeRequiredText(row.description, ""),
    processor: normalizeOptionalText(row.processor),
    ram: normalizeOptionalText(row.ram),
    storage: normalizeOptionalText(row.storage),
    motherboard: normalizeOptionalText(row.motherboard),
    pc_case: normalizeOptionalText(row.pc_case),
    power_supply: normalizeOptionalText(row.power_supply),
    graphics_card: normalizeOptionalText(row.graphics_card),
    operating_system: normalizeOptionalText(row.operating_system),
    warranty: normalizeOptionalText(row.warranty),
    extras: normalizeOptionalText(row.extras),
    image_url: normalizeOptionalImageRef(row.image_url),
    gallery: normalizeProductGallery(row.gallery),
    video_url: normalizeOptionalVideoUrl(row.video_url),
    weight_kg: normalizePositiveNumberWithDefault(row.weight_kg, 1),
    length_cm: normalizePositiveNumberWithDefault(row.length_cm, 30),
    width_cm: normalizePositiveNumberWithDefault(row.width_cm, 30),
    height_cm: normalizePositiveNumberWithDefault(row.height_cm, 30),
    is_active: normalizeBoolean(row.is_active, true),
    is_featured: normalizeBoolean(row.is_featured, false),
    is_offer: normalizeBoolean(row.is_offer, false),
    free_shipping: normalizeBoolean(row.free_shipping, false),
    specs: normalizeProductSpecsForInput(row.specs),
  } as unknown as AdminProduct;
}

/** Construye el estado de formulario de edición normalizando todos los campos opcionales y numéricos. */
export function buildAdminProductFormState(
  product: AdminProduct,
  cost?: AdminProductCostLike,
): AdminProductFormState {
  const normalized = normalizeAdminProductRow(product);
  return {
    ...(normalized.id ? { id: normalized.id } : {}),
    slug: normalized.slug,
    name: normalized.name,
    sku: normalizeTextForInput(normalized.sku),
    category_id: normalized.category_id,
    brand_id: normalizeTextForInput(normalized.brand_id),
    price: formatNumberWithFallbackForInput(normalized.price, 0),
    old_price: formatOptionalNumberForInput(normalized.old_price),
    stock: formatNumberWithFallbackForInput(normalized.stock, 0),
    inventory_mode: normalized.inventory_mode,
    badge: normalizeTextForInput(normalized.badge),
    description: normalizeRequiredText(normalized.description, ""),
    processor: normalizeTextForInput(normalized.processor),
    ram: normalizeTextForInput(normalized.ram),
    storage: normalizeTextForInput(normalized.storage),
    motherboard: normalizeTextForInput(normalized.motherboard),
    pc_case: normalizeTextForInput(normalized.pc_case),
    power_supply: normalizeTextForInput(normalized.power_supply),
    graphics_card: normalizeTextForInput(normalized.graphics_card),
    operating_system: normalizeTextForInput(normalized.operating_system),
    warranty: normalizeTextForInput(normalized.warranty),
    extras: normalizeTextForInput(normalized.extras),
    image_url: normalizeTextForInput(normalized.image_url),
    gallery: formatGalleryForInput(normalized.gallery),
    video_url: normalizeProductVideoUrl(normalized.video_url),
    weight_kg: formatNumberWithFallbackForInput(normalized.weight_kg, 1),
    length_cm: formatNumberWithFallbackForInput(normalized.length_cm, 30),
    width_cm: formatNumberWithFallbackForInput(normalized.width_cm, 30),
    height_cm: formatNumberWithFallbackForInput(normalized.height_cm, 30),
    specs: normalizeProductSpecsForInput(normalized.specs),
    ...normalizeProductCostForForm(cost),
    is_featured: normalizeBoolean(normalized.is_featured, false),
    is_active: normalizeBoolean(normalized.is_active, true),
    is_offer: normalizeBoolean(normalized.is_offer, false),
    free_shipping: normalizeBoolean(normalized.free_shipping, false),
  };
}

/** Construye una copia limpia lista para duplicar un producto sin heredar `id`, `sku` ni textos `"null"`. */
export function buildClonedProductFormState(
  product: AdminProduct,
  existingSlugs: Iterable<string>,
  cost?: AdminProductCostLike,
): AdminProductFormState {
  const taken = new Set(existingSlugs);
  const base = slugifyProductName(`${product.slug}-copia`) || "producto-copia";
  let slug = base;
  let suffix = 2;
  while (taken.has(slug)) {
    slug = `${base}-${suffix++}`;
  }
  const { id: _id, ...rest } = buildAdminProductFormState(product, cost);
  return {
    ...rest,
    slug,
    name: `${normalizeRequiredText(product.name, "Producto")} (copia)`,
    sku: "",
  };
}

/** Construye el payload limpio para `saveAdminProduct`, preservando `0`, `false` y convirtiendo vacíos en `null`/`""`/`[]`. */
export function buildAdminProductSavePayload(form: AdminProductFormState): {
  ok: true;
  payload: ProductInput;
} | {
  ok: false;
  error: string;
} {
  const inventory = resolveAdminProductInventoryPayload({
    inventory_mode: form.inventory_mode,
    stock: form.stock,
  });
  if (!inventory.ok) {
    return { ok: false, error: inventory.error };
  }

  const videoCheck = validateOptionalProductVideoUrl(form.video_url);
  if (!videoCheck.valid) {
    return { ok: false, error: videoCheck.error };
  }

  const parsedPrice = normalizeOptionalNumber(form.price);
  const parsedOldPrice = normalizeOptionalNumber(form.old_price);
  const cleanName = normalizeRequiredText(form.name, "");
  const cleanSlug = normalizeOptionalText(form.slug) ?? slugifyProductName(cleanName);

  return {
    ok: true,
    payload: {
      ...(form.id ? { id: form.id } : {}),
      slug: cleanSlug,
      name: cleanName,
      sku: normalizeOptionalText(form.sku),
      category_id: normalizeRequiredText(form.category_id, ""),
      brand_id: normalizeOptionalText(form.brand_id),
      price: parsedPrice !== null && parsedPrice >= 0 ? parsedPrice : 0,
      old_price: parsedOldPrice,
      stock: inventory.stock,
      inventory_mode: inventory.inventory_mode,
      badge: normalizeOptionalText(form.badge),
      description: normalizeRequiredText(form.description, ""),
      processor: normalizeOptionalText(form.processor),
      ram: normalizeOptionalText(form.ram),
      storage: normalizeOptionalText(form.storage),
      motherboard: normalizeOptionalText(form.motherboard),
      pc_case: normalizeOptionalText(form.pc_case),
      power_supply: normalizeOptionalText(form.power_supply),
      graphics_card: normalizeOptionalText(form.graphics_card),
      operating_system: normalizeOptionalText(form.operating_system),
      warranty: normalizeOptionalText(form.warranty),
      extras: normalizeOptionalText(form.extras),
      image_url: normalizeOptionalImageRef(form.image_url),
      gallery: normalizeProductGallery(form.gallery),
      video_url: videoCheck.normalized,
      weight_kg: normalizePositiveNumberWithDefault(form.weight_kg, 1),
      length_cm: normalizePositiveNumberWithDefault(form.length_cm, 30),
      width_cm: normalizePositiveNumberWithDefault(form.width_cm, 30),
      height_cm: normalizePositiveNumberWithDefault(form.height_cm, 30),
      specs: normalizeProductSpecsForInput(form.specs),
      is_featured: normalizeBoolean(form.is_featured, false),
      is_active: normalizeBoolean(form.is_active, true),
      is_offer: normalizeBoolean(form.is_offer, false),
      free_shipping: normalizeBoolean(form.free_shipping, false),
    },
  };
}

export type AdminBanner = {
  id: string;
  title: string;
  subtitle: string | null;
  image_url: string | null;
  link_url: string | null;
  cta_label: string | null;
  sort_order: number;
  is_active: boolean;
};

export type AdminCategory = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sort_order: number;
  parent_id: string | null;
};

export const productUpdateSchema = z.object({
  id: z.string().uuid(),
  price: z.number().min(0).max(9_999_999),
  old_price: z.number().min(0).max(9_999_999).nullable(),
  stock: z.number().int().min(0).max(MAX_ADMIN_STOCK).optional(),
  inventory_mode: z.enum(INVENTORY_MODES).optional(),
  is_active: z.boolean(),
});

const slugField = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Usa minúsculas y guiones");

/** Acepta una URL http(s) completa o una ruta interna (/api/public/img/archivo.jpg), nunca // ni javascript:. */
const imageRef = z
  .string()
  .max(2000)
  .refine(
    (v) => /^https?:\/\//i.test(v) || (v.startsWith("/") && !v.startsWith("//")),
    "URL o ruta inválida",
  );

/** Acepta únicamente destinos http(s) o rutas internas seguras que inicien con / (sin // ni javascript:). */
const safeLinkRef = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (v) => v === "" || /^https?:\/\//i.test(v) || (v.startsWith("/") && !v.startsWith("//")),
    "El enlace debe ser una URL http(s) o una ruta interna que inicie con /",
  )
  .transform((v) => (v === "" ? null : v));

/** Acepta únicamente enlaces externos de YouTube, TikTok, Facebook, Instagram o Vimeo. */
const externalVideoRef = z
  .string()
  .max(2000)
  .refine(
    (v) => isSupportedExternalVideoUrl(v),
    "Usa un enlace válido de YouTube, TikTok, Facebook, Instagram o Vimeo",
  );

const nullableCleanText = (maxLen: number) =>
  z.preprocess(
    (val) => (val === undefined ? null : normalizeOptionalText(val)),
    z.string().max(maxLen).nullable(),
  );

const nullableCleanUuid = z.preprocess(
  (val) => (val === undefined ? null : normalizeOptionalText(val)),
  z.string().uuid().nullable(),
);

const nullableCleanImageRef = z.preprocess(
  (val) => (val === undefined ? null : normalizeOptionalImageRef(val)),
  imageRef.nullable(),
);

const nullableCleanVideoRef = z.preprocess(
  (val) => (val === undefined ? null : normalizeOptionalVideoUrl(val)),
  externalVideoRef.nullable(),
);

const cleanGalleryField = z.preprocess(
  (val) => (val === undefined ? [] : normalizeProductGallery(val)),
  z.array(imageRef).max(12),
);

const cleanRequiredText = (maxLen: number, message?: string) =>
  z.preprocess(
    (val) => (val === undefined ? "" : normalizeRequiredText(val, "")),
    message ? z.string().max(maxLen, message) : z.string().max(maxLen),
  );

const cleanSpecsField = z.preprocess(
  (val) => (val === undefined ? "" : normalizeProductSpecsForInput(val)),
  z.string().max(20000, "máximo 20,000 caracteres"),
);

const nullableCleanNumber = (minVal: number, maxVal: number) =>
  z.preprocess(
    (val) => {
      if (val === null || val === undefined || val === "") return null;
      if (typeof val === "string") {
        const clean = normalizeOptionalText(val);
        if (clean === null || clean.toLowerCase() === "nan") return null;
        return Number(clean);
      }
      return val;
    },
    z.number().finite().min(minVal).max(maxVal).nullable(),
  );

export const productSchema = z.object({
  id: z.string().uuid().optional(),
  slug: slugField,
  name: z.string().trim().min(1).max(160),
  sku: nullableCleanText(60).default(null),
  category_id: z.string().uuid(),
  brand_id: nullableCleanUuid.default(null),
  price: z.number().finite().min(0).max(9_999_999),
  old_price: nullableCleanNumber(0, 9_999_999).default(null),
  stock: z.number().int().min(0).max(MAX_ADMIN_STOCK).optional().default(0),
  inventory_mode: z.enum(INVENTORY_MODES).optional().default("backorder"),
  badge: nullableCleanText(40).default(null),
  description: cleanRequiredText(20000).default(""),
  processor: nullableCleanText(500).default(null),
  ram: nullableCleanText(500).default(null),
  storage: nullableCleanText(500).default(null),
  motherboard: nullableCleanText(500).default(null),
  pc_case: nullableCleanText(500).default(null),
  power_supply: nullableCleanText(500).default(null),
  graphics_card: nullableCleanText(500).default(null),
  operating_system: nullableCleanText(500).default(null),
  warranty: nullableCleanText(500).default(null),
  extras: nullableCleanText(5000).default(null),
  image_url: nullableCleanImageRef.default(null),
  gallery: cleanGalleryField.default([]),
  video_url: nullableCleanVideoRef.default(null),
  weight_kg: z.number().finite().min(0.1).max(200).default(1),
  length_cm: z.number().finite().min(1).max(300).default(30),
  width_cm: z.number().finite().min(1).max(300).default(30),
  height_cm: z.number().finite().min(1).max(300).default(30),
  specs: cleanSpecsField.default(""),
  is_featured: z.boolean(),
  is_active: z.boolean(),
  is_offer: z.boolean().default(false),
  free_shipping: z.boolean().default(false),
});

export type ProductInput = z.infer<typeof productSchema>;

export const categorySchema = z.object({
  id: z.string().uuid().optional(),
  slug: slugField,
  name: z.string().min(1).max(120),
  description: z.string().max(600).nullable(),
  sort_order: z.number().int().min(0).max(999),
  parent_id: z.string().uuid().nullable().default(null),
});

export type CategoryInput = z.infer<typeof categorySchema>;

export const idSchema = z.object({ id: z.string().uuid() });

export type AdminBrand = { id: string; slug: string; name: string };

export const brandSchema = z.object({
  id: z.string().uuid().optional(),
  slug: slugField,
  name: z.string().min(1).max(120),
});

export type BrandInput = z.infer<typeof brandSchema>;

export const bannerSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(240).nullable(),
  image_url: imageRef.nullable(),
  link_url: safeLinkRef.nullable(),
  cta_label: z.string().max(60).nullable(),
  sort_order: z.number().int().min(0).max(999),
  is_active: z.boolean(),
});

export const bannerIdSchema = z.object({ id: z.string().uuid() });

export type BannerInput = z.infer<typeof bannerSchema>;

/** Verifica el rol admin del usuario autenticado usando su propio cliente (RLS aplica). */
export async function assertAdmin(context: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  userId: string;
}) {
  const { data, error } = await context.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", context.userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Forbidden");
}

export type AdminService = {
  id: string;
  slug: string;
  name: string;
  description: string;
  price: string;
  sort_order: number;
  is_active: boolean;
};

export const serviceSchema = z.object({
  id: z.string().uuid().optional(),
  slug: slugField,
  name: z.string().min(1).max(120),
  description: z.string().max(600).default(""),
  price: z.string().max(80).default(""),
  sort_order: z.number().int().min(0).max(999),
  is_active: z.boolean(),
});

export type ServiceInput = z.infer<typeof serviceSchema>;

/**
 * Categoría con la que abre el formulario de producto nuevo: la que está
 * filtrada en el catálogo, y si no hay filtro (o ya no existe) la primera.
 */
export function defaultNewProductCategory(
  activeCategory: string | undefined,
  categories: { id: string }[],
): string {
  if (activeCategory && categories.some((c) => c.id === activeCategory)) return activeCategory;
  return categories[0]?.id ?? "";
}
