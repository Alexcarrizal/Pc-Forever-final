import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { costInMxn, suggestedPrice, type RoundingMode } from "@/lib/pricing";
import {
  computeBulkRepriceChanges,
  resolveCategoryMargin,
  type PricingCategoryRecord,
  type PricingMarginRecord,
} from "@/lib/pricing-admin.shared";

const MARGINS: PricingMarginRecord[] = [
  { id: "m-otros", name: "Otros", margin: 30, wholesale_margin: null, sort_order: 20 },
  { id: "m-gpu", name: "Tarjetas de video", margin: 15, wholesale_margin: 10, sort_order: 9 },
  { id: "m-comp", name: "Componentes", margin: 22, wholesale_margin: 14, sort_order: 6 },
  { id: "m-mon", name: "Monitores", margin: 18, wholesale_margin: 12, sort_order: 14 },
  { id: "m-acc", name: "Accesorios", margin: 35, wholesale_margin: 20, sort_order: 3 },
];

const CATEGORIES: PricingCategoryRecord[] = [
  // Nivel 1 con enlace explícito
  { id: "c-comp", name: "Componentes", parent_id: null, pricing_margin_id: "m-comp" },
  // Nivel 2 sin enlace ni nombre coincidente -> hereda de c-comp (22%)
  { id: "c-enfriamiento", name: "Enfriamiento", parent_id: "c-comp", pricing_margin_id: null },
  // Nivel 3 -> hereda de c-enfriamiento -> c-comp (22%)
  { id: "c-liquido", name: "Enfriamiento Líquido", parent_id: "c-enfriamiento", pricing_margin_id: null },
  // Nivel 4 -> hereda 3 saltos hasta c-comp (22%)
  { id: "c-aio-360", name: "AIO 360mm", parent_id: "c-liquido", pricing_margin_id: null },
  // Nivel 5 -> excede el límite SQL de 4 niveles -> cae a Otros (30%)
  { id: "c-aio-rgb", name: "AIO 360mm ARGB", parent_id: "c-aio-360", pricing_margin_id: null },
  // Nivel 2 con coincidencia por nombre ("Tarjetas de video" = 15%)
  { id: "c-gpu", name: "  Tarjetas   de   video ", parent_id: "c-comp", pricing_margin_id: null },
  // Categoría sin margen asignado ni coincidencia de nombre -> Otros (30%)
  { id: "c-misc", name: "Varios Oficina", parent_id: null, pricing_margin_id: null },
  // Jerarquía circular: c-cyc-a <-> c-cyc-b
  { id: "c-cyc-a", name: "Ciclo A", parent_id: "c-cyc-b", pricing_margin_id: null },
  { id: "c-cyc-b", name: "Ciclo B", parent_id: "c-cyc-a", pricing_margin_id: null },
  // Auto-referencia: c-self -> c-self
  { id: "c-self", name: "Auto Padre", parent_id: "c-self", pricing_margin_id: null },
  // Padre inexistente
  { id: "c-orphan", name: "Huérfana", parent_id: "c-inexistente", pricing_margin_id: null },
];

