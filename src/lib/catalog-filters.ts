import {
  evaluateProductMsiEligibility,
  isPublicFinancingVerified,
  matchesSelectedMsiTerms,
  normalizeStrictMsiEnabledMonths,
  type FinancingMsiMonths,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import {
  CATALOG_AVAILABILITY_FILTERS,
  isCatalogAvailabilityFilter,
  matchesCatalogAvailabilityFilter,
  resolveProductAvailability,
  type CatalogAvailabilityFilter,
} from "@/lib/product-availability";

export const CATALOG_SORT_KEYS = ["menor", "mayor", "vendidos", "nuevos", "ofertas"] as const;
export type CatalogSortKey = (typeof CATALOG_SORT_KEYS)[number];
export const DEFAULT_CATALOG_SORT: CatalogSortKey = "menor";
export const DEFAULT_CATALOG_PAGE_SIZE = 12;

export type CatalogUrlSearch = {
  categoria?: string | undefined;
  marca?: string | undefined;
  q?: string | undefined;
  precioMax?: number | undefined;
  ofertas?: boolean | undefined;
  disponibilidad?: CatalogAvailabilityFilter | undefined;
  msi?: string | undefined;
  orden?: CatalogSortKey | undefined;
  pagina?: number | undefined;
};

export function isCatalogSortKey(value: unknown): value is CatalogSortKey {
  return typeof value === "string" && (CATALOG_SORT_KEYS as readonly string[]).includes(value);
}

/**
 * Parsea el parámetro URL `msi` (ej. "3,12", "12,3,12,99,abc" o arreglo) devolviendo
 * únicamente plazos válidos del catálogo de plazos soportados, sin duplicados y ordenados.
 */
export function parseMsiSearchParam(raw: unknown): FinancingMsiMonths[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return normalizeStrictMsiEnabledMonths(raw);
  }
  if (typeof raw === "number") {
    return normalizeStrictMsiEnabledMonths([raw]);
  }
  if (typeof raw === "string") {
    const tokens = raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => /^\d+$/.test(part))
      .map((part) => Number(part));
    return normalizeStrictMsiEnabledMonths(tokens);
  }
  return [];
}

/** Serializa una lista de plazos MSI a parámetro URL compacto (ej. "3,12") o `undefined` si está vacía. */
export function serializeMsiSearchParam(months: readonly number[]): string | undefined {
  const clean = normalizeStrictMsiEnabledMonths(months);
  return clean.length > 0 ? clean.join(",") : undefined;
}

/**
 * Filtra una selección de plazos MSI contra la configuración administrativa vigente y verificada:
 * ignora automáticamente plazos deshabilitados, inválidos o cuando el financiamiento no está verificado.
 */
export function sanitizeSelectedMsiMonths(
  selected: readonly number[],
  financing?: PublicFinancingOptions | null,
): FinancingMsiMonths[] {
  if (!isPublicFinancingVerified(financing) || !financing.msiEnabled) {
    return [];
  }
  const enabledSet = new Set<number>(normalizeStrictMsiEnabledMonths(financing.enabledMonths));
  if (enabledSet.size === 0) return [];
  return normalizeStrictMsiEnabledMonths(selected).filter((m) => enabledSet.has(m));
}

/**
 * Valida y limpia los parámetros URL del catálogo.
 * - Conserva compatibilidad con enlaces existentes (`categoria`, `q`).
 * - Ignora valores inválidos, fuera de rango o corruptos.
 * - Nunca almacena ni acepta datos personales en la URL.
 */
export function validateCatalogSearch(search: Record<string, unknown>): CatalogUrlSearch {
  const rawCategoria =
    typeof search["categoria"] === "string" ? search["categoria"].trim().slice(0, 100) : "";
  const categoria = rawCategoria.length > 0 ? rawCategoria : undefined;

  const rawMarca =
    typeof search["marca"] === "string" ? search["marca"].trim().slice(0, 100) : "";
  const marca = rawMarca.length > 0 && rawMarca !== "todas" ? rawMarca : undefined;

  const rawQ = typeof search["q"] === "string" ? search["q"].trim().slice(0, 120) : "";
  const q = rawQ.length > 0 ? rawQ : undefined;

  const rawPrecioMax = search["precioMax"];
  const parsedPrecioMax =
    typeof rawPrecioMax === "number"
      ? rawPrecioMax
      : typeof rawPrecioMax === "string" && rawPrecioMax.trim() !== ""
        ? Number(rawPrecioMax)
        : Number.NaN;
  const precioMax =
    Number.isFinite(parsedPrecioMax) && parsedPrecioMax >= 1000
      ? Math.round(parsedPrecioMax)
      : undefined;

  const rawOfertas = search["ofertas"];
  const ofertas =
    rawOfertas === true || rawOfertas === "1" || rawOfertas === "true" ? true : undefined;

  const rawDisp = search["disponibilidad"];
  const disponibilidad =
    isCatalogAvailabilityFilter(rawDisp) && rawDisp !== "all" ? rawDisp : undefined;

  const msiMonths = parseMsiSearchParam(search["msi"]);
  const msi = serializeMsiSearchParam(msiMonths);

  const rawOrden = search["orden"];
  const orden =
    isCatalogSortKey(rawOrden) && rawOrden !== DEFAULT_CATALOG_SORT ? rawOrden : undefined;

  const rawPagina = search["pagina"];
  const parsedPagina =
    typeof rawPagina === "number"
      ? rawPagina
      : typeof rawPagina === "string" && /^\d+$/.test(rawPagina.trim())
        ? Number(rawPagina.trim())
        : Number.NaN;
  const pagina =
    Number.isInteger(parsedPagina) && parsedPagina >= 2 ? parsedPagina : undefined;

  return {
    categoria,
    marca,
    q,
    precioMax,
    ofertas,
    disponibilidad,
    msi,
    orden,
    pagina,
  };
}

