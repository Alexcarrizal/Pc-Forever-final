import {
  FINANCING_MSI_MONTHS,
  formatCurrencyMXN,
  type FinancingMsiMonths,
  type PublicFinancingOptions,
  type PublicMsiOption,
} from "@/lib/financing-public";
import {
  PAYMENT_OPTIONS,
  SHIPPING_OPTIONS,
  type PaymentMethod,
  type ShippingMethod,
} from "@/lib/checkout-options";
import { discounted, fromCents, toCents } from "@/lib/money";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  isInventoryMode,
  resolveProductAvailability,
  type InventoryMode,
  type ProductAvailabilityLabel,
  type ProductAvailabilityResult,
  type ProductAvailabilityTone,
} from "@/lib/product-availability";
import {
  isNullishLiteralString,
  normalizeBoolean,
  normalizeOptionalImageRef,
  normalizeOptionalNumber,
  normalizeOptionalText,
} from "@/lib/product-normalization";

export type CartItem = {
  slug: string;
  name: string;
  price: number;
  imageUrl?: string | undefined;
  qty: number;
  freeShipping?: boolean | undefined;
  stock?: number | undefined;
  inventoryMode?: InventoryMode | undefined;
};

export type CartProductLiveMeta = {
  slug: string;
  name: string;
  imageUrl: string | null;
  freeShipping: boolean;
  price: number;
  stock: number;
  inventoryMode: string | null;
  isActive: boolean;
};

/**
 * Preferencias no sensibles del carrito persistidas en localStorage.
 * Nunca incluye datos personales (nombre, correo, teléfono, dirección, CP)
 * ni credenciales o información de pago.
 */
export type CartCheckoutPreferences = {
  shipping: ShippingMethod;
  payment: PaymentMethod;
  msiMonths: FinancingMsiMonths | null;
};

export type CartBundleState = {
  items: CartItem[];
  shipping: ShippingMethod;
  payment: PaymentMethod;
  msiMonths: FinancingMsiMonths | null;
};

export const CART_ITEMS_STORAGE_KEY = "pcforever.cart.v1";
export const CART_PREFS_STORAGE_KEY = "pcforever.cart.preferences.v1";
export const MAX_CART_ITEM_QTY = 999;

export const DEFAULT_CART_PREFERENCES: CartCheckoutPreferences = {
  shipping: "convenir",
  payment: "convenir",
  msiMonths: null,
};

export const EMPTY_CART_BUNDLE: CartBundleState = {
  items: [],
  shipping: DEFAULT_CART_PREFERENCES.shipping,
  payment: DEFAULT_CART_PREFERENCES.payment,
  msiMonths: DEFAULT_CART_PREFERENCES.msiMonths,
};

const VALID_SHIPPING_METHODS = new Set<string>(SHIPPING_OPTIONS.map((o) => o.id));
const VALID_PAYMENT_METHODS = new Set<string>(PAYMENT_OPTIONS.map((o) => o.id));
const VALID_MSI_MONTHS = new Set<number>(FINANCING_MSI_MONTHS);

export function isValidShippingMethod(value: unknown): value is ShippingMethod {
  return typeof value === "string" && VALID_SHIPPING_METHODS.has(value);
}

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === "string" && VALID_PAYMENT_METHODS.has(value);
}

export function isValidMsiMonths(value: unknown): value is FinancingMsiMonths {
  return typeof value === "number" && Number.isInteger(value) && VALID_MSI_MONTHS.has(value);
}

/**
 * Devuelve el máximo físico permitido para un producto en carrito.
 * - `tracked` con stock entero >= 0: límite exacto igual a `stock`.
 * - `backorder` / `untracked` / desconocido: `null` (sin límite físico artificial).
 */
export function resolveMaxAllowedCartQty(input: {
  inventoryMode?: InventoryMode | string | null | undefined;
  stock?: number | null | undefined;
}): number | null {
  if (input.inventoryMode !== "tracked") return null;
  const parsedStock = normalizeOptionalNumber(input.stock);
  if (parsedStock === null || !Number.isInteger(parsedStock) || parsedStock < 0) {
    return 0;
  }
  return Math.min(parsedStock, MAX_CART_ITEM_QTY);
}

export function sanitizeCartItems(raw: unknown): CartItem[] {
  if (!Array.isArray(raw)) return [];
  const bySlug = new Map<string, CartItem>();

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const slug = normalizeOptionalText(item["slug"]);
    const name = normalizeOptionalText(item["name"]);
    const price = normalizeOptionalNumber(item["price"]);
    const rawQty = normalizeOptionalNumber(item["qty"]);
    const qty = rawQty !== null ? Math.floor(rawQty) : Number.NaN;
    if (!slug || !name || price === null || price < 0 || !Number.isInteger(qty) || qty < 1) {
      continue;
    }

    const imageUrl = normalizeOptionalImageRef(item["imageUrl"], { strict: true }) ?? undefined;
    const freeShipping =
      typeof item["freeShipping"] === "boolean" ? item["freeShipping"] : undefined;
    const inventoryMode = isInventoryMode(item["inventoryMode"])
      ? item["inventoryMode"]
      : undefined;
    const rawStock = normalizeOptionalNumber(item["stock"]);
    const stock =
      rawStock !== null && Number.isInteger(rawStock) && rawStock >= 0 ? rawStock : undefined;

    const maxAllowed = resolveMaxAllowedCartQty({ inventoryMode, stock });
    const clampedQty = Math.min(qty, MAX_CART_ITEM_QTY);
    const existing = bySlug.get(slug);
    const mergedQty = existing ? Math.min(existing.qty + clampedQty, MAX_CART_ITEM_QTY) : clampedQty;
    const finalQty =
      maxAllowed !== null && maxAllowed > 0 ? Math.min(mergedQty, maxAllowed) : mergedQty;

    bySlug.set(slug, {
      slug,
      name,
      price,
      qty: finalQty,
      ...(imageUrl ? { imageUrl } : {}),
      ...(freeShipping !== undefined ? { freeShipping } : {}),
      ...(stock !== undefined ? { stock } : {}),
      ...(inventoryMode ? { inventoryMode } : {}),
    });
  }

  return Array.from(bySlug.values());
}

