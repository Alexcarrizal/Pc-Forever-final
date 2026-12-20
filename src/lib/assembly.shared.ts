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
export const quoteSchema = z.object({
  id: z.string().uuid().optional(),
  project_name: z.string().trim().min(1, "Escribe el nombre del ensamble").max(200),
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

export function filterAssemblyQuotes(
  quotes: readonly AssemblyQuote[],
  archiveFilter: QuoteArchiveFilter,
  searchTerm: string,
): AssemblyQuote[] {
  const query = searchTerm.trim().toLocaleLowerCase();
  const filtered = quotes.filter((quote) => {
    const archived = isQuoteArchived(quote);
    if (archiveFilter === "active" && archived) return false;
    if (archiveFilter === "archived" && !archived) return false;
    if (!query) return true;
    return `${quote.folio} ${quote.project_name} ${quote.customer_name}`
      .toLocaleLowerCase()
      .includes(query);
  });
  return sortQuotesByTotal(filtered);
}