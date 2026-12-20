import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ADMIN_VALUE_UNAVAILABLE_LABEL,
  buildAccountingVersionTimeline,
  buildAssemblyVersionTimeline,
  buildPrivateOrderFinancialSummary,
  CASH_IN_STORE_NO_COMMISSION_LABEL,
  compareAccountingHistoryVersions,
  compareAssemblySnapshotVersions,
  computeAssemblyQuoteProfitMetrics,
  describePendingOrderEditCategories,
  evaluateReconstructionUiGate,
  filterQuotesByLinkStatus,
  formatAdminDeductionMoney,
  formatAdminMoneyOrUnavailable,
  formatAdminPercentOrUnavailable,
  formatAdminSignedMoneyOrUnavailable,
  formatAdminSignedPercentOrUnavailable,
  formatAdminUiError,
  getCommissionAbsorptionPresentation,
  LEGACY_RECONSTRUCTION_UI_EXECUTION_AUTHORIZED,
  resolveActualCommissionDisplay,
  resolveRatePolicyUiState,
} from "@/lib/admin-order-ui";
import {
  cancelRestoreDialogState,
  createInitialRestoreDialogState,
  finishRestoreDialogError,
  finishRestoreDialogSuccess,
  openRestoreDialogState,
  startRestoreDialogRequest,
} from "@/lib/assembly-dialogs";
import type { AssemblyQuote } from "@/lib/assembly.shared";
import { formatCurrencyMXN, PUBLIC_COMMISSION_PASS_THROUGH_ENABLED } from "@/lib/financing";
import { classifyPendingOrderEdit } from "@/lib/order-financial-protection";
import { formatMXN } from "@/lib/store-data";
import type {
  AdminOrderDetailRecord,
  OrderAccountingHistoryRecord,
  OrderAssemblySnapshotEventRecord,
  OrderAssemblySnapshotHistoryRecord,
  OrderAssemblySnapshotRecord,
  OrderLineItemRecord,
} from "@/lib/orders.shared";

// -----------------------------------------------------------------------------
// Fixtures deterministas para pruebas del Bloque 3.5.4-H
// -----------------------------------------------------------------------------

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_ASM_ACTIVE_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_ASM_RETIRED_ID = "33333333-3333-4333-8333-333333333333";
const ITEM_ASM_LEGACY_ID = "44444444-4444-4444-8444-444444444444";
const QUOTE_A_ID = "55555555-5555-4555-8555-555555555555";
const QUOTE_B_ID = "66666666-6666-4666-8666-666666666666";
const ADMIN_ID = "77777777-7777-4777-8777-777777777777";

