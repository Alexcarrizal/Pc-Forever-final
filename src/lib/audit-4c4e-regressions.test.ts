import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { fetchAllCatalogRows } from "@/lib/catalog-batch";
import {
  calculateInternalCommission,
  calculateProfitabilitySimulation,
  resolveStrictMsiSurchargePct,
  validateCommissionTotals,
  type FinancingConfig,
} from "@/lib/financing";
import { DEFAULT_MSI_ADDITIONAL_RATES } from "@/lib/financing-defaults.server";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";
import { validateMsiSelectionForOrder } from "@/lib/orders-admin.shared";
import { manualOrderInputSchema, updateOrderOperationalFieldsSchema } from "@/lib/orders.shared";

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return readFileSync(join(ROOT, relPath), "utf8");
}

function makeBaseFinancingConfig(overrides: Partial<FinancingConfig> = {}): FinancingConfig {
  return {
    payment_fee: 3.6,
    payment_fixed_fee: 0,
    payment_fee_iva: 16,
    msi_enabled: true,
    msi_min_amount: 500,
    msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
    msi_enabled_months: [3, 6, 9, 12],
    enabled_payment_methods: [
      "efectivo",
      "transferencia",
      "tarjeta_debito",
      "tarjeta_credito",
      "msi",
      "enlace_pago",
      "apartado",
      "convenir",
    ],
    payment_channel_rates: {},
    ...overrides,
  };
}

