import { z } from "zod";

export const ASSEMBLY_SLOTS = [
  "Procesador (CPU)", "Tarjeta madre", "Memoria RAM", "Almacenamiento",
  "Tarjeta de video (GPU)", "Fuente de poder", "Gabinete", "Enfriamiento",
] as const;

export const quoteItemSchema = z.object({
  key: z.string().min(1).max(100),
  slot: z.string().trim().min(1).max(100),
  product_id: z.string().uuid().nullable(),
  name: z.string().trim().min(1).max(200),
  sku: z.string().max(100).nullable(),
  quantity: z.number().int().min(1).max(100),
  unit_cost: z.number().min(0).max(9_999_999),
});
export const QUOTE_CATEGORY_PRESETS = [
  "Gaming",
  "Oficina / Hogar",
  "Diseño / Edición",
  "Estación de trabajo",
  "Económica",
  "Streaming",
  "Empresarial",
] as const;

export const QUOTE_CATEGORY_UNCATEGORIZED = "__uncategorized__";

export function normalizeQuoteCategory(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const quoteSchema = z.object({
  id: z.string().uuid().optional(),
  project_name: z.string().trim().min(1, "Escribe el nombre del ensamble").max(200),
  category: z
    .preprocess(
      (val) => (val == null ? undefined : typeof val === "string" ? val : String(val)),
      z.string().trim().max(80).optional(),
    )
    .optional(),
  customer_name: z.string().trim().min(1, "Escribe el nombre del cliente").max(200),
  customer_contact: z.string().trim().max(300),
  validity_days: z.number().int().min(1).max(365),
  gain_percent: z.number().min(0).max(1000),
  items: z.array(quoteItemSchema).min(1, "Agrega al menos un componente").max(100),
  notes: z.string().max(10000),
});
export type QuoteItem = z.infer<typeof quoteItemSchema>;
// Historical snapshots remain readable; new saves require a valid sale margin.
export const quoteInputSchema = quoteSchema.extend({
  gain_percent: z.number().min(0).max(99.99, "El margen debe ser menor al 100 %"),
});
export type QuoteDraft = z.infer<typeof quoteSchema>;
export type QuoteArchiveFilter = "active" | "archived" | "all";

export type AssemblyQuote = QuoteDraft & {
  id: string;
  folio: string;
  created_at: string;
  cost_total: number;
  profit_total: number;
  total: number;
  archived_at?: string | null;
  archived_by?: string | null;
  linked_orders_count?: number;
  published_product_id?: string | null;
  published_product_slug?: string | null;
};

export function isQuoteArchived(quote: Pick<AssemblyQuote, "archived_at">): boolean {
  return typeof quote.archived_at === "string" && quote.archived_at.trim().length > 0;
}

export function isQuoteLinkedToOrders(quote: Pick<AssemblyQuote, "linked_orders_count">): boolean {
  return (quote.linked_orders_count ?? 0) > 0;
}

export function quoteExpiresAt(createdAt: string, days: number) {
  const date = new Date(createdAt);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}

// Cotizaciones más económicas primero; al empatar, la más antigua.
export function sortQuotesByTotal<T extends { total: number; created_at: string }>(
  quotes: readonly T[],
): T[] {
  return [...quotes].sort(
    (a, b) => a.total - b.total || a.created_at.localeCompare(b.created_at),
  );
}

export function collectQuoteCategories(
  quotes: readonly { category?: string | null | undefined }[],
): string[] {
  const byLower = new Map<string, string>();
  for (const quote of quotes) {
    const clean = normalizeQuoteCategory(quote.category);
    if (!clean) continue;
    const key = clean.toLocaleLowerCase("es");
    if (!byLower.has(key)) byLower.set(key, clean);
  }
  return Array.from(byLower.values()).sort((a, b) => a.localeCompare(b, "es"));
}

export function filterAssemblyQuotes(
  quotes: readonly AssemblyQuote[],
  archiveFilter: QuoteArchiveFilter,
  searchTerm: string,
  categoryFilter = "all",
): AssemblyQuote[] {
  const query = searchTerm.trim().toLocaleLowerCase();
  const normalizedCategoryFilter = categoryFilter.trim().toLocaleLowerCase("es");
  const filtered = quotes.filter((quote) => {
    const archived = isQuoteArchived(quote);
    if (archiveFilter === "active" && archived) return false;
    if (archiveFilter === "archived" && !archived) return false;
    const quoteCategory = normalizeQuoteCategory(quote.category);
    if (categoryFilter === QUOTE_CATEGORY_UNCATEGORIZED) {
      if (quoteCategory) return false;
    } else if (categoryFilter !== "all") {
      if (quoteCategory.toLocaleLowerCase("es") !== normalizedCategoryFilter) return false;
    }
    if (!query) return true;
    return `${quote.folio} ${quote.project_name} ${quote.customer_name} ${quoteCategory}`
      .toLocaleLowerCase()
      .includes(query);
  });
  return sortQuotesByTotal(filtered);
}

export type MappedAssemblyProductSpecs = {
  processor: string | null;
  ram: string | null;
  storage: string | null;
  motherboard: string | null;
  pc_case: string | null;
  power_supply: string | null;
  graphics_card: string | null;
  extras: string | null;
  summaryText: string;
};

function formatItemLabel(item: Pick<QuoteItem, "name" | "quantity">): string {
  return item.quantity > 1 ? `${item.name} (×${item.quantity})` : item.name;
}

/** Mapea los componentes de una cotización de ensamble a los campos técnicos del producto en tienda. */
export function mapQuoteItemsToProductSpecs(
  items: readonly QuoteItem[],
): MappedAssemblyProductSpecs {
  const buckets = {
    processor: [] as string[],
    motherboard: [] as string[],
    ram: [] as string[],
    storage: [] as string[],
    graphics_card: [] as string[],
    power_supply: [] as string[],
    pc_case: [] as string[],
    extras: [] as string[],
  };

  for (const item of items) {
    const label = formatItemLabel(item);
    switch (item.slot) {
      case "Procesador (CPU)":
        buckets.processor.push(label);
        break;
      case "Tarjeta madre":
        buckets.motherboard.push(label);
        break;
      case "Memoria RAM":
        buckets.ram.push(label);
        break;
      case "Almacenamiento":
        buckets.storage.push(label);
        break;
      case "Tarjeta de video (GPU)":
        buckets.graphics_card.push(label);
        break;
      case "Fuente de poder":
        buckets.power_supply.push(label);
        break;
      case "Gabinete":
        buckets.pc_case.push(label);
        break;
      default:
        buckets.extras.push(`${item.slot}: ${label}`);
        break;
    }
  }

  const joinOrNull = (arr: string[], maxLen: number): string | null => {
    if (arr.length === 0) return null;
    return arr.join(" · ").slice(0, maxLen);
  };

  const summaryLines = items.map((item) => `• ${item.slot}: ${formatItemLabel(item)}`);

  return {
    processor: joinOrNull(buckets.processor, 500),
    ram: joinOrNull(buckets.ram, 500),
    storage: joinOrNull(buckets.storage, 500),
    motherboard: joinOrNull(buckets.motherboard, 500),
    pc_case: joinOrNull(buckets.pc_case, 500),
    power_supply: joinOrNull(buckets.power_supply, 500),
    graphics_card: joinOrNull(buckets.graphics_card, 500),
    extras: joinOrNull(buckets.extras, 5000),
    summaryText: summaryLines.join("\n"),
  };
}

function normalizeMatchToken(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("es");
}

/** Elige automáticamente la categoría de tienda más afín a la cotización (p. ej. Gaming -> Gamer). */
export function suggestStoreCategoryForQuote(
  quoteCategory: string | undefined,
  categories: readonly { id: string; name: string; slug: string; parent_id: string | null }[],
): string {
  if (categories.length === 0) return "";

  const normalizedQuoteCat = normalizeMatchToken(quoteCategory ?? "");
  if (normalizedQuoteCat) {
    const exact = categories.find(
      (c) =>
        normalizeMatchToken(c.name) === normalizedQuoteCat ||
        normalizeMatchToken(c.slug) === normalizedQuoteCat,
    );
    if (exact) return exact.id;

    if (normalizedQuoteCat.includes("gam") || normalizedQuoteCat.includes("stream")) {
      const gamer = categories.find((c) => normalizeMatchToken(c.name).includes("gam"));
      if (gamer) return gamer.id;
    }
    if (normalizedQuoteCat.includes("oficina") || normalizedQuoteCat.includes("hogar")) {
      const office = categories.find((c) => normalizeMatchToken(c.name).includes("oficina"));
      if (office) return office.id;
    }
    if (normalizedQuoteCat.includes("mini")) {
      const mini = categories.find((c) => normalizeMatchToken(c.name).includes("mini"));
      if (mini) return mini.id;
    }
  }

  const computadoras = categories.find(
    (c) =>
      normalizeMatchToken(c.slug) === "computadoras" ||
      normalizeMatchToken(c.name) === "computadoras",
  );
  if (computadoras) return computadoras.id;

  return categories[0]?.id ?? "";
}

export const publishQuoteInputSchema = z.object({
  quote_id: z.string().uuid(),
  name: z.string().trim().min(1, "Escribe el nombre del producto").max(160),
  slug: z.string().trim().max(120).optional(),
  category_id: z.string().uuid("Selecciona una categoría de la tienda"),
  price: z.number().finite().min(1, "El precio de venta debe ser mayor a $0").max(9_999_999),
  image_url: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional(),
  description: z.string().max(20000).optional().default(""),
  badge: z.string().trim().max(40).nullable().optional().default(null),
  inventory_mode: z.enum(["tracked", "backorder", "untracked"]).default("backorder"),
  stock: z.number().int().min(0).max(999_999).default(0),
  is_active: z.boolean().default(true),
  is_featured: z.boolean().default(false),
  is_offer: z.boolean().default(false),
  free_shipping: z.boolean().default(false),
  update_existing: z.boolean().default(true),
});

export type PublishQuoteInput = z.infer<typeof publishQuoteInputSchema>;