function makeBaseOrderItem(overrides: Partial<OrderLineItemRecord> = {}): OrderLineItemRecord {
  return {
    id: ITEM_ASM_ACTIVE_ID,
    order_id: ORDER_ID,
    item_type: "assembly",
    product_id: null,
    product_slug: null,
    service_id: null,
    assembly_quote_id: QUOTE_A_ID,
    name: "PC Gamer Ryzen 7",
    sku: "PCF-ENS-001",
    qty: 1,
    unit_price: 20_000,
    discount_amount: 0,
    line_total: 20_000,
    inventory_mode_snapshot: null,
    requires_sourcing: false,
    notes: null,
    image_url: null,
    sort_order: 0,
    created_at: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshotRecord(
  overrides: Partial<OrderAssemblySnapshotRecord> = {},
): OrderAssemblySnapshotRecord {
  return {
    id: "snap-active-1",
    schema_version: 2,
    order_id: ORDER_ID,
    order_item_id: ITEM_ASM_ACTIVE_ID,
    assembly_quote_id: QUOTE_A_ID,
    current_version_id: "ver-2",
    version_number: 2,
    record_origin: "original",
    evidence_reference: null,
    change_reason: "Ajuste acordado con cliente",
    quote_folio: "PCF-2026-0001",
    quote_project_name: "PC Gamer Ryzen 7",
    quote_customer_name: "Carlos Méndez",
    quote_customer_contact: "5512345678",
    quote_validity_days: 5,
    quote_notes: "",
    quote_created_at: "2026-12-09T10:00:00.000Z",
    quote_updated_at: "2026-12-09T10:00:00.000Z",
    components: [
      {
        key: "cpu-1",
        slot: "CPU",
        product_id: null,
        name: "AMD Ryzen 7 7800X3D",
        sku: "CPU-7800X3D",
        quantity: 1,
        unit_cost: 8_000,
        line_cost: 8_000,
      },
      {
        key: "gpu-1",
        slot: "GPU",
        product_id: null,
        name: "NVIDIA RTX 4070 Super",
        sku: "GPU-4070S",
        quantity: 1,
        unit_cost: 8_000,
        line_cost: 8_000,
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
    captured_by: ADMIN_ID,
    captured_by_name: "Admin Principal",
    captured_by_email: "admin@pcforever.mx",
    captured_at: "2026-12-10T11:00:00.000Z",
    updated_at: "2026-12-10T11:00:00.000Z",
    ...overrides,
  };
}

function makeDetailRecord(
  overrides: Partial<AdminOrderDetailRecord> = {},
): AdminOrderDetailRecord {
  const histV1: OrderAssemblySnapshotHistoryRecord = {
    id: "ver-1",
    schema_version: 2,
    order_id: ORDER_ID,
    line_identity_id: ITEM_ASM_ACTIVE_ID,
    assembly_quote_id: QUOTE_A_ID,
    version_number: 1,
    previous_version_id: null,
    event_type: "created",
    record_origin: "original",
    evidence_reference: null,
    change_reason: "Captura inicial del pedido",
    quote_folio: "PCF-2026-0001",
    quote_project_name: "PC Gamer Ryzen 7",
    quote_customer_name: "Carlos Méndez",
    quote_customer_contact: "5512345678",
    quote_validity_days: 5,
    quote_notes: "",
    quote_created_at: "2026-12-09T10:00:00.000Z",
    quote_updated_at: "2026-12-09T10:00:00.000Z",
    components: [
      {
        key: "cpu-1",
        slot: "CPU",
        product_id: null,
        name: "AMD Ryzen 7 7800X3D",
        sku: "CPU-7800X3D",
        quantity: 1,
        unit_cost: 7_500,
        line_cost: 7_500,
      },
      {
        key: "ram-1",
        slot: "RAM",
        product_id: null,
        name: "DDR5 32GB 6000MHz",
        sku: "RAM-32",
        quantity: 1,
        unit_cost: 2_500,
        line_cost: 2_500,
      },
    ],
    unit_cost_total_with_iva: 10_000,
    quoted_gain_percent: 20,
    quoted_unit_profit: 2_500,
    quoted_unit_total: 12_500,
    line_qty: 1,
    agreed_unit_price: 12_500,
    line_discount_amount: 0,
    line_agreed_total: 12_500,
    line_cost_total_with_iva: 10_000,
    line_gross_profit: 2_500,
    line_gross_margin_pct: 20,
    captured_by: ADMIN_ID,
    captured_by_name: "Admin Principal",
    captured_by_email: "admin@pcforever.mx",
    captured_at: "2026-12-10T10:00:00.000Z",
  };

  const histV2: OrderAssemblySnapshotHistoryRecord = {
    ...histV1,
    id: "ver-2",
    version_number: 2,
    previous_version_id: "ver-1",
    event_type: "commercial_updated",
    change_reason: "Upgrade de GPU solicitado por el cliente",
    components: makeSnapshotRecord().components,
    unit_cost_total_with_iva: 16_000,
    quoted_unit_profit: 4_000,
    quoted_unit_total: 20_000,
    agreed_unit_price: 20_000,
    line_agreed_total: 20_000,
    line_cost_total_with_iva: 16_000,
    line_gross_profit: 4_000,
    line_gross_margin_pct: 20,
    captured_at: "2026-12-10T11:00:00.000Z",
  };

  const retiredHist: OrderAssemblySnapshotHistoryRecord = {
    ...histV1,
    id: "ver-retired-1",
    line_identity_id: ITEM_ASM_RETIRED_ID,
    assembly_quote_id: QUOTE_B_ID,
    quote_folio: "PCF-2026-0002",
    quote_project_name: "PC Oficina Retirada",
    captured_at: "2026-12-10T09:00:00.000Z",
  };

  const retiredEvent: OrderAssemblySnapshotEventRecord = {
    id: "ev-retired-1",
    order_id: ORDER_ID,
    line_identity_id: ITEM_ASM_RETIRED_ID,
    event_type: "line_removed",
    from_version_id: "ver-retired-1",
    to_version_id: null,
    from_assembly_quote_id: QUOTE_B_ID,
    to_assembly_quote_id: null,
    from_item_type: "assembly",
    to_item_type: null,
    reason: "Cliente canceló el segundo equipo antes del pago",
    actor_user_id: ADMIN_ID,
    actor_name: "Admin Principal",
    actor_email: "admin@pcforever.mx",
    metadata: {},
    created_at: "2026-12-10T10:30:00.000Z",
  };

  const accHist1: OrderAccountingHistoryRecord = {
    id: "acc-v1",
    order_id: ORDER_ID,
    version_number: 1,
    previous_version_id: null,
    event_type: "created",
    change_categories: ["initial"],
    rate_policy_applied: "initial_snapshot",
    reason: "Captura inicial del pedido",
    previous_snapshot: null,
    new_snapshot: {
      modality_key_snapshot: "tarjeta_credito",
      payment_channel_snapshot: "terminal_fisica",
      commission_absorption_mode: "pc_forever_100",
      agreed_final_amount: 12_500,
      internal_commission_pct: 4.176,
      internal_commission_amount: 522,
      estimated_net_amount: 11_978,
      actual_commission_amount: null,
      actual_net_amount: null,
    },
    delta_summary: {},
    actor_user_id: ADMIN_ID,
    actor_name: "Admin Principal",
    actor_email: "admin@pcforever.mx",
    created_at: "2026-12-10T10:00:00.000Z",
  };

  const accHist2: OrderAccountingHistoryRecord = {
    id: "acc-v2",
    order_id: ORDER_ID,
    version_number: 2,
    previous_version_id: "acc-v1",
    event_type: "commercial_and_financial_updated",
    change_categories: ["commercial", "financial"],
    rate_policy_applied: "keep_historical",
    reason: "Upgrade de GPU manteniendo tasa histórica",
    previous_snapshot: accHist1.new_snapshot,
    new_snapshot: {
      modality_key_snapshot: "tarjeta_credito",
      payment_channel_snapshot: "terminal_fisica",
      commission_absorption_mode: "pc_forever_100",
      agreed_final_amount: 20_000,
      internal_commission_pct: 4.176,
      internal_commission_amount: 835.2,
      estimated_net_amount: 19_164.8,
      actual_commission_amount: 830,
      actual_net_amount: 19_170,
    },
    delta_summary: { agreed_final_amount_delta: 7500 },
    actor_user_id: ADMIN_ID,
    actor_name: "Admin Principal",
    actor_email: "admin@pcforever.mx",
    created_at: "2026-12-10T11:00:00.000Z",
  };

  return {
    id: ORDER_ID,
    order_number: "PCF-2026-00010",
    user_id: null,
    customer_name: "Carlos Méndez",
    customer_phone: "5512345678",
    customer_email: "carlos@example.com",
    sales_channel: "whatsapp",
    shipping_method: "recoger_tienda",
    shipping_address: null,
    shipping_postal_code: null,
    shipping_references: null,
    shipping_carrier: null,
    tracking_number: null,
    shipping_cost: 0,
    shipping_cost_pending: false,
    payment_method: "tarjeta_credito",
    payment_channel: "terminal_fisica",
    msi_months: null,
    payment_reference: null,
    subtotal: 20_000,
    discount_amount: 0,
    fee: 0,
    total: 20_000,
    status: "paid",
    notes: null,
    items: [],
    created_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T11:00:00.000Z",
    payment_confirmed_at: "2026-12-10T12:00:00.000Z",
    cancelled_at: null,
    accounting: {
      order_id: ORDER_ID,
      discount_reason: null,
      admin_notes: null,
      payment_channel_snapshot: "terminal_fisica",
      modality_key_snapshot: "tarjeta_credito",
      payment_base_fee_pct: 3.6,
      payment_additional_msi_pct: 0,
      payment_fee_iva_pct: 16,
      original_amount: 20_000,
      agreed_final_amount: 20_000,
      commission_absorption_mode: "pc_forever_100",
      merchant_absorption_pct: 100,
      customer_absorption_pct: 0,
      customer_absorbed_commission_amount: 0,
      merchant_absorbed_commission_amount: 835.2,
      internal_commission_pct: 4.176,
      internal_commission_amount: 835.2,
      estimated_net_amount: 19_164.8,
      actual_commission_amount: 830,
      actual_net_amount: 19_170,
      commission_reconciled_at: "2026-12-11T10:00:00.000Z",
      created_by: ADMIN_ID,
      paid_by: ADMIN_ID,
      cancelled_by: null,
      cancellation_reason: null,
      creation_operation_key: "create-1",
      updated_at: "2026-12-11T10:00:00.000Z",
    },
    accounting_history: [accHist1, accHist2],
    order_items: [makeBaseOrderItem()],
    assembly_snapshots: [makeSnapshotRecord()],
    assembly_snapshot_history: [histV1, histV2, retiredHist],
    assembly_snapshot_events: [retiredEvent],
    events: [],
    inventory_movements: [],
    current_product_stocks: {},
    ...overrides,
  };
}

function makeQuote(overrides: Partial<AssemblyQuote> = {}): AssemblyQuote {
  return {
    id: QUOTE_A_ID,
    folio: "PCF-2026-0100",
    project_name: "PC Workstation",
    customer_name: "Cliente Demo",
    customer_contact: "5511223344",
    validity_days: 5,
    gain_percent: 20,
    items: [
      {
        key: "k1",
        slot: "CPU",
        product_id: null,
        name: "Ryzen 7",
        sku: "CPU-1",
        unit_cost: 8_000,
        quantity: 1,
      },
    ],
    notes: "",
    cost_total: 8_000,
    profit_total: 2_000,
    total: 10_000,
    created_at: "2026-12-10T10:00:00.000Z",
    archived_at: null,
    archived_by: null,
    linked_orders_count: 0,
    ...overrides,
  };
}

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (full.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

// -----------------------------------------------------------------------------
// 1. Vista financiera privada: costos con/sin IVA, margen vs ganancia, No disponible vs $0.00
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Vista financiera privada y distinción No disponible vs $0.00", () => {
  test("calcula costos con y sin IVA exactos, diferencia margen sobre venta (20%) vs ganancia sobre costo (25%) y marca utilidad tras comisión como no contable final", () => {
    const detail = makeDetailRecord();
    const summary = buildPrivateOrderFinancialSummary(detail);

    // Costo total con IVA = $16,000 -> sin IVA = $13,793.10 + IVA $2,206.90 === $16,000.00
    strictEqual(summary.assemblyCostWithIva, 16_000);
    strictEqual(summary.assemblyCostWithoutIva, 13_793.1);
    strictEqual(summary.assemblyCostIvaAmount, 2_206.9);
    strictEqual(
      Math.round((summary.assemblyCostWithoutIva! + summary.assemblyCostIvaAmount!) * 100),
      1_600_000,
    );

    // Venta = $20,000, Costo = $16,000 -> Utilidad bruta = $4,000
    // Margen sobre venta = 4000 / 20000 = 20.00%
    // Ganancia sobre costo (markup) = 4000 / 16000 = 25.00%
    strictEqual(summary.assemblyGrossProfit, 4_000);
    strictEqual(summary.assemblySaleMarginPct, 20);
    strictEqual(summary.assemblyMarkupOnCostPct, 25);

    // Comisiones estimada y real conciliada + ingreso neto
    strictEqual(summary.estimatedCommissionAmount, 835.2);
    strictEqual(summary.actualCommissionAmount, 830);
    strictEqual(summary.estimatedNetRevenue, 19_164.8);
    strictEqual(summary.actualNetRevenue, 19_170);

    // Utilidad operativa tras comisión conciliada: 4,000 - 830 = 3,170 (jamás utilidad neta contable final)
    strictEqual(summary.assemblyProfitAfterCommission, 3_170);
    strictEqual(summary.isFinalAccountingNetProfit, false);
    ok(summary.profitDisclaimer.includes("No representa utilidad neta contable final"));
  });

  test("distingue explícitamente «No disponible» de $0.00 reales en pedidos legados sin contabilidad o sin snapshot", () => {
    strictEqual(formatAdminMoneyOrUnavailable(null), ADMIN_VALUE_UNAVAILABLE_LABEL);
    strictEqual(formatAdminMoneyOrUnavailable(undefined), ADMIN_VALUE_UNAVAILABLE_LABEL);
    strictEqual(formatAdminMoneyOrUnavailable(0), "$0.00");
    strictEqual(formatAdminPercentOrUnavailable(null), ADMIN_VALUE_UNAVAILABLE_LABEL);
    strictEqual(formatAdminPercentOrUnavailable(0), "0.00%");

    const legacyDetail = makeDetailRecord({
      accounting: null,
      accounting_history: [],
      assembly_snapshots: [],
      assembly_snapshot_history: [],
      assembly_snapshot_events: [],
      order_items: [
        makeBaseOrderItem({
          id: ITEM_ASM_LEGACY_ID,
          assembly_quote_id: null,
        }),
      ],
    });

    const summary = buildPrivateOrderFinancialSummary(legacyDetail);
    strictEqual(summary.legacyAssessment.isLegacyWithoutAccounting, true);
    strictEqual(summary.legacyAssessment.hasLegacyAssemblyWithoutSnapshot, true);
    strictEqual(summary.assemblyCostWithIva, null);
    strictEqual(summary.assemblyCostWithoutIva, null);
    strictEqual(summary.assemblyGrossProfit, null);
    strictEqual(summary.estimatedCommissionAmount, null);
    strictEqual(summary.estimatedNetRevenue, null);
    strictEqual(summary.absorption, null);
    strictEqual(formatAdminMoneyOrUnavailable(summary.estimatedCommissionAmount), "No disponible");
    strictEqual(formatAdminMoneyOrUnavailable(summary.assemblyCostWithIva), "No disponible");
  });
});

// -----------------------------------------------------------------------------
// 2. Historial visual inmutable y comparador de versiones (solo lectura)
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Historial visual de versiones y comparador de solo lectura", () => {
  test("clasifica correctamente versiones Original, Vigente, Sustituido, Retirado, Convertido y Reconstruido", () => {
    const reconstructedHist: OrderAssemblySnapshotHistoryRecord = {
      ...makeDetailRecord().assembly_snapshot_history![0]!,
      id: "ver-rec-1",
      line_identity_id: ITEM_ASM_LEGACY_ID,
      assembly_quote_id: null,
      version_number: 1,
      event_type: "reconstructed",
      record_origin: "reconstructed",
      evidence_reference: "Factura CVA #9011 del 12/08/2025",
      change_reason: "Reconstrucción histórica con factura verificada",
    };

    const detail = makeDetailRecord({
      order_items: [
        makeBaseOrderItem(),
        makeBaseOrderItem({
          id: ITEM_ASM_LEGACY_ID,
          assembly_quote_id: null,
          name: "PC Histórica Reconstruida",
        }),
      ],
      assembly_snapshot_history: [
        ...makeDetailRecord().assembly_snapshot_history!,
        reconstructedHist,
      ],
    });

    const groups = buildAssemblyVersionTimeline(detail);
    strictEqual(groups.length, 3);

    // Línea activa con v1 (Original + Sustituido) y v2 (Vigente)
    const activeGroup = groups.find((g) => g.lineIdentityId === ITEM_ASM_ACTIVE_ID)!;
    strictEqual(activeGroup.isLineActive, true);
    strictEqual(activeGroup.versions.length, 2);
    const v2 = activeGroup.versions.find((v) => v.versionNumber === 2)!;
    const v1 = activeGroup.versions.find((v) => v.versionNumber === 1)!;
    ok(v2.tags.some((t) => t.kind === "vigente"));
    ok(v1.tags.some((t) => t.kind === "original"));
    ok(v1.tags.some((t) => t.kind === "sustituido"));

    // Línea retirada que sobrevive aunque ya no está en order_items
    const retiredGroup = groups.find((g) => g.lineIdentityId === ITEM_ASM_RETIRED_ID)!;
    strictEqual(retiredGroup.isLineActive, false);
    strictEqual(retiredGroup.lineOutcomeTag.kind, "retirado");
    ok(retiredGroup.versions[0]!.tags.some((t) => t.kind === "retirado"));
    strictEqual(retiredGroup.lifecycleEvents[0]!.eventType, "line_removed");

    // Línea reconstruida: marcada como reconstruida (nunca como original)
    const recGroup = groups.find((g) => g.lineIdentityId === ITEM_ASM_LEGACY_ID)!;
    ok(recGroup.versions[0]!.tags.some((t) => t.kind === "reconstruido"));
    strictEqual(
      recGroup.versions[0]!.tags.some((t) => t.kind === "original"),
      false,
    );
    strictEqual(recGroup.versions[0]!.evidenceReference, "Factura CVA #9011 del 12/08/2025");
  });

  test("compara dos versiones de ensamble y resalta deltas monetarios y cambios de componentes sin permitir edición", () => {
    const detail = makeDetailRecord();
    const activeGroup = buildAssemblyVersionTimeline(detail).find(
      (g) => g.lineIdentityId === ITEM_ASM_ACTIVE_ID,
    )!;
    const v1 = activeGroup.versions.find((v) => v.versionNumber === 1)!;
    const v2 = activeGroup.versions.find((v) => v.versionNumber === 2)!;

    const comparison = compareAssemblySnapshotVersions(v1, v2);
    strictEqual(comparison.isReadOnly, true);
    strictEqual(comparison.hasAnyChange, true);

    const agreedDiff = comparison.fieldDiffs.find((f) => f.key === "line_agreed_total")!;
    strictEqual(agreedDiff.changed, true);
    strictEqual(agreedDiff.deltaDisplay, "+$7,500.00");

    const cpuDiff = comparison.componentDiffs.find((c) => c.key === "cpu-1")!;
    strictEqual(cpuDiff.status, "modified");
    strictEqual(cpuDiff.lineCostDelta, 500);

    const gpuDiff = comparison.componentDiffs.find((c) => c.key === "gpu-1")!;
    strictEqual(gpuDiff.status, "added");
    strictEqual(gpuDiff.lineCostDelta, 8_000);

    const ramDiff = comparison.componentDiffs.find((c) => c.key === "ram-1")!;
    strictEqual(ramDiff.status, "removed");
    strictEqual(ramDiff.lineCostDelta, -2_500);
  });

  test("construye historial y comparador de versiones contables", () => {
    const detail = makeDetailRecord();
    const versions = buildAccountingVersionTimeline(detail);
    strictEqual(versions.length, 2);
    ok(versions[0]!.tags.some((t) => t.kind === "vigente"));
    ok(versions[1]!.tags.some((t) => t.kind === "original"));
    ok(versions[1]!.tags.some((t) => t.kind === "sustituido"));

    const cmp = compareAccountingHistoryVersions(versions[1]!, versions[0]!);
    strictEqual(cmp.isReadOnly, true);
    strictEqual(cmp.hasAnyChange, true);
    const totalDiff = cmp.fieldDiffs.find((f) => f.key === "agreed_final_amount")!;
    strictEqual(totalDiff.deltaDisplay, "+$7,500.00");
  });
});

// -----------------------------------------------------------------------------
// 3. Clasificación de ediciones, política de tarifas no silenciosa y 3 modos de absorción
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Clasificación operativa/comercial/financiera, política de tarifas y modos de absorción", () => {
  test("describe cambios operativos vs comerciales vs financieros y jamás selecciona silenciosamente tarifas vigentes", () => {
    const existing = makeDetailRecord({ status: "pending" });

    // Cambio puramente operativo (teléfono y notas)
    const opCls = classifyPendingOrderEdit({
      existingOrder: existing,
      existingItems: existing.order_items,
      existingAccounting: existing.accounting,
      incomingOrder: {
        customer_name: existing.customer_name,
        customer_phone: "5599887766",
        customer_email: existing.customer_email,
        sales_channel: existing.sales_channel ?? "whatsapp",
        shipping_method: existing.shipping_method as "recoger_tienda",
        shipping_cost: 0,
        shipping_cost_pending: false,
        payment_method: existing.payment_method,
        payment_channel: existing.payment_channel,
        msi_months: existing.msi_months,
        discount_amount: 0,
        notes: "Entregar después de las 5pm",
        items: existing.order_items.map((i) => ({
          id: i.id,
          item_type: i.item_type,
          assembly_quote_id: i.assembly_quote_id,
          qty: i.qty,
          unit_price: Number(i.unit_price),
          discount_amount: Number(i.discount_amount),
        })),
      },
    });
    const opSummaries = describePendingOrderEditCategories(opCls);
    strictEqual(opSummaries.length, 1);
    strictEqual(opSummaries[0]!.category, "operational");
    strictEqual(opSummaries[0]!.requiresProtection, false);
    ok(opSummaries[0]!.fields.includes("Teléfono"));

    // Cambio financiero a modalidad distinta (tarjeta_credito -> msi 6 meses)
    const finCls = classifyPendingOrderEdit({
      existingOrder: existing,
      existingItems: existing.order_items,
      existingAccounting: existing.accounting,
      incomingOrder: {
        customer_name: existing.customer_name,
        customer_phone: existing.customer_phone ?? "5512345678",
        customer_email: existing.customer_email,
        sales_channel: existing.sales_channel ?? "whatsapp",
        shipping_method: existing.shipping_method as "recoger_tienda",
        shipping_cost: 0,
        shipping_cost_pending: false,
        payment_method: "msi",
        payment_channel: "terminal_fisica",
        msi_months: 6,
        discount_amount: 0,
        items: existing.order_items.map((i) => ({
          id: i.id,
          item_type: i.item_type,
          assembly_quote_id: i.assembly_quote_id,
          qty: i.qty,
          unit_price: Number(i.unit_price),
          discount_amount: Number(i.discount_amount),
        })),
      },
    });
    const finSummaries = describePendingOrderEditCategories(finCls);
    ok(finSummaries.some((s) => s.category === "financial" && s.requiresProtection));

    // Cuando las históricas dejan de aplicar y el estado sigue en keep_historical,
    // NUNCA selecciona silenciosamente use_current; exige decisión explícita.
    const uiPendingDecision = resolveRatePolicyUiState({
      classification: finCls,
      userSelectedPolicy: "keep_historical",
    });
    strictEqual(uiPendingDecision.canKeepHistorical, false);
    strictEqual(uiPendingDecision.explicitSelection, null);
    strictEqual(uiPendingDecision.requiresExplicitCurrentSelection, true);

    // Solo cuando el usuario elige explícitamente use_current queda seleccionado
    const uiExplicitCurrent = resolveRatePolicyUiState({
      classification: finCls,
      userSelectedPolicy: "use_current",
    });
    strictEqual(uiExplicitCurrent.explicitSelection, "use_current");
    strictEqual(uiExplicitCurrent.requiresExplicitCurrentSelection, false);
  });

  test("presenta claramente los 3 modos de absorción (A, B, C) preservando el bloqueo de traslado público", () => {
    strictEqual(PUBLIC_COMMISSION_PASS_THROUGH_ENABLED, false);

    const modeA = getCommissionAbsorptionPresentation({
      mode: "pc_forever_100",
      merchantPct: 100,
      customerPct: 0,
    });
    strictEqual(modeA.codeLabel, "Modo A");
    strictEqual(modeA.publicPassThroughEnabled, false);

    const modeB = getCommissionAbsorptionPresentation({
      mode: "customer_100",
      merchantPct: 0,
      customerPct: 100,
    });
    strictEqual(modeB.codeLabel, "Modo B");
    strictEqual(modeB.publicPassThroughEnabled, false);
    ok(modeB.publicPolicyNote.includes("desactivado"));

    const modeC = getCommissionAbsorptionPresentation({
      mode: "shared",
      merchantPct: 60,
      customerPct: 40,
    });
    strictEqual(modeC.codeLabel, "Modo C");
    strictEqual(modeC.merchantPct, 60);
    strictEqual(modeC.customerPct, 40);
    strictEqual(modeC.publicPassThroughEnabled, false);
  });
});

