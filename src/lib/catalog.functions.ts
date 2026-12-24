import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { z } from "zod";

import {
  CATALOG_SORT_KEYS,
  DEFAULT_CATALOG_PAGE_SIZE,
  filterAndPaginateCatalogProducts,
} from "@/lib/catalog-filters";
import { db, handleFirestoreError, OperationType, tsToIso } from "@/lib/firebase";
import {
  fetchActiveProductBySlugServer,
  fetchActiveProductSlugRedirectServer,
  fetchActiveProductsServer,
  fetchPublicBrandsServer,
  fetchPublicCategoriesServer,
} from "@/lib/firestore-public-rest";
import {
  type FinancingMsiMonths,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { getPublicFinancingOptions } from "@/lib/financing.functions";
import {
  CATALOG_AVAILABILITY_FILTERS,
  type CatalogAvailabilityFilter,
} from "@/lib/product-availability";
import {
  mapCatalogProductRow,
  normalizeBoolean,
  normalizeOptionalImageRef,
  normalizeOptionalNumber,
  normalizeOptionalText,
  normalizeRequiredText,
  type NormalizedCatalogProduct,
  type PublicCatalogProductRow,
} from "@/lib/product-normalization";

export type CatalogProduct = NormalizedCatalogProduct;

export type CatalogCategory = {
  slug: string;
  name: string;
  desc: string;
  parentSlug?: string | undefined;
};

export type ListProductsResult = {
  items: CatalogProduct[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  appliedMsiMonths: FinancingMsiMonths[];
  financingVerified: boolean;
  truncatedAtCeiling?: boolean;
  ceilingLimit?: number;
};

export type CartProductCatalogMeta = {
  slug: string;
  name: string;
  imageUrl: string | null;
  freeShipping: boolean;
  price: number;
  stock: number;
  inventoryMode: string | null;
  isActive: boolean;
};

type CategoryDoc = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  parent_id: string | null;
};

type BrandDoc = {
  id: string;
  name: string;
  slug: string;
};

type RawProductDoc = Record<string, unknown> & {
  id: string;
  created_at_iso: string;
};

/** Ordena categorías principales seguidas de sus subcategorías, ambas en orden alfabético. */
function buildCategoryTree(rows: CategoryDoc[]): CatalogCategory[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: CatalogCategory[] = [];
  const toCategory = (r: CategoryDoc, parentSlug?: string): CatalogCategory => ({
    slug: r.slug,
    name: r.name,
    desc: r.description ?? "",
    parentSlug,
  });

  const parents = rows
    .filter((r) => !r.parent_id || !byId.has(r.parent_id))
    .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));

  for (const row of parents) {
    out.push(toCategory(row));
    const children = rows
      .filter((r) => r.parent_id === row.id)
      .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
    for (const child of children) {
      out.push(toCategory(child, row.slug));
    }
  }
  return out;
}

