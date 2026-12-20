import { deepStrictEqual, doesNotThrow, ok, strictEqual, throws } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  buildOrderAssemblyFinancialBreakdown,
} from "@/lib/assembly-financial-breakdown";
import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  MIGRATION_08_HISTORY_PROBE_COLUMNS,
  MIGRATION_08_SNAPSHOT_PROBE_COLUMNS,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
} from "@/lib/assembly-order-guard";
import {
  classifyPendingOrderEdit,
  type ComparableExistingOrderLineWithDetails,
  type ComparableExistingOrderState,
  type ComparableIncomingOrderState,
} from "@/lib/order-financial-protection";
import {
  LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL,
  LEGACY_AMBIGUOUS_ASSEMBLY_EDIT_BLOCKED_MESSAGE,
  LEGACY_ASSEMBLY_NULL_QUOTE_LABEL,
  LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  LEGACY_COMMISSION_UNAVAILABLE_LABEL,
  LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL,
  LEGACY_MISSING_ACCOUNTING_EDIT_BLOCKED_MESSAGE,
  LEGACY_NET_UNAVAILABLE_LABEL,
  RECONSTRUCTED_SNAPSHOT_BADGE_LABEL,
  TRANSITION_HISTORICAL_RATES_BLOCKED_MESSAGE,
  TRANSITION_UNSAFE_OPERATIONAL_EDIT_BLOCKED_MESSAGE,
  assessOrderLegacyCompatibility,
  assertIncomingAssemblyQuoteIdsSafeForPendingEdit,
  detectAmbiguousLegacyAssemblyCommercialEdit,
  evaluatePreMigration08PendingOrderTransition,
  reconstructLegacyAssemblySnapshotSchema,
} from "@/lib/order-legacy-compatibility";
import {
  manualOrderInputSchema,
  pendingOrderUpdateInputSchema,
  type OrderAdminAccountingRecord,
  type OrderAssemblySnapshotHistoryRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";

const MIGRATION_08_PATH = resolve(
  "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const PRE_VERIFY_SQL_PATH = resolve("docs/etapa-7a85/01-verificacion-previa-migracion-08.sql");
const POST_VERIFY_SQL_PATH = resolve("docs/etapa-7a85/02-verificacion-posterior-migracion-08.sql");
const ORDERS_FUNCTIONS_PATH = resolve("src/lib/orders.functions.ts");
const ORDERS_PANEL_PATH = resolve("src/components/admin/OrdersPanel.tsx");
const MANUAL_ORDER_DIALOG_PATH = resolve("src/components/admin/ManualOrderDialog.tsx");
const TYPES_PATH = resolve("src/integrations/supabase/types.ts");

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripSqlCommentsAndLiterals(sql: string): string {
  return stripSqlComments(sql).replace(/'(?:''|[^'])*'/g, "''");
}

function extractSqlSection(sql: string, startMarker: string, endMarker: string): string {
  const start = sql.indexOf(startMarker);
  ok(start >= 0, `No se encontró el marcador inicial: ${startMarker}`);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  ok(end > start, `No se encontró el marcador final: ${endMarker}`);
  return sql.slice(start, end);
}

const ORDER_ID = "11111111-1111-4111-8111-111111111101";
const ITEM_ASM_LEGACY_ID = "22222222-2222-4222-8222-222222222201";
const ITEM_ASM_NULL_QUOTE_ID = "22222222-2222-4222-8222-222222222202";
const ITEM_PROD_ID = "22222222-2222-4222-8222-222222222203";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333301";
const QUOTE_ID = "44444444-4444-4444-8444-444444444401";
const QUOTE_2_ID = "44444444-4444-4444-8444-444444444402";

const LEGACY_ORDER_ITEMS: OrderLineItemRecord[] = [
  {
    id: ITEM_ASM_LEGACY_ID,
    order_id: ORDER_ID,
    item_type: "assembly",
    product_id: null,
    product_slug: null,
    service_id: null,
    assembly_quote_id: QUOTE_ID,
    name: "PC Gamer Legacy con Cotización",
    sku: "COT-2025-001",
    image_url: null,
    inventory_mode_snapshot: null,
    requires_sourcing: false,
    qty: 1,
    unit_price: 22000,
    discount_amount: 0,
    line_total: 22000,
    notes: null,
    sort_order: 0,
    created_at: "2025-11-18T12:00:00.000Z",
  },
  {
    id: ITEM_ASM_NULL_QUOTE_ID,
    order_id: ORDER_ID,
    item_type: "assembly",
    product_id: null,
    product_slug: null,
    service_id: null,
    assembly_quote_id: null,
    name: "PC Gamer Legacy sin quote_id",
    sku: null,
    image_url: null,
    inventory_mode_snapshot: null,
    requires_sourcing: false,
    qty: 1,
    unit_price: 18500,
    discount_amount: 0,
    line_total: 18500,
    notes: null,
    sort_order: 1,
    created_at: "2025-11-18T12:00:00.000Z",
  },
  {
    id: ITEM_PROD_ID,
    order_id: ORDER_ID,
    item_type: "product",
    product_id: PRODUCT_ID,
    product_slug: "mouse-gaming",
    service_id: null,
    assembly_quote_id: null,
    name: "Mouse Gaming",
    sku: "MOU-001",
    image_url: null,
    inventory_mode_snapshot: "tracked",
    requires_sourcing: false,
    qty: 1,
    unit_price: 1200,
    discount_amount: 0,
    line_total: 1200,
    notes: null,
    sort_order: 2,
    created_at: "2025-11-18T12:00:00.000Z",
  },
];

const EXISTING_ACCOUNTING_CARD: OrderAdminAccountingRecord = {
  order_id: ORDER_ID,
  discount_reason: null,
  admin_notes: "Pedido histórico con tarjeta",
  payment_base_fee_pct: 3.6,
  payment_additional_msi_pct: 0,
  payment_fixed_fee_mxn: 0,
  payment_fee_iva_pct: 16,
  payment_channel_snapshot: "terminal_fisica",
  modality_key_snapshot: "tarjeta_contado",
  original_amount: 1200,
  agreed_final_amount: 1200,
  commission_absorption_mode: "pc_forever_100",
  merchant_absorption_pct: 100,
  customer_absorption_pct: 0,
  customer_absorbed_commission_amount: 0,
  merchant_absorbed_commission_amount: 50.11,
  internal_commission_pct: 4.176,
  internal_commission_amount: 50.11,
  estimated_net_amount: 1149.89,
  actual_commission_amount: null,
  actual_net_amount: null,
  commission_reconciled_at: null,
  created_by: "99999999-9999-4999-8999-999999999901",
  paid_by: null,
  cancelled_by: null,
  cancellation_reason: null,
  creation_operation_key: "create-order:legacy-001",
  updated_at: "2026-12-01T12:00:00.000Z",
};

const BASE_EXISTING_ORDER: ComparableExistingOrderState = {
  user_id: null,
  customer_name: "Luis Hernández",
  customer_phone: "55 2222 3333",
  customer_email: "luis@example.com",
  sales_channel: "whatsapp",
  shipping_method: "paqueteria",
  shipping_address: "Calle Norte 10",
  shipping_postal_code: "06000",
  shipping_references: "Casa blanca",
  shipping_carrier: "Estafeta",
  tracking_number: null,
  shipping_cost: 0,
  shipping_cost_pending: false,
  payment_method: "tarjeta",
  payment_channel: "terminal_fisica",
  msi_months: null,
  payment_reference: null,
  discount_amount: 0,
  subtotal: 1200,
  total: 1200,
  notes: "Nota inicial",
};

const BASE_PRODUCT_ITEMS: ComparableExistingOrderLineWithDetails[] = [
  {
    id: ITEM_PROD_ID,
    item_type: "product",
    product_id: PRODUCT_ID,
    service_id: null,
    assembly_quote_id: null,
    name: "Mouse Gaming",
    sku: "MOU-001",
    qty: 1,
    unit_price: 1200,
    discount_amount: 0,
    notes: null,
  },
];

function makeIncomingProductOrder(
  overrides?: Partial<ComparableIncomingOrderState>,
): ComparableIncomingOrderState {
  return {
    user_id: null,
    customer_name: BASE_EXISTING_ORDER.customer_name,
    customer_phone: BASE_EXISTING_ORDER.customer_phone ?? "",
    customer_email: BASE_EXISTING_ORDER.customer_email,
    sales_channel: "whatsapp",
    shipping_method: "paqueteria",
    shipping_address: BASE_EXISTING_ORDER.shipping_address,
    shipping_postal_code: BASE_EXISTING_ORDER.shipping_postal_code,
    shipping_references: BASE_EXISTING_ORDER.shipping_references,
    shipping_carrier: BASE_EXISTING_ORDER.shipping_carrier,
    tracking_number: BASE_EXISTING_ORDER.tracking_number,
    shipping_cost: 0,
    shipping_cost_pending: false,
    payment_method: "tarjeta",
    payment_channel: "terminal_fisica",
    msi_months: null,
    is_historical_sale: false,
    payment_reference: null,
    discount_amount: 0,
    discount_reason: null,
    notes: BASE_EXISTING_ORDER.notes,
    admin_notes: EXISTING_ACCOUNTING_CARD.admin_notes,
    items: BASE_PRODUCT_ITEMS.map((item) => ({
      id: item.id,
      item_type: item.item_type,
      product_id: item.product_id,
      service_id: item.service_id,
      assembly_quote_id: item.assembly_quote_id,
      name: item.name,
      sku: item.sku,
      qty: item.qty,
      unit_price: item.unit_price,
      discount_amount: item.discount_amount ?? 0,
      notes: item.notes,
    })),
    ...overrides,
  };
}

describe("Bloque 3.5.4-E (A-03) · Diagnóstico histórico y prohibición de mostrar $0.00 desconocidos", () => {
  test("assessOrderLegacyCompatibility identifica pedidos históricos sin contabilidad, sin historial contable, sin snapshot y con assembly_quote_id nulo", () => {
    const assessment = assessOrderLegacyCompatibility({
      orderItems: LEGACY_ORDER_ITEMS,
      accounting: null,
      accountingHistory: [],
      assemblySnapshots: [],
      assemblySnapshotHistory: [],
    });

    strictEqual(assessment.isLegacyWithoutAccounting, true);
    strictEqual(assessment.isLegacyWithoutAccountingHistory, false);
    strictEqual(assessment.hasLegacyAssemblyWithoutSnapshot, true);
    strictEqual(assessment.hasLegacyAssemblyWithNullQuoteId, true);
    deepStrictEqual(assessment.legacyAssemblyItemIdsWithoutSnapshot, [
      ITEM_ASM_LEGACY_ID,
      ITEM_ASM_NULL_QUOTE_ID,
    ]);
    deepStrictEqual(assessment.legacyAssemblyItemIdsWithNullQuoteId, [ITEM_ASM_NULL_QUOTE_ID]);
    strictEqual(assessment.hasAnyHistoricalUnavailableFinancialData, true);
    ok(assessment.summaryNotices.includes(LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL));
    ok(assessment.summaryNotices.includes(LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL));
    ok(assessment.summaryNotices.includes(LEGACY_ASSEMBLY_NULL_QUOTE_LABEL));

    // Pedido histórico que sí tiene order_admin_accounting pero aún no tiene order_accounting_history
    const withAccNoHist = assessOrderLegacyCompatibility({
      orderItems: [LEGACY_ORDER_ITEMS[2]!],
      accounting: EXISTING_ACCOUNTING_CARD,
      accountingHistory: [],
      assemblySnapshots: [],
      assemblySnapshotHistory: [],
    });
    strictEqual(withAccNoHist.isLegacyWithoutAccounting, false);
    strictEqual(withAccNoHist.isLegacyWithoutAccountingHistory, true);
    strictEqual(withAccNoHist.hasAnyHistoricalUnavailableFinancialData, false);
    ok(withAccNoHist.summaryNotices.includes(LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL));
  });

  test("buildOrderAssemblyFinancialBreakdown devuelve null (jamás $0.00) para costos, comisiones y utilidades desconocidas y distingue reconstrucciones posteriores", () => {
    // 1. Sin snapshot ni contabilidad: todos los campos financieros desconocidos son null
    const unavailable = buildOrderAssemblyFinancialBreakdown({
      orderItems: LEGACY_ORDER_ITEMS,
      snapshots: [],
      snapshotHistory: [],
      accounting: null,
    });

    strictEqual(unavailable.hasAnyAssemblyLine, true);
    strictEqual(unavailable.lines.length, 2);
    strictEqual(unavailable.commissionBasis, "unavailable");
    strictEqual(unavailable.totalOrderCommissionAmount, null);
    strictEqual(unavailable.totalAssemblyCostWithIva, null);
    strictEqual(unavailable.totalAssemblyGrossProfit, null);
    strictEqual(unavailable.totalAssemblyProfitAfterCommission, null);

    const lineWithNullQuote = unavailable.lines.find((l) => l.orderItemId === ITEM_ASM_NULL_QUOTE_ID);
    ok(lineWithNullQuote);
    strictEqual(lineWithNullQuote.hasSnapshot, false);
    strictEqual(lineWithNullQuote.recordOrigin, null);
    strictEqual(lineWithNullQuote.isLegacyNullQuoteId, true);
    strictEqual(lineWithNullQuote.availabilityMessage, ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL);
    strictEqual(lineWithNullQuote.unitCostWithIva, null);
    strictEqual(lineWithNullQuote.lineCostWithIva, null);
    strictEqual(lineWithNullQuote.grossProfit, null);
    strictEqual(lineWithNullQuote.allocatedCommissionAmount, null);
    strictEqual(lineWithNullQuote.profitAfterCommission, null);

    // 2. Línea heredada con assembly_quote_id=null reconstruida únicamente en order_assembly_snapshot_history
    const reconstructedHistoryRow: OrderAssemblySnapshotHistoryRecord = {
      id: "77777777-7777-4777-8777-777777777701",
      order_id: ORDER_ID,
      line_identity_id: ITEM_ASM_NULL_QUOTE_ID,
      assembly_quote_id: null,
      version_number: 1,
      previous_version_id: null,
      event_type: "reconstructed",
      record_origin: "reconstructed",
      evidence_reference: "Factura proveedor #FAC-2025-8841 y comprobante WhatsApp 2025-11-18",
      change_reason: "Reconstrucción histórica respaldada por factura fiscal del proveedor",
      schema_version: 1,
      quote_folio: "RECONSTRUIDO-HIST-001",
      quote_project_name: "PC Gamer Legacy sin quote_id",
      quote_customer_name: "Luis Hernández",
      quote_customer_contact: "55 2222 3333",
      quote_validity_days: 7,
      quote_notes: "",
      quote_created_at: "2025-11-18T12:00:00.000Z",
      quote_updated_at: "2025-11-18T12:00:00.000Z",
      components: [
        {
          key: "cpu",
          slot: "CPU",
          product_id: null,
          name: "Ryzen 5 5600",
          sku: "CPU-5600",
          quantity: 1,
          unit_cost: 14000,
          line_cost: 14000,
        },
      ],
      unit_cost_total_with_iva: 14000,
      quoted_gain_percent: 32.1429,
      quoted_unit_profit: 4500,
      quoted_unit_total: 18500,
      line_qty: 1,
      agreed_unit_price: 18500,
      line_discount_amount: 0,
      line_agreed_total: 18500,
      line_cost_total_with_iva: 14000,
      line_gross_profit: 4500,
      line_gross_margin_pct: 24.3243,
      captured_by: "99999999-9999-4999-8999-999999999901",
      captured_by_name: "Admin PCForeverMX",
      captured_by_email: "admin@pcforevermx.test",
      captured_at: "2026-12-17T10:00:00.000Z",
    };

    const withReconstruction = buildOrderAssemblyFinancialBreakdown({
      orderItems: [LEGACY_ORDER_ITEMS[1]!],
      snapshots: [],
      snapshotHistory: [reconstructedHistoryRow],
      accounting: null,
    });

    const reconLine = withReconstruction.lines[0]!;
    strictEqual(reconLine.hasSnapshot, true);
    strictEqual(reconLine.recordOrigin, "reconstructed");
    strictEqual(
      reconLine.evidenceReference,
      "Factura proveedor #FAC-2025-8841 y comprobante WhatsApp 2025-11-18",
    );
    strictEqual(reconLine.isLegacyNullQuoteId, true);
    strictEqual(reconLine.lineCostWithIva, 14000);
    strictEqual(reconLine.grossProfit, 4500);
    // Sin order_admin_accounting sigue reportando comisión y utilidad post-comisión como null (jamás $0.00)
    strictEqual(reconLine.allocatedCommissionAmount, null);
    strictEqual(reconLine.profitAfterCommission, null);
  });
});

describe("Bloque 3.5.4-E (A-03) · Bloqueo de modificaciones comerciales ambiguas en ensambles históricos", () => {
  test("permite conservar intactas líneas históricas de ensamble sin snapshot o con assembly_quote_id=null durante ediciones operativas o de otros productos", () => {
    const incomingSameLegacy = LEGACY_ORDER_ITEMS.map((item) => ({
      id: item.id,
      item_type: item.item_type,
      assembly_quote_id: item.assembly_quote_id,
      qty: item.id === ITEM_PROD_ID ? 2 : item.qty, // cambio comercial solo en el producto, no en ensambles
      unit_price: item.unit_price,
      discount_amount: item.discount_amount,
    }));

    const check = detectAmbiguousLegacyAssemblyCommercialEdit({
      existingItems: LEGACY_ORDER_ITEMS,
      incomingItems: incomingSameLegacy,
      existingSnapshots: [],
      existingSnapshotHistory: [],
    });
    strictEqual(check.blocked, false);

    doesNotThrow(() =>
      assertIncomingAssemblyQuoteIdsSafeForPendingEdit(LEGACY_ORDER_ITEMS, incomingSameLegacy),
    );
  });

  test("bloquea cambios de cantidad, precio, descuento, cotización, refresco, conversión o retiro en ensambles históricos sin snapshot o sin assembly_quote_id", () => {
    const variants = [
      {
        label: "cambiar cantidad de línea sin snapshot",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_LEGACY_ID ? { ...i, qty: 2 } : i,
        ),
      },
      {
        label: "cambiar precio de línea con assembly_quote_id=null",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_NULL_QUOTE_ID ? { ...i, unit_price: 19000 } : i,
        ),
      },
      {
        label: "cambiar descuento de línea sin snapshot",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_LEGACY_ID ? { ...i, discount_amount: 500 } : i,
        ),
      },
      {
        label: "sustituir cotización en línea sin snapshot previo",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_LEGACY_ID ? { ...i, assembly_quote_id: QUOTE_2_ID } : i,
        ),
      },
      {
        label: "solicitar refresco de snapshot en línea sin snapshot",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_LEGACY_ID ? { ...i, refresh_assembly_snapshot: true } : i,
        ),
      },
      {
        label: "convertir ensamble histórico sin snapshot a manual",
        incoming: LEGACY_ORDER_ITEMS.map((i) =>
          i.id === ITEM_ASM_LEGACY_ID
            ? { ...i, item_type: "manual" as const, assembly_quote_id: null }
            : i,
        ),
      },
      {
        label: "retirar línea histórica de ensamble sin snapshot",
        incoming: LEGACY_ORDER_ITEMS.filter((i) => i.id !== ITEM_ASM_LEGACY_ID),
      },
    ];

    for (const v of variants) {
      const check = detectAmbiguousLegacyAssemblyCommercialEdit({
        existingItems: LEGACY_ORDER_ITEMS,
        incomingItems: v.incoming,
        existingSnapshots: [],
        existingSnapshotHistory: [],
      });
      strictEqual(check.blocked, true, `Debe bloquear: ${v.label}`);
      strictEqual(check.reason, LEGACY_AMBIGUOUS_ASSEMBLY_EDIT_BLOCKED_MESSAGE);
      ok(check.affectedLineIds.length >= 1);
    }
  });

  test("permite modificar una línea que sí cuenta con snapshot (original o reconstruido) y assembly_quote_id válido, pero rechaza líneas nuevas con assembly_quote_id nulo", () => {
    const check = detectAmbiguousLegacyAssemblyCommercialEdit({
      existingItems: [LEGACY_ORDER_ITEMS[0]!],
      incomingItems: [{ ...LEGACY_ORDER_ITEMS[0]!, unit_price: 23000 }],
      existingSnapshots: [{ order_item_id: ITEM_ASM_LEGACY_ID }],
    });
    strictEqual(check.blocked, false);

    // Una nueva línea assembly sin assembly_quote_id sigue rechazada
    throws(
      () =>
        assertIncomingAssemblyQuoteIdsSafeForPendingEdit(LEGACY_ORDER_ITEMS, [
          ...LEGACY_ORDER_ITEMS,
          { item_type: "assembly", assembly_quote_id: null, qty: 1, unit_price: 15000 },
        ]),
      /assembly_quote_id/,
    );

    // Zod: manualOrderInputSchema rechaza assembly_quote_id=null, mientras pendingOrderUpdateInputSchema
    // permite conservar la línea existente (con id) para ediciones operativas seguras
    const baseOrderPayload = {
      customer_name: "Luis Hernández",
      customer_phone: "55 2222 3333",
      sales_channel: "whatsapp",
      shipping_method: "recoger_tienda",
      payment_method: "transferencia",
      items: [
        {
          id: ITEM_ASM_NULL_QUOTE_ID,
          item_type: "assembly",
          assembly_quote_id: null,
          name: "PC Gamer Legacy sin quote_id",
          qty: 1,
          unit_price: 18500,
        },
      ],
    };

    strictEqual(manualOrderInputSchema.safeParse(baseOrderPayload).success, false);
    strictEqual(pendingOrderUpdateInputSchema.safeParse(baseOrderPayload).success, true);

    // Pero pendingOrderUpdateInputSchema RECHAZA assembly_quote_id=null si no tiene `id` (nueva línea)
    const newNullQuoteLine = {
      ...baseOrderPayload,
      items: [
        {
          item_type: "assembly",
          assembly_quote_id: null,
          name: "Nuevo ensamble sin cotización",
          qty: 1,
          unit_price: 18500,
        },
      ],
    };
    strictEqual(pendingOrderUpdateInputSchema.safeParse(newNullQuoteLine).success, false);
  });
});