// -----------------------------------------------------------------------------
// 4. Compuerta fail-closed de reconstrucción histórica y sanitización de errores
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Reconstrucción histórica fail-closed y sanitización de errores", () => {
  test("mantiene estrictamente bloqueada la ejecución de reconstrucción histórica durante la auditoría", () => {
    strictEqual(LEGACY_RECONSTRUCTION_UI_EXECUTION_AUTHORIZED, false);

    // Incluso si el servidor reporta ready=true, permanece bloqueada hasta autorización expresa
    const gateWhenReady = evaluateReconstructionUiGate({
      isLoading: false,
      isError: false,
      ready: true,
      contractVersion: 6,
    });
    strictEqual(gateWhenReady.canExecute, false);
    ok(gateWhenReady.blockedReason.includes("bloqueada"));

    // También bloquea durante carga o error
    strictEqual(
      evaluateReconstructionUiGate({ isLoading: true, isError: false, ready: false }).canExecute,
      false,
    );
    strictEqual(
      evaluateReconstructionUiGate({ isLoading: false, isError: true, ready: false }).canExecute,
      false,
    );
  });

  test("sanitiza errores de concurrencia, permisos, esquema, idempotencia, red y SQL crudo sin filtrar detalles internos", () => {
    const concurrency = formatAdminUiError(new Error("SQLSTATE 40001 serialization failure"));
    strictEqual(concurrency.category, "concurrency");
    strictEqual(concurrency.suggestReload, true);
    strictEqual(concurrency.message.includes("40001"), false);

    const perm = formatAdminUiError(new Error("permission denied for relation orders (42501)"));
    strictEqual(perm.category, "permission");
    strictEqual(perm.message.includes("relation"), false);

    const schema = formatAdminUiError(
      new Error('PGRST205 Could not find the function public.get_assembly_history_protection_status'),
    );
    strictEqual(schema.category, "schema_unavailable");
    strictEqual(schema.message.includes("PGRST205"), false);

    const idemp = formatAdminUiError(
      new Error("La clave de operación ya fue utilizada con contenido diferente (payload_hash)."),
    );
    strictEqual(idemp.category, "idempotency_conflict");

    const network = formatAdminUiError(new Error("TypeError: Failed to fetch"));
    strictEqual(network.category, "network");
    strictEqual(network.canRetry, true);

    const rawLeak = formatAdminUiError(
      new Error(
        'ERROR: syntax error at or near "SELECT" relation "product_pricing" Bearer eyJhbGciOiJIUzI1NiJ9.secret',
      ),
    );
    strictEqual(rawLeak.message.includes("product_pricing"), false);
    strictEqual(rawLeak.message.includes("eyJhbGci"), false);
    strictEqual(rawLeak.message.includes("ERROR:"), false);
  });
});