export function parseStoredCartItems(rawJson: string | null | undefined): CartItem[] {
  if (!rawJson) return [];
  try {
    return sanitizeCartItems(JSON.parse(rawJson));
  } catch {
    return [];
  }
}

export function serializeCartItems(items: readonly CartItem[]): string {
  return JSON.stringify(sanitizeCartItems(items));
}

export function sanitizeCartPreferences(raw: unknown): CartCheckoutPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_CART_PREFERENCES };
  const obj = raw as Record<string, unknown>;
  return {
    shipping: isValidShippingMethod(obj["shipping"])
      ? obj["shipping"]
      : DEFAULT_CART_PREFERENCES.shipping,
    payment: isValidPaymentMethod(obj["payment"])
      ? obj["payment"]
      : DEFAULT_CART_PREFERENCES.payment,
    msiMonths: isValidMsiMonths(obj["msiMonths"]) ? obj["msiMonths"] : null,
  };
}

export function parseStoredCartPreferences(
  rawJson: string | null | undefined,
): CartCheckoutPreferences {
  if (!rawJson) return { ...DEFAULT_CART_PREFERENCES };
  try {
    return sanitizeCartPreferences(JSON.parse(rawJson));
  } catch {
    return { ...DEFAULT_CART_PREFERENCES };
  }
}

export function serializeCartPreferences(prefs: CartCheckoutPreferences): string {
  const safe = sanitizeCartPreferences(prefs);
  return JSON.stringify({
    shipping: safe.shipping,
    payment: safe.payment,
    msiMonths: safe.msiMonths,
  });
}

export type AddCartItemResult = {
  items: CartItem[];
  addedQty: number;
  cappedByStock: boolean;
  availableStock: number | null;
  rejectedUnavailable: boolean;
};

/**
 * Función pura e idempotente para agregar un producto al carrito.
 * - Un producto nuevo inicia exactamente con `qty` (por defecto 1).
 * - Un producto existente incrementa exactamente en `qty`.
 * - En modo `tracked`, respeta las existencias físicas disponibles y rechaza si `stock <= 0`.
 * - Normaliza la imagen con las reglas de Etapa 7A.3 y limpia imágenes previas si el producto ya no tiene una válida.
 */
export function addItemToCart(
  currentItems: readonly CartItem[],
  rawItem: Omit<CartItem, "qty">,
  rawQty = 1,
): AddCartItemResult {
  const slug = normalizeOptionalText(rawItem.slug);
  const name = normalizeOptionalText(rawItem.name);
  const price = normalizeOptionalNumber(rawItem.price);
  const parsedQty = normalizeOptionalNumber(rawQty);
  const qty = parsedQty !== null ? Math.floor(parsedQty) : 0;

  if (!slug || !name || price === null || price <= 0 || !Number.isInteger(qty) || qty < 1) {
    return {
      items: [...currentItems],
      addedQty: 0,
      cappedByStock: false,
      availableStock: null,
      rejectedUnavailable: true,
    };
  }

  const normalizedImage =
    normalizeOptionalImageRef(rawItem.imageUrl, { strict: true }) ?? undefined;
  const hasExplicitImageField = Object.prototype.hasOwnProperty.call(rawItem, "imageUrl");
  const normalizedMode = isInventoryMode(rawItem.inventoryMode)
    ? rawItem.inventoryMode
    : undefined;
  const parsedStock = normalizeOptionalNumber(rawItem.stock);
  const normalizedStock =
    parsedStock !== null && Number.isInteger(parsedStock) && parsedStock >= 0
      ? parsedStock
      : undefined;

  const found = currentItems.find((i) => i.slug === slug);
  const effectiveMode = normalizedMode ?? found?.inventoryMode;
  const effectiveStock = normalizedStock ?? found?.stock;
  const maxAllowed = resolveMaxAllowedCartQty({
    inventoryMode: effectiveMode,
    stock: effectiveStock,
  });

  if (maxAllowed !== null && maxAllowed <= 0) {
    return {
      items: [...currentItems],
      addedQty: 0,
      cappedByStock: true,
      availableStock: 0,
      rejectedUnavailable: true,
    };
  }

  const currentQty = found?.qty ?? 0;
  const requestedQty = currentQty + qty;
  const upperBound = maxAllowed !== null ? maxAllowed : MAX_CART_ITEM_QTY;
  const nextQty = Math.min(requestedQty, upperBound);
  const addedQty = Math.max(0, nextQty - currentQty);
  const cappedByStock = maxAllowed !== null && requestedQty > maxAllowed;

  const resolvedImage = hasExplicitImageField
    ? normalizedImage
    : normalizeOptionalImageRef(found?.imageUrl, { strict: true }) ?? undefined;
  const resolvedFreeShipping =
    typeof rawItem.freeShipping === "boolean" ? rawItem.freeShipping : found?.freeShipping;

  const updatedEntry: CartItem = {
    slug,
    name,
    price,
    qty: nextQty,
    ...(resolvedImage ? { imageUrl: resolvedImage } : {}),
    ...(resolvedFreeShipping !== undefined ? { freeShipping: resolvedFreeShipping } : {}),
    ...(effectiveStock !== undefined ? { stock: effectiveStock } : {}),
    ...(effectiveMode ? { inventoryMode: effectiveMode } : {}),
  };

  const nextItems = found
    ? currentItems.map((i) => (i.slug === slug ? updatedEntry : i))
    : [...currentItems, updatedEntry];

  return {
    items: nextItems,
    addedQty,
    cappedByStock,
    availableStock: maxAllowed,
    rejectedUnavailable: false,
  };
}