describe("Bloque 3.5.4-E (A-03) · Protección de transición entre Migración 07 y Migración 08", () => {
  test("antes de Migración 08, enruta ediciones operativas de paquetería/guía/referencia/notas a la RPC atómica segura sin recalcular comisiones", () => {
    const incoming = makeIncomingProductOrder({
      shipping_carrier: "DHL",
      tracking_number: "DHL-778899",
      payment_reference: "REF-2026-01",
      notes: "Entregar en recepción",
      admin_notes: "Validado por teléfono",
    });

    const classification = classifyPendingOrderEdit({
      existingOrder: BASE_EXISTING_ORDER,
      existingItems: BASE_PRODUCT_ITEMS,
      existingAccounting: EXISTING_ACCOUNTING_CARD,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classification.isPurelyOperational, true);
    const decision = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification,
      ratePolicy: "keep_historical",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decision.action, "route_safe_operational_rpc");
  });

  test("antes de Migración 08, bloquea ediciones operativas de teléfono/correo/dirección/CP en vez de llamar la RPC de Migración 07 o escribir sin atomicidad", () => {
    const incoming = makeIncomingProductOrder({
      customer_phone: "55 9999 0000",
      shipping_address: "Av. Insurgentes 200",
    });

    const classification = classifyPendingOrderEdit({
      existingOrder: BASE_EXISTING_ORDER,
      existingItems: BASE_PRODUCT_ITEMS,
      existingAccounting: EXISTING_ACCOUNTING_CARD,
      incomingOrder: incoming,
      ratePolicy: "keep_historical",
    });

    strictEqual(classification.isPurelyOperational, true);
    const decision = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification,
      ratePolicy: "keep_historical",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decision.action, "block_transition_operational");
    strictEqual(decision.reason, TRANSITION_UNSAFE_OPERATIONAL_EDIT_BLOCKED_MESSAGE);
  });

  test("antes de Migración 08, bloquea keep_historical en pedidos comisionables, bloquea ensambles y permite cambios en pedidos no comisionables o con use_current explícito", () => {
    const incomingQtyChange = makeIncomingProductOrder({
      items: [{ ...makeIncomingProductOrder().items[0]!, qty: 2 }],
    });

    const classKeep = classifyPendingOrderEdit({
      existingOrder: BASE_EXISTING_ORDER,
      existingItems: BASE_PRODUCT_ITEMS,
      existingAccounting: EXISTING_ACCOUNTING_CARD,
      incomingOrder: incomingQtyChange,
      ratePolicy: "keep_historical",
    });

    // Con tarjeta y keep_historical -> bloqueado para impedir que RPC 07 sobrescriba tarifas históricas
    const decisionBlocked = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification: classKeep,
      ratePolicy: "keep_historical",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decisionBlocked.action, "block_transition_historical_rates");
    strictEqual(decisionBlocked.reason, TRANSITION_HISTORICAL_RATES_BLOCKED_MESSAGE);

    // Con política explícita use_current (ya confirmada) -> permitido sobre RPC heredada sin ensambles
    const decisionUseCurrent = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification: classKeep,
      ratePolicy: "use_current",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decisionUseCurrent.action, "allow_legacy_rpc_non_assembly");

    // Sin order_admin_accounting -> bloquea ediciones comerciales/financieras incluso tras Migración 08
    const decisionMissingAccPre = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification: classKeep,
      ratePolicy: "use_current",
      existingAccounting: null,
    });
    strictEqual(decisionMissingAccPre.action, "block_missing_accounting");
    strictEqual(decisionMissingAccPre.reason, LEGACY_MISSING_ACCOUNTING_EDIT_BLOCKED_MESSAGE);

    const decisionMissingAccPost = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: true,
      classification: classKeep,
      ratePolicy: "keep_historical",
      existingAccounting: null,
    });
    strictEqual(decisionMissingAccPost.action, "block_missing_accounting");

    // Con cambio comercial de ensamble antes de Migración 08 -> bloqueado con mensaje oficial
    const incomingWithAssembly = makeIncomingProductOrder({
      items: [
        ...makeIncomingProductOrder().items,
        {
          id: null,
          item_type: "assembly",
          product_id: null,
          service_id: null,
          assembly_quote_id: QUOTE_ID,
          name: "PC Nueva",
          sku: null,
          qty: 1,
          unit_price: 25000,
          discount_amount: 0,
          notes: null,
        },
      ],
    });
    const classAsm = classifyPendingOrderEdit({
      existingOrder: BASE_EXISTING_ORDER,
      existingItems: BASE_PRODUCT_ITEMS,
      existingAccounting: EXISTING_ACCOUNTING_CARD,
      incomingOrder: incomingWithAssembly,
      ratePolicy: "keep_historical",
    });
    const decisionAsm = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: false,
      classification: classAsm,
      ratePolicy: "keep_historical",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decisionAsm.action, "block_assembly_migration_08");
    strictEqual(decisionAsm.reason, ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE);

    // Con Migración 08 verificada y contabilidad presente -> allow_migration_08
    const decisionPost08 = evaluatePreMigration08PendingOrderTransition({
      migration08Ready: true,
      classification: classKeep,
      ratePolicy: "keep_historical",
      existingAccounting: EXISTING_ACCOUNTING_CARD,
    });
    strictEqual(decisionPost08.action, "allow_migration_08");
  });
});