describe("Bloque 2 (M2) — resolveCategoryMargin y computeBulkRepriceChanges", () => {
  it("resuelve categoría con margen directo por enlace explícito y por nombre normalizado", () => {
    const direct = resolveCategoryMargin("c-comp", CATEGORIES, MARGINS);
    assert.equal(direct.margin, 22);
    assert.equal(direct.name, "Componentes");
    assert.equal(direct.wholesale, 14);

    const byName = resolveCategoryMargin("c-gpu", CATEGORIES, MARGINS);
    assert.equal(byName.margin, 15);
    assert.equal(byName.name, "Tarjetas de video");
  });

  it("resuelve subcategoría con margen heredado en múltiples niveles hasta el límite de 4 niveles (equivalente a category_margins_for)", () => {
    assert.equal(resolveCategoryMargin("c-enfriamiento", CATEGORIES, MARGINS).margin, 22);
    assert.equal(resolveCategoryMargin("c-liquido", CATEGORIES, MARGINS).margin, 22);
    assert.equal(resolveCategoryMargin("c-aio-360", CATEGORIES, MARGINS).margin, 22);
    // Nivel 5 excede el límite de 4 iteraciones de SQL category_margins_for() -> Otros (30%)
    assert.equal(resolveCategoryMargin("c-aio-rgb", CATEGORIES, MARGINS).margin, 30);
  });

  it("resuelve categoría sin margen asignado cayendo en Otros (y 30% si Otros no existe)", () => {
    const res = resolveCategoryMargin("c-misc", CATEGORIES, MARGINS);
    assert.equal(res.margin, 30);
    assert.equal(res.name, "Otros");

    const withoutOtros = resolveCategoryMargin(
      "c-misc",
      CATEGORIES,
      MARGINS.filter((m) => m.name !== "Otros"),
    );
    assert.equal(withoutOtros.margin, 30);
    assert.equal(withoutOtros.name, "Otros");
  });

  it("protege contra jerarquías inválidas, huérfanas, auto-referenciales y circulares sin bucle infinito", () => {
    assert.equal(resolveCategoryMargin("c-cyc-a", CATEGORIES, MARGINS).margin, 30);
    assert.equal(resolveCategoryMargin("c-self", CATEGORIES, MARGINS).margin, 30);
    assert.equal(resolveCategoryMargin("c-orphan", CATEGORIES, MARGINS).margin, 30);
    assert.equal(resolveCategoryMargin("c-no-existe", CATEGORIES, MARGINS).margin, 30);
    assert.equal(resolveCategoryMargin(null, CATEGORIES, MARGINS).margin, 30);
  });

  it("respeta margin_manual=true y descarta target_margin obsoleto cuando margin_manual=false", () => {
    const changes = computeBulkRepriceChanges({
      costs: [
        // margin_manual=true -> usa 40 % aunque la subcategoría herede 22 %
        {
          product_id: "p-manual-margin",
          cost_price: 1000,
          cost_currency: "MXN",
          cost_amount: 1000,
          exchange_rate: null,
          add_iva: false,
          target_margin: 40,
          margin_manual: true,
          price_manual: false,
        },
        // margin_manual=false con target_margin antiguo (50 %) -> debe usar el heredado de c-liquido (22 %)
        {
          product_id: "p-auto-margin",
          cost_price: 1000,
          cost_currency: "MXN",
          cost_amount: 1000,
          exchange_rate: null,
          add_iva: false,
          target_margin: 50,
          margin_manual: false,
          price_manual: false,
        },
      ],
      products: [
        { id: "p-manual-margin", name: "AIO Manual", price: 1200, category_id: "c-liquido" },
        { id: "p-auto-margin", name: "AIO Heredado", price: 2000, category_id: "c-liquido" },
      ],
      categories: CATEGORIES,
      margins: MARGINS,
      rounding: "peso",
      dailyExchangeRate: 20,
    });

    assert.equal(changes.length, 2);
    assert.deepEqual(changes[0], {
      id: "p-manual-margin",
      name: "AIO Manual",
      from: 1200,
      to: suggestedPrice(1000, 40, "peso"), // 1667
    });
    assert.deepEqual(changes[1], {
      id: "p-auto-margin",
      name: "AIO Heredado",
      from: 2000,
      to: suggestedPrice(1000, 22, "peso"), // 1283
    });
  });

  it("respeta price_manual=true con costo positivo y fuerza $0 cuando el costo de proveedor es cero", () => {
    const changes = computeBulkRepriceChanges({
      costs: [
        {
          product_id: "p-price-manual",
          cost_price: 1000,
          cost_currency: "MXN",
          cost_amount: 1000,
          exchange_rate: null,
          add_iva: false,
          target_margin: null,
          margin_manual: false,
          price_manual: true,
        },
        {
          product_id: "p-zero-cost",
          cost_price: 0,
          cost_currency: "MXN",
          cost_amount: 0,
          exchange_rate: null,
          add_iva: false,
          target_margin: null,
          margin_manual: false,
          price_manual: true, // Incluso con precio manual, costo=0 obliga precio=$0 (Agotado)
        },
        {
          product_id: "p-zero-already",
          cost_price: 0,
          cost_currency: "USD",
          cost_amount: 0,
          exchange_rate: 20,
          add_iva: true,
          target_margin: null,
          margin_manual: false,
          price_manual: false,
        },
      ],
      products: [
        { id: "p-price-manual", name: "Precio Fijo", price: 1599, category_id: "c-comp" },
        { id: "p-zero-cost", name: "Sin Stock Proveedor", price: 2499, category_id: "c-comp" },
        { id: "p-zero-already", name: "Ya Agotado", price: 0, category_id: "c-comp" },
      ],
      categories: CATEGORIES,
      margins: MARGINS,
      rounding: "peso",
      dailyExchangeRate: 20,
    });

    assert.deepEqual(changes, [
      { id: "p-zero-cost", name: "Sin Stock Proveedor", from: 2499, to: 0 },
    ]);
  });

  it("calcula costos en USD y MXN con IVA 16 % y todos los modos de redondeo con equivalencia exacta", () => {
    const roundingModes: RoundingMode[] = ["none", "peso", "five", "ten", "99", "00"];
    for (const rounding of roundingModes) {
      const expectedUsdCost = costInMxn(100, "USD", 20.5, true); // 100 * 20.5 * 1.16 = 2378.00
      const expectedUsdPrice = suggestedPrice(expectedUsdCost, 15, rounding); // c-gpu = 15%

      const expectedMxnCost = costInMxn(500, "MXN", 1, true); // 500 * 1.16 = 580.00
      const expectedMxnPrice = suggestedPrice(expectedMxnCost, 22, rounding); // c-enfriamiento hereda 22%

      const changes = computeBulkRepriceChanges({
        costs: [
          {
            product_id: "p-usd",
            cost_price: 1900, // valor viejo antes de actualizar tipo de cambio
            cost_currency: "USD",
            cost_amount: 100,
            exchange_rate: 19,
            add_iva: true,
            target_margin: 30, // debe ignorarse porque margin_manual=false
            margin_manual: false,
            price_manual: false,
          },
          {
            product_id: "p-mxn",
            cost_price: 580,
            cost_currency: "MXN",
            cost_amount: 500,
            exchange_rate: null,
            add_iva: true,
            target_margin: null,
            margin_manual: false,
            price_manual: false,
          },
        ],
        products: [
          { id: "p-usd", name: "GPU USD", price: 1, category_id: "c-gpu" },
          { id: "p-mxn", name: "Cooler MXN", price: 1, category_id: "c-enfriamiento" },
        ],
        categories: CATEGORIES,
        margins: MARGINS,
        rounding,
        dailyExchangeRate: 20.5,
      });

      assert.equal(changes.length, 2);
      assert.equal(changes[0]?.to, expectedUsdPrice);
      assert.equal(changes[1]?.to, expectedMxnPrice);
    }
  });
});