export type SetCartQtyResult = {
  items: CartItem[];
  cappedByStock: boolean;
  availableStock: number | null;
};

/**
 * Función pura para establecer la cantidad de un producto en el carrito.
 * - Cantidades <= 0 eliminan completamente el producto.
 * - En modo `tracked`, impide superar las existencias físicas disponibles.
 */
export function setCartItemQuantity(
  currentItems: readonly CartItem[],
  slug: string,
  rawQty: number,
  options?: { maxStock?: number | null | undefined },
): SetCartQtyResult {
  const parsedQty = normalizeOptionalNumber(rawQty);
  const qty = parsedQty !== null ? Math.floor(parsedQty) : 0;

  if (qty <= 0) {
    return {
      items: currentItems.filter((i) => i.slug !== slug),
      cappedByStock: false,
      availableStock: null,
    };
  }

  const target = currentItems.find((i) => i.slug === slug);
  if (!target) {
    return {
      items: [...currentItems],
      cappedByStock: false,
      availableStock: null,
    };
  }

  const explicitMax =
    options?.maxStock !== undefined && options?.maxStock !== null
      ? Math.max(0, Math.floor(options.maxStock))
      : null;
  const itemMax = resolveMaxAllowedCartQty({
    inventoryMode: target.inventoryMode,
    stock: target.stock,
  });
  const effectiveMax = explicitMax ?? itemMax;

  if (effectiveMax !== null && effectiveMax <= 0) {
    return {
      items: [...currentItems],
      cappedByStock: true,
      availableStock: 0,
    };
  }

  const upperBound = effectiveMax !== null ? Math.min(effectiveMax, MAX_CART_ITEM_QTY) : MAX_CART_ITEM_QTY;
  const nextQty = Math.min(qty, upperBound);
  const cappedByStock = effectiveMax !== null && qty > effectiveMax;

  return {
    items: currentItems.map((i) => (i.slug === slug ? { ...i, qty: nextQty } : i)),
    cappedByStock,
    availableStock: effectiveMax,
  };
}

/** Elimina completamente un producto del carrito por su slug. */
export function removeItemFromCart(currentItems: readonly CartItem[], slug: string): CartItem[] {
  return currentItems.filter((i) => i.slug !== slug);
}

/** Vacía completamente el carrito y restablece preferencias por defecto. */
export function createEmptyCartBundle(): CartBundleState {
  return {
    items: [],
    shipping: DEFAULT_CART_PREFERENCES.shipping,
    payment: DEFAULT_CART_PREFERENCES.payment,
    msiMonths: DEFAULT_CART_PREFERENCES.msiMonths,
  };
}

/**
 * Sincroniza los artículos almacenados en localStorage con metadatos vivos del catálogo
 * (nombre, precio, imagen normalizada, envío gratis, stock y modo de inventario).
 * Solo indica `changed: true` si hubo diferencias reales para evitar escrituras redundantes.
 */