describe("Etapa 4C.4.E — H01: Árbol de rutas limpio y sin rutas eliminadas", () => {
  it("src/routeTree.gen.ts no contiene referencias a pago, clip-webhook ni video.$name", () => {
    const routeTree = readProjectFile("src/routeTree.gen.ts");

    assert.equal(routeTree.includes("./routes/pago"), false);
    assert.equal(routeTree.includes("/pago"), false);
    assert.equal(routeTree.includes("clip-webhook"), false);
    assert.equal(routeTree.includes("video.$name"), false);
  });

  it("todas las importaciones de rutas en src/routeTree.gen.ts apuntan a archivos reales", () => {
    const routeTree = readProjectFile("src/routeTree.gen.ts");
    const importRegex = /from\s+['"](\.\/routes\/[^'"]+)['"]/g;
    const matches = Array.from(routeTree.matchAll(importRegex));

    assert.ok(matches.length >= 10);
    for (const m of matches) {
      const importPath = m[1];
      assert.ok(importPath);
      const rel = importPath.replace(/^\.\//, "src/");
      const existsTsx = existsSync(join(ROOT, `${rel}.tsx`));
      const existsTs = existsSync(join(ROOT, `${rel}.ts`));
      assert.equal(existsTsx || existsTs, true, `Ruta faltante: ${rel}`);
    }
  });
});

describe("Etapa 4C.4.E — H02: Eliminación de precios diferenciados heredados (uniformidad pública)", () => {
  it("la Migración 02 mantiene card_price igual a price y transfer_price NULL cuando transfer_enabled = false", () => {
    const migration02 = readProjectFile(
      "supabase/migrations/20261208000200_pricing_financing_and_quotes.sql",
    );

    assert.equal(migration02.includes("v_card := v_sale;"), true);
    assert.equal(migration02.includes("NEW.card_price := NEW.price;"), true);
    assert.equal(migration02.includes("NEW.transfer_price := NULL;"), true);
    assert.equal(
      migration02.includes("v_card := private.round_sale_price(v_sale * (1 + v_card_fee"),
      false,
    );
  });

  it("pricing.functions.ts no guarda transfer_enabled=true ni escribe recargo card_price > price", () => {
    const pricingFn = readProjectFile("src/lib/pricing.functions.ts");

    assert.equal(pricingFn.includes("transfer_enabled: false"), true);
    assert.equal(pricingFn.includes("transfer_price: null"), true);
    assert.equal(pricingFn.includes("card_price: price"), true);
  });

  it("la tienda pública (carrito y ficha de producto) no aplica precios diferenciados por método de pago", () => {
    const carrito = readProjectFile("src/routes/carrito.tsx");
    const producto = readProjectFile("src/routes/producto.$slug.tsx");

    assert.equal(carrito.includes("const transferSavings = 0;"), true);
    assert.equal(producto.includes("transferDiscountActive ? ("), false);
  });
});

describe("Etapa 4C.4.E — H03: Validación integral de financiamiento (TS + Servidor + SQL)", () => {
  it("rechaza tasas MSI faltantes, nulas o negativas sin fallback silencioso a 0%", () => {
    const incompleteRates = { "3": 4.5, "6": 7.5, "9": 9.9, "12": 11.95, "18": 17.7 } as Record<
      string,
      number
    >;

    assert.throws(
      () =>
        resolveStrictMsiSurchargePct({
          msiMonths: 24,
          msi_rates: incompleteRates,
        }),
      /24 meses/i,
    );

    assert.throws(() =>
      calculateInternalCommission({
        saleAmount: 5000,
        msiMonths: 24,
        payment_fee: 3.6,
        payment_fixed_fee: 0,
        payment_fee_iva: 16,
        msi_rates: incompleteRates,
      }),
    );

    const errorsMissing = validateCommissionTotals({
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: incompleteRates,
    });
    assert.ok(errorsMissing.length > 0);

    const errorsNegative = validateCommissionTotals({
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "6": -1 },
    });
    assert.ok(errorsNegative.length > 0);
  });

  it("rechaza overrides inválidos en payment_channel_rates (IVA por canal, tasas negativas, >=100% o canal desconocido)", () => {
    const withChannelIva = validateCommissionTotals({
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
      payment_channel_rates: {
        terminal_fisica: {
          payment_fee: 3.5,
          // @ts-expect-error prueba explícita de campo prohibido
          payment_fee_iva: 8,
        },
      },
    });
    assert.equal(
      withChannelIva.some((e) => e.includes("payment_fee_iva")),
      true,
    );

    const withBadMsiOverride = validateCommissionTotals({
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
      payment_channel_rates: {
        enlace_manual: {
          msi_rates: { "3": -2 },
        },
      },
    });
    assert.ok(withBadMsiOverride.length > 0);

    const withTotalOver100 = validateCommissionTotals({
      payment_fee: 45,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": 50 },
    });
    assert.equal(
      withTotalOver100.some((e) => e.includes("100%")),
      true,
    );

    const withChannelTotalOver100 = validateCommissionTotals({
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
      payment_channel_rates: {
        enlace_manual: {
          payment_fee: 45,
          msi_rates: { "12": 45 },
        },
      },
    });
    assert.equal(
      withChannelTotalOver100.some((e) => e.includes("100%")),
      true,
    );
  });

  it("marca commissionExceedsSale, alerta loss y permite conciliar neto negativo cuando la comisión fija + IVA supera la venta", () => {
    const comm = calculateInternalCommission({
      saleAmount: 10,
      msiMonths: null,
      payment_fee: 3.6,
      payment_fixed_fee: 15,
      payment_fee_iva: 16,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
    });

    // 10 * 3.6% = 0.36; + 15.00 fija = 15.36; IVA 16% = 2.46; total = 17.82; neto = -7.82
    assert.equal(comm.commissionBeforeIvaAmount, 15.36);
    assert.equal(comm.ivaAmount, 2.46);
    assert.equal(comm.totalFeeAmount, 17.82);
    assert.equal(comm.estimatedNetAmount, -7.82);
    assert.equal(comm.commissionExceedsSale, true);

    const sim = calculateProfitabilitySimulation({
      salePrice: 10,
      commercialCost: 2,
      config: makeBaseFinancingConfig({ payment_fixed_fee: 15 }),
    });
    const cardRow = sim.rows.find((r) => r.modalityKey === "tarjeta_1_exhibicion");
    assert.equal(cardRow?.alertLevel, "loss");
    assert.equal(cardRow?.netReceivedMxn, -7.82);

    const reconciliationParsed = updateOrderOperationalFieldsSchema.safeParse({
      orderId: "11111111-1111-4111-8111-111111111111",
      expectedUpdatedAt: "2026-12-08T12:00:00Z",
      actualCommissionAmount: 17.82,
      actualNetAmount: -7.82,
    });
    assert.equal(reconciliationParsed.success, true);
  });

  it("distingue nuevas ofertas comerciales de registro de ventas manuales históricas sin relajar tasas MSI", () => {
    const config = makeBaseFinancingConfig({
      enabled_payment_methods: ["efectivo", "transferencia", "tarjeta_debito"],
      msi_enabled: false,
      msi_enabled_months: [3],
      msi_min_amount: 1000,
    });

    // Nueva oferta con método desactivado -> bloqueada
    const blockedMethod = validateMsiSelectionForOrder({
      paymentMethod: "enlace_pago",
      msiMonths: null,
      orderTotal: 2000,
      financingConfig: config,
      isHistoricalSale: false,
    });
    assert.equal(blockedMethod.valid, false);

    // Venta manual histórica con método actualmente desactivado -> permitida
    const allowedHistoricalMethod = validateMsiSelectionForOrder({
      paymentMethod: "enlace_pago",
      msiMonths: null,
      orderTotal: 2000,
      financingConfig: config,
      isHistoricalSale: true,
    });
    assert.equal(allowedHistoricalMethod.valid, true);

    // Venta manual histórica con MSI de 12 meses aunque MSI esté desactivado en tienda -> permitida si existe tasa válida
    const allowedHistoricalMsi = validateMsiSelectionForOrder({
      paymentMethod: "msi",
      msiMonths: 12,
      orderTotal: 400,
      financingConfig: config,
      isHistoricalSale: true,
    });
    assert.equal(allowedHistoricalMsi.valid, true);

    // Venta manual histórica con tasa MSI faltante -> RECHAZADA (nunca 0% silencioso)
    const missingRateConfig = makeBaseFinancingConfig({
      msi_rates: {
        "3": 4.5,
        "6": 7.5,
        "9": 9.9,
        "12": Number.NaN,
        "18": 17.7,
        "24": 23.5,
      },
    });
    const rejectedHistoricalMissingRate = validateMsiSelectionForOrder({
      paymentMethod: "msi",
      msiMonths: 12,
      orderTotal: 2000,
      financingConfig: missingRateConfig,
      isHistoricalSale: true,
    });
    assert.equal(rejectedHistoricalMissingRate.valid, false);

    // El esquema de entrada acepta is_historical_sale con default false
    const parsedDefault = manualOrderInputSchema.safeParse({
      customer_name: "Cliente Prueba",
      customer_phone: "5512345678",
      sales_channel: "whatsapp",
      shipping_method: "convenir",
      payment_method: "efectivo",
      items: [{ item_type: "manual", name: "Servicio", qty: 1, unit_price: 500 }],
    });
    assert.equal(parsedDefault.success, true);
    if (parsedDefault.success) {
      assert.equal(parsedDefault.data.is_historical_sale, false);
    }
  });

  it("resolvePublicFinancingFromRows falla cerrado ante payment_channel_rates corruptos y mantiene contrato público de 4 claves", () => {
    const badChannels = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
        payment_fee: 3.6,
        payment_fixed_fee: 0,
        payment_fee_iva: 16,
        payment_channel_rates: {
          terminal_fisica: { payment_fee_iva: 8 },
        },
      },
      siteRow: {
        msi_enabled_months: [3, 6, 12],
        enabled_payment_methods: ["efectivo", "msi"],
      },
    });

    assert.equal(badChannels.msiEnabled, false);
    assert.deepEqual(badChannels.enabledMonths, []);
    assert.deepEqual(Object.keys(badChannels).sort(), [
      "enabledMonths",
      "minAmount",
      "msiEnabled",
      "status",
    ]);
  });

  it("verifica paridad estructural en Migraciones 02 y 03 (sin fallback 0% MSI, sin IVA por canal, con is_valid_payment_channel_rates e is_historical_sale)", () => {
    const migration02 = readProjectFile(
      "supabase/migrations/20261208000200_pricing_financing_and_quotes.sql",
    );
    const migration03 = readProjectFile("supabase/migrations/20261208000300_manual_orders.sql");

    assert.equal(migration02.includes("private.is_valid_payment_channel_rates"), true);
    assert.equal(migration02.includes("pricing_settings_payment_channel_rates_valid"), true);

    assert.equal(migration03.includes("v_channel_cfg ->> 'payment_fee_iva'"), false);
    assert.equal(
      migration03.includes("coalesce((v_ps.msi_rates ->> p_msi_months::text)::numeric, 0)"),
      false,
    );
    assert.equal(migration03.includes("v_is_historical"), true);
    assert.equal(migration03.includes("is_historical_sale"), true);
    assert.equal(
      migration03.includes("v_pct_before_iva := round(v_safe_total * (v_base + v_add) / 100.0, 2);"),
      true,
    );
  });
});

