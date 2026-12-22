import type { BlogPost } from "@/lib/blog-data";
import type { NormalizedCatalogProduct } from "@/lib/product-normalization";
import {
  getProductSchemaAvailabilityUrl,
  resolveProductAvailability,
} from "@/lib/product-availability";

export const SITE_ORIGIN = "https://pcforever.com.mx";
export const SITE_NAME = "PC Forever";
export const SITE_LOGO_URL = `${SITE_ORIGIN}/favicon.png`;

/** Política oficial autorizada de garantía de PC Forever. */
export const AUTHORIZED_WARRANTY_POLICY =
  "La garantía depende de las condiciones del distribuidor. Si se requiere un cambio o reparación, el proceso se resuelve en un plazo de 15 a 30 días hábiles. Las condiciones aplicables se indican en la nota de remisión.";

const PLACEHOLDER_BRANDS = new Set(["genérico", "generico", "sin marca", "n/a", "none", "null"]);
const ALLOWED_SITEMAP_CHANGEFREQ = new Set([
  "always",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "never",
]);
const VALID_SITEMAP_PRIORITY_RE = /^(?:0(?:\.\d)?|1(?:\.0)?)$/;
// eslint-disable-next-line no-control-regex
const INVALID_XML_10_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g;
const FORBIDDEN_JSONLD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_JSONLD_DEPTH = 10;

/**
 * Construye una URL canónica absoluta garantizada estrictamente bajo https://pcforever.com.mx.
 * Nunca permite cambiar de origen mediante rutas protocol-relative (`//...`) o barras invertidas.
 */
export function canonicalUrl(pathname: string): string {
  const raw = typeof pathname === "string" ? pathname.trim() : "";
  if (!raw) return `${SITE_ORIGIN}/`;
  const normalizedPath = `/${raw.replace(/^[\\/]+/, "")}`;
  try {
    const resolved = new URL(normalizedPath, SITE_ORIGIN);
    if (resolved.origin !== SITE_ORIGIN || resolved.protocol !== "https:") {
      return `${SITE_ORIGIN}/`;
    }
    return resolved.href;
  } catch {
    return `${SITE_ORIGIN}/`;
  }
}

function sanitizeJsonLdValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (depth > MAX_JSONLD_DEPTH) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "object") {
    return undefined;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const sanitized = sanitizeJsonLdValue(item, depth + 1, seen);
      if (sanitized !== undefined) {
        out.push(sanitized);
      }
    }
    seen.delete(value);
    return out;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_JSONLD_KEYS.has(key)) continue;
    const sanitized = sanitizeJsonLdValue(entry, depth + 1, seen);
    if (sanitized !== undefined) {
      out[key] = sanitized;
    }
  }
  seen.delete(value);
  return out;
}

/**
 * Serializa datos JSON-LD escapando caracteres que podrían cerrar o alterar `<script>`.
 * Soporta valores `undefined`, aplica límite de profundidad y protege contra XSS.
 */
export function safeJsonLd(value: unknown): string {
  const sanitized = sanitizeJsonLdValue(value, 0, new WeakSet<object>());
  const serialized = JSON.stringify(sanitized) ?? "null";
  return serialized
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Resuelve referencias de imagen públicas a URLs absolutas HTTPS válidas. */
export function resolveProductSchemaImages(
  product: Pick<NormalizedCatalogProduct, "imageUrl" | "gallery">,
): string[] {
  const candidates = [product.imageUrl, ...(product.gallery ?? [])];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const resolved = new URL(trimmed, SITE_ORIGIN);
      if (resolved.protocol !== "https:") continue;
      if (seen.has(resolved.href)) continue;
      seen.add(resolved.href);
      out.push(resolved.href);
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * Datos estructurados del negocio local (ComputerStore / LocalBusiness)
 * usando únicamente información real y verificada presente en el sitio.
 */
export function buildLocalBusinessJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "ComputerStore",
    "@id": `${SITE_ORIGIN}/#business`,
    name: SITE_NAME,
    url: canonicalUrl("/"),
    logo: SITE_LOGO_URL,
    image: SITE_LOGO_URL,
    description:
      "Venta de computadoras, laptops, componentes, accesorios y servicio técnico especializado en México desde 2009.",
    telephone: "+52 56 2005 3397",
    email: "info@pcforever.com.mx",
    address: {
      "@type": "PostalAddress",
      streetAddress: "Av. Ignacio Manuel Altamirano 524",
      addressRegion: "Estado de México",
      addressCountry: "MX",
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: 19.4368168,
      longitude: -98.9581719,
    },
    openingHoursSpecification: [
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        opens: "09:30",
        closes: "20:00",
      },
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: ["Saturday"],
        opens: "12:30",
        closes: "18:00",
      },
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: ["Sunday"],
        opens: "12:30",
        closes: "19:30",
      },
    ],
    areaServed: {
      "@type": "Country",
      name: "México",
    },
    priceRange: "$$",
  };
}