export function syncCartItemsWithLiveMeta(
  currentItems: readonly CartItem[],
  liveMeta: Readonly<Record<string, CartProductLiveMeta>>,
): { items: CartItem[]; changed: boolean } {
  let changed = false;
  const nextItems = currentItems.map((item) => {
    const meta = liveMeta[item.slug];
    if (!meta) {
      // Si el producto fue eliminado o desactivado, conservamos la línea para informar al usuario,
      // pero saneamos cualquier imagen inválida o residual.
      const cleanImg = normalizeOptionalImageRef(item.imageUrl, { strict: true }) ?? undefined;
      if (cleanImg !== item.imageUrl) {
        changed = true;
        const copy: CartItem = {
          slug: item.slug,
          name: item.name,
          price: item.price,
          qty: item.qty,
          ...(cleanImg ? { imageUrl: cleanImg } : {}),
          ...(item.freeShipping !== undefined ? { freeShipping: item.freeShipping } : {}),
          ...(item.stock !== undefined ? { stock: item.stock } : {}),
          ...(item.inventoryMode ? { inventoryMode: item.inventoryMode } : {}),
        };
        return copy;
      }
      return item;
    }

    const nextName = normalizeOptionalText(meta.name) ?? item.name;
    const parsedMetaPrice = normalizeOptionalNumber(meta.price);
    const nextPrice = parsedMetaPrice !== null && parsedMetaPrice >= 0 ? parsedMetaPrice : item.price;
    const nextImage = normalizeOptionalImageRef(meta.imageUrl, { strict: true }) ?? undefined;
    const nextFreeShipping = normalizeBoolean(meta.freeShipping, false);
    const parsedMetaStock = normalizeOptionalNumber(meta.stock);
    const nextStock =
      parsedMetaStock !== null && Number.isInteger(parsedMetaStock) && parsedMetaStock >= 0
        ? parsedMetaStock
        : 0;
    const nextMode = isInventoryMode(meta.inventoryMode) ? meta.inventoryMode : undefined;

    if (
      item.name !== nextName ||
      item.price !== nextPrice ||
      item.imageUrl !== nextImage ||
      item.freeShipping !== nextFreeShipping ||
      item.stock !== nextStock ||
      item.inventoryMode !== nextMode
    ) {
      changed = true;
      return {
        slug: item.slug,
        name: nextName,
        price: nextPrice,
        qty: item.qty,
        ...(nextImage ? { imageUrl: nextImage } : {}),
        freeShipping: nextFreeShipping,
        stock: nextStock,
        ...(nextMode ? { inventoryMode: nextMode } : {}),
      };
    }
    return item;
  });

  return { items: nextItems, changed };
}

export type EvaluatedCartLine = CartItem & {
  catalogLoaded: boolean;
  isMissingFromCatalog: boolean;
  availability: ProductAvailabilityResult | null;
  availabilityLabel: ProductAvailabilityLabel | null;
  availabilityTone: ProductAvailabilityTone | null;
  maxStock: number | null;
  exceedsStock: boolean;
  isBlockedForCheckout: boolean;
  blockingMessage: string | null;
  unitPrice: number;
  hasWholesale: boolean;
  rawLineTotal: number;
  lineTotal: number;
  rawLineCents: number;
  effectiveLineCents: number;
};

/**
 * Evalúa precios vigentes, disponibilidad real (tracked / backorder / untracked /
 * agotado / inactivo / eliminado), límite de stock físico y descuentos de mayoreo
 * para cada renglón del carrito.
 */
export function evaluateCartLines(input: {
  items: readonly CartItem[];
  liveMeta: Readonly<Record<string, CartProductLiveMeta>> | undefined;
  wholesaleEnabled?: boolean | undefined;
  wholesaleDiscount?: number | undefined;
  wholesaleMinQty?: number | undefined;
}): EvaluatedCartLine[] {
  const catalogLoaded = input.liveMeta !== undefined;
  const wholesaleActive = Boolean(
    input.wholesaleEnabled &&
      (input.wholesaleDiscount ?? 0) > 0 &&
      (input.wholesaleDiscount ?? 0) <= 80,
  );
  const wholesaleMinQty = Math.max(1, input.wholesaleMinQty ?? 3);

  return input.items.map((item) => {
    const meta = input.liveMeta?.[item.slug];
    const isMissingFromCatalog = catalogLoaded && !meta;

    const resolvedName = meta ? (normalizeOptionalText(meta.name) ?? item.name) : item.name;
    const parsedMetaPrice = meta ? normalizeOptionalNumber(meta.price) : null;
    const resolvedPrice =
      meta && parsedMetaPrice !== null && parsedMetaPrice >= 0 ? parsedMetaPrice : item.price;
    const resolvedImage = meta
      ? (normalizeOptionalImageRef(meta.imageUrl, { strict: true }) ?? undefined)
      : (normalizeOptionalImageRef(item.imageUrl, { strict: true }) ?? undefined);
    const resolvedFreeShipping = meta
      ? normalizeBoolean(meta.freeShipping, false)
      : item.freeShipping === true;
    const resolvedStock = meta ? meta.stock : item.stock;
    const resolvedMode = meta
      ? isInventoryMode(meta.inventoryMode)
        ? meta.inventoryMode
        : item.inventoryMode
      : item.inventoryMode;

    const availability: ProductAvailabilityResult | null = isMissingFromCatalog
      ? resolveProductAvailability({
          is_active: false,
          price: resolvedPrice,
          stock: 0,
          inventory_mode: resolvedMode,
        })
      : meta
        ? resolveProductAvailability({
            is_active: meta.isActive,
            price: resolvedPrice,
            stock: meta.stock,
            inventory_mode: meta.inventoryMode,
          })
        : null;

    const maxStock = availability
      ? availability.inventoryMode === "tracked"
        ? (availability.availableStock ?? 0)
        : null
      : resolveMaxAllowedCartQty({ inventoryMode: resolvedMode, stock: resolvedStock });

    const isUnavailable = availability !== null && !availability.purchasable;
    const exceedsStock = !isUnavailable && maxStock !== null && item.qty > maxStock;
    const isBlockedForCheckout = isUnavailable || exceedsStock;

    let blockingMessage: string | null = null;
    if (isMissingFromCatalog) {
      blockingMessage =
        "Este producto fue eliminado o desactivado del catálogo. Retíralo para continuar.";
    } else if (availability && !availability.purchasable) {
      blockingMessage =
        availability.status === "sold_out"
          ? "Este producto está agotado actualmente. Retíralo para finalizar tu compra."
          : "Este producto ya no está disponible para compra. Retíralo para continuar.";
    } else if (exceedsStock && maxStock !== null) {
      blockingMessage = `Solo hay ${maxStock} unidad(es) disponibles en existencia. Ajusta la cantidad para continuar.`;
    }

    const hasWholesale = wholesaleActive && item.qty >= wholesaleMinQty;
    const unitPrice = hasWholesale
      ? discounted(resolvedPrice, input.wholesaleDiscount!)
      : fromCents(toCents(resolvedPrice));
    const rawLineCents = toCents(resolvedPrice) * item.qty;
    const effectiveLineCents = toCents(unitPrice) * item.qty;

    return {
      slug: item.slug,
      name: resolvedName,
      price: resolvedPrice,
      qty: item.qty,
      ...(resolvedImage ? { imageUrl: resolvedImage } : {}),
      freeShipping: resolvedFreeShipping,
      ...(resolvedStock !== undefined ? { stock: resolvedStock } : {}),
      ...(resolvedMode ? { inventoryMode: resolvedMode } : {}),
      catalogLoaded,
      isMissingFromCatalog,
      availability,
      availabilityLabel: availability ? getProductAvailabilityLabel(availability) : null,
      availabilityTone: availability ? getProductAvailabilityTone(availability) : null,
      maxStock,
      exceedsStock,
      isBlockedForCheckout,
      blockingMessage,
      unitPrice,
      hasWholesale,
      rawLineTotal: fromCents(rawLineCents),
      lineTotal: fromCents(effectiveLineCents),
      rawLineCents,
      effectiveLineCents,
    };
  });
}

