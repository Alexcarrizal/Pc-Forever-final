import {
  costInMxn,
  suggestedPrice,
  type PricingConfig,
  type RoundingMode,
} from "@/lib/pricing";
import { hasZeroSupplierCost } from "@/lib/product-availability";

export type PricingMarginRecord = {
  id: string;
  name: string;
  margin: number;
  wholesale_margin: number | null;
  sort_order: number;
};

export type PricingCategoryRecord = {
  id: string;
  name: string;
  parent_id: string | null;
  pricing_margin_id: string | null;
};

export type ProductCostRecord = {
  product_id: string;
  cost_price: number | null;
  target_margin: number | null;
  cost_currency: "MXN" | "USD";
  cost_amount: number | null;
  exchange_rate: number | null;
  add_iva: boolean;
  margin_manual: boolean;
  price_manual: boolean;
  supplier_url: string | null;
  updated_at?: string | null;
};

export type BulkRepriceProductRecord = {
  id: string;
  name: string;
  price: number;
  category_id: string;
};

export type BulkRepriceChange = {
  id: string;
  name: string;
  from: number;
  to: number;
};

export type ResolvedCategoryMargin = {
  margin: number;
  name: string;
  wholesale: number | null;
};

export type PricingConfigErrorKind = "connection" | "permission" | "query" | "invalid_data";

export type PricingConfigState =
  | "valid"
  | "missing"
  | "connection"
  | "permission"
  | "query"
  | "invalid_data";

export type PricingConfigSource =
  | "pricing_settings"
  | "site_settings"
  | "pricing_margins"
  | "categories"
  | "product_pricing"
  | "products";

export class PricingConfigError extends Error {
  readonly kind: PricingConfigErrorKind;
  readonly source: PricingConfigSource;
  readonly code?: string | undefined;

  constructor(
    kind: PricingConfigErrorKind,
    source: PricingConfigSource,
    message: string,
    code?: string,
  ) {
    super(message);
    this.name = "PricingConfigError";
    this.kind = kind;
    this.source = source;
    this.code = code;
  }
}

export type RawSupabaseError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
  status?: number | null;
};

export type ParsedPricingConfigResult = {
  config: PricingConfig;
  state: "valid" | "missing";
  missingTables: ("pricing_settings" | "site_settings")[];
};

export type LoadedPricingAdminData = {
  exchangeRate: { rate: number | null; updatedAt: string | null };
  config: PricingConfig;
  configState?: "valid" | "missing";
  margins: PricingMarginRecord[];
  categoryMargins: Record<string, string | null>;
  categoryNames: Record<string, string>;
  categoryParents?: Record<string, string | null>;
  costs: Record<string, ProductCostRecord>;
};

/** Normaliza un nombre para comparar categorías con grupos de margen (equivalente al SQL). */
export function normalizeMarginName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Resuelve el margen objetivo de una categoría replicando exactamente la regla de
 * `public.category_margins_for()` en SQL y `PricingSection.tsx`:
 * 1. Enlace explícito `pricing_margin_id`
 * 2. Grupo con el mismo nombre normalizado
 * 3. Herencia hacia `parent_id` hasta 4 niveles (con protección contra ciclos y jerarquías inválidas)
 * 4. Grupo "Otros" o respaldo 30 %
 */