// -----------------------------------------------------------------------------
// 5. Gestión de cotizaciones en AssembliesPanel (restaurar, filtros y métricas)
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Diálogo de restauración, filtros de vínculo y métricas de cotizaciones", () => {
  test("RestoreDialogState previene doble clic y cierra limpiamente", () => {
    const q = makeQuote({ archived_at: "2026-12-12T10:00:00.000Z" });
    let state = createInitialRestoreDialogState();
    state = openRestoreDialogState(state, q);
    strictEqual(state.selectedQuote?.id, q.id);
    strictEqual(state.isRestoring, false);

    const first = startRestoreDialogRequest(state);
    strictEqual(first.quoteIdToRestore, q.id);
    strictEqual(first.nextState.isRestoring, true);

    // Segundo clic mientras está en curso no dispara otra petición
    const second = startRestoreDialogRequest(first.nextState);
    strictEqual(second.quoteIdToRestore, null);

    // Cancelar mientras está en curso se ignora
    strictEqual(cancelRestoreDialogState(first.nextState).isRestoring, true);

    // En error mantiene el diálogo abierto pero habilita reintento
    const afterErr = finishRestoreDialogError(first.nextState);
    strictEqual(afterErr.selectedQuote?.id, q.id);
    strictEqual(afterErr.isRestoring, false);

    // En éxito cierra completamente
    deepStrictEqual(finishRestoreDialogSuccess(), { selectedQuote: null, isRestoring: false });
  });

  test("filtra cotizaciones por vínculo con pedidos y calcula costos sin/con IVA + margen vs ganancia", () => {
    const quotes = [
      makeQuote({ id: "q1", linked_orders_count: 2 }),
      makeQuote({ id: "q2", linked_orders_count: 0 }),
    ];
    strictEqual(filterQuotesByLinkStatus(quotes, "all").length, 2);
    strictEqual(filterQuotesByLinkStatus(quotes, "linked").length, 1);
    strictEqual(filterQuotesByLinkStatus(quotes, "unlinked").length, 1);

    const metrics = computeAssemblyQuoteProfitMetrics({ costWithIva: 8_000, salePrice: 10_000 });
    strictEqual(metrics.costWithIva, 8_000);
    strictEqual(metrics.costWithoutIva, 6_896.55);
    strictEqual(metrics.costIvaAmount, 1_103.45);
    strictEqual(metrics.grossProfit, 2_000);
    strictEqual(metrics.saleMarginPct, 20);
    strictEqual(metrics.markupOnCostPct, 25);
  });
});