const MAX_SCHEMA_DESCRIPTION_LENGTH = 1000;

/**
 * Limpia etiquetas HTML, bloques script/style, entidades comunes y espacios redundantes
 * para obtener texto plano seguro para metadatos y JSON-LD.
 */
export function cleanPlainText(value: string): string {
  if (typeof value !== "string" || !value) return "";
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/(?:&#39;|&apos;)/gi, "'")
    .replace(INVALID_XML_10_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateCleanText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(" ");
  const boundary = lastSpace > Math.floor(maxLength * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return boundary.replace(/[,;:\s-]+$/, "").trim();
}

function hasRealProductBrand(brand: string | undefined): string | null {
  const cleaned = cleanPlainText(brand ?? "");
  if (!cleaned || PLACEHOLDER_BRANDS.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

/**
 * Resuelve la descripción real del producto para JSON-LD `Product` sin inventar características:
 * 1. Prioriza `product.description` limpio de HTML y espacios innecesarios.
 * 2. Si está vacío, usa `product.specs` real de la ficha (texto o lista de especificaciones/componentes).
 * 3. Si tampoco hay especificaciones, compone un resumen estrictamente con los datos reales
 *    disponibles del producto (nombre, marca real, categoría y SKU).
 */
export function resolveProductSchemaDescription(product: NormalizedCatalogProduct): string {
  const directDescription = cleanPlainText(product.description ?? "");
  if (directDescription) {
    return truncateCleanText(directDescription, MAX_SCHEMA_DESCRIPTION_LENGTH);
  }

  if (typeof product.specs === "string") {
    const cleanSpecs = cleanPlainText(product.specs);
    if (cleanSpecs) {
      return truncateCleanText(cleanSpecs, MAX_SCHEMA_DESCRIPTION_LENGTH);
    }
  } else if (Array.isArray(product.specs) && product.specs.length > 0) {
    const parts: string[] = [];
    for (const entry of product.specs) {
      const label = cleanPlainText(entry.label);
      const value = cleanPlainText(entry.value);
      if (label && value) {
        parts.push(`${label}: ${value}`);
      }
    }
    if (parts.length > 0) {
      return truncateCleanText(`${parts.join(". ")}.`, MAX_SCHEMA_DESCRIPTION_LENGTH);
    }
  }

  const name = cleanPlainText(product.name ?? "");
  if (!name) return "";

  const facts: string[] = [name];
  const realBrand = hasRealProductBrand(product.brand);
  if (realBrand) {
    facts.push(`Marca: ${realBrand}`);
  }
  const categoryName = cleanPlainText(product.categoryName ?? "");
  if (categoryName) {
    facts.push(`Categoría: ${categoryName}`);
  }
  const sku = cleanPlainText(product.sku ?? "");
  if (sku) {
    facts.push(`SKU: ${sku}`);
  }

  return truncateCleanText(`${facts.join(". ")}.`, MAX_SCHEMA_DESCRIPTION_LENGTH);
}

/**
 * Construye `OfferShippingDetails` únicamente cuando el costo de paquetería nacional
 * es verificable (`product.freeShipping === true`, $0 MXN, envío nacional MX, tránsito 2–5 días).
 *
 * Para productos sin envío gratuito, la paquetería nacional y Uber/DiDi se cotizan según destino,
 * por lo que no se inventan tarifas ni se emite un `OfferShippingDetails` incompleto.
 */
export function buildProductOfferShippingDetails(
  product: Pick<NormalizedCatalogProduct, "freeShipping">,
): Record<string, unknown> | undefined {
  if (product.freeShipping !== true) {
    return undefined;
  }

  return {
    "@type": "OfferShippingDetails",
    shippingRate: {
      "@type": "MonetaryAmount",
      value: 0,
      currency: "MXN",
    },
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: "MX",
    },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      transitTime: {
        "@type": "QuantitativeValue",
        minValue: 2,
        maxValue: 5,
        unitCode: "DAY",
      },
    },
  };
}

/**
 * Datos estructurados Schema.org `Product` para fichas de producto.
 * Omite cualquier campo no verificable en lugar de inventar valores.
 * No declara `hasMerchantReturnPolicy` mientras no exista una política de devoluciones definida.
 */
export function buildProductJsonLd(product: NormalizedCatalogProduct) {
  const pageUrl = canonicalUrl(`/producto/${encodeURIComponent(product.slug)}`);
  const availability = resolveProductAvailability({
    is_active: true,
    price: product.price,
    stock: product.stock,
    inventory_mode: product.inventoryMode,
  });

  const description = resolveProductSchemaDescription(product);
  const sku = product.sku?.trim() ?? "";
  const realBrand = hasRealProductBrand(product.brand);
  const images = resolveProductSchemaImages(product);
  const shippingDetails = buildProductOfferShippingDetails(product);

  const offer: Record<string, unknown> = {
    "@type": "Offer",
    url: pageUrl,
    priceCurrency: "MXN",
    availability: getProductSchemaAvailabilityUrl(availability),
    availableDeliveryMethod: [
      "https://schema.org/ParcelService",
      "https://schema.org/OnSitePickup",
    ],
    seller: {
      "@type": "Organization",
      name: SITE_NAME,
      url: canonicalUrl("/"),
    },
  };

  if (Number.isFinite(product.price) && product.price > 0) {
    offer["price"] = product.price;
  }
  if (shippingDetails) {
    offer["shippingDetails"] = shippingDetails;
  }

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    url: pageUrl,
    offers: offer,
  };

  if (description) {
    schema["description"] = description;
  }
  if (images.length === 1) {
    schema["image"] = images[0];
  } else if (images.length > 1) {
    schema["image"] = images;
  }
  if (sku) {
    schema["sku"] = sku;
  }
  if (realBrand) {
    schema["brand"] = { "@type": "Brand", name: realBrand };
  }

  return schema;
}

/**
 * Construye metadatos de respaldo para `/producto/$slug`:
 * - `not-found` (404): incluye `noindex` para no indexar productos inexistentes o inactivos.
 * - `transient-error` (fallo temporal de Firestore/red): omite `noindex` para no desindexar un producto real.
 */
export function buildProductFallbackHead(kind: "not-found" | "transient-error") {
  if (kind === "transient-error") {
    return {
      meta: [
        { title: "Producto temporalmente no disponible | PC Forever" },
        {
          name: "description",
          content:
            "No pudimos consultar este producto en este momento. Intenta de nuevo en unos minutos.",
        },
        { property: "og:title", content: "Producto temporalmente no disponible | PC Forever" },
        {
          property: "og:description",
          content:
            "No pudimos consultar este producto en este momento. Intenta de nuevo en unos minutos.",
        },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
    };
  }
  return {
    meta: [
      { title: "Producto no disponible | PC Forever" },
      { name: "description", content: "Este producto no está disponible en PC Forever." },
      { property: "og:title", content: "Producto no disponible | PC Forever" },
      { property: "og:description", content: "Este producto no está disponible en PC Forever." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  };
}

/**
 * Datos estructurados Schema.org `BlogPosting` para artículos del blog.
 * Solo incluye información real disponible en el artículo (sin fechas ni autores inventados).
 */
export function buildBlogPostingJsonLd(post: BlogPost) {
  const pageUrl = canonicalUrl(`/blog/${encodeURIComponent(post.slug)}`);
  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.excerpt,
    inLanguage: "es-MX",
    url: pageUrl,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": pageUrl,
    },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: canonicalUrl("/"),
      logo: {
        "@type": "ImageObject",
        url: SITE_LOGO_URL,
      },
    },
  };

  if (/^\d{4}-\d{2}-\d{2}$/.test(post.date)) {
    schema["datePublished"] = post.date;
  }
  if (post.tag?.trim()) {
    schema["articleSection"] = post.tag.trim();
  }
  if (Number.isInteger(post.readMinutes) && post.readMinutes > 0) {
    schema["timeRequired"] = `PT${post.readMinutes}M`;
  }

  return schema;
}

export type SitemapEntry = {
  loc: string;
  lastmod?: string | null | undefined;
  changefreq?: "daily" | "weekly" | "monthly";
  priority?: string;
};

function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_10_CHARS_RE, "");
}

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function validateSitemapLoc(rawLoc: string): string | null {
  if (typeof rawLoc !== "string") return null;
  const cleaned = stripInvalidXmlChars(rawLoc).trim();
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "https:" || parsed.origin !== SITE_ORIGIN) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function normalizeSitemapLastmod(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = stripInvalidXmlChars(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

/** Genera un XML válido conforme al protocolo Sitemaps 0.9, validando URL, changefreq y priority. */
export function buildSitemapXml(entries: readonly SitemapEntry[]): string {
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const entry of entries) {
    const loc = validateSitemapLoc(entry.loc);
    if (!loc || seen.has(loc)) continue;
    seen.add(loc);

    const lines = [`  <url>`, `    <loc>${escapeXml(loc)}</loc>`];
    const lastmod = normalizeSitemapLastmod(entry.lastmod);
    if (lastmod) {
      lines.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
    }
    if (typeof entry.changefreq === "string" && ALLOWED_SITEMAP_CHANGEFREQ.has(entry.changefreq)) {
      lines.push(`    <changefreq>${escapeXml(entry.changefreq)}</changefreq>`);
    }
    if (typeof entry.priority === "string" && VALID_SITEMAP_PRIORITY_RE.test(entry.priority.trim())) {
      lines.push(`    <priority>${escapeXml(entry.priority.trim())}</priority>`);
    }
    lines.push(`  </url>`);
    urls.push(lines.join("\n"));
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
  ].join("\n");
}