export type FilterableCatalogProduct = {
  slug: string;
  name: string;
  brand: string;
  category: string;
  categoryName?: string | undefined;
  sku?: string | undefined;
  description?: string | undefined;
  price: number;
  oldPrice?: number | undefined;
  stock: number;
  inventoryMode?: string | undefined;
  isActive?: boolean | undefined;
  isOffer?: boolean | undefined;
  createdAt?: string | undefined;
};

export type CatalogFilterCriteria = {
  q?: string | undefined;
  /** Slugs permitidos de categoría (categoría padre + subcategorías). Si se omite o está vacío, no filtra. */
  categorySlugs?: readonly string[] | undefined;
  brands?: readonly string[] | undefined;
  maxPrice?: number | undefined;
  onlyOffers?: boolean | undefined;
  availability?: CatalogAvailabilityFilter | undefined;
  msiMonths?: readonly number[] | undefined;
  sort?: CatalogSortKey | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type PaginatedCatalogResult<T> = {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  appliedMsiMonths: FinancingMsiMonths[];
};

/**
 * Filtra el conjunto COMPLETO de productos aplicando:
 * - Exclusión absoluta de productos inactivos (`isActive === false`).
 * - Lógica AND entre grupos distintos (texto, categoría, marca, precio, ofertas, disponibilidad, MSI).
 * - Lógica OR dentro del grupo MSI (elegible para al menos uno de los plazos seleccionados).
 * - Ordenamiento y paginación estrictamente DESPUÉS de filtrar todo el conjunto.
 */
export function filterAndPaginateCatalogProducts<T extends FilterableCatalogProduct>(
  products: readonly T[],
  criteria: CatalogFilterCriteria,
  financing?: PublicFinancingOptions | null,
): PaginatedCatalogResult<T> {
  const term = (criteria.q ?? "").trim().toLowerCase();
  const categorySet =
    criteria.categorySlugs && criteria.categorySlugs.length > 0
      ? new Set(criteria.categorySlugs)
      : null;
  const brandSet =
    criteria.brands && criteria.brands.length > 0
      ? new Set(criteria.brands.map((b) => b.toLowerCase()))
      : null;
  const availabilityFilter: CatalogAvailabilityFilter =
    criteria.availability && (CATALOG_AVAILABILITY_FILTERS as readonly string[]).includes(criteria.availability)
      ? criteria.availability
      : "all";
  const appliedMsiMonths = sanitizeSelectedMsiMonths(criteria.msiMonths ?? [], financing);
  const rawRequestedMsi = parseMsiSearchParam(criteria.msiMonths ?? []);
  // Si el usuario seleccionó explícitamente plazos pero el financiamiento está desactivado/error,
  // los plazos deshabilitados se ignoran (bloque 7) y no bloquean falsamente salvo que estén habilitados.
  const hasEffectiveMsiFilter = appliedMsiMonths.length > 0;
  void rawRequestedMsi;

  const filtered = products.filter((product) => {
    const isActive = product.isActive !== false;
    const availability = resolveProductAvailability({
      is_active: isActive,
      price: product.price,
      stock: product.stock,
      inventory_mode: product.inventoryMode,
    });

    // Los productos inactivos jamás aparecen en el catálogo público.
    if (availability.unavailableReason === "inactive") {
      return false;
    }

    if (term) {
      const haystack = `${product.name} ${product.sku ?? ""} ${product.description ?? ""} ${product.brand} ${product.categoryName ?? ""}`.toLowerCase();
      if (!haystack.includes(term)) return false;
    }

    if (categorySet && !categorySet.has(product.category)) {
      return false;
    }

    if (brandSet && !brandSet.has(product.brand.toLowerCase())) {
      return false;
    }

    if (criteria.maxPrice != null && Number.isFinite(criteria.maxPrice)) {
      if (product.price > criteria.maxPrice) return false;
    }

    if (criteria.onlyOffers) {
      const hasDiscount =
        product.oldPrice != null &&
        Number.isFinite(product.oldPrice) &&
        product.oldPrice > product.price;
      if (!availability.purchasable || (!product.isOffer && !hasDiscount)) {
        return false;
      }
    }

    if (!matchesCatalogAvailabilityFilter(availability, availabilityFilter)) {
      return false;
    }

    if (hasEffectiveMsiFilter) {
      const eligibility = evaluateProductMsiEligibility(
        {
          is_active: isActive,
          price: product.price,
          old_price: product.oldPrice,
          stock: product.stock,
          inventory_mode: product.inventoryMode,
        },
        financing,
      );
      if (!matchesSelectedMsiTerms(eligibility, appliedMsiMonths)) {
        return false;
      }
    }

    return true;
  });

  const sorted = [...filtered];
  switch (criteria.sort) {
    case "mayor":
      sorted.sort((a, b) => b.price - a.price);
      break;
    case "menor":
      sorted.sort((a, b) => a.price - b.price);
      break;
    case "ofertas":
      sorted.sort((a, b) => (b.oldPrice ?? 0) - (a.oldPrice ?? 0));
      break;
    case "nuevos":
      if (sorted.some((p) => p.createdAt)) {
        sorted.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
      }
      break;
    default:
      break;
  }

  const pageSize = Math.max(1, Math.min(60, Math.floor(criteria.pageSize ?? DEFAULT_CATALOG_PAGE_SIZE)));
  const totalCount = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const requestedPage = Math.max(1, Math.floor(criteria.page ?? 1));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;

  return {
    items: sorted.slice(start, start + pageSize),
    totalCount,
    page,
    pageSize,
    totalPages,
    appliedMsiMonths,
  };
}