describe("Etapa 4C.4.E — H04: Límite defensivo del catálogo nunca trunca silenciosamente", () => {
  it("fetchAllCatalogRows reporta truncatedAtCeiling y ceilingLimit exactos al alcanzar el techo", async () => {
    const result = await fetchAllCatalogRows<{ id: number }>(
      async (from, to) => {
        const count = to - from + 1;
        return {
          data: Array.from({ length: count }, (_, idx) => ({ id: from + idx })),
          error: null,
        };
      },
      { batchSize: 1000, maxRows: 3000 },
    );

    assert.equal(result.rows.length, 3000);
    assert.equal(result.batchesFetched, 3);
    assert.equal(result.truncatedAtCeiling, true);
    assert.equal(result.ceilingLimit, 3000);
  });

  it("catalog.functions.ts registra advertencia y catalogo.tsx muestra aviso visible cuando hay truncamiento", () => {
    const catalogFn = readProjectFile("src/lib/catalog.functions.ts");
    const catalogoRoute = readProjectFile("src/routes/catalogo.tsx");

    assert.equal(catalogFn.includes("batchResult.truncatedAtCeiling"), true);
    assert.equal(catalogFn.includes("console.warn("), true);
    assert.equal(catalogFn.includes("ceilingLimit: batchResult.ceilingLimit"), true);

    assert.equal(catalogoRoute.includes("catalogPage?.truncatedAtCeiling"), true);
    assert.equal(catalogoRoute.includes("productos evaluados por consulta"), true);
  });
});
