import { deepStrictEqual, ok, strictEqual, throws } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import { buildOrderAssemblyFinancialBreakdown } from "@/lib/assembly-financial-breakdown";
import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
} from "@/lib/assembly-order-guard";
import { quoteInputSchema, quoteSchema } from "@/lib/assembly.shared";
import {
  calculateInternalCommission,
  PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
} from "@/lib/financing";
import {
  allocateOrderCentsHamilton,
  assertFiniteInRange,
  calculateLineProfitabilityMetrics,
  calculateMarkupOnCostPct,
  calculateOrderCommissionExact,
  calculateSaleMarginPct,
  computeCostWithIva,
  computeCostWithoutIva,
  fromExactCents,
  isValidUuidText,
  NUMERIC_LIMITS,
  roundHalfAwayFromZero,
  toExactCents,
  validateAndNormalizeComponentKeys,
  validateZeroPriceAndDiscountRule,
} from "@/lib/numeric-precision";
import {
  calculateOrderFinancialsFromHistoricalRates,
  ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
  summarizeOrderProfitabilityAndCommissions,
} from "@/lib/order-financial-protection";
import {
  reconstructLegacyAssemblySnapshotSchema,
  validateLegacyReconstructionAgainstOrderLine,
} from "@/lib/order-legacy-compatibility";
import {
  calculateManualOrderTotals,
  manualOrderItemInputSchema,
  type OrderAdminAccountingRecord,
  type OrderAssemblySnapshotRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";
import { priceFromMargin } from "@/lib/pricing";

const MIGRATION_08_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const PRE_VERIFY_SQL_PATH = resolve(
  process.cwd(),
  "docs/etapa-7a85/01-verificacion-previa-migracion-08.sql",
);
const POST_VERIFY_SQL_PATH = resolve(
  process.cwd(),
  "docs/etapa-7a85/02-verificacion-posterior-migracion-08.sql",
);

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_1_ID = "22222222-2222-4222-8222-222222222221";
const ITEM_2_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_3_ID = "22222222-2222-4222-8222-222222222223";
const QUOTE_1_ID = "33333333-3333-4333-8333-333333333331";
const PROD_1_ID = "44444444-4444-4444-8444-444444444441";

function stripSqlCommentsAndLiterals(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

function extractSqlSection(sql: string, startMarker: string, endMarker?: string): string {
  const start = sql.indexOf(startMarker);
  ok(start !== -1, `No se encontró el marcador SQL inicial: ${startMarker}`);
  if (!endMarker) return sql.slice(start);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, `No se encontró el marcador SQL final: ${endMarker}`);
  return sql.slice(start, end);
}

describe("Bloque 3.5.4-F · Validaciones numéricas y rentabilidad (ETAPA 7A.8.5)", () => {
  test("1. Aritmética decimal exacta y redondeo half away from zero con paridad PostgreSQL", () => {
    // Casos clásicos donde Math.round / IEEE-754 falla o diverge de PostgreSQL round(numeric, n)
    strictEqual(roundHalfAwayFromZero(1.005, 2), 1.01);
    strictEqual(roundHalfAwayFromZero(-1.005, 2), -1.01);
    strictEqual(roundHalfAwayFromZero(2.345, 2), 2.35);
    strictEqual(roundHalfAwayFromZero(-2.345, 2), -2.35);
    strictEqual(roundHalfAwayFromZero(35.855, 2), 35.86);
    strictEqual(roundHalfAwayFromZero(-35.855, 2), -35.86);
    strictEqual(roundHalfAwayFromZero("12345.67895", 4), 12345.679);
    strictEqual(roundHalfAwayFromZero("-12345.67895", 4), -12345.679);
    strictEqual(roundHalfAwayFromZero(-0.001, 2), 0);

    // Centavos exactos sin deriva binaria
    strictEqual(toExactCents(19.99), 1999);
    strictEqual(toExactCents(1.005), 101);
    strictEqual(toExactCents(-1.005), -101);
    strictEqual(fromExactCents(1999), 19.99);
    strictEqual(fromExactCents(-101), -1.01);

    // Rechazo estricto de NaN / Infinity
    throws(() => roundHalfAwayFromZero(Number.NaN, 2));
    throws(() => roundHalfAwayFromZero(Number.POSITIVE_INFINITY, 2));
    throws(() => roundHalfAwayFromZero(Number.NEGATIVE_INFINITY, 2));
    throws(() => toExactCents(Number.NaN));
    throws(() => assertFiniteInRange(Number.POSITIVE_INFINITY, "precio", 0, 100));
  });

  test("2. Costos con IVA y sin IVA exactos (16% México y 0%) sin doble gravamen", () => {
    strictEqual(computeCostWithIva(1000, 16), 1160);
    strictEqual(computeCostWithIva(862.07, 16), 1000);
    strictEqual(computeCostWithIva(0, 16), 0);
    strictEqual(computeCostWithIva(500, 0), 500);

    const breakdown = computeCostWithoutIva(1160, 16);
    strictEqual(breakdown.costWithIva, 1160);
    strictEqual(breakdown.costWithoutIva, 1000);
    strictEqual(breakdown.ivaAmount, 160);

    const oddBreakdown = computeCostWithoutIva(1000, 16);
    strictEqual(oddBreakdown.costWithoutIva, 862.07);
    strictEqual(oddBreakdown.ivaAmount, 137.93);
    strictEqual(
      toExactCents(oddBreakdown.costWithoutIva) + toExactCents(oddBreakdown.ivaAmount),
      toExactCents(oddBreakdown.costWithIva),
    );

    // Rechazo de costos o tasas IVA inválidas
    throws(() => computeCostWithIva(-1, 16));
    throws(() => computeCostWithIva(100, -5));
    throws(() => computeCostWithIva(100, 101));
    throws(() => computeCostWithoutIva(Number.NaN, 16));
  });

  test("3. Diferencia estrictamente margen sobre venta vs ganancia sobre costo y conserva semántica de pricing.ts y assembly.shared.ts", () => {
    // Costo $100, Venta $125 -> utilidad $25 -> margen sobre venta 20%, ganancia sobre costo 25%
    strictEqual(calculateSaleMarginPct(125, 100), 20);
    strictEqual(calculateMarkupOnCostPct(125, 100), 25);

    // Costo $20,000, Venta $25,000 -> utilidad $5,000 -> margen venta 20%, ganancia costo 25%
    const metrics = calculateLineProfitabilityMetrics({
      agreedTotal: 25_000,
      costTotalWithIva: 20_000,
    });
    strictEqual(metrics.grossProfit, 5_000);
    strictEqual(metrics.saleMarginPct, 20);
    strictEqual(metrics.markupOnCostPct, 25);
    strictEqual(metrics.isLoss, false);
    strictEqual(metrics.isBreakEven, false);

    // Semántica existente de pricing.ts: precio = costo / (1 - margen_venta / 100)
    // Costo $10,000 con 20% margen sobre venta -> $12,500
    strictEqual(priceFromMargin(10_000, 20), 12_500);
    strictEqual(calculateSaleMarginPct(12_500, 10_000), 20);

    // Semántica existente de assembly.shared.ts:
    // - quoteSchema (lectura histórica) admite gain_percent = 1000
    // - quoteInputSchema (nuevas cotizaciones con margen sobre venta) acota a < 100 (máx 99.99)
    strictEqual(
      quoteSchema.safeParse({
        id: QUOTE_1_ID,
        project_name: "Equipo histórico 1000%",
        customer_name: "Cliente",
        customer_contact: "5512345678",
        validity_days: 7,
        gain_percent: 1000,
        items: [
          {
            key: "cpu",
            slot: "Procesador",
            product_id: PROD_1_ID,
            name: "CPU",
            sku: "CPU-1",
            quantity: 1,
            unit_cost: 1000,
          },
        ],
        notes: "",
      }).success,
      true,
    );
    strictEqual(
      quoteInputSchema.safeParse({
        project_name: "Nuevo equipo",
        customer_name: "Cliente",
        customer_contact: "",
        validity_days: 7,
        gain_percent: 99.99,
        items: [
          {
            key: "cpu",
            slot: "Procesador",
            product_id: PROD_1_ID,
            name: "CPU",
            sku: null,
            quantity: 1,
            unit_cost: 1000,
          },
        ],
        notes: "",
      }).success,
      true,
    );
    strictEqual(
      quoteInputSchema.safeParse({
        project_name: "Margen 100% imposible en venta",
        customer_name: "Cliente",
        customer_contact: "",
        validity_days: 7,
        gain_percent: 100,
        items: [
          {
            key: "cpu",
            slot: "Procesador",
            product_id: PROD_1_ID,
            name: "CPU",
            sku: null,
            quantity: 1,
            unit_cost: 1000,
          },
        ],
        notes: "",
      }).success,
      false,
    );
  });

  test("4. Admite pérdidas, punto de equilibrio, márgenes negativos extremos y denominador cero devuelve null (jamás Infinity)", () => {
    // Punto de equilibrio (utilidad $0.00)
    const breakEven = calculateLineProfitabilityMetrics({
      agreedTotal: 15_000,
      costTotalWithIva: 15_000,
    });
    strictEqual(breakEven.grossProfit, 0);
    strictEqual(breakEven.saleMarginPct, 0);
    strictEqual(breakEven.markupOnCostPct, 0);
    strictEqual(breakEven.isBreakEven, true);
    strictEqual(breakEven.isLoss, false);

    // Pérdida moderada: costo $20,000, venta $16,000 -> utilidad -$4,000, margen -25%, sobre costo -20%
    const moderateLoss = calculateLineProfitabilityMetrics({
      agreedTotal: 16_000,
      costTotalWithIva: 20_000,
    });
    strictEqual(moderateLoss.grossProfit, -4_000);
    strictEqual(moderateLoss.saleMarginPct, -25);
    strictEqual(moderateLoss.markupOnCostPct, -20);
    strictEqual(moderateLoss.isLoss, true);

    // Margen negativo extremo que antes desbordaba numeric(9,4):
    // Venta $0.01 vs Costo $200,000 -> -1,999,999,900% (10 dígitos enteros + 4 decimales: cabe en numeric(16,4))
    // Ganancia sobre costo: -199,999.99 / 200,000 * 100 = -99.999995% -> redondeado half away from zero a 4 dec = -100%
    const extremeLoss = calculateLineProfitabilityMetrics({
      agreedTotal: 0.01,
      costTotalWithIva: 200_000,
    });
    strictEqual(extremeLoss.grossProfit, -199_999.99);
    strictEqual(extremeLoss.saleMarginPct, -1_999_999_900);
    strictEqual(Number.isFinite(extremeLoss.saleMarginPct), true);
    strictEqual(extremeLoss.markupOnCostPct, -100);

    // Denominador cero en venta (descuento 100% -> agreedTotal = 0): saleMarginPct = null (jamás -Infinity ni 0)
    const zeroAgreed = calculateLineProfitabilityMetrics({
      agreedTotal: 0,
      costTotalWithIva: 18_500,
    });
    strictEqual(zeroAgreed.grossProfit, -18_500);
    strictEqual(zeroAgreed.saleMarginPct, null);
    strictEqual(zeroAgreed.markupOnCostPct, -100);
    strictEqual(zeroAgreed.isLoss, true);

    // Denominador cero en costo (cost = 0, venta = 5,000): saleMarginPct = 100%, markupOnCostPct = null (jamás Infinity)
    const zeroCost = calculateLineProfitabilityMetrics({
      agreedTotal: 5_000,
      costTotalWithIva: 0,
    });
    strictEqual(zeroCost.grossProfit, 5_000);
    strictEqual(zeroCost.saleMarginPct, 100);
    strictEqual(zeroCost.markupOnCostPct, null);

    // Ambos cero -> ambos porcentajes null
    const bothZero = calculateLineProfitabilityMetrics({
      agreedTotal: 0,
      costTotalWithIva: 0,
    });
    strictEqual(bothZero.grossProfit, 0);
    strictEqual(bothZero.saleMarginPct, null);
    strictEqual(bothZero.markupOnCostPct, null);
    strictEqual(bothZero.isBreakEven, true);
  });

  test("5. Precios de venta cero y descuentos del 100% siguen reglas comerciales exactas y rechazan excesos", () => {
    // Servicio y manual permiten unitPrice = 0 (cortesía)
    const freeService = validateZeroPriceAndDiscountRule({
      itemType: "service",
      qty: 1,
      unitPrice: 0,
      discountAmount: 0,
    });
    strictEqual(freeService.isZeroSalePrice, true);
    strictEqual(freeService.lineTotal, 0);

    const freeManual = validateZeroPriceAndDiscountRule({
      itemType: "manual",
      qty: 2,
      unitPrice: 0,
    });
    strictEqual(freeManual.isZeroSalePrice, true);
    strictEqual(freeManual.lineTotal, 0);

    // Producto y ensamble rechazan unitPrice = 0
    throws(() =>
      validateZeroPriceAndDiscountRule({
        itemType: "product",
        qty: 1,
        unitPrice: 0,
      }),
    );
    throws(() =>
      validateZeroPriceAndDiscountRule({
        itemType: "assembly",
        qty: 1,
        unitPrice: 0,
      }),
    );

    // Descuento del 100% permitido sobre ensamble con precio > 0 -> lineTotal = 0 y margen = null
    const fullDiscountAssembly = validateZeroPriceAndDiscountRule({
      itemType: "assembly",
      qty: 1,
      unitPrice: 22_000,
      discountAmount: 22_000,
    });
    strictEqual(fullDiscountAssembly.isFullDiscount, true);
    strictEqual(fullDiscountAssembly.lineTotal, 0);
    strictEqual(calculateSaleMarginPct(fullDiscountAssembly.lineTotal, 18_000), null);

    // Descuento superior al bruto de línea -> rechazado
    throws(() =>
      validateZeroPriceAndDiscountRule({
        itemType: "assembly",
        qty: 1,
        unitPrice: 22_000,
        discountAmount: 22_000.01,
      }),
    );

    // Descuento global superior al subtotal -> rechazado por calculateManualOrderTotals
    throws(() =>
      calculateManualOrderTotals({
        items: [{ qty: 1, unit_price: 5_000, discount_amount: 0 }],
        discount_amount: 5_000.01,
        shipping_method: "recoger_tienda",
        shipping_cost: 0,
        shipping_cost_pending: false,
      }),
    );

    // Schema Zod consistente con las mismas reglas
    strictEqual(
      manualOrderItemInputSchema.safeParse({
        item_type: "assembly",
        assembly_quote_id: QUOTE_1_ID,
        qty: 1,
        unit_price: 0,
        discount_amount: 0,
      }).success,
      false,
    );
    strictEqual(
      manualOrderItemInputSchema.safeParse({
        item_type: "service",
        name: "Diagnóstico en cortesía",
        qty: 1,
        unit_price: 0,
        discount_amount: 0,
      }).success,
      true,
    );
  });

  test("6. Comisiones exactas en 2 pasos: paridad TS <-> SQL, IVA, cargo fijo, 3 modos de absorción y bloqueo público", () => {
    // Bloqueo público de traslado de comisión permanece intacto (Modo A público)
    strictEqual(PUBLIC_COMMISSION_PASS_THROUGH_ENABLED, false);

    // Paridad exacta con `calculateInternalCommission` de `financing.ts` en tarjeta con cargo fijo + IVA 16%
    const financingCalc = calculateInternalCommission({
      saleAmount: 10_000,
      msiMonths: null,
      payment_fee: 3.6,
      payment_fixed_fee: 4.5,
      payment_fee_iva: 16,
      msi_rates: { "3": 4.5, "6": 7.5, "9": 9.9, "12": 11.95, "18": 16.5, "24": 22.5 },
    });
    const exactCalc = calculateOrderCommissionExact({
      total: 10_000,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 0,
      paymentFixedFeeMxn: 4.5,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "pc_forever_100",
    });
    strictEqual(exactCalc.internalCommissionAmount, financingCalc.totalFeeAmount);
    strictEqual(exactCalc.estimatedNetAmount, financingCalc.estimatedNetAmount);
    strictEqual(exactCalc.internalCommissionPct, financingCalc.totalWithIvaPct);

    // Cargo fijo + tasa porcentual + sobretasa MSI + IVA 16% en absorción compartida (65% comercio / 35% cliente)
    // Paso 1: 12345.67 * (3.60 + 7.50) / 100 = 1370.36937 -> 1370.37
    // Paso 2: 1370.37 + 5.00 = 1375.37
    // Paso 3: IVA 16% -> 1375.37 * 0.16 = 220.0592 -> 220.06
    // Paso 4: Total comisión = 1375.37 + 220.06 = 1595.43
    // Absorción cliente 35%: 1595.43 * 0.35 = 558.4005 -> 558.40; comercio: 1595.43 - 558.40 = 1037.03
    const shared = calculateOrderFinancialsFromHistoricalRates({
      total: 12_345.67,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 7.5,
      paymentFixedFeeMxn: 5,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "shared",
      merchantAbsorptionPct: 65,
      customerAbsorptionPct: 35,
    });
    strictEqual(shared.internalCommissionAmount, 1_595.43);
    strictEqual(shared.estimatedNetAmount, 10_750.24);
    strictEqual(shared.customerAbsorbedCommissionAmount, 558.4);
    strictEqual(shared.merchantAbsorbedCommissionAmount, 1_037.03);
    strictEqual(
      toExactCents(shared.customerAbsorbedCommissionAmount) +
        toExactCents(shared.merchantAbsorbedCommissionAmount),
      toExactCents(shared.internalCommissionAmount),
    );
    strictEqual(shared.originalAmount, 11_787.27);
    strictEqual(shared.commissionExceedsSale, false);

    // Modo B (customer_100) conserva originalAmount = max(0, total - commission)
    const modeB = calculateOrderFinancialsFromHistoricalRates({
      total: 10_000,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 0,
      paymentFixedFeeMxn: 0,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "customer_100",
    });
    strictEqual(modeB.internalCommissionAmount, 417.6);
    strictEqual(modeB.merchantAbsorbedCommissionAmount, 0);
    strictEqual(modeB.customerAbsorbedCommissionAmount, 417.6);
    strictEqual(modeB.originalAmount, 9_582.4);

    // Cargo fijo mayor a la venta -> commissionExceedsSale = true y estimatedNetAmount negativo válido
    const smallSale = calculateOrderCommissionExact({
      total: 5,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 0,
      paymentFixedFeeMxn: 10,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "pc_forever_100",
    });
    strictEqual(smallSale.commissionExceedsSale, true);
    strictEqual(smallSale.internalCommissionAmount, 11.81);
    strictEqual(smallSale.estimatedNetAmount, -6.81);

    // Rechazo estricto de entradas inválidas (ya no se silencian con Math.max(0, ...))
    throws(() =>
      calculateOrderFinancialsFromHistoricalRates({
        total: Number.NaN,
        isCommissionable: true,
        paymentBaseFeePct: 3.6,
        paymentAdditionalMsiPct: 0,
        paymentFixedFeeMxn: 0,
        paymentFeeIvaPct: 16,
      }),
    );
    throws(() =>
      calculateOrderFinancialsFromHistoricalRates({
        total: 10_000,
        isCommissionable: true,
        paymentBaseFeePct: -1,
        paymentAdditionalMsiPct: 0,
        paymentFixedFeeMxn: 0,
        paymentFeeIvaPct: 16,
      }),
    );
    throws(() =>
      calculateOrderFinancialsFromHistoricalRates({
        total: 10_000,
        isCommissionable: true,
        paymentBaseFeePct: 3.6,
        paymentAdditionalMsiPct: 0,
        paymentFixedFeeMxn: 0,
        paymentFeeIvaPct: 16,
        commissionAbsorptionMode: "invalid_mode",
      }),
    );
    throws(() =>
      calculateOrderFinancialsFromHistoricalRates({
        total: 10_000,
        isCommissionable: true,
        paymentBaseFeePct: 3.6,
        paymentAdditionalMsiPct: 0,
        paymentFixedFeeMxn: 0,
        paymentFeeIvaPct: 16,
        commissionAbsorptionMode: "shared",
        merchantAbsorptionPct: 60,
        customerAbsorptionPct: 30,
      }),
    );
  });

  test("7. Prorrateo exacto centavo a centavo (Hamilton) para descuentos globales y comisiones sin duplicar importes", () => {
    // $1.00 (100 centavos) entre 3 líneas iguales -> 34 + 33 + 33 = 100 centavos exactos
    const equal3 = allocateOrderCentsHamilton(100, [
      { id: "a", sort_order: 0, weightCents: 100_000 },
      { id: "b", sort_order: 1, weightCents: 100_000 },
      { id: "c", sort_order: 2, weightCents: 100_000 },
    ]);
    strictEqual(equal3.get("a"), 34);
    strictEqual(equal3.get("b"), 33);
    strictEqual(equal3.get("c"), 33);
    strictEqual((equal3.get("a") ?? 0) + (equal3.get("b") ?? 0) + (equal3.get("c") ?? 0), 100);

    // Desglose multi-línea con 2 ensambles + 1 producto, descuento global $1,000 y comisión $500
    const orderItems: OrderLineItemRecord[] = [
      {
        id: ITEM_1_ID,
        order_id: ORDER_ID,
        item_type: "assembly",
        product_id: null,
        product_slug: null,
        service_id: null,
        assembly_quote_id: QUOTE_1_ID,
        name: "Ensamble A",
        sku: "ENS-A",
        image_url: null,
        inventory_mode_snapshot: null,
        requires_sourcing: false,
        qty: 1,
        unit_price: 20_000,
        discount_amount: 0,
        line_total: 20_000,
        notes: null,
        sort_order: 0,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: ITEM_2_ID,
        order_id: ORDER_ID,
        item_type: "assembly",
        product_id: null,
        product_slug: null,
        service_id: null,
        assembly_quote_id: QUOTE_1_ID,
        name: "Ensamble B",
        sku: "ENS-B",
        image_url: null,
        inventory_mode_snapshot: null,
        requires_sourcing: false,
        qty: 1,
        unit_price: 20_000,
        discount_amount: 0,
        line_total: 20_000,
        notes: null,
        sort_order: 1,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: ITEM_3_ID,
        order_id: ORDER_ID,
        item_type: "product",
        product_id: PROD_1_ID,
        product_slug: "monitor-27",
        service_id: null,
        assembly_quote_id: null,
        name: "Monitor 27",
        sku: "MON-27",
        image_url: null,
        inventory_mode_snapshot: "tracked",
        requires_sourcing: false,
        qty: 1,
        unit_price: 10_000,
        discount_amount: 0,
        line_total: 10_000,
        notes: null,
        sort_order: 2,
        created_at: "2026-12-01T00:00:00Z",
      },
    ];

    const makeSnapshot = (itemId: string): OrderAssemblySnapshotRecord => ({
      id: `snap-${itemId}`,
      order_id: ORDER_ID,
      order_item_id: itemId,
      assembly_quote_id: QUOTE_1_ID,
      current_version_id: `ver-${itemId}`,
      version_number: 1,
      record_origin: "original",
      evidence_reference: null,
      schema_version: 5,
      quote_folio: "COT-01",
      quote_project_name: "PC Pro",
      quote_customer_name: "Cliente",
      quote_customer_contact: "",
      quote_validity_days: 7,
      quote_notes: "",
      quote_created_at: "2026-12-01T00:00:00Z",
      quote_updated_at: "2026-12-01T00:00:00Z",
      components: [
        {
          key: "comp-1",
          slot: "CPU",
          product_id: PROD_1_ID,
          name: "Ryzen",
          sku: "CPU-1",
          quantity: 1,
          unit_cost: 16_000,
          line_cost: 16_000,
        },
      ],
      unit_cost_total_with_iva: 16_000,
      quoted_gain_percent: 20,
      quoted_unit_profit: 4_000,
      quoted_unit_total: 20_000,
      line_qty: 1,
      agreed_unit_price: 20_000,
      line_discount_amount: 0,
      line_agreed_total: 20_000,
      line_cost_total_with_iva: 16_000,
      line_gross_profit: 4_000,
      line_gross_margin_pct: 20,
      captured_by: ORDER_ID,
      captured_by_name: "Admin",
      captured_by_email: "admin@pcforever.mx",
      captured_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });

    const accounting = {
      order_id: ORDER_ID,
      internal_commission_amount: 500,
      merchant_absorbed_commission_amount: 500,
      actual_commission_amount: null,
      estimated_net_amount: 48_500,
      actual_net_amount: null,
    } as unknown as OrderAdminAccountingRecord;

    const breakdown = buildOrderAssemblyFinancialBreakdown({
      orderItems,
      snapshots: [makeSnapshot(ITEM_1_ID), makeSnapshot(ITEM_2_ID)],
      accounting,
      orderDiscountAmount: 1_000,
    });

    // Peso total = $50,000 -> cada ensamble ($20,000) recibe 40% del descuento global ($400) y 40% de comisión ($200)
    strictEqual(breakdown.lines.length, 2);
    strictEqual(breakdown.lines[0]?.allocatedOrderDiscountAmount, 400);
    strictEqual(breakdown.lines[1]?.allocatedOrderDiscountAmount, 400);
    strictEqual(breakdown.totalAllocatedAssemblyOrderDiscount, 800);
    strictEqual(breakdown.lines[0]?.allocatedCommissionAmount, 200);
    strictEqual(breakdown.lines[1]?.allocatedCommissionAmount, 200);
    strictEqual(breakdown.totalAllocatedAssemblyCommission, 400);
    // Diferenciación margen sobre venta (20%) vs ganancia sobre costo (25%)
    strictEqual(breakdown.lines[0]?.grossMarginPct, 20);
    strictEqual(breakdown.lines[0]?.markupOnCostPct, 25);
    strictEqual(breakdown.totalAssemblyGrossMarginPct, 20);
    strictEqual(breakdown.totalAssemblyMarkupOnCostPct, 25);
    strictEqual(breakdown.lines[0]?.profitAfterCommission, 3_800);
    strictEqual(breakdown.lines[0]?.profitAfterOrderDiscountAndCommission, 3_400);
    strictEqual(breakdown.isFinalAccountingNetProfit, false);
  });

  test("8. Resumen de rentabilidad jamás sustituye contabilidad histórica ausente por $0.00 y distingue utilidad operativa vs contable", () => {
    const legacyNoAccounting = summarizeOrderProfitabilityAndCommissions({
      orderTotal: 25_000,
      accounting: null,
      assemblySnapshots: [
        {
          line_agreed_total: 25_000,
          line_cost_total_with_iva: 20_000,
        },
      ],
    });
    strictEqual(legacyNoAccounting.assemblyGrossProfit, 5_000);
    strictEqual(legacyNoAccounting.assemblyGrossMarginPct, 20);
    strictEqual(legacyNoAccounting.assemblyMarkupOnCostPct, 25);
    strictEqual(legacyNoAccounting.commissionBasis, "unavailable");
    strictEqual(legacyNoAccounting.estimatedCommissionAmount, null);
    strictEqual(legacyNoAccounting.actualCommissionAmount, null);
    strictEqual(legacyNoAccounting.estimatedNetRevenue, null);
    strictEqual(legacyNoAccounting.actualNetRevenue, null);
    strictEqual(legacyNoAccounting.effectiveCommissionAmount, null);
    strictEqual(legacyNoAccounting.assemblyGrossMinusOrderCommission, null);
    strictEqual(legacyNoAccounting.isFinalAccountingNetProfit, false);
    strictEqual(
      legacyNoAccounting.profitAfterCommissionDisclaimer,
      ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
    );

    const reconciled = summarizeOrderProfitabilityAndCommissions({
      orderTotal: 25_000,
      accounting: {
        internal_commission_amount: 1_044,
        estimated_net_amount: 23_956,
        actual_commission_amount: 1_020,
        actual_net_amount: 23_980,
      },
      assemblySnapshots: [
        {
          line_agreed_total: 25_000,
          line_cost_total_with_iva: 20_000,
        },
      ],
    });
    strictEqual(reconciled.commissionBasis, "actual");
    strictEqual(reconciled.estimatedCommissionAmount, 1_044);
    strictEqual(reconciled.actualCommissionAmount, 1_020);
    strictEqual(reconciled.estimatedNetRevenue, 23_956);
    strictEqual(reconciled.actualNetRevenue, 23_980);
    strictEqual(reconciled.effectiveCommissionAmount, 1_020);
    strictEqual(reconciled.assemblyGrossMinusOrderCommission, 3_980);
    strictEqual(reconciled.isFinalAccountingNetProfit, false);
  });

  test("9. Validación estricta de componentes: contador independiente, rechazo de llaves duplicadas y UUID inválido", () => {
    strictEqual(isValidUuidText(PROD_1_ID), true);
    strictEqual(isValidUuidText("no-es-uuid"), false);

    // Contador independiente 1..N cuando key se omite
    const normalized = validateAndNormalizeComponentKeys(
      [
        { slot: "CPU", product_id: PROD_1_ID, name: "Ryzen 7", quantity: 1, unit_cost: 5_000 },
        { slot: "RAM", product_id: null, name: "DDR5 32GB", quantity: 2, unit_cost: 1_250.5 },
      ],
      "comp",
    );
    deepStrictEqual(
      normalized.components.map((c) => c.key),
      ["comp-1", "comp-2"],
    );
    strictEqual(normalized.unitCostTotalWithIva, 7_501);
    strictEqual(normalized.components[1]?.line_cost, 2_501);

    // Rechazo de llaves duplicadas
    throws(() =>
      validateAndNormalizeComponentKeys([
        { key: "slot-cpu", name: "CPU 1", quantity: 1, unit_cost: 4_000 },
        { key: "slot-cpu", name: "CPU 2", quantity: 1, unit_cost: 4_500 },
      ]),
    );

    // Rechazo de product_id no-UUID, cantidad decimal/cero, costo negativo o NaN
    throws(() =>
      validateAndNormalizeComponentKeys([
        { product_id: "invalid-uuid", name: "CPU", quantity: 1, unit_cost: 4_000 },
      ]),
    );
    throws(() =>
      validateAndNormalizeComponentKeys([{ name: "CPU", quantity: 0, unit_cost: 4_000 }]),
    );
    throws(() =>
      validateAndNormalizeComponentKeys([{ name: "CPU", quantity: 1.5, unit_cost: 4_000 }]),
    );
    throws(() =>
      validateAndNormalizeComponentKeys([{ name: "CPU", quantity: 1, unit_cost: -1 }]),
    );
    throws(() =>
      validateAndNormalizeComponentKeys([{ name: "CPU", quantity: 1, unit_cost: Number.NaN }]),
    );
  });

  test("10. Reconstrucción histórica: admite quotedGainPercent = 1000, rechaza llaves duplicadas y valida contra la línea original", () => {
    const validReconstruction = {
      orderId: ORDER_ID,
      orderItemId: ITEM_1_ID,
      evidenceReference: "Factura proveedor #FAC-2025-8821 + ticket de venta PDF",
      reason: "Reconstrucción histórica con factura de compra original",
      confirmReconstruction: true as const,
      quotedGainPercent: 1000,
      components: [
        { key: "cpu", slot: "Procesador", name: "Ryzen 5 5600", quantity: 1, unit_cost: 2_500 },
        { key: "gpu", slot: "Gráfica", name: "RTX 4060", quantity: 1, unit_cost: 6_500 },
      ],
    };

    strictEqual(reconstructLegacyAssemblySnapshotSchema.safeParse(validReconstruction).success, true);

    // quotedGainPercent > 1000 rechazado
    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validReconstruction,
        quotedGainPercent: 1000.0001,
      }).success,
      false,
    );

    // Llaves duplicadas rechazadas en reconstrucción
    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validReconstruction,
        components: [
          { key: "dup", slot: "CPU", name: "CPU", quantity: 1, unit_cost: 2_500 },
          { key: "dup", slot: "GPU", name: "GPU", quantity: 1, unit_cost: 6_500 },
        ],
      }).success,
      false,
    );

    // Validación cruzada contra línea original coherente (2 unidades × $12,000 − $1,000 desc = $23,000)
    const validated = validateLegacyReconstructionAgainstOrderLine(validReconstruction, {
      id: ITEM_1_ID,
      order_id: ORDER_ID,
      item_type: "assembly",
      qty: 2,
      unit_price: 12_000,
      discount_amount: 1_000,
      line_total: 23_000,
    });
    strictEqual(validated.unitCostTotalWithIva, 9_000);
    strictEqual(validated.lineCostTotalWithIva, 18_000);
    strictEqual(validated.lineAgreedTotal, 23_000);
    strictEqual(validated.lineGrossProfit, 5_000);
    strictEqual(validated.lineGrossMarginPct, 21.7391);
    strictEqual(validated.lineMarkupOnCostPct, 27.7778);

    // Línea original con total incoherente -> rechazada
    throws(() =>
      validateLegacyReconstructionAgainstOrderLine(validReconstruction, {
        id: ITEM_1_ID,
        order_id: ORDER_ID,
        item_type: "assembly",
        qty: 2,
        unit_price: 12_000,
        discount_amount: 1_000,
        line_total: 24_000,
      }),
    );

    // Línea que no es tipo assembly -> rechazada
    throws(() =>
      validateLegacyReconstructionAgainstOrderLine(validReconstruction, {
        id: ITEM_1_ID,
        order_id: ORDER_ID,
        item_type: "product",
        qty: 1,
        unit_price: 12_000,
        discount_amount: 0,
        line_total: 12_000,
      }),
    );
  });

  test("11. Auditoría estática de Migración 08: precisión numeric(8,4) y numeric(16,4), validación previa a FOR SHARE, contador v_comp_idx y contrato v5 / 3.5.4-f", () => {
    const sql = readFileSync(MIGRATION_08_PATH, "utf8");

    // 1. Precisión ampliada y restricción <= 1000 + coherencia de margen en ambas tablas de snapshots
    ok(sql.includes("quoted_gain_percent numeric(8,4) NOT NULL,"));
    ok(sql.includes("line_gross_margin_pct numeric(16,4) NULL,"));
    ok(sql.includes("quoted_gain_percent >= 0 AND quoted_gain_percent <= 1000"));
    strictEqual(sql.includes("quoted_gain_percent < 1000"), false);
    strictEqual(sql.includes("line_gross_margin_pct numeric(9,4)"), false);
    ok(sql.includes("order_assembly_snapshot_history_margin_coherent"));
    ok(sql.includes("order_assembly_snapshots_margin_coherent"));

    // 2. Funciones privadas estrictas + privilegios mínimos
    const requiredHelpers = [
      "private.is_valid_uuid_text(p_val text)",
      "private.is_finite_numeric(p_val numeric)",
      "private.parse_strict_uuid(",
      "private.parse_strict_boolean(",
      "private.parse_strict_integer(",
      "private.parse_strict_finite_numeric(",
      "private.validate_and_normalize_snapshot_components(",
    ];
    for (const helper of requiredHelpers) {
      ok(sql.includes(helper), `Falta helper privado en Migración 08: ${helper}`);
    }
    ok(
      sql.includes(
        "REVOKE ALL ON FUNCTION private.validate_and_normalize_snapshot_components(jsonb, text, text) FROM PUBLIC, anon, authenticated;",
      ),
    );

    // 3. Contador independiente v_comp_idx y rechazo de llaves duplicadas en componentes
    const compHelper = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.validate_and_normalize_snapshot_components(",
      "REVOKE ALL ON FUNCTION private.validate_and_normalize_snapshot_components",
    );
    ok(compHelper.includes("v_comp_idx integer := 0;"));
    ok(compHelper.includes("v_seen_keys text[] := ARRAY[]::text[];"));
    ok(compHelper.includes("v_comp_key = ANY(v_seen_keys)"));
    strictEqual(compHelper.includes("greatest(1,"), false);
    strictEqual(compHelper.includes("greatest(0,"), false);

    // 4. Validación previa de JSON y UUID ANTES de adquirir bloqueos FOR SHARE en validate_and_prepare_order_lines_v2
    const prepFn = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.validate_and_prepare_order_lines_v2(",
      "REVOKE ALL ON FUNCTION private.validate_and_prepare_order_lines_v2",
    );
    const prepFnCode = stripSqlCommentsAndLiterals(prepFn);
    const preLockValidationIdx = prepFnCode.indexOf("parse_strict_uuid(v_elem");
    const firstForShareIdx = prepFnCode.indexOf("FOR SHARE");
    ok(preLockValidationIdx !== -1, "Falta validación previa de UUID antes de bloqueos FOR SHARE");
    ok(firstForShareIdx !== -1, "Falta bloqueo FOR SHARE en validate_and_prepare_order_lines_v2");
    ok(
      preLockValidationIdx < firstForShareIdx,
      "La validación estricta de JSON/UUID debe ejecutarse ANTES de adquirir bloqueos FOR SHARE",
    );
    ok(prepFn.includes("private.validate_and_normalize_snapshot_components("));
    strictEqual(prepFn.includes("'component-' || v_idx"), false);

    // 5. Contrato v5+ / numeric_validation_enforced en get_assembly_history_protection_status
    ok(ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION >= 5);
    ok(ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION.startsWith("3.5.4-"));
    const statusFn = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
      "REVOKE ALL ON FUNCTION public.create_manual_order_atomic",
    );
    ok(statusFn.includes(`'schema_version', ${ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION}`));
    ok(statusFn.includes(`'rpc_version', '${ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION}'`));
    ok(statusFn.includes("'numeric_validation_enforced'"));
    ok(statusFn.includes("v_numeric_ready"));
  });

  test("12. Guardia fail-closed rechaza versión 3.5.4-e o numeric_validation_enforced = false y scripts 01/02 siguen 100% solo lectura", async () => {
    function buildProbe(opts: {
      numericEnforced?: boolean;
      schemaVersion?: number;
      rpcVersion?: string;
    }): AssemblyProtectionProbeClient {
      return {
        from() {
          return {
            select() {
              return {
                async limit() {
                  return { data: [], error: null };
                },
              };
            },
          };
        },
        async rpc(fn: string) {
          strictEqual(fn, ASSEMBLY_PROTECTION_STATUS_RPC);
          return {
            data: {
              ready: true,
              schema_version: opts.schemaVersion ?? ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
              rpc_version: opts.rpcVersion ?? ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
              append_only_enforced: true,
              financial_history_enforced: true,
              legacy_compatibility_enforced: true,
              numeric_validation_enforced: opts.numericEnforced ?? true,
              security_atomicity_enforced: true,
              tables_ready: true,
              triggers_ready: true,
              rpcs_ready: true,
              security_ready: true,
            },
            error: null,
          };
        },
      };
    }

    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ numericEnforced: false }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ schemaVersion: 4 }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ rpcVersion: "3.5.4-e" }))).ready,
      false,
    );
    strictEqual((await verifyAssemblyOrderProtectionReady(buildProbe({}))).ready, true);

    // Scripts de verificación previa y posterior 100% solo lectura y actualizados
    const preSql = readFileSync(PRE_VERIFY_SQL_PATH, "utf8");
    const postSql = readFileSync(POST_VERIFY_SQL_PATH, "utf8");
    const forbiddenWriteRegex =
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i;

    strictEqual(forbiddenWriteRegex.test(stripSqlCommentsAndLiterals(preSql)), false);
    strictEqual(forbiddenWriteRegex.test(stripSqlCommentsAndLiterals(postSql)), false);

    ok(preSql.includes("quotes_with_gain_1000"));
    ok(preSql.includes("zero_unit_price_lines"));
    ok(postSql.includes("numeric_precision"));
    ok(postSql.includes("validate_and_normalize_snapshot_components"));
    ok(postSql.includes(ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION));
    ok(postSql.includes("numeric_validation_enforced"));
    strictEqual(NUMERIC_LIMITS.MAX_QUOTED_GAIN_PERCENT, 1000);
  });
});
