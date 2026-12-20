import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ARCHIVE_MIGRATION_PENDING_ERROR,
  DELETE_QUOTE_LINKED_ERROR,
  executeArchiveAssemblyQuote,
  executeDeleteAssemblyQuote,
  executeRestoreAssemblyQuote,
  isMissingArchiveColumnError,
} from "@/lib/assembly-delete";
import {
  cancelArchiveDialogState,
  createInitialArchiveDialogState,
  finishArchiveDialogError,
  finishArchiveDialogSuccess,
  openArchiveDialogState,
  startArchiveDialogRequest,
} from "@/lib/assembly-dialogs";
import {
  allocateCentsProportionally,
  ASSEMBLY_PROFIT_DISCLAIMER,
  ASSEMBLY_PROFIT_ESTIMATED_LABEL,
  ASSEMBLY_PROFIT_RECONCILED_LABEL,
  ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  buildOrderAssemblyFinancialBreakdown,
} from "@/lib/assembly-financial-breakdown";
import {
  filterAssemblyQuotes,
  isQuoteArchived,
  isQuoteLinkedToOrders,
  type AssemblyQuote,
} from "@/lib/assembly.shared";
import {
  manualOrderItemInputSchema,
  updatePendingManualOrderSchema,
  type OrderAdminAccountingRecord,
  type OrderAssemblySnapshotRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";

const QUOTE_A_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_B_ID = "22222222-2222-4222-8222-222222222222";
const ORDER_ID = "33333333-3333-4333-8333-333333333333";
const ITEM_1_ID = "44444444-4444-4444-8444-444444444441";
const ITEM_2_ID = "44444444-4444-4444-8444-444444444442";
const ITEM_3_ID = "44444444-4444-4444-8444-444444444443";
const SNAP_1_ID = "55555555-5555-4555-8555-555555555551";
const SNAP_2_ID = "55555555-5555-4555-8555-555555555552";
const ADMIN_ID = "66666666-6666-4666-8666-666666666666";

function makeSampleQuote(overrides: Partial<AssemblyQuote> = {}): AssemblyQuote {
  return {
    id: QUOTE_A_ID,
    folio: "COT-0101",
    project_name: "PC Workstation Pro",
    customer_name: "Ana Pérez",
    customer_contact: "5512345678",
    validity_days: 5,
    gain_percent: 20,
    items: [
      {
        key: "cpu-1",
        slot: "Procesador (CPU)",
        product_id: null,
        name: "AMD Ryzen 7 7700",
        sku: "CPU-7700",
        quantity: 1,
        unit_cost: 6000,
      },
      {
        key: "gpu-1",
        slot: "Tarjeta de video (GPU)",
        product_id: null,
        name: "RTX 4070 Super",
        sku: "GPU-4070S",
        quantity: 1,
        unit_cost: 12000,
      },
    ],
    notes: "Entrega en 3 días",
    created_at: "2026-12-10T10:00:00.000Z",
    cost_total: 18000,
    profit_total: 4500,
    total: 22500,
    archived_at: null,
    archived_by: null,
    linked_orders_count: 0,
    ...overrides,
  };
}

function createAssemblyMockSupabase(options: {
  isAdmin: boolean;
  linkedOrderItems?: Array<{ id: string }>;
  deleteResult?: { data: Array<{ id: string }> | null; error: unknown };
  updateResult?: {
    data: Array<{ id: string; archived_at: string | null; archived_by: string | null }> | null;
    error: unknown;
  };
}) {
  let deleteCalls = 0;
  let updateCalls = 0;
  let lastUpdatePayload: Record<string, unknown> | null = null;

  const supabase = {
    from: (table: string) => {
      if (table === "user_roles") {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({
            data: options.isAdmin ? { role: "admin" } : null,
            error: null,
          }),
        };
        return query;
      }

      if (table === "order_items") {
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({
                data: options.linkedOrderItems ?? [],
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "assembly_quotes") {
        return {
          delete: () => ({
            eq: (_col: string, value: string) => ({
              select: async () => {
                deleteCalls += 1;
                return options.deleteResult ?? { data: [{ id: value }], error: null };
              },
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            lastUpdatePayload = payload;
            return {
              eq: (_col: string, value: string) => ({
                select: async () => {
                  updateCalls += 1;
                  return (
                    options.updateResult ?? {
                      data: [
                        {
                          id: value,
                          archived_at: (payload["archived_at"] as string | null) ?? null,
                          archived_by: (payload["archived_by"] as string | null) ?? null,
                        },
                      ],
                      error: null,
                    }
                  );
                },
              }),
            };
          },
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return {
    supabase,
    getDeleteCalls: () => deleteCalls,
    getUpdateCalls: () => updateCalls,
    getLastUpdatePayload: () => lastUpdatePayload,
  };
}

function makeOrderItem(overrides: Partial<OrderLineItemRecord> = {}): OrderLineItemRecord {
  return {
    id: ITEM_1_ID,
    order_id: ORDER_ID,
    item_type: "assembly",
    product_id: null,
    service_id: null,
    assembly_quote_id: QUOTE_A_ID,
    product_slug: "ensamble-cot-0101",
    sku: "COT-0101",
    name: "PC Workstation Pro",
    image_url: null,
    inventory_mode_snapshot: null,
    requires_sourcing: false,
    qty: 1,
    unit_price: 22500,
    discount_amount: 0,
    line_total: 22500,
    notes: null,
    sort_order: 1,
    created_at: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<OrderAssemblySnapshotRecord> = {},
): OrderAssemblySnapshotRecord {
  return {
    id: SNAP_1_ID,
    schema_version: 1,
    order_id: ORDER_ID,
    order_item_id: ITEM_1_ID,
    assembly_quote_id: QUOTE_A_ID,
    quote_folio: "COT-0101",
    quote_project_name: "PC Workstation Pro",
    quote_customer_name: "Ana Pérez",
    quote_customer_contact: "5512345678",
    quote_validity_days: 5,
    quote_notes: "",
    quote_created_at: "2026-12-10T10:00:00.000Z",
    quote_updated_at: "2026-12-10T10:00:00.000Z",
    components: [
      {
        key: "cpu-1",
        slot: "Procesador (CPU)",
        product_id: null,
        name: "AMD Ryzen 7 7700",
        sku: "CPU-7700",
        quantity: 1,
        unit_cost: 6000,
        line_cost: 6000,
      },
      {
        key: "gpu-1",
        slot: "Tarjeta de video (GPU)",
        product_id: null,
        name: "RTX 4070 Super",
        sku: "GPU-4070S",
        quantity: 1,
        unit_cost: 12000,
        line_cost: 12000,
      },
    ],
    unit_cost_total_with_iva: 18000,
    quoted_gain_percent: 20,
    quoted_unit_profit: 4500,
    quoted_unit_total: 22500,
    line_qty: 1,
    agreed_unit_price: 22500,
    line_discount_amount: 0,
    line_agreed_total: 22500,
    line_cost_total_with_iva: 18000,
    line_gross_profit: 4500,
    line_gross_margin_pct: 20,
    captured_by: ADMIN_ID,
    captured_at: "2026-12-16T10:00:00.000Z",
    updated_at: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

function makeAccounting(
  overrides: Partial<OrderAdminAccountingRecord> = {},
): OrderAdminAccountingRecord {
  return {
    order_id: ORDER_ID,
    discount_reason: null,
    admin_notes: null,
    payment_base_fee_pct: 3.6,
    payment_additional_msi_pct: 0,
    payment_fixed_fee_mxn: 0,
    payment_fee_iva_pct: 16,
    payment_channel_snapshot: "terminal_fisica",
    modality_key_snapshot: "tarjeta_credito",
    original_amount: 22500,
    agreed_final_amount: 22500,
    commission_absorption_mode: "pc_forever_100",
    merchant_absorption_pct: 100,
    customer_absorption_pct: 0,
    customer_absorbed_commission_amount: 0,
    merchant_absorbed_commission_amount: 939.6,
    internal_commission_pct: 4.176,
    internal_commission_amount: 939.6,
    estimated_net_amount: 21560.4,
    actual_commission_amount: null,
    actual_net_amount: null,
    commission_reconciled_at: null,
    created_by: ADMIN_ID,
    paid_by: null,
    cancelled_by: null,
    cancellation_reason: null,
    creation_operation_key: "op-create-test-1",
    updated_at: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

describe("Protección multinivel de eliminación y sistema de archivado de cotizaciones", () => {
  test("bloquea eliminación física en servidor si la cotización está vinculada a algún pedido y jamás expone errores crudos", async () => {
    const mock = createAssemblyMockSupabase({
      isAdmin: true,
      linkedOrderItems: [{ id: ITEM_1_ID }],
    });

    await rejects(
      executeDeleteAssemblyQuote({ userId: ADMIN_ID, supabase: mock.supabase }, { id: QUOTE_A_ID }),
      (error: unknown) => {
        ok(error instanceof Error);
        strictEqual(error.message, DELETE_QUOTE_LINKED_ERROR);
        strictEqual(error.message.includes("23503"), false);
        strictEqual(error.message.includes("fkey"), false);
        return true;
      },
    );
    strictEqual(mock.getDeleteCalls(), 0);
  });

  test("traduce error SQL 23503 (FK ON DELETE RESTRICT o trigger) al mensaje controlado para el usuario", async () => {
    const mock = createAssemblyMockSupabase({
      isAdmin: true,
      linkedOrderItems: [],
      deleteResult: {
        data: null,
        error: {
          code: "23503",
          message:
            'update or delete on table "assembly_quotes" violates foreign key constraint "order_items_assembly_quote_id_fkey"',
        },
      },
    });

    await rejects(
      executeDeleteAssemblyQuote({ userId: ADMIN_ID, supabase: mock.supabase }, { id: QUOTE_A_ID }),
      (error: unknown) => {
        ok(error instanceof Error);
        strictEqual(error.message, DELETE_QUOTE_LINKED_ERROR);
        strictEqual(error.message.includes("violates foreign key"), false);
        return true;
      },
    );
    strictEqual(mock.getDeleteCalls(), 1);
  });

  test("archiva y restaura cotizaciones validando UUID, sesión y permisos administrativos", async () => {
    const archiveMock = createAssemblyMockSupabase({ isAdmin: true });
    const archived = await executeArchiveAssemblyQuote(
      { userId: ADMIN_ID, supabase: archiveMock.supabase },
      { id: QUOTE_A_ID },
    );
    strictEqual(archived.ok, true);
    strictEqual(archived.id, QUOTE_A_ID);
    strictEqual(archived.archived_by, ADMIN_ID);
    ok(typeof archived.archived_at === "string" && archived.archived_at.length > 0);
    strictEqual(archiveMock.getUpdateCalls(), 1);

    const restoreMock = createAssemblyMockSupabase({ isAdmin: true });
    const restored = await executeRestoreAssemblyQuote(
      { userId: ADMIN_ID, supabase: restoreMock.supabase },
      { id: QUOTE_A_ID },
    );
    deepStrictEqual(restored, { ok: true, id: QUOTE_A_ID, archived_at: null, archived_by: null });
    deepStrictEqual(restoreMock.getLastUpdatePayload(), { archived_at: null, archived_by: null });

    const customerMock = createAssemblyMockSupabase({ isAdmin: false });
    await rejects(
      executeArchiveAssemblyQuote(
        { userId: "customer-1", supabase: customerMock.supabase },
        { id: QUOTE_A_ID },
      ),
      /Forbidden/,
    );
    await rejects(
      executeRestoreAssemblyQuote(
        { userId: null, supabase: customerMock.supabase },
        { id: QUOTE_A_ID },
      ),
      /Unauthorized/,
    );
    strictEqual(customerMock.getUpdateCalls(), 0);
  });

  test("degrada de forma segura antes de aplicar la migración 08 cuando falta archived_at", async () => {
    strictEqual(
      isMissingArchiveColumnError({
        code: "42703",
        message: 'column "archived_at" does not exist',
      }),
      true,
    );
    strictEqual(
      isMissingArchiveColumnError({ code: "PGRST204", message: "Could not find archived_at" }),
      true,
    );

    const preMigrationMock = createAssemblyMockSupabase({
      isAdmin: true,
      updateResult: {
        data: null,
        error: {
          code: "42703",
          message: 'column "archived_at" of relation "assembly_quotes" does not exist',
        },
      },
    });

    await rejects(
      executeArchiveAssemblyQuote(
        { userId: ADMIN_ID, supabase: preMigrationMock.supabase },
        { id: QUOTE_A_ID },
      ),
      (error: unknown) => {
        ok(error instanceof Error);
        strictEqual(error.message, ARCHIVE_MIGRATION_PENDING_ERROR);
        return true;
      },
    );
  });

  test("filtra correctamente Activas, Archivadas y Todas con búsqueda y estados visuales distintos", () => {
    const activeQuote = makeSampleQuote({
      id: QUOTE_A_ID,
      folio: "COT-0101",
      project_name: "PC Activa",
      archived_at: null,
      linked_orders_count: 2,
    });
    const archivedQuote = makeSampleQuote({
      id: QUOTE_B_ID,
      folio: "COT-0102",
      project_name: "PC Archivada",
      archived_at: "2026-12-15T18:00:00.000Z",
      archived_by: ADMIN_ID,
      linked_orders_count: 1,
    });

    strictEqual(isQuoteArchived(activeQuote), false);
    strictEqual(isQuoteArchived(archivedQuote), true);
    strictEqual(isQuoteLinkedToOrders(activeQuote), true);

    const list = [activeQuote, archivedQuote];
    strictEqual(filterAssemblyQuotes(list, "active", "").length, 1);
    strictEqual(filterAssemblyQuotes(list, "active", "")[0]?.id, QUOTE_A_ID);
    strictEqual(filterAssemblyQuotes(list, "archived", "").length, 1);
    strictEqual(filterAssemblyQuotes(list, "archived", "")[0]?.id, QUOTE_B_ID);
    strictEqual(filterAssemblyQuotes(list, "all", "").length, 2);
    strictEqual(filterAssemblyQuotes(list, "all", "COT-0102")[0]?.id, QUOTE_B_ID);
  });

  test("controla estados del diálogo de archivo evitando duplicados y recuperando tras error", () => {
    const quote = makeSampleQuote();
    const opened = openArchiveDialogState(createInitialArchiveDialogState(), quote);
    strictEqual(opened.selectedQuote?.id, QUOTE_A_ID);
    strictEqual(opened.isArchiving, false);

    const started = startArchiveDialogRequest(opened);
    strictEqual(started.quoteIdToArchive, QUOTE_A_ID);
    strictEqual(started.nextState.isArchiving, true);

    // Bloquea doble clic y cierre mientras archiva
    strictEqual(startArchiveDialogRequest(started.nextState).quoteIdToArchive, null);
    strictEqual(cancelArchiveDialogState(started.nextState).selectedQuote?.id, QUOTE_A_ID);

    const afterErr = finishArchiveDialogError(started.nextState);
    strictEqual(afterErr.isArchiving, false);
    strictEqual(afterErr.selectedQuote?.id, QUOTE_A_ID);

    const done = finishArchiveDialogSuccess();
    strictEqual(done.selectedQuote, null);
    strictEqual(done.isArchiving, false);
  });
});

describe("Desglose financiero histórico del ensamble (centavos enteros, pérdidas y prorrateo)", () => {
  test("calcula correctamente un ensamble con cantidad > 1, descuento y comisión estimada vs reconciliada", () => {
    // 2 unidades a $22,500 c/u = $45,000 - $1,000 descuento = $44,000 acordado
    // Costo unitario = $18,000 -> costo línea = $36,000 -> utilidad bruta = $8,000 (18.1818%)
    const item = makeOrderItem({
      qty: 2,
      unit_price: 22500,
      discount_amount: 1000,
      line_total: 44000,
    });
    const snapshot = makeSnapshot({
      line_qty: 2,
      agreed_unit_price: 22500,
      line_discount_amount: 1000,
      line_agreed_total: 44000,
      line_cost_total_with_iva: 36000,
      line_gross_profit: 8000,
      line_gross_margin_pct: 18.1818,
    });

    const estimatedSummary = buildOrderAssemblyFinancialBreakdown({
      orderItems: [item],
      snapshots: [snapshot],
      accounting: makeAccounting({
        internal_commission_amount: 1837.44,
        merchant_absorbed_commission_amount: 1837.44,
        actual_commission_amount: null,
      }),
    });

    strictEqual(estimatedSummary.lines.length, 1);
    const lineEst = estimatedSummary.lines[0]!;
    strictEqual(lineEst.unitCostWithIva, 18000);
    strictEqual(lineEst.lineCostWithIva, 36000);
    strictEqual(lineEst.lineAgreedTotal, 44000);
    strictEqual(lineEst.grossProfit, 8000);
    strictEqual(lineEst.grossMarginPct, 18.1818);
    strictEqual(lineEst.isGrossLoss, false);
    strictEqual(lineEst.commissionBasis, "estimated");
    strictEqual(lineEst.allocatedCommissionAmount, 1837.44);
    strictEqual(lineEst.profitAfterCommission, 6162.56);
    strictEqual(lineEst.profitAfterCommissionLabel, ASSEMBLY_PROFIT_ESTIMATED_LABEL);

    // Con comisión real conciliada, cambia etiqueta y cálculo sin mezclar ambos
    const reconciledSummary = buildOrderAssemblyFinancialBreakdown({
      orderItems: [item],
      snapshots: [snapshot],
      accounting: makeAccounting({
        internal_commission_amount: 1837.44,
        merchant_absorbed_commission_amount: 1837.44,
        actual_commission_amount: 1900,
        actual_net_amount: 42100,
        commission_reconciled_at: "2026-12-16T15:00:00.000Z",
      }),
    });
    const lineRec = reconciledSummary.lines[0]!;
    strictEqual(lineRec.commissionBasis, "reconciled");
    strictEqual(lineRec.allocatedCommissionAmount, 1900);
    strictEqual(lineRec.profitAfterCommission, 6100);
    strictEqual(lineRec.profitAfterCommissionLabel, ASSEMBLY_PROFIT_RECONCILED_LABEL);
  });

  test("soporta y señaliza correctamente utilidad bruta negativa y margen negativo (pérdida)", () => {
    // Costo histórico $18,000, vendido con gran descuento en $16,200 -> pérdida bruta -$1,800 (-11.1111%)
    const item = makeOrderItem({
      qty: 1,
      unit_price: 18000,
      discount_amount: 1800,
      line_total: 16200,
    });
    const snapshot = makeSnapshot({
      unit_cost_total_with_iva: 18000,
      line_cost_total_with_iva: 18000,
      agreed_unit_price: 18000,
      line_discount_amount: 1800,
      line_agreed_total: 16200,
      line_gross_profit: -1800,
      line_gross_margin_pct: -11.1111,
    });

    const summary = buildOrderAssemblyFinancialBreakdown({
      orderItems: [item],
      snapshots: [snapshot],
      accounting: makeAccounting({
        internal_commission_amount: 500,
        merchant_absorbed_commission_amount: 500,
      }),
    });

    const line = summary.lines[0]!;
    strictEqual(line.grossProfit, -1800);
    strictEqual(line.grossMarginPct, -11.1111);
    strictEqual(line.isGrossLoss, true);
    strictEqual(line.profitAfterCommission, -2300);
    strictEqual(line.isLossAfterCommission, true);
  });

  test("prorratea exactamente la comisión en pedidos con múltiples líneas y múltiples líneas del mismo ensamble", () => {
    // 3 líneas con pesos iguales ($10,000 c/u) y comisión total de $1.00 (100 centavos):
    // resto mayor asigna 34 + 33 + 33 = 100 centavos exactos, jamás $1.00 a cada línea.
    const alloc = allocateCentsProportionally(100, [
      { id: ITEM_1_ID, sort_order: 1, weightCents: 1_000_000 },
      { id: ITEM_2_ID, sort_order: 2, weightCents: 1_000_000 },
      { id: ITEM_3_ID, sort_order: 3, weightCents: 1_000_000 },
    ]);
    strictEqual(alloc.get(ITEM_1_ID), 34);
    strictEqual(alloc.get(ITEM_2_ID), 33);
    strictEqual(alloc.get(ITEM_3_ID), 33);
    strictEqual(
      (alloc.get(ITEM_1_ID) ?? 0) + (alloc.get(ITEM_2_ID) ?? 0) + (alloc.get(ITEM_3_ID) ?? 0),
      100,
    );

    // Pedido mixto: 2 líneas distintas vinculadas a la MISMA cotización + 1 producto catálogo
    const line1 = makeOrderItem({
      id: ITEM_1_ID,
      sort_order: 1,
      line_total: 20000,
      unit_price: 20000,
    });
    const line2 = makeOrderItem({
      id: ITEM_2_ID,
      sort_order: 2,
      line_total: 20000,
      unit_price: 20000,
    });
    const prodLine = makeOrderItem({
      id: ITEM_3_ID,
      sort_order: 3,
      item_type: "product",
      assembly_quote_id: null,
      product_id: QUOTE_B_ID,
      name: "Monitor 27",
      unit_price: 10000,
      line_total: 10000,
    });

    const snap1 = makeSnapshot({
      id: SNAP_1_ID,
      order_item_id: ITEM_1_ID,
      line_agreed_total: 20000,
      agreed_unit_price: 20000,
      line_gross_profit: 2000,
    });
    const snap2 = makeSnapshot({
      id: SNAP_2_ID,
      order_item_id: ITEM_2_ID,
      line_agreed_total: 20000,
      agreed_unit_price: 20000,
      line_gross_profit: 2000,
    });

    // Comisión total del pedido = $1,000 -> 40% ($400) para line1, 40% ($400) para line2, 20% ($200) para monitor
    const summary = buildOrderAssemblyFinancialBreakdown({
      orderItems: [line1, line2, prodLine],
      snapshots: [snap1, snap2],
      accounting: makeAccounting({
        internal_commission_amount: 1000,
        merchant_absorbed_commission_amount: 1000,
      }),
    });

    strictEqual(summary.hasMultipleOrderItems, true);
    strictEqual(summary.lines.length, 2);
    strictEqual(summary.lines[0]?.orderItemId, ITEM_1_ID);
    strictEqual(summary.lines[1]?.orderItemId, ITEM_2_ID);
    strictEqual(summary.lines[0]?.allocatedCommissionAmount, 400);
    strictEqual(summary.lines[1]?.allocatedCommissionAmount, 400);
    strictEqual(summary.totalAllocatedAssemblyCommission, 800);
    strictEqual(summary.lines[0]?.profitAfterCommission, 1600);
    strictEqual(summary.lines[1]?.profitAfterCommission, 1600);
  });

  test("muestra «Información no disponible» cuando falta snapshot histórico sin fabricar datos", () => {
    const item = makeOrderItem({ id: ITEM_1_ID, line_total: 22500 });
    const summary = buildOrderAssemblyFinancialBreakdown({
      orderItems: [item],
      snapshots: [],
      accounting: null,
      orderDiscountAmount: 500,
    });

    strictEqual(summary.lines.length, 1);
    const line = summary.lines[0]!;
    strictEqual(line.hasSnapshot, false);
    strictEqual(line.availabilityMessage, ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL);
    strictEqual(line.unitCostWithIva, null);
    strictEqual(line.grossProfit, null);
    strictEqual(line.profitAfterCommission, null);
    strictEqual(summary.hasOrderLevelDiscount, true);
    strictEqual(summary.orderLevelDiscountAmount, 500);
  });
});

describe("Validación de esquemas de pedidos pendientes con ensambles", () => {
  test("acepta id de línea existente, refresh_assembly_snapshot y confirmCommercialAssemblyChange", () => {
    const itemParsed = manualOrderItemInputSchema.safeParse({
      id: ITEM_1_ID,
      refresh_assembly_snapshot: false,
      item_type: "assembly",
      assembly_quote_id: QUOTE_A_ID,
      name: "PC Workstation Pro",
      qty: 1,
      unit_price: 22500,
      discount_amount: 0,
      notes: null,
    });
    strictEqual(itemParsed.success, true);

    const updateParsed = updatePendingManualOrderSchema.safeParse({
      orderId: ORDER_ID,
      expectedUpdatedAt: "2026-12-16T12:00:00.000Z",
      confirmCommercialAssemblyChange: true,
      order: {
        customer_name: "Ana Pérez",
        customer_phone: "5512345678",
        shipping_method: "recoger_tienda",
        payment_method: "efectivo",
        items: [
          {
            id: ITEM_1_ID,
            item_type: "assembly",
            assembly_quote_id: QUOTE_A_ID,
            name: "PC Workstation Pro",
            qty: 2,
            unit_price: 22500,
            discount_amount: 0,
          },
        ],
      },
    });
    strictEqual(updateParsed.success, true);
  });
});

describe("Verificación estática de Migración 08, concurrencia, privacidad y UI", () => {
  const migration08Path = resolve(
    process.cwd(),
    "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
  );
  const rollback08Path = resolve(process.cwd(), "docs/etapa-7a85/03-reversion-migracion-08.sql");
  const ordersFnPath = resolve(process.cwd(), "src/lib/orders.functions.ts");
  const assembliesPanelPath = resolve(process.cwd(), "src/components/admin/AssembliesPanel.tsx");
  const ordersPanelPath = resolve(process.cwd(), "src/components/admin/OrdersPanel.tsx");
  const manualDialogPath = resolve(process.cwd(), "src/components/admin/ManualOrderDialog.tsx");

  test("Migración 08 garantiza ON DELETE RESTRICT, trigger BEFORE DELETE, FOR SHARE determinista, RLS y conciliación in-place", () => {
    const sql = readFileSync(migration08Path, "utf8");

    // 1. Integridad referencial y trigger de borrado
    ok(sql.includes("ON DELETE RESTRICT"));
    ok(sql.includes("order_items_assembly_quote_id_idx"));
    ok(sql.includes("trg_assembly_quotes_guard_delete"));
    ok(sql.includes(DELETE_QUOTE_LINKED_ERROR));

    // 2. Archivado en assembly_quotes
    ok(sql.includes("ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL"));
    ok(
      sql.includes(
        "ADD COLUMN IF NOT EXISTS archived_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL",
      ),
    );
    ok(sql.includes("assembly_quotes_archive_coherence"));
    ok(sql.includes("assembly_quotes_active_total_created_idx"));
    ok(sql.includes("assembly_quotes_archived_at_idx"));

    // 3. Tabla order_assembly_snapshots privada con RLS y privilegios mínimos
    ok(sql.includes("CREATE TABLE IF NOT EXISTS public.order_assembly_snapshots"));
    ok(
      sql.includes(
        "order_item_id uuid NOT NULL UNIQUE REFERENCES public.order_items(id) ON DELETE RESTRICT",
      ),
    );
    ok(sql.includes("ALTER TABLE public.order_assembly_snapshots ENABLE ROW LEVEL SECURITY;"));
    ok(
      sql.includes(
        "REVOKE ALL ON TABLE public.order_assembly_snapshots FROM PUBLIC, anon, authenticated;",
      ),
    );
    ok(sql.includes("GRANT SELECT ON TABLE public.order_assembly_snapshots TO authenticated;"));
    ok(sql.includes("trg_order_assembly_snapshots_guard"));
    ok(sql.includes("pcforever.in_order_rpc"));

    // 4. Concurrencia: FOR SHARE en orden ascendente determinista (nunca FOR KEY SHARE)
    const sqlCodeOnly = sql.replace(/--[^\n]*/g, "");
    strictEqual(/\bFOR\s+KEY\s+SHARE\b/i.test(sqlCodeOnly), false);
    ok(/ORDER\s+BY\s+aq\.id\s+ASC[\s\S]*?FOR\s+SHARE;/i.test(sqlCodeOnly));

    // 5. Reconciliación in-place en update_pending_manual_order_atomic (nunca DELETE masivo de todos los order_items)
    strictEqual(
      sqlCodeOnly.includes("DELETE FROM public.order_items WHERE order_id = p_order_id;"),
      false,
    );
    ok(sql.includes("confirm_commercial_assembly_change"));
    ok(sql.includes("'commercial_express'"));
    ok(sql.includes("'operational'"));

    // 6. Conserva Modo A y las 8 columnas de migración 07
    ok(sql.includes("'pc_forever_100'"));
    ok(sql.includes("modality_key_snapshot"));
    ok(sql.includes("merchant_absorbed_commission_amount"));
    ok(sql.includes("customer_absorbed_commission_amount"));
  });

  test("Script de reversión 03 bloquea la destrucción si existen snapshots o cotizaciones archivadas", () => {
    const rollbackSql = readFileSync(rollback08Path, "utf8");
    ok(rollbackSql.includes("Reversión bloqueada por seguridad histórica"));
    ok(rollbackSql.includes("public.order_assembly_snapshots"));
    ok(rollbackSql.includes("archived_at IS NOT NULL"));
  });

  test("getMyOrders y columnas del cliente jamás exponen snapshots ni costos de ensambles", () => {
    const src = readFileSync(ordersFnPath, "utf8");
    const customerColumnsMatch = src.match(/const ORDER_CUSTOMER_SAFE_COLUMNS\s*=\s*"([^"]+)"/);
    ok(customerColumnsMatch, "Debe existir ORDER_CUSTOMER_SAFE_COLUMNS");
    const safeCols = customerColumnsMatch[1]!;
    for (const forbidden of [
      "order_assembly_snapshots",
      "unit_cost_total_with_iva",
      "line_cost_total_with_iva",
      "line_gross_profit",
      "line_gross_margin_pct",
      "internal_commission",
    ]) {
      strictEqual(safeCols.includes(forbidden), false);
    }

    const myOrdersMatch = src.match(/export const getMyOrders[\s\S]*?return[\s\S]*?;\s*\}\);/);
    ok(myOrdersMatch, "Debe existir getMyOrders");
    strictEqual(myOrdersMatch[0]!.includes("order_assembly_snapshots"), false);
    strictEqual(myOrdersMatch[0]!.includes("assembly_quotes"), false);
  });

  test("UI administrativa incorpora advertencias, filtros de archivo, desglose histórico y confirmación comercial", () => {
    const asmPanel = readFileSync(assembliesPanelPath, "utf8");
    ok(asmPanel.includes("Guardar como nueva cotización"));
    ok(asmPanel.includes("¿Archivar esta cotización?"));
    ok(asmPanel.includes("Archivada"));
    ok(asmPanel.includes("Activas ("));
    ok(asmPanel.includes("Archivadas ("));
    ok(asmPanel.includes("Todas ("));
    ok(asmPanel.includes("Los cambios que guardes aquí no modificarán los costos"));

    const ordPanel = readFileSync(ordersPanelPath, "utf8");
    ok(ordPanel.includes("Desglose histórico del ensamble"));
    ok(ordPanel.includes("ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL"));
    ok(ordPanel.includes("ASSEMBLY_PROFIT_DISCLAIMER"));
    ok(ASSEMBLY_PROFIT_DISCLAIMER.includes("No representa utilidad neta contable final"));

    const manualDlg = readFileSync(manualDialogPath, "utf8");
    ok(manualDlg.includes("hasCommercialAssemblyChange"));
    ok(manualDlg.includes("confirmCommercialAssemblyChange"));
    ok(manualDlg.includes("Cambio comercial detectado en líneas de ensamble"));
  });
});