describe("Bloque 3.5.4-E (A-03) · Validación de reconstrucción histórica verificable", () => {
  const validPayload = {
    orderId: ORDER_ID,
    orderItemId: ITEM_ASM_LEGACY_ID,
    evidenceReference: "Factura XML #FAC-2025-1102 y respaldo PDF archivado",
    reason: "Reconstrucción histórica validada contra factura de compra del proveedor",
    confirmReconstruction: true as const,
    components: [
      {
        slot: "CPU",
        name: "AMD Ryzen 7 7700",
        quantity: 1,
        unit_cost: 5400,
      },
    ],
  };

  test("acepta reconstrucción con evidencia verificable, motivo y confirmación expresa; rechaza sin confirmación, evidencia corta o fuga de tarjeta/CVV", () => {
    strictEqual(reconstructLegacyAssemblySnapshotSchema.safeParse(validPayload).success, true);

    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validPayload,
        confirmReconstruction: false,
      }).success,
      false,
    );

    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validPayload,
        evidenceReference: "muy corta",
      }).success,
      false,
    );

    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validPayload,
        evidenceReference: "Comprobante con CVV 456 en nota de factura",
      }).success,
      false,
    );

    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validPayload,
        reason: "ok",
      }).success,
      false,
    );

    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...validPayload,
        components: [],
      }).success,
      false,
    );
  });
});