export function resolveCategoryMargin(
  categoryId: string | null | undefined,
  categories: readonly PricingCategoryRecord[],
  margins: readonly Pick<PricingMarginRecord, "id" | "name" | "margin" | "wholesale_margin">[],
  maxDepth = 4,
): ResolvedCategoryMargin {
  const marginById = new Map(margins.map((m) => [m.id, m]));
  const marginByName = new Map(margins.map((m) => [normalizeMarginName(m.name), m]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  let currentId: string | null = categoryId ?? null;
  const visited = new Set<string>();

  for (let depth = 0; currentId && depth < maxDepth; depth++) {
    if (visited.has(currentId)) break;
    visited.add(currentId);

    const cat = categoryById.get(currentId);
    if (!cat) break;

    if (cat.pricing_margin_id) {
      const linked = marginById.get(cat.pricing_margin_id);
      if (linked) {
        return {
          margin: Number(linked.margin),
          name: linked.name,
          wholesale: linked.wholesale_margin == null ? null : Number(linked.wholesale_margin),
        };
      }
    }

    const named = marginByName.get(normalizeMarginName(cat.name));
    if (named) {
      return {
        margin: Number(named.margin),
        name: named.name,
        wholesale: named.wholesale_margin == null ? null : Number(named.wholesale_margin),
      };
    }

    currentId = cat.parent_id;
  }

  const otros = marginByName.get("otros");
  if (otros) {
    return {
      margin: Number(otros.margin),
      name: otros.name,
      wholesale: otros.wholesale_margin == null ? null : Number(otros.wholesale_margin),
    };
  }

  return { margin: 30, name: "Otros", wholesale: null };
}

/**
 * Calcula la vista previa y los cambios exactos del recálculo masivo de precios
 * manteniendo equivalencia con `private.sync_product_pricing()` y `public.category_margins_for()`.
 */
export function computeBulkRepriceChanges(params: {
  costs: readonly Pick<
    ProductCostRecord,
    | "product_id"
    | "cost_price"
    | "cost_currency"
    | "cost_amount"
    | "exchange_rate"
    | "add_iva"
    | "target_margin"
    | "margin_manual"
    | "price_manual"
  >[];
  products: readonly BulkRepriceProductRecord[];
  categories: readonly PricingCategoryRecord[];
  margins: readonly Pick<PricingMarginRecord, "id" | "name" | "margin" | "wholesale_margin">[];
  rounding: RoundingMode;
  dailyExchangeRate: number | null;
}): BulkRepriceChange[] {
  const productById = new Map(params.products.map((p) => [p.id, p]));
  const changes: BulkRepriceChange[] = [];

  for (const c of params.costs) {
    const product = productById.get(c.product_id);
    if (!product) continue;

    const currentPrice = Number(product.price);
    const costAmount = c.cost_amount == null ? null : Number(c.cost_amount);
    const storedCostPrice = c.cost_price == null ? null : Number(c.cost_price);

    // Regla comercial obligatoria: costo proveedor igual a cero -> precio público $0 (Agotado),
    // incluso si el producto tenía precio manual previo (equivalente a Caso A del trigger SQL).
    if (hasZeroSupplierCost(costAmount, storedCostPrice)) {
      if (currentPrice !== 0) {
        changes.push({ id: product.id, name: product.name, from: currentPrice, to: 0 });
      }
      continue;
    }

    // Nunca sobrescribir precios fijados manualmente cuando el costo no es cero.
    if (c.price_manual) continue;

    // Resolver costo efectivo en MXN (conversión USD + IVA 16 % en centavos enteros).
    let effectiveCost: number | null = null;
    if (costAmount != null) {
      if (!Number.isFinite(costAmount) || costAmount < 0) continue;
      if (c.cost_currency === "USD") {
        const rate =
          params.dailyExchangeRate != null && params.dailyExchangeRate > 0
            ? params.dailyExchangeRate
            : c.exchange_rate != null && Number(c.exchange_rate) > 0
              ? Number(c.exchange_rate)
              : null;
        if (rate == null) {
          effectiveCost =
            storedCostPrice != null && Number.isFinite(storedCostPrice) && storedCostPrice > 0
              ? storedCostPrice
              : null;
        } else {
          effectiveCost = costInMxn(costAmount, "USD", rate, Boolean(c.add_iva));
        }
      } else {
        effectiveCost = costInMxn(costAmount, "MXN", 1, Boolean(c.add_iva));
      }
    } else if (storedCostPrice != null && Number.isFinite(storedCostPrice) && storedCostPrice > 0) {
      effectiveCost = storedCostPrice;
    }

    if (effectiveCost == null || !(effectiveCost > 0)) continue;

    // Resolver margen efectivo: respetar `margin_manual` solo cuando está habilitado;
    // de lo contrario usar la jerarquía completa de categorías (con herencia padre -> Otros).
    const categoryTarget = resolveCategoryMargin(
      product.category_id,
      params.categories,
      params.margins,
    );
    const manualMargin =
      c.margin_manual && c.target_margin != null ? Number(c.target_margin) : null;
    const effectiveMargin =
      manualMargin != null && Number.isFinite(manualMargin) && manualMargin >= 0 && manualMargin < 100
        ? manualMargin
        : categoryTarget.margin;

    const nextPrice = suggestedPrice(effectiveCost, effectiveMargin, params.rounding);
    if (nextPrice > 0 && nextPrice !== currentPrice) {
      changes.push({
        id: product.id,
        name: product.name,
        from: currentPrice,
        to: nextPrice,
      });
    }
  }

  return changes;
}

const SOURCE_LABELS: Record<PricingConfigSource, string> = {
  pricing_settings: "configuración de precios",
  site_settings: "configuración del sitio",
  pricing_margins: "grupos de márgenes",
  categories: "categorías",
  product_pricing: "costos de productos",
  products: "catálogo de productos",
};

/** Clasifica un error de Supabase/red en conexión, permisos o consulta SQL con mensaje claro. */
export function classifyPricingReadError(
  error: RawSupabaseError | Error | unknown,
  source: PricingConfigSource,
): PricingConfigError {
  if (error instanceof PricingConfigError) return error;

  const raw = (error && typeof error === "object" ? error : {}) as RawSupabaseError;
  const code = typeof raw.code === "string" ? raw.code : undefined;
  const status = typeof raw.status === "number" ? raw.status : undefined;
  const message =
    error instanceof Error
      ? error.message
      : typeof raw.message === "string"
        ? raw.message
        : String(error ?? "Error desconocido");
  const lower = `${code ?? ""} ${message} ${raw.details ?? ""}`.toLowerCase();
  const label = SOURCE_LABELS[source];

  if (
    status === 401 ||
    status === 403 ||
    code === "42501" ||
    code === "PGRST301" ||
    code === "PGRST302" ||
    /permission denied|row-level security|not authorized|unauthorized|forbidden|jwt|insufficient_privilege/.test(
      lower,
    )
  ) {
    return new PricingConfigError(
      "permission",
      source,
      `Permisos insuficientes al consultar ${label}. Verifica tu sesión de administrador e intenta de nuevo.`,
      code,
    );
  }

  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (code && /^08/.test(code)) ||
    /fetch failed|network|econnrefused|econnreset|etimedout|enotfound|socket|timeout|failed to fetch|connection/.test(
      lower,
    )
  ) {
    return new PricingConfigError(
      "connection",
      source,
      `Error de conexión al consultar ${label}. No se aplicaron valores predeterminados; reintenta en unos momentos.`,
      code,
    );
  }

  return new PricingConfigError(
    "query",
    source,
    `Error al consultar ${label}${code ? ` (${code})` : ""}: ${message}`,
    code,
  );
}