export type PostalCodeValidationReason = "empty" | "non_digits" | "invalid_length" | null;

export type PostalCodeValidationResult = {
  valid: boolean;
  normalized: string | null;
  reason: PostalCodeValidationReason;
  message: string | null;
};

export type CartShippingState = {
  method: ShippingMethod;
  isStorePickup: boolean;
  isAgreementMethod: boolean;
  isVariableMethod: boolean;
  isFreeShipping: boolean;
  isPendingQuote: boolean;
  requiresPostalCode: boolean;
  postalCodeValid: boolean;
  postalCode: string | null;
  postalCodeError: string | null;
  methodSummary: string;
  shippingCostLabel: string;
  summaryValue: string;
  totalLabel: "Total" | "Total (solo productos)";
  pendingProductsOnlyNotice: string | null;
  pendingWhatsappNotice: string | null;
};

export function normalizePostalCode(value: string | undefined | null): string {
  return (value ?? "").replace(/\D/g, "").slice(0, 5);
}

/**
 * Sanea el valor controlado del campo de código postal en la interfaz.
 * - Garantiza que `null`, `undefined`, valores no textuales y literales residuales
 *   `"null"` / `"undefined"` (con o sin espacios/mayúsculas) se conviertan siempre en `""`.
 * - Conserva intactas las entradas textuales reales del cliente (incluyendo ceros iniciales,
 *   4 dígitos, 6 dígitos o letras como `"5636a"`) para su validación estricta sin truncamiento.
 */
export function sanitizePostalCodeInput(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "string") {
    return "";
  }
  if (isNullishLiteralString(value)) {
    return "";
  }
  return value;
}

export function isValidMexicanPostalCode(value: string | undefined | null): boolean {
  return typeof value === "string" && /^\d{5}$/.test(value);
}

/**
 * Valida un código postal mexicano como texto estricto de 5 dígitos numéricos.
 * - Conserva ceros iniciales (p. ej. "01000").
 * - Rechaza vacío, espacios, letras, símbolos, 4 dígitos, 6 dígitos o tipos no string.
 * - Nunca usa valores de referencia (placeholder) como valor capturado.
 */
export function validateMexicanPostalCode(value: unknown): PostalCodeValidationResult {
  if (typeof value !== "string" || value.length === 0) {
    return {
      valid: false,
      normalized: null,
      reason: "empty",
      message: "Ingresa un código postal obligatorio de 5 dígitos para envío por paquetería.",
    };
  }

  if (/\D/.test(value)) {
    return {
      valid: false,
      normalized: null,
      reason: "non_digits",
      message: "El código postal solo puede contener 5 dígitos numéricos, sin letras ni espacios.",
    };
  }

  if (value.length !== 5) {
    return {
      valid: false,
      normalized: null,
      reason: "invalid_length",
      message: "El código postal debe tener exactamente 5 dígitos numéricos.",
    };
  }

  return {
    valid: true,
    normalized: value,
    reason: null,
    message: null,
  };
}

/**
 * Resuelve el estado del envío en el carrito:
 * - `recoger_tienda`: costo cerrado $0.00 MXN (Gratis).
 * - `convenir`: entrega o envío por acordar; siempre pendiente de confirmación.
 * - `uber` / `paqueteria`: pendientes de cotización salvo que todos los productos
 *   del carrito tengan envío gratuito.
 * - `paqueteria`: exige siempre un código postal válido de 5 dígitos (incluso con envío gratis).
 */
