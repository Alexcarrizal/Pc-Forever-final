import { describe, test } from "node:test";
import { strictEqual, deepStrictEqual } from "node:assert";
import { assemblyComponentCost, assemblyTotals, suggestedPrice, ROUNDING_OPTIONS } from "./pricing";
import { quoteSchema, quoteInputSchema, quoteExpiresAt, sortQuotesByTotal } from "./assembly.shared";

describe("Cotizaciones de ensambles", () => {
  const base = { cost_price: 1000, cost_amount: 1000, cost_currency: "MXN" as const, exchange_rate: null, add_iva: false };
  test("respeta el costo real sin IVA cuando no está marcado", () => {
    strictEqual(assemblyComponentCost(base, null), 1000);
  });
  test("suma IVA del 16% solo cuando el producto lo pide", () => {
    strictEqual(assemblyComponentCost({ ...base, add_iva: true }, null), 1160);
  });
  test("usa el tipo de cambio compartido al sumar IVA a USD", () => {
    strictEqual(assemblyComponentCost({ ...base, cost_amount: 100, cost_currency: "USD", exchange_rate: 18, add_iva: true }, 19), 2204);
  });
  test("no duplica IVA ya incluido en costo real", () => {
    strictEqual(assemblyComponentCost({ ...base, cost_amount: null, cost_price: 1160, add_iva: true }, null), 1160);
  });
  test("costo faltante no se sustituye por precio público", () => {
    strictEqual(assemblyComponentCost({ ...base, cost_amount: null, cost_price: null }, null), null);
  });
  test("suma cantidades y aplica margen sobre venta sin otro IVA", () => {
    deepStrictEqual(assemblyTotals([{ unit_cost: 1160, quantity: 2 }, { unit_cost: 580, quantity: 1 }], 25, "none"), { cost: 2900, gain: 966.67, total: 3866.67 });
  });
  test("calcula en centavos y acepta costo cero", () => {
    deepStrictEqual(assemblyTotals([{ unit_cost: 0.1, quantity: 3 }, { unit_cost: 0, quantity: 1 }], 20, "none"), { cost: 0.3, gain: 0.08, total: 0.38 });
    deepStrictEqual(assemblyTotals([{ unit_cost: 0, quantity: 1 }], 20, "ten"), { cost: 0, gain: 0, total: 0 });
  });
  test("costo $3774.79 y margen 20% dan $4718.49 antes del redondeo", () => {
    deepStrictEqual(assemblyTotals([{ unit_cost: 3774.79, quantity: 1 }], 20, "none"), { cost: 3774.79, gain: 943.70, total: 4718.49 });
  });
  test("usa el mismo redondeo del ensamble publicado: $4720", () => {
    deepStrictEqual(assemblyTotals([{ unit_cost: 3774.79, quantity: 1 }], 20, "ten"), { cost: 3774.79, gain: 945.21, total: 4720 });
    for (const { value } of ROUNDING_OPTIONS) {
      strictEqual(assemblyTotals([{ unit_cost: 3774.79, quantity: 1 }], 20, value).total, suggestedPrice(3774.79, 20, value));
    }
  });
  test("rechaza guardar márgenes de 100% o más y permite 20%", () => {
    const draft = { project_name: "PC", customer_name: "Cliente", customer_contact: "", validity_days: 3, gain_percent: 20, items: [{ key: "cpu", slot: "CPU", product_id: null, name: "CPU", sku: null, quantity: 1, unit_cost: 3774.79 }], notes: "" };
    strictEqual(quoteInputSchema.safeParse(draft).success, true);
    strictEqual(quoteInputSchema.safeParse({ ...draft, gain_percent: 100 }).success, false);
    strictEqual(quoteInputSchema.safeParse({ ...draft, gain_percent: 101 }).success, false);
  });
  test("vigencia de tres días respeta cambios de mes", () => {
    strictEqual(quoteExpiresAt("2026-11-29T12:00:00Z", 3).toISOString(), "2026-12-02T12:00:00.000Z");
  });
  test("no permite guardar sin componentes", () => {
    strictEqual(quoteSchema.safeParse({ project_name: "PC", customer_name: "Cliente", customer_contact: "", validity_days: 3, gain_percent: 25, items: [], notes: "" }).success, false);
  });
  test("lista cotizaciones de la más económica a la más cara", () => {
    const quotes = [
      { folio: "COT-003", total: 4720, created_at: "2026-11-20T10:00:00Z" },
      { folio: "COT-001", total: 1500.5, created_at: "2026-11-18T10:00:00Z" },
      { folio: "COT-002", total: 4720, created_at: "2026-11-19T10:00:00Z" },
    ];
    deepStrictEqual(sortQuotesByTotal(quotes).map(q => q.folio), ["COT-001", "COT-002", "COT-003"]);
    deepStrictEqual(quotes.map(q => q.folio), ["COT-003", "COT-001", "COT-002"]);
  });
});