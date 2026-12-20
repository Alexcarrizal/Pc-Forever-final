import { deepStrictEqual, ok, strictEqual, throws } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
} from "@/lib/assembly-order-guard";
import {
  normalizeCommissionAbsorptionPolicies,
  type FinancingConfig,
} from "@/lib/financing";
import {
  assertPendingOrderFinancialChangeConfirmed,
  buildOrderFinancialChangeImpact,
  calculateOrderFinancialsFromHistoricalRates,
  classifyPendingOrderEdit,
  FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
  FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE,
  normalizeFinancialChangeReason,
  summarizeOrderProfitabilityAndCommissions,
  type ComparableExistingOrderLineWithDetails,
  type ComparableExistingOrderState,
  type ComparableIncomingOrderState,
} from "@/lib/order-financial-protection";
import {
  updatePendingManualOrderSchema,
  type OrderAdminAccountingRecord,
  type OrderRecord,
} from "@/lib/orders.shared";

const MIGRATION_08_PATH = resolve(
  "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const ORDERS_FUNCTIONS_PATH = resolve("src/lib/orders.functions.ts");
const MANUAL_ORDER_DIALOG_PATH = resolve("src/components/admin/ManualOrderDialog.tsx");
const TYPES_PATH = resolve("src/integrations/supabase/types.ts");

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractSqlSection(sql: string, startMarker: string, endMarker: string): string {
  const start = sql.indexOf(startMarker);
  ok(start >= 0, `No se encontró el marcador inicial: ${startMarker}`);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  ok(end > start, `No se encontró el marcador final: ${endMarker}`);
  return sql.slice(start, end);
}

const ORDER_ID = "11111111-1111-4111-8111-111111111101";
const ITEM_PROD_ID = "22222222-2222-4222-8222-222222222201";
const ITEM_ASM_ID = "22222222-2222-4222-8222-222222222202";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333301";
const QUOTE_ID = "44444444-4444-4444-8444-444444444401";

const HISTORICAL_ORDER: ComparableExistingOrderState = {
  user_id: null,
  customer_name: "Ana Sofía López",
  customer_phone: "55 1234 5678",
  customer_email: "ana@example.com",
  sales_channel: "whatsapp",
  shipping_method: "paqueteria",
  shipping_address: "Av. Reforma 100, CDMX",
  shipping_postal_code: "06600",
  shipping_references: "Edificio azul",
  shipping_carrier: "Estafeta",
  tracking_number: null,
  shipping_cost: 250,
  shipping_cost_pending: false,
  payment_method: "msi",
  payment_channel: "terminal_fisica",
  msi_months: 6,
  payment_reference: "VOUCHER-001",
  discount_amount: 0,
  subtotal: 20000,
  total: 20250,
  notes: "Entregar en recepción",
};

const HISTORICAL_ITEMS: ComparableExistingOrderLineWithDetails[] = [
  {
    id: ITEM_ASM_ID,
    item_type: "assembly",
    product_id: null,
    service_id: null,
    assembly_quote_id: QUOTE_ID,
    name: "PC Workstation RTX",
    sku: "COT-2026-001",
    qty: 1,
    unit_price: 20000,
    discount_amount: 0,
    notes: "Prueba de estrés 24h",
  },
];

// Tarifas congeladas históricas: 3.6% base + 7.5% MSI 6m + $0 fijo + 16% IVA => 12.876%
// Sobre $20,250: 20250 * 11.1% = 2247.75; +16% IVA = 359.64 => comisión = $2,607.39; neto = $17,642.61
const HISTORICAL_ACCOUNTING: OrderAdminAccountingRecord = {
  order_id: ORDER_ID,
  discount_reason: null,
  admin_notes: "Seguimiento interno inicial",
  payment_base_fee_pct: 3.6,
  payment_additional_msi_pct: 7.5,
  payment_fixed_fee_mxn: 0,
  payment_fee_iva_pct: 16,
  payment_channel_snapshot: "terminal_fisica",
  modality_key_snapshot: "msi_6",
  original_amount: 20250,
  agreed_final_amount: 20250,
  commission_absorption_mode: "pc_forever_100",
  merchant_absorption_pct: 100,
  customer_absorption_pct: 0,
  customer_absorbed_commission_amount: 0,
  merchant_absorbed_commission_amount: 2607.39,
  internal_commission_pct: 12.876,
  internal_commission_amount: 2607.39,
  estimated_net_amount: 17642.61,
  actual_commission_amount: null,
  actual_net_amount: null,
  commission_reconciled_at: null,
  created_by: "99999999-9999-4999-8999-999999999901",
  paid_by: null,
  cancelled_by: null,
  cancellation_reason: null,
  creation_operation_key: "create-order:hist-001",
  updated_at: "2026-12-10T12:00:00.000Z",
};

// Configuración actual más cara Y con MSI desactivados / forma de pago cambiada
const LATER_BASE_CONFIG: FinancingConfig = {
  payment_fee: 4.5,
  payment_fixed_fee: 5,
  payment_fee_iva: 16,
  payment_channel_rates: {
    terminal_fisica: { payment_fee: 4.5, payment_fixed_fee: 5 },
    enlace_manual: { payment_fee: 5.0, payment_fixed_fee: 10 },
  },
  financing_tariff_reference: "Tarifa actualizada 2027",
  financing_tariff_updated_at: "2027-01-05T00:00:00.000Z",
  msi_enabled: false,
  msi_min_amount: 50000,
  msi_rates: {
    "3": 6.0,
    "6": 9.5,
    "9": 12.0,
    "12": 15.0,
    "18": 20.0,
    "24": 25.0,
  },
  msi_enabled_months: [3],
  enabled_payment_methods: ["transferencia", "efectivo"],
};

const LATER_POLICIES = normalizeCommissionAbsorptionPolicies(null, LATER_BASE_CONFIG);

const LATER_FINANCING_CONFIG: FinancingConfig = {
  ...LATER_BASE_CONFIG,
  commission_absorption_policies: {
    ...LATER_POLICIES,
    msi_6: {
      ...LATER_POLICIES.msi_6,
      base_fee_pct: 4.5,
      additional_msi_pct: 9.5,
      fixed_fee_mxn: 5,
      iva_pct: 16,
      absorption_mode: "pc_forever_100",
      customer_share_pct: 0,
    },
    enlace_pago: {
      ...LATER_POLICIES.enlace_pago,
      base_fee_pct: 5.0,
      additional_msi_pct: 0,
      fixed_fee_mxn: 10,
      iva_pct: 16,
      absorption_mode: "pc_forever_100",
      customer_share_pct: 0,
    },
  },
};

function makeIncomingFromHistorical(
  overrides?: Partial<ComparableIncomingOrderState>,
): ComparableIncomingOrderState {
  return {
    user_id: HISTORICAL_ORDER.user_id,
    customer_name: HISTORICAL_ORDER.customer_name,
    customer_phone: HISTORICAL_ORDER.customer_phone ?? "",
    customer_email: HISTORICAL_ORDER.customer_email,
    sales_channel: HISTORICAL_ORDER.sales_channel ?? "whatsapp",
    shipping_method: "paqueteria",
    shipping_address: HISTORICAL_ORDER.shipping_address,
    shipping_postal_code: HISTORICAL_ORDER.shipping_postal_code,
    shipping_references: HISTORICAL_ORDER.shipping_references,
    shipping_carrier: HISTORICAL_ORDER.shipping_carrier,
    tracking_number: HISTORICAL_ORDER.tracking_number,
    shipping_cost: 250,
    shipping_cost_pending: false,
    payment_method: "msi",
    payment_channel: "terminal_fisica",
    msi_months: 6,
    is_historical_sale: false,
    payment_reference: HISTORICAL_ORDER.payment_reference,
    discount_amount: 0,
    discount_reason: null,
    notes: HISTORICAL_ORDER.notes,
    admin_notes: HISTORICAL_ACCOUNTING.admin_notes,
    items: HISTORICAL_ITEMS.map((item) => ({
      id: item.id,
      item_type: item.item_type,
      product_id: item.product_id,
      service_id: item.service_id,
      assembly_quote_id: item.assembly_quote_id,
      name: item.name,
      sku: item.sku,
      qty: item.qty,
      unit_price: Number(item.unit_price),
      discount_amount: Number(item.discount_amount ?? 0),
      notes: item.notes,
    })),
    ...overrides,
  };
}

describe("Bloque 3.5.4-D · Clasificación estricta en 3 categorías (operativa, comercial, financiera)", () => {
  test("clasifica cambios de teléfono, correo, dirección, CP, seguimiento, notas y notas de línea como puramente operativos sin exigir confirmación ni revalidación vigente", () => {
    const incoming = makeIncomingFromHistorical({
      customer_phone: "55 9876 5432",
      customer_email: "ana.nuevo@example.com",
      shipping_address: "Calle Juárez 45, Col. Centro, CDMX",
      shipping_postal_code: "06000",
      shipping_references: "Portón negro",
      shipping_carrier: "DHL",
      tracking_number: "DHL-99887766",
      payment_reference: "VOUCHER-001-CORREGIDO",
      notes: "Llamar 15 min antes",
      admin_notes: "Cliente confirmó nueva dirección por WhatsApp",
      items: [
        {
          ...makeIncomingFromHistorical().items[0]!,
          notes: "Actualizar etiqueta de entrega",
        },
      ],
    });

    const classification = classifyPendingOrderEdit({
      existingOrder: HISTORICAL_ORDER,
      existingItems: HISTORICAL_ITEMS,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classification.isPurelyOperational, true);
    deepStrictEqual(classification.categories, ["operational"]);
    strictEqual(classification.hasCommercialChange, false);
    strictEqual(classification.hasFinancialChange, false);
    strictEqual(classification.requiresCommercialAssemblyConfirmation, false);
    strictEqual(classification.requiresFinancialConfirmation, false);
    strictEqual(classification.requiresCurrentTariffValidation, false);
    ok(classification.changedOperationalFields.includes("customer_phone"));
    ok(classification.changedOperationalFields.includes("customer_email"));
    ok(classification.changedOperationalFields.includes("shipping_address"));
    ok(classification.changedOperationalFields.includes("shipping_postal_code"));
    ok(classification.changedOperationalFields.includes("tracking_number"));
    ok(classification.changedOperationalFields.includes("notes"));
    ok(classification.changedOperationalFields.includes("admin_notes"));
    ok(classification.changedOperationalFields.includes("line_notes"));

    // No lanza error aunque no haya confirmación financiera ni motivo
    assertPendingOrderFinancialChangeConfirmed({
      classification,
      ratePolicy: "keep_historical",
      confirmed: false,
      reason: null,
    });

    // El impacto Antes → Después conserva exactamente las tarifas históricas sin recálculo
    const impact = buildOrderFinancialChangeImpact({
      classification,
      existingOrder: HISTORICAL_ORDER,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      currentTariffPreview: null,
      financingConfig: LATER_FINANCING_CONFIG,
      ratePolicy: "keep_historical",
    });
    strictEqual(impact.before.total, 20250);
    strictEqual(impact.after.total, 20250);
    strictEqual(impact.after.internalCommissionPct, 12.876);
    strictEqual(impact.after.internalCommissionAmount, 2607.39);
    strictEqual(impact.after.estimatedNetAmount, 17642.61);
    deepStrictEqual(impact.deltas, {
      totalDelta: 0,
      commissionDelta: 0,
      estimatedNetDelta: 0,
      commissionPctDelta: 0,
    });
  });

  test("clasifica cambios de costo de envío o descuento global como financieros con tarifas históricas aplicables (misma modalidad/canal)", () => {
    const incoming = makeIncomingFromHistorical({
      shipping_cost: 450,
      discount_amount: 500,
      discount_reason: "Bonificación por ajuste de flete",
    });

    const classification = classifyPendingOrderEdit({
      existingOrder: HISTORICAL_ORDER,
      existingItems: HISTORICAL_ITEMS,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classification.isPurelyOperational, false);
    strictEqual(classification.hasFinancialChange, true);
    strictEqual(classification.hasCommercialChange, false);
    strictEqual(classification.historicalRatesApplicable, true);
    strictEqual(classification.requiresFinancialConfirmation, true);
    // No cambió forma de pago ni MSI ni eligió use_current -> NO revalida msi_enabled/msi_min_amount vigentes
    strictEqual(classification.requiresCurrentTariffValidation, false);
    strictEqual(classification.previousTotal, 20250);
    strictEqual(classification.projectedTotal, 19950);

    // Exige confirmación y motivo expreso
    throws(
      () =>
        assertPendingOrderFinancialChangeConfirmed({
          classification,
          ratePolicy: "keep_historical",
          confirmed: false,
          reason: "Ajuste de envío y descuento",
        }),
      (err: unknown) =>
        err instanceof Error && err.message === FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
    );

    throws(
      () =>
        assertPendingOrderFinancialChangeConfirmed({
          classification,
          ratePolicy: "keep_historical",
          confirmed: true,
          reason: "abc",
        }),
      (err: unknown) =>
        err instanceof Error && err.message === FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE,
    );

    // Con confirmación y motivo, recalcula usando EXCLUSIVAMENTE las tarifas históricas congeladas (12.876%)
    // y jamás las tarifas más caras de LATER_FINANCING_CONFIG (16.24% + $5 fijo)
    const impact = buildOrderFinancialChangeImpact({
      classification,
      existingOrder: HISTORICAL_ORDER,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      currentTariffPreview: null,
      financingConfig: LATER_FINANCING_CONFIG,
      ratePolicy: "keep_historical",
    });
    // 19950 * 11.1% = 2214.45; +16% IVA = 354.31 => 2568.76; neto = 17381.24
    strictEqual(impact.after.total, 19950);
    strictEqual(impact.after.internalCommissionPct, 12.876);
    strictEqual(impact.after.internalCommissionAmount, 2568.76);
    strictEqual(impact.after.estimatedNetAmount, 17381.24);
    strictEqual(impact.deltas.totalDelta, -300);
    strictEqual(impact.deltas.commissionDelta, -38.63);
    strictEqual(impact.deltas.estimatedNetDelta, -261.37);
  });

  test("impide sustitución silenciosa cuando cambia modalidad/canal (ej. MSI 6m -> Enlace de pago) y permite optar explícitamente por tarifas vigentes", () => {
    const incoming = makeIncomingFromHistorical({
      payment_method: "enlace_pago",
      payment_channel: "enlace_manual",
      msi_months: null,
    });

    const classificationKeep = classifyPendingOrderEdit({
      existingOrder: HISTORICAL_ORDER,
      existingItems: HISTORICAL_ITEMS,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classificationKeep.hasFinancialChange, true);
    strictEqual(classificationKeep.historicalRatesApplicable, false);
    ok(classificationKeep.historicalRatesInapplicableReason?.includes("msi_6"));
    ok(classificationKeep.historicalRatesInapplicableReason?.includes("enlace_pago"));

    // Jamás sustituye silenciosamente cuando el caller dejó `keep_historical`
    throws(
      () =>
        assertPendingOrderFinancialChangeConfirmed({
          classification: classificationKeep,
          ratePolicy: "keep_historical",
          confirmed: true,
          reason: "Cliente pidió pagar por enlace manual",
        }),
      /no son aplicables/,
    );

    // Al elegir explícitamente `use_current` con confirmación y motivo, calcula con tarifas vigentes
    const classificationCurrent = classifyPendingOrderEdit({
      existingOrder: HISTORICAL_ORDER,
      existingItems: HISTORICAL_ITEMS,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      ratePolicy: "use_current",
    });
    strictEqual(classificationCurrent.requiresCurrentTariffValidation, true);
    strictEqual(classificationCurrent.requiresFinancialConfirmation, true);

    assertPendingOrderFinancialChangeConfirmed({
      classification: classificationCurrent,
      ratePolicy: "use_current",
      confirmed: true,
      reason: "Cliente cambió a enlace manual; se aplican tarifas vigentes",
    });

    const impact = buildOrderFinancialChangeImpact({
      classification: classificationCurrent,
      existingOrder: HISTORICAL_ORDER,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      currentTariffPreview: null,
      financingConfig: LATER_FINANCING_CONFIG,
      ratePolicy: "use_current",
    });
    // Enlace manual en LATER_FINANCING_CONFIG: 5.0% + $10 fijo + 16% IVA
    // 20250 * 5% = 1012.50; +10 = 1022.50; IVA 16% = 163.60 => 1186.10; neto = 19063.90
    strictEqual(impact.canKeepHistoricalRates, false);
    strictEqual(impact.after.internalCommissionAmount, 1186.1);
    strictEqual(impact.after.estimatedNetAmount, 19063.9);
    strictEqual(impact.after.commissionAbsorptionMode, "pc_forever_100");
    strictEqual(impact.after.merchantAbsorptionPct, 100);
    strictEqual(impact.after.customerAbsorptionPct, 0);
  });

  test("permite cambiar a método no comisionable (transferencia/efectivo) conservando política keep_historical con comisión $0", () => {
    const incoming = makeIncomingFromHistorical({
      payment_method: "transferencia",
      payment_channel: "transferencia",
      msi_months: null,
    });

    const classification = classifyPendingOrderEdit({
      existingOrder: HISTORICAL_ORDER,
      existingItems: HISTORICAL_ITEMS,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classification.historicalRatesApplicable, true);
    strictEqual(classification.requiresFinancialConfirmation, true);

    const impact = buildOrderFinancialChangeImpact({
      classification,
      existingOrder: HISTORICAL_ORDER,
      existingAccounting: HISTORICAL_ACCOUNTING,
      incomingOrder: incoming,
      currentTariffPreview: null,
      financingConfig: LATER_FINANCING_CONFIG,
      ratePolicy: "keep_historical",
    });
    strictEqual(impact.after.internalCommissionAmount, 0);
    strictEqual(impact.after.estimatedNetAmount, 20250);
    strictEqual(impact.deltas.commissionDelta, -2607.39);
    strictEqual(impact.deltas.estimatedNetDelta, 2607.39);
  });
});

describe("Bloque 3.5.4-D · Conservación de las 3 modalidades de absorción y cálculo histórico en centavos", () => {
  test("conserva exactamente pc_forever_100, customer_100 y shared en recálculo con tasas congeladas sin leer pricing_settings", () => {
    // Modo A: 100% PC Forever
    const modeA = calculateOrderFinancialsFromHistoricalRates({
      total: 10000,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 0,
      paymentFixedFeeMxn: 0,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "pc_forever_100",
      merchantAbsorptionPct: 100,
      customerAbsorptionPct: 0,
    });
    // 10000 * 3.6% = 360; +16% = 417.60
    strictEqual(modeA.internalCommissionAmount, 417.6);
    strictEqual(modeA.merchantAbsorbedCommissionAmount, 417.6);
    strictEqual(modeA.customerAbsorbedCommissionAmount, 0);
    strictEqual(modeA.estimatedNetAmount, 9582.4);

    // Modo B: 100% Cliente (histórico/simulación preservado)
    const modeB = calculateOrderFinancialsFromHistoricalRates({
      total: 10000,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 0,
      paymentFixedFeeMxn: 0,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "customer_100",
      merchantAbsorptionPct: 0,
      customerAbsorptionPct: 100,
    });
    strictEqual(modeB.commissionAbsorptionMode, "customer_100");
    strictEqual(modeB.merchantAbsorptionPct, 0);
    strictEqual(modeB.customerAbsorptionPct, 100);
    strictEqual(modeB.merchantAbsorbedCommissionAmount, 0);
    strictEqual(modeB.customerAbsorbedCommissionAmount, 417.6);
    strictEqual(modeB.originalAmount, 9582.4);
    strictEqual(modeB.estimatedNetAmount, 9582.4);

    // Modo C: Compartida 60% PC / 40% Cliente (preservado)
    const modeC = calculateOrderFinancialsFromHistoricalRates({
      total: 10000,
      isCommissionable: true,
      paymentBaseFeePct: 3.6,
      paymentAdditionalMsiPct: 4.5,
      paymentFixedFeeMxn: 5,
      paymentFeeIvaPct: 16,
      commissionAbsorptionMode: "shared",
      merchantAbsorptionPct: 60,
      customerAbsorptionPct: 40,
    });
    // 10000 * 8.1% = 810; +5 = 815; +16% = 130.40 => 945.40
    // customer 40% = 378.16; merchant 60% = 567.24
    strictEqual(modeC.commissionAbsorptionMode, "shared");
    strictEqual(modeC.internalCommissionAmount, 945.4);
    strictEqual(modeC.customerAbsorbedCommissionAmount, 378.16);
    strictEqual(modeC.merchantAbsorbedCommissionAmount, 567.24);
    strictEqual(modeC.estimatedNetAmount, 9054.6);
  });

  test("distingue utilidad bruta de ensambles, comisión estimada, comisión real e ingreso neto sin duplicar comisiones", () => {
    // Pedido con ensamble ($20,000 pactado, $15,500 costo con IVA -> utilidad bruta $4,500) + envío $250
    const beforeReconcile = summarizeOrderProfitabilityAndCommissions({
      orderTotal: 20250,
      accounting: HISTORICAL_ACCOUNTING,
      assemblySnapshots: [
        {
          line_agreed_total: 20000,
          line_cost_total_with_iva: 15500,
          line_gross_profit: 4500,
        },
      ],
    });
    strictEqual(beforeReconcile.assemblyGrossProfit, 4500);
    strictEqual(beforeReconcile.assemblyGrossMarginPct, 22.5);
    strictEqual(beforeReconcile.estimatedCommissionAmount, 2607.39);
    strictEqual(beforeReconcile.actualCommissionAmount, null);
    strictEqual(beforeReconcile.estimatedNetRevenue, 17642.61);
    strictEqual(beforeReconcile.actualNetRevenue, null);
    strictEqual(beforeReconcile.commissionBasis, "estimated");
    strictEqual(beforeReconcile.effectiveCommissionAmount, 2607.39);
    strictEqual(beforeReconcile.assemblyGrossMinusOrderCommission, 1892.61);
    strictEqual(beforeReconcile.commissionsAppliedOnceAtOrderLevel, true);

    // Tras conciliación bancaria con comisión real $2,580.00 (neto real $17,670.00)
    const reconciledAccounting: OrderAdminAccountingRecord = {
      ...HISTORICAL_ACCOUNTING,
      actual_commission_amount: 2580,
      actual_net_amount: 17670,
      commission_reconciled_at: "2026-12-12T10:00:00.000Z",
    };
    const afterReconcile = summarizeOrderProfitabilityAndCommissions({
      orderTotal: 20250,
      accounting: reconciledAccounting,
      assemblySnapshots: [
        {
          line_agreed_total: 20000,
          line_cost_total_with_iva: 15500,
          line_gross_profit: 4500,
        },
      ],
    });
    // La utilidad bruta de ensambles NO cambia; la comisión se aplica UNA sola vez usando el dato real
    strictEqual(afterReconcile.assemblyGrossProfit, 4500);
    strictEqual(afterReconcile.estimatedCommissionAmount, 2607.39);
    strictEqual(afterReconcile.actualCommissionAmount, 2580);
    strictEqual(afterReconcile.actualNetRevenue, 17670);
    strictEqual(afterReconcile.commissionBasis, "actual");
    strictEqual(afterReconcile.effectiveCommissionAmount, 2580);
    strictEqual(afterReconcile.assemblyGrossMinusOrderCommission, 1920);
  });
});

describe("Bloque 3.5.4-D · Simulación del libro mayor privado inmutable y protección post-pago", () => {
  type AccountingHistoryEntry = {
    id: string;
    orderId: string;
    versionNumber: number;
    previousVersionId: string | null;
    eventType:
      | "created"
      | "commercial_updated"
      | "financial_updated"
      | "commercial_and_financial_updated"
      | "reconciled";
    ratePolicyApplied:
      | "initial_snapshot"
      | "keep_historical"
      | "use_current"
      | "reconciliation_only";
    reason: string;
    previousSnapshot: { total: number; commissionAmount: number; commissionPct: number } | null;
    newSnapshot: { total: number; commissionAmount: number; commissionPct: number };
    actorUserId: string;
    actorName: string;
  };

  class FinancialHistorySimulator {
    status: "pending" | "paid" | "shipped" | "delivered" | "cancelled" = "pending";
    total = 20250;
    commissionPct = 12.876;
    commissionAmount = 2607.39;
    actualCommissionAmount: number | null = null;
    actualNetAmount: number | null = null;
    history: AccountingHistoryEntry[] = [];

    constructor() {
      this.history.push({
        id: "ah-v1",
        orderId: ORDER_ID,
        versionNumber: 1,
        previousVersionId: null,
        eventType: "created",
        ratePolicyApplied: "initial_snapshot",
        reason: "Registro inicial del pedido manual y congelación de tarifas históricas.",
        previousSnapshot: null,
        newSnapshot: {
          total: this.total,
          commissionAmount: this.commissionAmount,
          commissionPct: this.commissionPct,
        },
        actorUserId: "admin-1",
        actorName: "Admin Principal",
      });
    }

    appendFinancialUpdate(params: {
      nextTotal: number;
      nextCommissionPct: number;
      nextCommissionAmount: number;
      ratePolicy: "keep_historical" | "use_current";
      reason: string;
      actorId: string;
      actorName: string;
    }) {
      if (this.status !== "pending") {
        throw new Error(
          `42501: No se permiten cambios financieros en estado ${this.status}`,
        );
      }
      const prev = this.history[this.history.length - 1]!;
      const nextVer = prev.versionNumber + 1;
      const prevSnap = {
        total: this.total,
        commissionAmount: this.commissionAmount,
        commissionPct: this.commissionPct,
      };
      this.total = params.nextTotal;
      this.commissionPct = params.nextCommissionPct;
      this.commissionAmount = params.nextCommissionAmount;

      this.history.push({
        id: `ah-v${nextVer}`,
        orderId: ORDER_ID,
        versionNumber: nextVer,
        previousVersionId: prev.id,
        eventType: "financial_updated",
        ratePolicyApplied: params.ratePolicy,
        reason: params.reason,
        previousSnapshot: prevSnap,
        newSnapshot: {
          total: this.total,
          commissionAmount: this.commissionAmount,
          commissionPct: this.commissionPct,
        },
        actorUserId: params.actorId,
        actorName: params.actorName,
      });
    }

    reconcileCommission(params: {
      actualCommission: number;
      actualNet: number;
      actorId: string;
      actorName: string;
    }) {
      // Permitido en cualquier estado (incluyendo paid/shipped/delivered/cancelled)
      // SIN tocar la comisión estimada histórica
      const prev = this.history[this.history.length - 1]!;
      const nextVer = prev.versionNumber + 1;
      this.actualCommissionAmount = params.actualCommission;
      this.actualNetAmount = params.actualNet;
      this.history.push({
        id: `ah-v${nextVer}`,
        orderId: ORDER_ID,
        versionNumber: nextVer,
        previousVersionId: prev.id,
        eventType: "reconciled",
        ratePolicyApplied: "reconciliation_only",
        reason: "Conciliación bancaria administrativa",
        previousSnapshot: prev.newSnapshot,
        newSnapshot: prev.newSnapshot,
        actorUserId: params.actorId,
        actorName: params.actorName,
      });
    }

    attemptDirectUpdateOrDelete(): never {
      throw new Error(
        "42501: El historial contable y financiero de pedidos es estrictamente inmutable",
      );
    }
  }

  test("registra v1→v2 en pendiente, protege paid/shipped/delivered/cancelled contra mutaciones financieras, permite conciliación y prohíbe UPDATE/DELETE", () => {
    const sim = new FinancialHistorySimulator();

    // v2 en pendiente con tarifas históricas preservadas
    sim.appendFinancialUpdate({
      nextTotal: 19950,
      nextCommissionPct: 12.876,
      nextCommissionAmount: 2568.76,
      ratePolicy: "keep_historical",
      reason: "Bonificación de envío acordada antes de cobro",
      actorId: "admin-2",
      actorName: "Admin Finanzas",
    });

    strictEqual(sim.history.length, 2);
    strictEqual(sim.history[0]!.newSnapshot.total, 20250);
    strictEqual(sim.history[1]!.previousVersionId, "ah-v1");
    strictEqual(sim.history[1]!.previousSnapshot?.total, 20250);
    strictEqual(sim.history[1]!.newSnapshot.total, 19950);
    strictEqual(sim.history[1]!.ratePolicyApplied, "keep_historical");

    // En paid, shipped, delivered y cancelled: bloquea mutación financiera, permite conciliación
    for (const lockedStatus of ["paid", "shipped", "delivered", "cancelled"] as const) {
      sim.status = lockedStatus;
      throws(
        () =>
          sim.appendFinancialUpdate({
            nextTotal: 15000,
            nextCommissionPct: 10,
            nextCommissionAmount: 1500,
            ratePolicy: "use_current",
            reason: "Intento de alterar pedido cerrado",
            actorId: "admin-2",
            actorName: "Admin Finanzas",
          }),
        /42501/,
      );
    }

    // Conciliación administrativa permitida en estado delivered sin sobrescribir la comisión estimada
    sim.status = "delivered";
    sim.reconcileCommission({
      actualCommission: 2550,
      actualNet: 17400,
      actorId: "admin-2",
      actorName: "Admin Finanzas",
    });

    strictEqual(sim.history.length, 3);
    strictEqual(sim.history[2]!.eventType, "reconciled");
    strictEqual(sim.history[2]!.ratePolicyApplied, "reconciliation_only");
    strictEqual(sim.commissionAmount, 2568.76); // Estimada intacta
    strictEqual(sim.actualCommissionAmount, 2550);
    strictEqual(sim.actualNetAmount, 17400);

    throws(() => sim.attemptDirectUpdateOrDelete(), /42501/);
  });
});

describe("Bloque 3.5.4-D · Verificación estructural de Migración 08, RPCs, RLS, Zod, UI y privacidad pública", () => {
  const migrationSql = readFileSync(MIGRATION_08_PATH, "utf8");
  const sqlCode = stripSqlComments(migrationSql);
  const ordersFunctionsSrc = readFileSync(ORDERS_FUNCTIONS_PATH, "utf8");
  const dialogSrc = readFileSync(MANUAL_ORDER_DIALOG_PATH, "utf8");
  const typesSrc = readFileSync(TYPES_PATH, "utf8");

  test("Migración 08 define order_accounting_history append-only, RLS admin-only, privilegios mínimos, trigger de inmutabilidad y RPC de estado v3 / 3.5.4-d", () => {
    ok(sqlCode.includes("CREATE TABLE IF NOT EXISTS public.order_accounting_history"));
    ok(sqlCode.includes("ALTER TABLE public.order_accounting_history ENABLE ROW LEVEL SECURITY;"));
    ok(
      sqlCode.includes(
        "REVOKE ALL ON TABLE public.order_accounting_history FROM PUBLIC, anon, authenticated;",
      ),
    );
    ok(
      sqlCode.includes(
        "GRANT SELECT ON TABLE public.order_accounting_history TO authenticated;",
      ),
    );
    strictEqual(
      /GRANT[^;]*(INSERT|UPDATE|DELETE)[^;]*ON TABLE public\.order_accounting_history TO authenticated/i.test(
        sqlCode,
      ),
      false,
    );

    // Sin FK directa a auth.users para identidad congelada del actor
    const accHistBlock = extractSqlSection(
      sqlCode,
      "CREATE TABLE IF NOT EXISTS public.order_accounting_history",
      "ALTER TABLE public.order_accounting_history ENABLE ROW LEVEL SECURITY;",
    );
    strictEqual(accHistBlock.includes("REFERENCES auth.users"), false);
    strictEqual(/ON DELETE CASCADE/i.test(accHistBlock), false);
    strictEqual(/ON UPDATE CASCADE/i.test(accHistBlock), false);

    // Triggers obligatorios
    ok(sqlCode.includes("CREATE TRIGGER trg_order_accounting_history_immutable"));
    ok(sqlCode.includes("CREATE TRIGGER trg_order_accounting_validate_integrity"));
    ok(sqlCode.includes("BEFORE INSERT OR UPDATE OR DELETE ON public.order_admin_accounting"));

    // Funciones puras y RPCs actualizados
    ok(sqlCode.includes("CREATE OR REPLACE FUNCTION private.compute_commission_from_frozen_rates("));
    ok(sqlCode.includes("CREATE OR REPLACE FUNCTION private.build_order_accounting_snapshot_json("));
    ok(sqlCode.includes("CREATE OR REPLACE FUNCTION public.update_order_operational_fields_atomic("));

    // Verificación de estado v3+ (actualmente v4 / 3.5.4-e tras Bloque E)
    ok(ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION >= 3);
    ok(ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION.startsWith("3.5.4-"));
    const statusRpc = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
      "REVOKE ALL ON FUNCTION public.create_manual_order_atomic",
    );
    ok(statusRpc.includes(`'schema_version', ${ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION}`));
    ok(statusRpc.includes(`'rpc_version', '${ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION}'`));
    ok(statusRpc.includes("'financial_history_enforced'"));
    ok(statusRpc.includes("order_accounting_history"));
    ok(statusRpc.includes("trg_order_accounting_history_immutable"));
    ok(statusRpc.includes("trg_order_accounting_validate_integrity"));
  });

  test("verifyAssemblyOrderProtectionReady bloquea fail-closed si falta order_accounting_history o financial_history_enforced=false", async () => {
    function buildProbe(opts: {
      accountingHistoryError?: boolean;
      financialHistoryEnforced?: boolean;
      rpcVersion?: string;
    }): AssemblyProtectionProbeClient {
      return {
        from(table: string) {
          return {
            select() {
              return {
                async limit() {
                  if (table === "order_accounting_history" && opts.accountingHistoryError) {
                    return {
                      data: null,
                      error: { code: "42P01", message: "relation order_accounting_history does not exist" },
                    };
                  }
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
              schema_version: ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
              rpc_version: opts.rpcVersion ?? ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
              append_only_enforced: true,
              financial_history_enforced: opts.financialHistoryEnforced ?? true,
              legacy_compatibility_enforced: true,
              numeric_validation_enforced: true,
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
      (await verifyAssemblyOrderProtectionReady(buildProbe({ accountingHistoryError: true }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ financialHistoryEnforced: false }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ rpcVersion: "3.5.4-c" }))).ready,
      false,
    );
    strictEqual((await verifyAssemblyOrderProtectionReady(buildProbe({}))).ready, true);
  });

  test("orders.shared.ts, orders.functions.ts, ManualOrderDialog.tsx y types.ts cablean el contrato financiero y mantienen las respuestas públicas libres de costos/comisiones", () => {
    // Zod schema acepta commissionRatePolicy y rechaza PAN/CVV en financialChangeReason
    const parsedValid = updatePendingManualOrderSchema.safeParse({
      orderId: ORDER_ID,
      expectedUpdatedAt: "2026-12-10T12:00:00.000Z",
      commissionRatePolicy: "keep_historical",
      confirmFinancialChange: true,
      financialChangeReason: "Ajuste de envío autorizado por administración",
      order: {
        customer_name: "Ana Sofía López",
        customer_phone: "55 1234 5678",
        sales_channel: "whatsapp",
        shipping_method: "recoger_tienda",
        shipping_cost_pending: false,
        shipping_cost: 0,
        payment_method: "transferencia",
        discount_amount: 0,
        items: [{ item_type: "product", product_id: PRODUCT_ID, qty: 1, unit_price: 1500 }],
      },
    });
    strictEqual(parsedValid.success, true);

    const parsedWithCvv = updatePendingManualOrderSchema.safeParse({
      orderId: ORDER_ID,
      expectedUpdatedAt: "2026-12-10T12:00:00.000Z",
      commissionRatePolicy: "use_current",
      confirmFinancialChange: true,
      financialChangeReason: "Pago confirmado con CVV 123",
      order: {
        customer_name: "Ana Sofía López",
        customer_phone: "55 1234 5678",
        sales_channel: "whatsapp",
        shipping_method: "recoger_tienda",
        shipping_cost_pending: false,
        shipping_cost: 0,
        payment_method: "transferencia",
        discount_amount: 0,
        items: [{ item_type: "product", product_id: PRODUCT_ID, qty: 1, unit_price: 1500 }],
      },
    });
    strictEqual(parsedWithCvv.success, false);
    strictEqual(normalizeFinancialChangeReason("  ok  ").valid, false);
    strictEqual(normalizeFinancialChangeReason("Ajuste válido").valid, true);

    // Cableado en servidor y UI
    ok(ordersFunctionsSrc.includes("classifyPendingOrderEdit"));
    ok(ordersFunctionsSrc.includes("assertPendingOrderFinancialChangeConfirmed"));
    ok(ordersFunctionsSrc.includes("skipCurrentTariffValidation"));
    ok(ordersFunctionsSrc.includes("order_accounting_history"));
    ok(ordersFunctionsSrc.includes("commission_rate_policy"));
    ok(ordersFunctionsSrc.includes("confirm_financial_change"));
    ok(ordersFunctionsSrc.includes("financial_change_reason"));

    ok(dialogSrc.includes("classifyPendingOrderEdit"));
    ok(dialogSrc.includes("buildOrderFinancialChangeImpact"));
    ok(dialogSrc.includes("financial-order-change-reason"));
    ok(dialogSrc.includes("confirm-financial-order-change"));
    ok(dialogSrc.includes("Conservar tarifas históricas"));
    ok(dialogSrc.includes("Aplicar tarifas vigentes actuales"));
    ok(typesSrc.includes("order_accounting_history: {"));

    // Privacidad estricta: `getMyOrders` y `ORDER_CUSTOMER_SAFE_COLUMNS` jamás incluyen datos internos
    const safeColsMatch = ordersFunctionsSrc.match(
      /const ORDER_CUSTOMER_SAFE_COLUMNS =\s*"([^"]+)";/,
    );
    ok(safeColsMatch?.[1]);
    const safeCols = safeColsMatch[1];
    for (const forbidden of [
      "internal_commission",
      "estimated_net",
      "actual_commission",
      "actual_net",
      "payment_base_fee",
      "payment_fee_iva",
      "accounting_history",
      "admin_notes",
      "unit_cost",
      "line_gross_profit",
    ]) {
      strictEqual(
        safeCols.includes(forbidden),
        false,
        `ORDER_CUSTOMER_SAFE_COLUMNS no debe exponer ${forbidden}`,
      );
    }

    // Verificación en tiempo de compilación de que OrderRecord no contiene accounting_history ni comisiones
    const publicOrderSample: OrderRecord = {
      id: ORDER_ID,
      order_number: "PCF-2026-0001",
      customer_name: "Cliente",
      customer_email: null,
      customer_phone: "5512345678",
      items: [],
      subtotal: 1000,
      fee: 0,
      total: 1000,
      shipping_method: "recoger_tienda",
      shipping_address: null,
      payment_method: "transferencia",
      msi_months: null,
      status: "pending",
      created_at: "2026-12-10T12:00:00.000Z",
    };
    strictEqual("accounting_history" in publicOrderSample, false);
    strictEqual("internal_commission_amount" in publicOrderSample, false);
  });
});