export function resolveCartShippingState(input: {
  shipping: ShippingMethod;
  allItemsFreeShipping: boolean;
  postalCode?: string | undefined;
}): CartShippingState {
  const baseLabel = SHIPPING_OPTIONS.find((o) => o.id === input.shipping)?.label ?? "";
  const isStorePickup = input.shipping === "recoger_tienda";
  const isAgreementMethod = input.shipping === "convenir";
  const isVariableMethod = input.shipping === "uber" || input.shipping === "paqueteria";
  const requiresPostalCode = input.shipping === "paqueteria";

  const cpValidation = validateMexicanPostalCode(input.postalCode);
  const postalCodeValid = !requiresPostalCode || cpValidation.valid;
  const validatedPostalCode =
    requiresPostalCode && cpValidation.valid ? cpValidation.normalized : null;
  const postalCodeError = requiresPostalCode && !cpValidation.valid ? cpValidation.message : null;

  const isFreeShipping = isStorePickup || (isVariableMethod && Boolean(input.allItemsFreeShipping));
  const isPendingQuote = isAgreementMethod || (isVariableMethod && !isFreeShipping);

  const methodSummary =
    validatedPostalCode !== null ? `${baseLabel} · CP ${validatedPostalCode}` : baseLabel;

  const shippingCostLabel = isPendingQuote ? "Pendiente de cotización" : "Gratis";
  const summaryValue = shippingCostLabel;

  return {
    method: input.shipping,
    isStorePickup,
    isAgreementMethod,
    isVariableMethod,
    isFreeShipping,
    isPendingQuote,
    requiresPostalCode,
    postalCodeValid,
    postalCode: validatedPostalCode,
    postalCodeError,
    methodSummary,
    shippingCostLabel,
    summaryValue,
    totalLabel: isPendingQuote ? "Total (solo productos)" : "Total",
    pendingProductsOnlyNotice: isPendingQuote
      ? "El importe mostrado corresponde únicamente a los productos."
      : null,
    pendingWhatsappNotice: isPendingQuote ? "El costo de envío se confirmará por WhatsApp." : null,
  };
}

export type CartCheckoutShippingGuardInput = Pick<CartShippingState, "methodSummary"> &
  Partial<
    Pick<CartShippingState, "method" | "requiresPostalCode" | "postalCodeValid" | "postalCodeError">
  >;

/**
 * Impide generar mensajes o solicitudes de checkout cuando el envío es por paquetería
 * y no existe un código postal válido de 5 dígitos.
 */
export function assertValidCartShippingForCheckout(
  shippingState: CartCheckoutShippingGuardInput,
): void {
  const requiresCp =
    shippingState.requiresPostalCode === true || shippingState.method === "paqueteria";
  if (!requiresCp) return;

  if (shippingState.postalCodeValid === false) {
    throw new Error(
      shippingState.postalCodeError ??
        "Ingresa un código postal válido de 5 dígitos para envío por paquetería.",
    );
  }

  if (shippingState.postalCodeValid === undefined) {
    const cpMatch = /\bCP\s+(\d{5})\b/.exec(shippingState.methodSummary);
    if (!cpMatch || !isValidMexicanPostalCode(cpMatch[1])) {
      throw new Error("Ingresa un código postal válido de 5 dígitos para envío por paquetería.");
    }
  }
}

export type CartCheckoutReadiness = {
  canCheckoutWhatsapp: boolean;
  canRequestManualPaymentLink: boolean;
  postalCodeBlockingMessage: string | null;
};

/**
 * Evalúa si las acciones de checkout del carrito (WhatsApp, enlace de pago manual y MSI)
 * están habilitadas según disponibilidad del catálogo, código postal, plazo MSI y datos del cliente.
 */
export function evaluateCartCheckoutReadiness(input: {
  hasBlockingCartIssues: boolean;
  shippingState: Pick<CartShippingState, "requiresPostalCode" | "postalCodeValid" | "postalCodeError">;
  payment: PaymentMethod;
  hasSelectedMsiPlan: boolean;
  customerName: string;
  customerEmail: string;
}): CartCheckoutReadiness {
  const postalCodeBlockingMessage =
    input.shippingState.requiresPostalCode && !input.shippingState.postalCodeValid
      ? (input.shippingState.postalCodeError ??
        "Ingresa un código postal válido de 5 dígitos para tu envío por paquetería.")
      : null;

  const canCheckoutWhatsapp = !input.hasBlockingCartIssues && input.shippingState.postalCodeValid;
  const hasValidCustomer =
    input.customerName.trim().length >= 2 && /\S+@\S+\.\S+/.test(input.customerEmail);
  const hasValidMsi = input.payment !== "msi" || input.hasSelectedMsiPlan;

  const canRequestManualPaymentLink =
    canCheckoutWhatsapp && hasValidCustomer && hasValidMsi;

  return {
    canCheckoutWhatsapp,
    canRequestManualPaymentLink,
    postalCodeBlockingMessage,
  };
}

export type CartMessageBuildInput = {
  lines: ReadonlyArray<{ name: string; qty: number; lineTotal: number }>;
  rawSubtotal: number;
  wholesaleSavings: number;
  transferSavings: number;
  total: number;
  shippingState: Pick<CartShippingState, "isPendingQuote" | "isFreeShipping" | "methodSummary"> &
    Partial<
      Pick<
        CartShippingState,
        "method" | "requiresPostalCode" | "postalCodeValid" | "postalCodeError"
      >
    >;
  paymentDetail: string;
  selectedMsi?: {
    months: number;
    monthlyPayment: number;
    canLabelAsMsi?: boolean | undefined;
  } | null;
  msiDisclaimer?: string;
  layawayNotice?: string;
  customer?: {
    name?: string;
    email?: string;
    phone?: string;
    address?: string;
  };
};