// -----------------------------------------------------------------------------
// 6. Auditoría estática de accesibilidad (WCAG AA), diálogos y privacidad estricta
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Auditoría estática de WCAG AA, AlertDialogAction, privacidad y cableado UI", () => {
  test("cero usos de <AlertDialogAction asChild> en todo src/ y cero colores de bajo contraste en componentes admin", () => {
    const allTsx = collectTsxFiles(resolve("src"));
    for (const file of allTsx) {
      const src = readFileSync(file, "utf8");
      strictEqual(
        src.includes("<AlertDialogAction asChild>"),
        false,
        `No debe existir <AlertDialogAction asChild> en ${file}`,
      );
    }

    const adminFiles = [
      "src/components/admin/OrdersPanel.tsx",
      "src/components/admin/ManualOrderDialog.tsx",
      "src/components/admin/AssembliesPanel.tsx",
      "src/components/admin/OrderFinancialPrivateView.tsx",
      "src/components/admin/OrderVersionHistorySection.tsx",
      "src/components/admin/LegacyAssemblyReconstructionDialog.tsx",
    ];

    for (const rel of adminFiles) {
      const src = readFileSync(resolve(rel), "utf8");
      strictEqual(
        /(^|[^:])text-emerald-500\b/.test(src),
        false,
        `${rel} no debe usar text-emerald-500 (contraste insuficiente en modo claro)`,
      );
      strictEqual(
        /(^|[^:])text-amber-(100|200|300|400|500|600)\b/.test(src),
        false,
        `${rel} no debe usar text-amber-100..600 sin prefijo dark:`,
      );
    }
  });

  test("privacidad estricta: catálogo, carrito, impresión/PDF de cliente y getMyOrders jamás exponen datos financieros privados", () => {
    const publicFiles = [
      "src/components/admin/QuotePrint.tsx",
      "src/lib/quote-pdf.ts",
      "src/components/site/CartSheet.tsx",
      "src/lib/cart-state.ts",
      "src/lib/catalog.functions.ts",
      "src/components/site/WhatsAppFab.tsx",
      "src/lib/financing-public.ts",
    ];
    for (const rel of publicFiles) {
      const src = readFileSync(resolve(rel), "utf8");
      strictEqual(src.includes("admin-order-ui"), false, `${rel} no debe importar admin-order-ui`);
      strictEqual(
        src.includes("OrderFinancialPrivateView"),
        false,
        `${rel} no debe referenciar OrderFinancialPrivateView`,
      );
      strictEqual(
        src.includes("unit_cost_total_with_iva"),
        false,
        `${rel} no debe exponer unit_cost_total_with_iva`,
      );
      strictEqual(
        src.includes("internal_commission_amount"),
        false,
        `${rel} no debe exponer internal_commission_amount`,
      );
    }

    const ordersFnSrc = readFileSync(resolve("src/lib/orders.functions.ts"), "utf8");
    ok(ordersFnSrc.includes("export const getManualOrderFormOptions"));
    ok(ordersFnSrc.includes("verifyAssemblyOrderProtectionReady"));
    const getMyOrdersIdx = ordersFnSrc.indexOf("export const getMyOrders");
    const listAdminIdx = ordersFnSrc.indexOf("export const listAdminOrders");
    ok(getMyOrdersIdx > -1 && listAdminIdx > getMyOrdersIdx);
    const getMyOrdersBody = ordersFnSrc.slice(getMyOrdersIdx, listAdminIdx);
    strictEqual(getMyOrdersBody.includes("order_accounting_history"), false);
    strictEqual(getMyOrdersBody.includes("order_assembly_snapshot"), false);
    strictEqual(getMyOrdersBody.includes("order_admin_accounting"), false);
  });

  test("cableado real en OrdersPanel, ManualOrderDialog y AssembliesPanel", () => {
    const ordersPanelSrc = readFileSync(resolve("src/components/admin/OrdersPanel.tsx"), "utf8");
    const manualDialogSrc = readFileSync(
      resolve("src/components/admin/ManualOrderDialog.tsx"),
      "utf8",
    );
    const assembliesPanelSrc = readFileSync(
      resolve("src/components/admin/AssembliesPanel.tsx"),
      "utf8",
    );

    ok(ordersPanelSrc.includes("<OrderFinancialPrivateView"));
    ok(ordersPanelSrc.includes("<OrderVersionHistorySection"));
    ok(ordersPanelSrc.includes("<LegacyAssemblyReconstructionDialog"));
    ok(ordersPanelSrc.includes("getManualOrderFormOptions"));
    ok(ordersPanelSrc.includes("assemblyOrdersReady"));

    ok(manualDialogSrc.includes("describePendingOrderEditCategories"));
    ok(manualDialogSrc.includes("resolveRatePolicyUiState"));
    ok(manualDialogSrc.includes('role="radiogroup"'));
    ok(manualDialogSrc.includes("¿Descartar los cambios sin guardar?"));

    ok(assembliesPanelSrc.includes("¿Restaurar esta cotización a activas?"));
    ok(assembliesPanelSrc.includes("computeAssemblyQuoteProfitMetrics"));
    ok(assembliesPanelSrc.includes("filterQuotesByLinkStatus"));
    ok(assembliesPanelSrc.includes("Duplicar"));
  });
});