describe("Bloque 3.5.4-E (A-03) · Verificación estática de Migración 08, SQL de verificación, RPC v4/3.5.4-e, servidor y UI", () => {
  const migrationSql = readFileSync(MIGRATION_08_PATH, "utf8");
  const sqlCode = stripSqlComments(migrationSql);
  const preVerifySql = readFileSync(PRE_VERIFY_SQL_PATH, "utf8");
  const postVerifySql = readFileSync(POST_VERIFY_SQL_PATH, "utf8");
  const ordersFunctionsSrc = readFileSync(ORDERS_FUNCTIONS_PATH, "utf8");
  const ordersPanelSrc = readFileSync(ORDERS_PANEL_PATH, "utf8");
  const dialogSrc = readFileSync(MANUAL_ORDER_DIALOG_PATH, "utf8");
  const typesSrc = readFileSync(TYPES_PATH, "utf8");

  test("Migración 08 no falla ni modifica filas históricas incompletas, define record_origin/evidence_reference, reconstrucción verificable y estado v4/3.5.4-e", () => {
    // 1. Pre-check de Sección 1 emite RAISE NOTICE en vez de bloquear por filas heredadas incompletas
    const section1 = stripSqlComments(
      extractSqlSection(
        migrationSql,
        "-- 1. Verificación previa de integridad (sin fabricar snapshots históricos)",
        "-- 2. Columnas de archivado e índices parciales en `public.assembly_quotes`",
      ),
    );
    ok(section1.includes("RAISE NOTICE"));
    ok(!section1.includes("DELETE FROM public.order_items"));
    ok(!section1.includes("UPDATE public.order_items"));

    // 2. Restricción de coherencia de order_items es NOT VALID para no romper con registros heredados
    ok(sqlCode.includes("ADD CONSTRAINT order_items_assembly_quote_type_coherent"));
    ok(sqlCode.includes("NOT VALID;"));

    // 3. Trazabilidad de origen (`record_origin`, `evidence_reference`) y `reconstructed` en historial/puntero
    ok(sqlCode.includes("record_origin text NOT NULL DEFAULT 'original'"));
    ok(sqlCode.includes("evidence_reference text NULL"));
    ok(sqlCode.includes("order_assembly_snapshot_history_origin_coherent"));
    ok(sqlCode.includes("order_assembly_snapshots_origin_coherent"));
    ok(sqlCode.includes("pcforever.in_reconstruct_rpc"));

    // 4. RPC `reconstruct_legacy_assembly_snapshot_atomic` seguro, admin-only, sin leer costos/cotizaciones actuales
    const reconSection = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(",
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
    );
    ok(reconSection.includes("SECURITY DEFINER"));
    ok(reconSection.includes("SET search_path = public, private, auth, pg_temp"));
    ok(reconSection.includes("private.require_admin_actor()"));
    ok(reconSection.includes("'reconstructed'"));
    strictEqual(reconSection.includes("product_pricing"), false);
    strictEqual(reconSection.includes("pricing_settings"), false);
    strictEqual(reconSection.includes("UPDATE public.orders"), false);
    strictEqual(reconSection.includes("UPDATE public.order_items"), false);
    strictEqual(reconSection.includes("UPDATE public.order_admin_accounting"), false);
    ok(
      sqlCode.includes(
        "REVOKE ALL ON FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(",
      ),
    );
    ok(
      sqlCode.includes(
        "GRANT EXECUTE ON FUNCTION public.reconstruct_legacy_assembly_snapshot_atomic(",
      ),
    );

    // 5. `get_assembly_history_protection_status` reporta schema_version >= 4 y legacy_compatibility_enforced
    ok(ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION >= 4);
    ok(ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION.startsWith("3.5.4-"));
    ok(MIGRATION_08_SNAPSHOT_PROBE_COLUMNS.includes("record_origin"));
    ok(MIGRATION_08_SNAPSHOT_PROBE_COLUMNS.includes("evidence_reference"));
    ok(MIGRATION_08_HISTORY_PROBE_COLUMNS.includes("record_origin"));
    ok(MIGRATION_08_HISTORY_PROBE_COLUMNS.includes("evidence_reference"));

    const statusRpc = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
      "REVOKE ALL ON FUNCTION public.create_manual_order_atomic",
    );
    ok(
      statusRpc.includes(`'schema_version', ${ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION}`),
    );
    ok(statusRpc.includes(`'rpc_version', '${ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION}'`));
    ok(statusRpc.includes("'legacy_compatibility_enforced'"));
    ok(statusRpc.includes("reconstruct_legacy_assembly_snapshot_atomic"));
  });

  test("verifyAssemblyOrderProtectionReady bloquea fail-closed si legacy_compatibility_enforced !== true o rpc_version es 3.5.4-d", async () => {
    function buildProbe(opts: {
      legacyEnforced?: boolean;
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
              legacy_compatibility_enforced: opts.legacyEnforced ?? true,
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
      (await verifyAssemblyOrderProtectionReady(buildProbe({ legacyEnforced: false }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ schemaVersion: 3 }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbe({ rpcVersion: "3.5.4-d" }))).ready,
      false,
    );
    strictEqual((await verifyAssemblyOrderProtectionReady(buildProbe({}))).ready, true);
  });

  test("scripts de verificación previa y posterior son 100% solo lectura y verifican compatibilidad histórica", () => {
    const forbiddenWriteRegex =
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i;

    const preStripped = stripSqlCommentsAndLiterals(preVerifySql);
    const postStripped = stripSqlCommentsAndLiterals(postVerifySql);

    strictEqual(forbiddenWriteRegex.test(preStripped), false);
    strictEqual(forbiddenWriteRegex.test(postStripped), false);

    ok(preVerifySql.includes("legacy_assembly_null_quote_items"));
    ok(preVerifySql.includes("legacy_orders_without_accounting"));
    ok(preVerifySql.includes("baseline_orders_count"));

    ok(postVerifySql.includes("order_items_assembly_quote_type_coherent"));
    ok(postVerifySql.includes("record_origin"));
    ok(postVerifySql.includes("evidence_reference"));
    ok(postVerifySql.includes("reconstruct_legacy_assembly_snapshot_atomic"));
    ok(postVerifySql.includes("preserved_legacy_null_quote_items"));
    ok(postVerifySql.includes("get_assembly_history_protection_status()"));
  });

  test("cableado en orders.functions.ts, OrdersPanel.tsx, ManualOrderDialog.tsx y types.ts sin escrituras directas no atómicas ni $0.00 falsos", () => {
    // Servidor: transición atómica segura, bloqueo ambiguo y reconstrucción verificable
    ok(ordersFunctionsSrc.includes("evaluatePreMigration08PendingOrderTransition"));
    ok(ordersFunctionsSrc.includes("detectAmbiguousLegacyAssemblyCommercialEdit"));
    ok(ordersFunctionsSrc.includes("assertIncomingAssemblyQuoteIdsSafeForPendingEdit"));
    ok(ordersFunctionsSrc.includes("reconstructLegacyAssemblySnapshot"));
    ok(ordersFunctionsSrc.includes("reconstruct_legacy_assembly_snapshot_atomic"));

    // Jamás debe haber escrituras directas no atómicas a `orders` o `order_items` dentro de `updatePendingManualOrder`
    const updateOrderBlock = extractSqlSection(
      ordersFunctionsSrc,
      "export const updatePendingManualOrder = createServerFn",
      "export const confirmManualOrderPayment = createServerFn",
    );
    strictEqual(updateOrderBlock.includes('.from("orders").update('), false);
    strictEqual(updateOrderBlock.includes('.from("order_items").update('), false);
    strictEqual(updateOrderBlock.includes('.from("order_items").delete('), false);
    ok(updateOrderBlock.includes("update_order_operational_fields_atomic"));

    // UI OrdersPanel: jamás muestra $0.00 cuando falta order_admin_accounting; etiqueta reconstrucciones
    ok(ordersPanelSrc.includes("LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL"));
    ok(ordersPanelSrc.includes("LEGACY_COMMISSION_UNAVAILABLE_LABEL"));
    ok(ordersPanelSrc.includes("LEGACY_NET_UNAVAILABLE_LABEL"));
    ok(ordersPanelSrc.includes("LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL"));
    ok(ordersPanelSrc.includes("LEGACY_ASSEMBLY_NULL_QUOTE_LABEL"));
    ok(ordersPanelSrc.includes("RECONSTRUCTED_SNAPSHOT_BADGE_LABEL"));
    strictEqual(ordersPanelSrc.includes("Number(acc?.internal_commission_amount ?? 0)"), false);

    // UI ManualOrderDialog: usa esquema compatible en edición y bloquea operaciones riesgosas en transición
    ok(dialogSrc.includes("pendingOrderUpdateInputSchema"));
    ok(dialogSrc.includes("detectAmbiguousLegacyAssemblyCommercialEdit"));
    ok(dialogSrc.includes("evaluatePreMigration08PendingOrderTransition"));
    ok(dialogSrc.includes("legacyOrTransitionBlockMessage"));

    // Tipos Supabase sincronizados
    ok(typesSrc.includes("reconstruct_legacy_assembly_snapshot_atomic:"));
    ok(typesSrc.includes("record_origin:"));
    ok(typesSrc.includes("evidence_reference:"));
  });
});