export function buildCartWhatsappMessage(input: CartMessageBuildInput): string {
  assertValidCartShippingForCheckout(input.shippingState);

  const itemsText = input.lines
    .map((l) => `• ${l.qty} x ${l.name} — ${formatCurrencyMXN(l.lineTotal)}`)
    .join("\n");

  const shippingStatus = input.shippingState.isPendingQuote
    ? "Pendiente de confirmación (costo de envío por confirmar por WhatsApp)"
    : "Gratis ($0.00 MXN)";

  const msiLine = input.selectedMsi
    ? input.selectedMsi.canLabelAsMsi === false
      ? `\nPlazo seleccionado: ${input.selectedMsi.months} mensualidades (${
          input.shippingState.isPendingQuote ? "pago aproximado" : "mensualidad"
        }: ${formatCurrencyMXN(input.selectedMsi.monthlyPayment)}/mes)`
      : `\nPlazo MSI seleccionado: ${input.selectedMsi.months} MSI (${
          input.shippingState.isPendingQuote ? "mensualidad estimada" : "mensualidad"
        }: ${formatCurrencyMXN(input.selectedMsi.monthlyPayment)}/mes)`
    : "";

  const layawayLine = input.layawayNotice
    ? `\nConsulta de apartado: ${input.layawayNotice.trim()}`
    : "";

  const totalBlock = input.shippingState.isPendingQuote
    ? `Total (solo productos): ${formatCurrencyMXN(input.total)}\nImporte final pendiente de confirmación al acordar el costo de envío.`
    : `Total: ${formatCurrencyMXN(input.total)}`;

  return `Hola PC Forever, quiero comprar:\n${itemsText}\n\nSubtotal: ${formatCurrencyMXN(
    input.rawSubtotal,
  )}${
    input.wholesaleSavings > 0
      ? `\nDescuento mayoreo: -${formatCurrencyMXN(input.wholesaleSavings)}`
      : ""
  }${
    input.transferSavings > 0
      ? `\nDescuento pago directo: -${formatCurrencyMXN(input.transferSavings)}`
      : ""
  }\nMétodo de entrega: ${input.shippingState.methodSummary}\nEstado del costo de envío: ${shippingStatus}\nForma de pago: ${
    input.paymentDetail
  }${msiLine}${layawayLine}\n\n${totalBlock}`;
}

export function buildPaymentLinkRequestMessage(input: CartMessageBuildInput): string {
  assertValidCartShippingForCheckout(input.shippingState);

  const itemsText = input.lines
    .map((l) => `• ${l.qty} x ${l.name} — ${formatCurrencyMXN(l.lineTotal)}`)
    .join("\n");

  const shippingStatus = input.shippingState.isPendingQuote
    ? "Pendiente de confirmación (el costo de envío se confirmará por WhatsApp antes de emitir el enlace)"
    : "Gratis ($0.00 MXN)";

  const totalBlock = input.shippingState.isPendingQuote
    ? `Total (solo productos): ${formatCurrencyMXN(input.total)}\nImporte final pendiente de confirmación al definir el costo de envío.`
    : `Total a pagar con el enlace: ${formatCurrencyMXN(input.total)}`;

  const msiLine = input.selectedMsi
    ? input.selectedMsi.canLabelAsMsi === false
      ? `\nPlazo seleccionado: ${input.selectedMsi.months} mensualidades (${
          input.shippingState.isPendingQuote ? "pago aproximado" : "mensualidad"
        }: ${formatCurrencyMXN(input.selectedMsi.monthlyPayment)}/mes)${
          input.msiDisclaimer ? `\n${input.msiDisclaimer}` : ""
        }`
      : `\nPlazo MSI seleccionado: ${input.selectedMsi.months} meses sin intereses (${
          input.shippingState.isPendingQuote ? "mensualidad estimada" : "mensualidad"
        }: ${formatCurrencyMXN(input.selectedMsi.monthlyPayment)}/mes)${
          input.msiDisclaimer ? `\n${input.msiDisclaimer}` : ""
        }`
    : "\nPlazo: una sola exhibición";

  const name = input.customer?.name?.trim() ?? "";
  const email = input.customer?.email?.trim() ?? "";
  const phone = input.customer?.phone?.trim() ?? "";
  const address = input.customer?.address?.trim() ?? "";

  return `Hola PC Forever, quiero solicitar un ENLACE DE PAGO MANUAL:\n${itemsText}\n\nSubtotal: ${formatCurrencyMXN(
    input.rawSubtotal,
  )}${
    input.wholesaleSavings > 0
      ? `\nDescuento mayoreo: -${formatCurrencyMXN(input.wholesaleSavings)}`
      : ""
  }\nMétodo de entrega: ${input.shippingState.methodSummary}\nEstado del costo de envío: ${shippingStatus}\nForma de pago: ${
    input.paymentDetail
  }${msiLine}\n${totalBlock}\n\nNombre: ${name}\nCorreo: ${email}${
    phone ? `\nTeléfono: ${phone}` : ""
  }${address ? `\nDirección: ${address}` : ""}`;
}

export type CartCheckoutActionUrlResult =
  | { ok: true; url: string; error: null }
  | { ok: false; url: null; error: string };