async function fetchPublicCategories(): Promise<CategoryDoc[]> {
  if (typeof window === "undefined") {
    return fetchPublicCategoriesServer();
  }
  const path = "categories";
  try {
    const snap = await getDocs(query(collection(db, path), limit(300)));
    return snap.docs.map((d) => {
      const r = d.data();
      return {
        id: d.id,
        slug: String(r["slug"] ?? ""),
        name: String(r["name"] ?? ""),
        description: typeof r["description"] === "string" ? r["description"] : null,
        parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchPublicBrands(): Promise<BrandDoc[]> {
  if (typeof window === "undefined") {
    return fetchPublicBrandsServer();
  }
  const path = "brands";
  try {
    const snap = await getDocs(query(collection(db, path), limit(300)));
    return snap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: d.id,
          slug: String(r["slug"] ?? ""),
          name: String(r["name"] ?? ""),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchActiveProducts(maxDocs = 500): Promise<RawProductDoc[]> {
  if (typeof window === "undefined") {
    return fetchActiveProductsServer(maxDocs);
  }
  const path = "products";
  try {
    const snap = await getDocs(
      query(collection(db, path), where("is_active", "==", true), limit(maxDocs)),
    );
    return snap.docs.map((d) => {
      const r = d.data();
      return {
        ...r,
        id: d.id,
        created_at_iso: tsToIso(r["created_at"]),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function hydrateProduct(
  raw: RawProductDoc,
  categoryMap: Map<string, CategoryDoc>,
  brandMap: Map<string, BrandDoc>,
): CatalogProduct {
  const cat =
    typeof raw["category_id"] === "string" ? categoryMap.get(raw["category_id"]) ?? null : null;
  const brand =
    typeof raw["brand_id"] === "string" ? brandMap.get(raw["brand_id"]) ?? null : null;

  const row: PublicCatalogProductRow = {
    slug: raw["slug"] as string,
    name: raw["name"] as string,
    sku: (raw["sku"] as string | null) ?? null,
    price: Number(raw["price"] ?? 0),
    old_price: raw["old_price"] == null ? null : Number(raw["old_price"]),
    stock: Number(raw["stock"] ?? 0),
    inventory_mode: (raw["inventory_mode"] as string | null) ?? null,
    rating: raw["rating"] == null ? null : Number(raw["rating"]),
    badge: (raw["badge"] as string | null) ?? null,
    description: (raw["description"] as string | null) ?? "",
    processor: (raw["processor"] as string | null) ?? null,
    ram: (raw["ram"] as string | null) ?? null,
    storage: (raw["storage"] as string | null) ?? null,
    motherboard: (raw["motherboard"] as string | null) ?? null,
    pc_case: (raw["pc_case"] as string | null) ?? null,
    power_supply: (raw["power_supply"] as string | null) ?? null,
    graphics_card: (raw["graphics_card"] as string | null) ?? null,
    operating_system: (raw["operating_system"] as string | null) ?? null,
    warranty: (raw["warranty"] as string | null) ?? null,
    extras: (raw["extras"] as string | null) ?? null,
    image_url: (raw["image_url"] as string | null) ?? null,
    gallery: Array.isArray(raw["gallery"]) ? (raw["gallery"] as string[]) : [],
    video_url: (raw["video_url"] as string | null) ?? null,
    specs: (raw["specs"] as string | null) ?? "",
    is_featured: Boolean(raw["is_featured"]),
    is_offer: Boolean(raw["is_offer"]),
    free_shipping: Boolean(raw["free_shipping"]),
    categories: cat ? { slug: cat.slug, name: cat.name } : null,
    brands: brand ? { name: brand.name } : null,
  };
  return mapCatalogProductRow(row);
}

export async function getCatalogFilters(): Promise<{
  categories: CatalogCategory[];
  brands: string[];
  maxPrice: number;
}> {
  const [categories, brands, products] = await Promise.all([
    fetchPublicCategories(),
    fetchPublicBrands(),
    fetchActiveProducts(500),
  ]);

  const highestPrice = products.reduce(
    (max, p) => Math.max(max, Number(p["price"] ?? 0)),
    0,
  );
  const maxPrice =
    Math.ceil(((highestPrice > 0 ? highestPrice : 40000) + 1000) / 500) * 500;

  return {
    categories: buildCategoryTree(categories),
    brands: brands.map((b) => b.name),
    maxPrice,
  };
}

const listSchema = z.object({
  q: z.string().optional(),
  category: z.string().optional(),
  brands: z.array(z.string()).optional(),
  maxPrice: z.number().optional(),
  onlyStock: z.boolean().optional(),
  availability: z.enum(CATALOG_AVAILABILITY_FILTERS).optional(),
  onlyOffers: z.boolean().optional(),
  msiMonths: z.array(z.number().int()).optional(),
  sort: z.enum(CATALOG_SORT_KEYS).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(60).optional(),
});

export type ListProductsInput = z.infer<typeof listSchema>;

export async function listProducts(
  input?: { data?: ListProductsInput },
): Promise<ListProductsResult> {
  const data = listSchema.parse(input?.data ?? {});
  const pageSize = data.pageSize ?? DEFAULT_CATALOG_PAGE_SIZE;
  const requestedPage = data.page ?? 1;
  const emptyResult: ListProductsResult = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize,
    totalPages: 1,
    appliedMsiMonths: [],
    financingVerified: true,
    truncatedAtCeiling: false,
  };

  const availabilityFilter: CatalogAvailabilityFilter =
    data.availability ?? (data.onlyStock ? "in_stock" : "all");
  const needsFinancingCheck = (data.msiMonths?.length ?? 0) > 0;

  const [categories, brands, rawProducts, financing] = await Promise.all([
    fetchPublicCategories(),
    fetchPublicBrands(),
    fetchActiveProducts(500),
    needsFinancingCheck
      ? getPublicFinancingOptions()
      : Promise.resolve<PublicFinancingOptions | null>(null),
  ]);

  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const brandMap = new Map(brands.map((b) => [b.id, b]));

  let allowedCategoryIds: Set<string> | null = null;
  if (data.category && data.category !== "todas") {
    const match = categories.find((c) => c.slug === data.category);
    if (!match) return emptyResult;
    const childIds = categories.filter((c) => c.parent_id === match.id).map((c) => c.id);
    allowedCategoryIds = new Set([match.id, ...childIds]);
  }

  let allowedBrandIds: Set<string> | null = null;
  if (data.brands?.length) {
    const wanted = new Set(data.brands.map((b) => b.toLowerCase()));
    const ids = brands.filter((b) => wanted.has(b.name.toLowerCase())).map((b) => b.id);
    if (!ids.length) return emptyResult;
    allowedBrandIds = new Set(ids);
  }

  const term = data.q?.trim().toLowerCase() ?? "";

  const filteredRaw = rawProducts.filter((raw) => {
    const price = Number(raw["price"] ?? 0);
    if (!Number.isFinite(price) || price < 0) return false;
    if (data.maxPrice != null && price > data.maxPrice) return false;
    if (data.onlyOffers) {
      const isOfferFlag = raw["is_offer"] === true;
      const oldPrice = raw["old_price"] == null ? null : Number(raw["old_price"]);
      const hasDiscount = oldPrice != null && oldPrice > price && price > 0;
      if (!isOfferFlag && !hasDiscount) return false;
    }
    if (allowedCategoryIds && !allowedCategoryIds.has(String(raw["category_id"] ?? ""))) {
      return false;
    }
    if (allowedBrandIds && !allowedBrandIds.has(String(raw["brand_id"] ?? ""))) {
      return false;
    }
    if (term) {
      const hay = `${raw["name"] ?? ""} ${raw["sku"] ?? ""} ${raw["description"] ?? ""}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });

  filteredRaw.sort((a, b) => {
    const pa = Number(a["price"] ?? 0);
    const pb = Number(b["price"] ?? 0);
    switch (data.sort) {
      case "mayor":
        return pb - pa || a.id.localeCompare(b.id);
      case "menor":
        return pa - pb || a.id.localeCompare(b.id);
      case "nuevos":
        return b.created_at_iso.localeCompare(a.created_at_iso) || a.id.localeCompare(b.id);
      case "ofertas": {
        const oa = Number(a["old_price"] ?? 0);
        const ob = Number(b["old_price"] ?? 0);
        return ob - oa || a.id.localeCompare(b.id);
      }
      default:
        return pa - pb || a.id.localeCompare(b.id);
    }
  });

  const products = filteredRaw.map((r) => hydrateProduct(r, categoryMap, brandMap));
  const paginated = filterAndPaginateCatalogProducts(
    products,
    {
      availability: availabilityFilter,
      onlyOffers: data.onlyOffers,
      msiMonths: data.msiMonths,
      page: requestedPage,
      pageSize,
    },
    financing,
  );

  return {
    ...paginated,
    financingVerified: financing ? financing.status !== "error" : true,
    truncatedAtCeiling: rawProducts.length >= 500,
    ceilingLimit: 500,
  };
}

export async function getHomeCatalog(): Promise<{
  categories: CatalogCategory[];
  destacados: CatalogProduct[];
  ofertas: CatalogProduct[];
}> {
  const [categories, brands, rawProducts] = await Promise.all([
    fetchPublicCategories(),
    fetchPublicBrands(),
    fetchActiveProducts(200),
  ]);

  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const brandMap = new Map(brands.map((b) => [b.id, b]));

  const sortedByPrice = [...rawProducts]
    .filter((r) => Number(r["price"] ?? 0) >= 0)
    .sort(
      (a, b) =>
        Number(a["price"] ?? 0) - Number(b["price"] ?? 0) ||
        String(a["name"] ?? "").localeCompare(String(b["name"] ?? ""), "es"),
    );

  const destacados = sortedByPrice
    .filter((r) => r["is_featured"] === true)
    .slice(0, 12)
    .map((r) => hydrateProduct(r, categoryMap, brandMap));
  const ofertas = sortedByPrice
    .filter((r) => r["is_offer"] === true)
    .slice(0, 8)
    .map((r) => hydrateProduct(r, categoryMap, brandMap));

  return {
    categories: buildCategoryTree(categories).filter((c) => !c.parentSlug),
    destacados,
    ofertas,
  };
}

/** Obtiene la URL vigente de un producto a partir de un slug histórico. */
export async function getProductRedirectTarget({ data }: { data: { slug: string } }): Promise<string | null> {
  const parsed = z.object({ slug: z.string().trim().min(1).max(120) }).parse(data);
  if (typeof window === "undefined") return fetchActiveProductSlugRedirectServer(parsed.slug);
  try {
    const redirectSnap = await getDoc(doc(db, "product_slug_redirects", parsed.slug));
    if (!redirectSnap.exists()) return null;
    const productId = redirectSnap.data()["product_id"];
    if (typeof productId !== "string" || !productId) return null;
    const activeProductSnap = await getDocs(
      query(
        collection(db, "products"),
        where("id", "==", productId),
        where("is_active", "==", true),
        limit(1),
      ),
    );
    const product = activeProductSnap.docs[0]?.data();
    const currentSlug = product?.["slug"];
    return typeof currentSlug === "string" &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(currentSlug) && currentSlug !== parsed.slug
      ? currentSlug
      : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `product_slug_redirects/${parsed.slug}`);
  }
}

export async function getProductDetail({ data }: { data: { slug: string } }) {
  const parsed = z.object({ slug: z.string() }).parse(data);

  if (typeof window === "undefined") {
    const [categories, brands, exactMatch, sampleProducts] = await Promise.all([
      fetchPublicCategoriesServer(),
      fetchPublicBrandsServer(),
      fetchActiveProductBySlugServer(parsed.slug),
      fetchActiveProductsServer(24),
    ]);
    if (!exactMatch || Number(exactMatch["price"] ?? 0) < 0) return null;

    const categoryMap = new Map(categories.map((c) => [c.id, c]));
    const brandMap = new Map(brands.map((b) => [b.id, b]));
    const product = hydrateProduct(exactMatch, categoryMap, brandMap);
    const rest = sampleProducts
      .filter((r) => r.id !== exactMatch.id && Number(r["price"] ?? 0) >= 0)
      .map((r) => hydrateProduct(r, categoryMap, brandMap));

    const relacionados = [
      ...rest.filter((p) => p.category === product.category),
      ...rest.filter((p) => p.category !== product.category),
    ].slice(0, 3);

    return { product, relacionados };
  }

  const [categories, brands, rawProducts] = await Promise.all([
    fetchPublicCategories(),
    fetchPublicBrands(),
    fetchActiveProducts(500),
  ]);

  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const brandMap = new Map(brands.map((b) => [b.id, b]));

  const match = rawProducts.find(
    (r) => String(r["slug"] ?? "") === parsed.slug && Number(r["price"] ?? 0) >= 0,
  );
  if (!match) return null;

  const product = hydrateProduct(match, categoryMap, brandMap);
  const rest = rawProducts
    .filter((r) => r.id !== match.id && Number(r["price"] ?? 0) >= 0)
    .slice(0, 24)
    .map((r) => hydrateProduct(r, categoryMap, brandMap));

  const relacionados = [
    ...rest.filter((p) => p.category === product.category),
    ...rest.filter((p) => p.category !== product.category),
  ].slice(0, 3);

  return { product, relacionados };
}

export async function getProductsShippingMeta({
  data,
}: {
  data: { slugs: string[] };
}): Promise<Record<string, boolean>> {
  const parsed = z
    .object({ slugs: z.array(z.string().trim().min(1).max(160)).max(50) })
    .parse(data);
  if (typeof window === "undefined" || parsed.slugs.length === 0) return {};

  const wanted = new Set(parsed.slugs);
  try {
    const rawProducts = await fetchActiveProducts(500);
    return Object.fromEntries(
      rawProducts
        .filter((r) => wanted.has(String(r["slug"] ?? "")))
        .map((r) => [String(r["slug"]), Boolean(r["free_shipping"])]),
    );
  } catch {
    return {};
  }
}

export async function getProductsCartMeta({
  data,
}: {
  data: { slugs: string[] };
}): Promise<Record<string, CartProductCatalogMeta>> {
  const parsed = z
    .object({ slugs: z.array(z.string().trim().min(1).max(160)).max(50) })
    .parse(data);
  if (parsed.slugs.length === 0) return {};
  if (typeof window === "undefined") return {};

  const wanted = new Set(parsed.slugs);
  const rawProducts = await fetchActiveProducts(500);

  return Object.fromEntries(
    rawProducts
      .filter((row) => wanted.has(String(row["slug"] ?? "")))
      .map((row) => {
        const parsedPrice = normalizeOptionalNumber(row["price"]);
        const parsedStock = normalizeOptionalNumber(row["stock"]);
        const slug = normalizeRequiredText(row["slug"], "");
        return [
          slug,
          {
            slug,
            name: normalizeRequiredText(row["name"], ""),
            imageUrl: normalizeOptionalImageRef(row["image_url"], { strict: true }),
            freeShipping: normalizeBoolean(row["free_shipping"], false),
            price: parsedPrice !== null && parsedPrice >= 0 ? parsedPrice : 0,
            stock:
              parsedStock !== null && Number.isInteger(parsedStock) && parsedStock >= 0
                ? parsedStock
                : 0,
            inventoryMode: normalizeOptionalText(row["inventory_mode"]),
            isActive: normalizeBoolean(row["is_active"], false),
          },
        ];
      }),
  );
}