// -----------------------------------------------------------------------------
// 7. Revisión visual Bloque 3.5.4-H: negativo cero, efectivo sin comisión y costos históricos
// -----------------------------------------------------------------------------

describe("Bloque 3.5.4-H · Revisión visual (negativo cero, efectivo en tienda y costos históricos desconocidos)", () => {
  test("jamás muestra -$0, -$0.00 ni -0.00% ante valores negativos que redondean a cero y conserva negativos reales", () => {
    for (const nearZero of [-0, 0, -0.0001, -0.004, 0.004]) {
      strictEqual(formatCurrencyMXN(nearZero), "$0.00");
      strictEqual(formatAdminMoneyOrUnavailable(nearZero), "$0.00");
      strictEqual(formatAdminSignedMoneyOrUnavailable(nearZero), "$0.00");
      strictEqual(formatAdminDeductionMoney(nearZero), "$0.00");
      strictEqual(formatAdminPercentOrUnavailable(nearZero, 2), "0.00%");
      strictEqual(formatAdminSignedPercentOrUnavailable(nearZero, 2), "0.00%");
    }

    // formatMXN (sin decimales) jamás devuelve "-$0"
    strictEqual(formatMXN(-0), "$0");
    strictEqual(formatMXN(-0.4), "$0");
    strictEqual(formatMXN(0), "$0");

    // Negativos reales y deducciones positivas reales conservan su signo exacto
    strictEqual(formatCurrencyMXN(-0.01), "-$0.01");
    strictEqual(formatAdminMoneyOrUnavailable(-125.5), "-$125.50");
    strictEqual(formatAdminSignedMoneyOrUnavailable(-0.01), "-$0.01");
    strictEqual(formatAdminSignedMoneyOrUnavailable(250), "+$250.00");
    strictEqual(formatAdminDeductionMoney(835.2), "-$835.20");
    strictEqual(formatAdminDeductionMoney(0.01), "-$0.01");
    strictEqual(formatAdminPercentOrUnavailable(-0.01, 2), "-0.01%");
    strictEqual(formatAdminSignedPercentOrUnavailable(-0.01, 2), "-0.01%");

    // Verificación estática: cero deducciones crudas `-{formatMXN(` en paneles admin
    for (const rel of [
      "src/components/admin/OrdersPanel.tsx",
      "src/components/admin/ManualOrderDialog.tsx",
      "src/components/admin/OrderFinancialPrivateView.tsx",
    ]) {
      const src = readFileSync(resolve(rel), "utf8");
      strictEqual(src.includes("-{formatMXN("), false, `${rel} no debe contener -{formatMXN(`);
      strictEqual(
        src.includes("-{formatCurrencyMXN("),
        false,
        `${rel} no debe contener -{formatCurrencyMXN(`,
      );
    }
  });

  test("en pedidos pagados en efectivo en tienda con comisión 0% muestra «No aplica — efectivo en tienda» sin inventar conciliación", () => {
    const baseDetail = makeDetailRecord();
    const cashPaidDetail = makeDetailRecord({
      status: "paid",
      payment_method: "efectivo",
      payment_channel: "mostrador",
      accounting: {
        ...baseDetail.accounting!,
        modality_key_snapshot: "efectivo",
        payment_channel_snapshot: "mostrador",
        payment_base_fee_pct: 0,
        payment_additional_msi_pct: 0,
        payment_fixed_fee_mxn: 0,
        internal_commission_pct: 0,
        internal_commission_amount: 0,
        merchant_absorbed_commission_amount: 0,
        customer_absorbed_commission_amount: 0,
        estimated_net_amount: 20_000,
        actual_commission_amount: null,
        actual_net_amount: null,
        commission_reconciled_at: null,
      },
    });

    const summary = buildPrivateOrderFinancialSummary(cashPaidDetail);
    strictEqual(summary.actualCommissionDisplay.status, "not_applicable_cash_in_store");
    strictEqual(
      summary.actualCommissionDisplay.commissionValueLabel,
      CASH_IN_STORE_NO_COMMISSION_LABEL,
    );
    strictEqual(summary.actualCommissionDisplay.commissionValueLabel, "No aplica — efectivo en tienda");
    strictEqual(summary.actualCommissionDisplay.netValueLabel, "No aplica — efectivo en tienda");
    // No inventa conciliación ni modifica registros contables
    strictEqual(summary.actualCommissionAmount, null);
    strictEqual(summary.actualNetRevenue, null);
    strictEqual(summary.estimatedCommissionAmount, 0);
    strictEqual(summary.estimatedNetRevenue, 20_000);
    strictEqual(formatAdminDeductionMoney(summary.estimatedCommissionAmount), "$0.00");

    // En tarjeta de crédito sin conciliar sigue mostrando "Pendiente de conciliar"
    const cardUnreconciled = makeDetailRecord({
      status: "paid",
      payment_method: "tarjeta_credito",
      payment_channel: "terminal_fisica",
      accounting: {
        ...baseDetail.accounting!,
        actual_commission_amount: null,
        actual_net_amount: null,
        commission_reconciled_at: null,
      },
    });
    const cardDisplay = resolveActualCommissionDisplay(cardUnreconciled);
    strictEqual(cardDisplay.status, "pending_reconciliation");
    strictEqual(cardDisplay.commissionValueLabel, "Pendiente de conciliar");

    // En pedido con conciliación real existente conserva intactos los valores registrados
    const reconciledDisplay = resolveActualCommissionDisplay(baseDetail);
    strictEqual(reconciledDisplay.status, "reconciled");
    strictEqual(reconciledDisplay.commissionValueLabel, "$830.00");
    strictEqual(reconciledDisplay.netValueLabel, "$19,170.00");
  });

  test("en pedidos históricos anteriores a Migración 08 sin costo verificable muestra explícitamente los 4 campos como «No disponible» conservando importes y estado", () => {
    const baseDetail = makeDetailRecord();
    const legacyProductOrder = makeDetailRecord({
      status: "delivered",
      payment_method: "efectivo",
      payment_channel: "mostrador",
      subtotal: 4_500,
      discount_amount: 0,
      total: 4_500,
      order_items: [
        makeBaseOrderItem({
          id: ITEM_ASM_LEGACY_ID,
          item_type: "product",
          product_id: "88888888-8888-4888-8888-888888888888",
          assembly_quote_id: null,
          name: "SSD NVMe 1TB",
          qty: 1,
          unit_price: 4_500,
          discount_amount: 0,
          line_total: 4_500,
        }),
      ],
      assembly_snapshots: [],
      assembly_snapshot_history: [],
      assembly_snapshot_events: [],
      accounting_history: [],
      accounting: {
        ...baseDetail.accounting!,
        modality_key_snapshot: "efectivo",
        payment_channel_snapshot: "mostrador",
        original_amount: 4_500,
        agreed_final_amount: 4_500,
        payment_base_fee_pct: 0,
        payment_additional_msi_pct: 0,
        payment_fixed_fee_mxn: 0,
        internal_commission_pct: 0,
        internal_commission_amount: 0,
        merchant_absorbed_commission_amount: 0,
        customer_absorbed_commission_amount: 0,
        estimated_net_amount: 4_500,
        actual_commission_amount: null,
        actual_net_amount: null,
        commission_reconciled_at: null,
      },
    });

    const summary = buildPrivateOrderFinancialSummary(legacyProductOrder);

    // 4 indicadores históricos explícitamente "No disponible" (sin consultar costo actual ni fabricar snapshots)
    strictEqual(summary.historicalCostView.hasVerifiableHistoricalCost, false);
    strictEqual(summary.historicalCostView.historicalCostLabel, "No disponible");
    strictEqual(summary.historicalCostView.historicalGrossProfitLabel, "No disponible");
    strictEqual(summary.historicalCostView.historicalMarginLabel, "No disponible");
    strictEqual(summary.historicalCostView.historicalMarkupOnCostLabel, "No disponible");

    // Conserva intactos importes originales, absorción, comisión 0% y estado efectivo en tienda
    strictEqual(summary.originalOrderAmount, 4_500);
    strictEqual(summary.agreedOrderAmount, 4_500);
    strictEqual(summary.estimatedNetRevenue, 4_500);
    strictEqual(summary.absorption?.mode, "pc_forever_100");
    strictEqual(summary.actualCommissionDisplay.commissionValueLabel, "No aplica — efectivo en tienda");

    // Verifica que la vista privada contiene las 4 etiquetas obligatorias y nunca consulta product_pricing
    const privateViewSrc = readFileSync(
      resolve("src/components/admin/OrderFinancialPrivateView.tsx"),
      "utf8",
    );
    ok(privateViewSrc.includes("Costo histórico"));
    ok(privateViewSrc.includes("Utilidad bruta histórica"));
    ok(privateViewSrc.includes("Margen histórico"));
    ok(privateViewSrc.includes("Ganancia sobre costo"));
    strictEqual(privateViewSrc.includes("product_pricing"), false);
  });
});