/**
 * Genera la URL de WhatsApp para finalizar la compra únicamente si el carrito
 * y el envío (incluido código postal obligatorio en paquetería) son válidos.
 */
export function buildCartWhatsappUrl(
  baseUrl: string,
  input: CartMessageBuildInput & { hasBlockingCartIssues?: boolean | undefined },
): CartCheckoutActionUrlResult {
  if (input.hasBlockingCartIssues) {
    return {
      ok: false,
      url: null,
      error: "Resuelve los problemas de disponibilidad del carrito antes de continuar.",
    };
  }
  try {
    const message = buildCartWhatsappMessage(input);
    return {
      ok: true,
      url: `${baseUrl}?text=${encodeURIComponent(message)}`,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      url: null,
      error:
        err instanceof Error
          ? err.message
          : "Ingresa un código postal válido de 5 dígitos para envío por paquetería.",
    };
  }
}

/**
 * Genera la URL de WhatsApp para solicitar un enlace de pago manual o a MSI
 * únicamente si el carrito, el código postal (en paquetería), el plazo MSI y los datos del cliente son válidos.
 */
export function buildPaymentLinkRequestUrl(
  baseUrl: string,
  input: CartMessageBuildInput & {
    payment: PaymentMethod;
    hasBlockingCartIssues?: boolean | undefined;
  },
): CartCheckoutActionUrlResult {
  if (input.hasBlockingCartIssues) {
    return {
      ok: false,
      url: null,
      error: "Resuelve los problemas de disponibilidad del carrito antes de solicitar tu enlace.",
    };
  }
  if (input.payment === "msi" && !input.selectedMsi) {
    return {
      ok: false,
      url: null,
      error: "Selecciona un plazo válido a meses sin intereses para continuar.",
    };
  }
  const customerName = input.customer?.name?.trim() ?? "";
  const customerEmail = input.customer?.email?.trim() ?? "";
  if (customerName.length < 2 || !/\S+@\S+\.\S+/.test(customerEmail)) {
    return {
      ok: false,
      url: null,
      error: "Captura tu nombre y correo para solicitar tu enlace de pago manual.",
    };
  }
  try {
    const message = buildPaymentLinkRequestMessage(input);
    return {
      ok: true,
      url: `${baseUrl}?text=${encodeURIComponent(message)}`,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      url: null,
      error:
        err instanceof Error
          ? err.message
          : "Ingresa un código postal válido de 5 dígitos para envío por paquetería.",
    };
  }
}

export type MsiReconciliationResult = {
  nextPayment: PaymentMethod;
  nextMsiMonths: FinancingMsiMonths | null;
  invalidated: boolean;
  notice: string | null;
};

/**
 * Reconcilia el plazo MSI guardado contra las opciones elegibles actuales.
 * - Conserva el plazo elegido por el cliente si sigue siendo válido.
 * - Nunca reemplaza silenciosamente un plazo elegido (ej. 12 MSI) por otro (ej. 24 MSI).
 * - Si el plazo guardado deja de ser válido por cambio de importe o configuración,
 *   limpia la selección e informa al cliente para que elija una opción válida.
 */
export function reconcileCartMsiSelection(input: {
  payment: PaymentMethod;
  msiMonths: FinancingMsiMonths | null;
  eligibleMsiPlans: readonly PublicMsiOption[];
  financing: Pick<PublicFinancingOptions, "msiEnabled" | "minAmount" | "enabledMonths">;
  subtotal: number;
  fallbackPayment?: PaymentMethod;
}): MsiReconciliationResult {
  if (input.payment !== "msi") {
    return {
      nextPayment: input.payment,
      nextMsiMonths: input.msiMonths,
      invalidated: false,
      notice: null,
    };
  }

  const msiConfigured = input.financing.msiEnabled && input.financing.enabledMonths.length > 0;
  const hasEligiblePlans = input.eligibleMsiPlans.length > 0;

  if (!hasEligiblePlans) {
    const prevTerm = input.msiMonths ? ` de ${input.msiMonths} MSI` : "";
    const notice = !msiConfigured
      ? `Los meses sin intereses ya no están disponibles en este momento. Selecciona otra forma de pago para continuar.`
      : `El plazo${prevTerm} ya no aplica porque el importe actual (${formatCurrencyMXN(input.subtotal)}) es menor al mínimo de ${formatCurrencyMXN(input.financing.minAmount)} MXN. Ajusta tu carrito o elige otra forma de pago.`;
    return {
      nextPayment: input.fallbackPayment ?? "convenir",
      nextMsiMonths: null,
      invalidated: true,
      notice,
    };
  }

  if (input.msiMonths === null) {
    return {
      nextPayment: "msi",
      nextMsiMonths: null,
      invalidated: false,
      notice: null,
    };
  }

  const stillValid = input.eligibleMsiPlans.some((plan) => plan.months === input.msiMonths);
  if (stillValid) {
    return {
      nextPayment: "msi",
      nextMsiMonths: input.msiMonths,
      invalidated: false,
      notice: null,
    };
  }

  return {
    nextPayment: "msi",
    nextMsiMonths: null,
    invalidated: true,
    notice: `El plazo de ${input.msiMonths} MSI ya no es válido con el importe o las condiciones actuales de financiamiento. Selecciona un nuevo plazo válido para continuar.`,
  };
}
