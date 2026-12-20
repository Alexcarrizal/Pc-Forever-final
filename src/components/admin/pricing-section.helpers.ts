import { useQuery } from "@tanstack/react-query";

import { costInMxn } from "@/lib/pricing";
import { resolveCategoryMargin } from "@/lib/pricing-admin.shared";
import { getPricingAdmin, type PricingAdminData } from "@/lib/pricing.functions";

export type CostInput = {
  cost_currency: "MXN" | "USD";
  cost_amount: string;
  exchange_rate: string;
  add_iva: boolean;
  margin_manual: boolean;
  price_manual: boolean;
  target_margin: string;
  supplier_url: string;
};

export function usePricingAdmin() {
  return useQuery({ queryKey: ["pricing-admin"], queryFn: () => getPricingAdmin() });
}

/** Margen objetivo de una categoría: enlace explícito → grupo con el mismo nombre → padre → "Otros". */
export function marginForCategory(
  data: PricingAdminData | undefined,
  categoryId: string,
  parentOf?: (id: string) => string | null,
) {
  if (!data) return { margin: 30, name: "Otros", wholesale: null as number | null };
  const allIds = new Set<string>([
    ...Object.keys(data.categoryNames),
    ...Object.keys(data.categoryMargins),
    ...Object.keys(data.categoryParents ?? {}),
  ]);
  if (categoryId) allIds.add(categoryId);
  const categories = Array.from(allIds).map((id) => ({
    id,
    name: data.categoryNames[id] ?? "",
    parent_id: parentOf ? parentOf(id) : (data.categoryParents?.[id] ?? null),
    pricing_margin_id: data.categoryMargins[id] ?? null,
  }));
  return resolveCategoryMargin(categoryId, categories, data.margins);
}

/** Costo final en MXN (centavos exactos): monto × tipo de cambio × (1 + IVA). */
export function finalCostMxn(c: CostInput): number {
  const amount = Number(c.cost_amount) || 0;
  const rate = c.cost_currency === "USD" ? Number(c.exchange_rate) || 0 : 1;
  return costInMxn(amount, c.cost_currency, rate, c.add_iva);
}
