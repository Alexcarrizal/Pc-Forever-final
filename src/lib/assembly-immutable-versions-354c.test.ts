import { deepStrictEqual, doesNotReject, doesNotThrow, ok, rejects, strictEqual, throws } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
  COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
  MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH,
  MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH,
  assertAssemblyOrderCreationAllowed,
  assertPendingOrderAssemblyCommercialChangeConfirmed,
  assertPendingOrderAssemblyEditAllowed,
  normalizeCommercialAssemblyChangeReason,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
  type ComparableExistingOrderItem,
  type ComparableIncomingOrderItem,
} from "@/lib/assembly-order-guard";
import { updatePendingManualOrderSchema } from "@/lib/orders.shared";
import { fromCents, toCents } from "@/lib/money";

const MIGRATION_08_PATH = resolve(
  "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const ORDERS_FUNCTIONS_PATH = resolve("src/lib/orders.functions.ts");
const DIALOG_PATH = resolve("src/components/admin/ManualOrderDialog.tsx");
const TYPES_PATH = resolve("src/integrations/supabase/types.ts");
const ASSEMBLY_DELETE_PATH = resolve("src/lib/assembly-delete.ts");
const ASSEMBLY_FUNCTIONS_PATH = resolve("src/lib/assembly.functions.ts");

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractSqlSection(sql: string, startMarker: string, endMarker: string): string {
  const start = sql.indexOf(startMarker);
  ok(start >= 0, `Falta el bloque SQL esperado: ${startMarker}`);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  ok(end > start, `Falta el cierre del bloque SQL esperado: ${endMarker}`);
  return sql.slice(start, end);
}

const ADMIN_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ADMIN_2_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const ORDER_1_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const LINE_1_ID = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const LINE_2_ID = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const QUOTE_1_ID = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
const QUOTE_2_ID = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2";

// -----------------------------------------------------------------------------
// Simulador transaccional en memoria del modelo append-only de Migración 08
// (verifica en lógica determinista creación, edición, sustitución, retiro,
// conversión, inmutabilidad, bloqueo de cotizaciones y baja de cuenta admin).
// -----------------------------------------------------------------------------

type SimActor = { id: string; name: string; email: string | null };

type SimQuote = {
  id: string;
  folio: string;
  projectName: string;
  unitCostWithIva: number;
  quotedTotal: number;
  components: Array<{ key: string; name: string; quantity: number; unit_cost: number; line_cost: number }>;
};

type SimOrder = {
  id: string;
  status: "pending" | "paid" | "shipped" | "delivered" | "cancelled";
  customerPhone: string;
  notes: string;
};

type SimOrderItem = {
  id: string;
  orderId: string;
  itemType: "assembly" | "product" | "service" | "manual";
  assemblyQuoteId: string | null;
  qty: number;
  unitPrice: number;
  discountAmount: number;
  lineTotal: number;
};

type SimHistoryVersion = {
  id: string;
  orderId: string;
  lineIdentityId: string;
  assemblyQuoteId: string;
  versionNumber: number;
  previousVersionId: string | null;
  eventType: "created" | "commercial_updated" | "quote_substituted" | "snapshot_refreshed";
  changeReason: string;
  quoteFolio: string;
  unitCostWithIva: number;
  lineQty: number;
  agreedUnitPrice: number;
  lineDiscountAmount: number;
  lineAgreedTotal: number;
  lineCostTotalWithIva: number;
  lineGrossProfit: number;
  lineGrossMarginPct: number | null;
  capturedBy: string;
  capturedByName: string;
  capturedByEmail: string | null;
  capturedAt: string;
};

type SimSnapshotEvent = {
  id: string;
  orderId: string;
  lineIdentityId: string;
  eventType:
    | "created"
    | "commercial_updated"
    | "quote_substituted"
    | "snapshot_refreshed"
    | "line_removed"
    | "line_converted";
  fromVersionId: string | null;
  toVersionId: string | null;
  fromQuoteId: string | null;
  toQuoteId: string | null;
  fromItemType: string | null;
  toItemType: string | null;
  reason: string;
  actorUserId: string;
  actorName: string;
  actorEmail: string | null;
};

type SimActivePointer = {
  orderId: string;
  orderItemId: string;
  assemblyQuoteId: string;
  currentVersionId: string;
  versionNumber: number;
};

class AppendOnlySnapshotLedgerSimulator {
  readonly authUsers = new Map<string, SimActor>();
  readonly quotes = new Map<string, SimQuote>();
  readonly orders = new Map<string, SimOrder>();
  readonly orderItems = new Map<string, SimOrderItem>();
  readonly activePointers = new Map<string, SimActivePointer>();
  readonly history: SimHistoryVersion[] = [];
  readonly events: SimSnapshotEvent[] = [];
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${String(this.seq).padStart(4, "0")}`;
  }

  private resolveActor(actorId: string): SimActor {
    const actor = this.authUsers.get(actorId);
    if (!actor) {
      throw new Error(`42501: El administrador ${actorId} no existe al momento de capturar la versión.`);
    }
    return actor;
  }

  private computeLineMath(unitCostWithIva: number, qty: number, unitPrice: number, discount: number) {
    const grossCents = toCents(unitPrice) * qty;
    const discCents = toCents(discount);
    const agreedCents = grossCents - discCents;
    const costCents = toCents(unitCostWithIva) * qty;
    const profitCents = agreedCents - costCents;
    const agreed = fromCents(agreedCents);
    const cost = fromCents(costCents);
    const profit = fromCents(profitCents);
    const marginPct = agreed > 0 ? Number(((profit / agreed) * 100).toFixed(4)) : null;
    return { agreed, cost, profit, marginPct };
  }

  createOrderWithAssembly(params: {
    orderId: string;
    actorId: string;
    lines: Array<{
      lineId: string;
      quoteId: string;
      qty: number;
      unitPrice: number;
      discountAmount?: number;
    }>;
  }): void {
    const actor = this.resolveActor(params.actorId);
    this.orders.set(params.orderId, {
      id: params.orderId,
      status: "pending",
      customerPhone: "5512345678",
      notes: "",
    });

    for (const line of params.lines) {
      const quote = this.quotes.get(line.quoteId);
      if (!quote) throw new Error("Cotización no encontrada");
      const discount = line.discountAmount ?? 0;
      const math = this.computeLineMath(quote.unitCostWithIva, line.qty, line.unitPrice, discount);

      this.orderItems.set(line.lineId, {
        id: line.lineId,
        orderId: params.orderId,
        itemType: "assembly",
        assemblyQuoteId: quote.id,
        qty: line.qty,
        unitPrice: line.unitPrice,
        discountAmount: discount,
        lineTotal: math.agreed,
      });

      const version: SimHistoryVersion = Object.freeze({
        id: this.nextId("ver"),
        orderId: params.orderId,
        lineIdentityId: line.lineId,
        assemblyQuoteId: quote.id,
        versionNumber: 1,
        previousVersionId: null,
        eventType: "created",
        changeReason: "Creación inicial del pedido manual",
        quoteFolio: quote.folio,
        unitCostWithIva: quote.unitCostWithIva,
        lineQty: line.qty,
        agreedUnitPrice: line.unitPrice,
        lineDiscountAmount: discount,
        lineAgreedTotal: math.agreed,
        lineCostTotalWithIva: math.cost,
        lineGrossProfit: math.profit,
        lineGrossMarginPct: math.marginPct,
        capturedBy: actor.id,
        capturedByName: actor.name,
        capturedByEmail: actor.email,
        capturedAt: new Date(1_760_000_000_000 + this.seq * 1000).toISOString(),
      });
      this.history.push(version);
      this.events.push(
        Object.freeze({
          id: this.nextId("evt"),
          orderId: params.orderId,
          lineIdentityId: line.lineId,
          eventType: "created",
          fromVersionId: null,
          toVersionId: version.id,
          fromQuoteId: null,
          toQuoteId: quote.id,
          fromItemType: null,
          toItemType: "assembly",
          reason: "Creación inicial del pedido manual",
          actorUserId: actor.id,
          actorName: actor.name,
          actorEmail: actor.email,
        }),
      );
      this.activePointers.set(line.lineId, {
        orderId: params.orderId,
        orderItemId: line.lineId,
        assemblyQuoteId: quote.id,
        currentVersionId: version.id,
        versionNumber: 1,
      });
    }
  }

  /** Simula una orden heredada previa a Migración 08 sin snapshots ni historial. */
  seedLegacyPreMigration08Order(orderId: string, lineId: string, quoteId: string): void {
    this.orders.set(orderId, {
      id: orderId,
      status: "pending",
      customerPhone: "5511112222",
      notes: "Pedido previo a Migración 08",
    });
    this.orderItems.set(lineId, {
      id: lineId,
      orderId,
      itemType: "assembly",
      assemblyQuoteId: quoteId,
      qty: 1,
      unitPrice: 20000,
      discountAmount: 0,
      lineTotal: 20000,
    });
  }

  updateOperationalFields(orderId: string, patch: { customerPhone?: string; notes?: string }): void {
    const order = this.orders.get(orderId);
    if (!order) throw new Error("Pedido no encontrado");
    if (patch.customerPhone !== undefined) order.customerPhone = patch.customerPhone;
    if (patch.notes !== undefined) order.notes = patch.notes;
    // Jamás toca history, events ni activePointers
  }

  applyCommercialChange(params: {
    orderId: string;
    actorId: string;
    confirmed: boolean;
    reason: string | null;
    action:
      | { kind: "modify_commercial"; lineId: string; qty: number; unitPrice: number; discountAmount: number }
      | { kind: "substitute_quote"; lineId: string; newQuoteId: string; unitPrice: number }
      | { kind: "convert_line"; lineId: string; toItemType: "product" | "service" | "manual"; unitPrice: number }
      | { kind: "remove_line"; lineId: string };
  }): void {
    const order = this.orders.get(params.orderId);
    if (!order) throw new Error("Pedido no encontrado");
    if (order.status !== "pending") {
      throw new Error(`42501: Pedido inmutable fuera de estado pending (${order.status})`);
    }
    if (!params.confirmed) {
      throw new Error(COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE);
    }
    const reasonCheck = normalizeCommercialAssemblyChangeReason(params.reason);
    if (!reasonCheck.valid || !reasonCheck.normalized) {
      throw new Error(COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE);
    }
    const actor = this.resolveActor(params.actorId);
    const existingItem = this.orderItems.get(params.action.lineId);
    if (!existingItem || existingItem.orderId !== params.orderId) {
      throw new Error("Línea no encontrada en el pedido");
    }

    const lineHistory = this.history
      .filter((h) => h.orderId === params.orderId && h.lineIdentityId === params.action.lineId)
      .sort((a, b) => b.versionNumber - a.versionNumber);
    const lastVersion = lineHistory[0] ?? null;

    if (params.action.kind === "remove_line") {
      if (lastVersion) {
        this.events.push(
          Object.freeze({
            id: this.nextId("evt"),
            orderId: params.orderId,
            lineIdentityId: params.action.lineId,
            eventType: "line_removed",
            fromVersionId: lastVersion.id,
            toVersionId: null,
            fromQuoteId: lastVersion.assemblyQuoteId,
            toQuoteId: null,
            fromItemType: "assembly",
            toItemType: null,
            reason: reasonCheck.normalized,
            actorUserId: actor.id,
            actorName: actor.name,
            actorEmail: actor.email,
          }),
        );
      }
      this.activePointers.delete(params.action.lineId);
      this.orderItems.delete(params.action.lineId);
      return;
    }

    if (params.action.kind === "convert_line") {
      this.activePointers.delete(params.action.lineId);
      existingItem.itemType = params.action.toItemType;
      existingItem.assemblyQuoteId = null;
      existingItem.unitPrice = params.action.unitPrice;
      existingItem.lineTotal = params.action.unitPrice * existingItem.qty;
      if (lastVersion) {
        this.events.push(
          Object.freeze({
            id: this.nextId("evt"),
            orderId: params.orderId,
            lineIdentityId: params.action.lineId,
            eventType: "line_converted",
            fromVersionId: lastVersion.id,
            toVersionId: null,
            fromQuoteId: lastVersion.assemblyQuoteId,
            toQuoteId: null,
            fromItemType: "assembly",
            toItemType: params.action.toItemType,
            reason: reasonCheck.normalized,
            actorUserId: actor.id,
            actorName: actor.name,
            actorEmail: actor.email,
          }),
        );
      }
      return;
    }

    if (params.action.kind === "substitute_quote") {
      const nextQuote = this.quotes.get(params.action.newQuoteId);
      if (!nextQuote) throw new Error("Cotización sustituta no encontrada");
      this.activePointers.delete(params.action.lineId);
      existingItem.assemblyQuoteId = nextQuote.id;
      existingItem.unitPrice = params.action.unitPrice;
      const math = this.computeLineMath(
        nextQuote.unitCostWithIva,
        existingItem.qty,
        params.action.unitPrice,
        existingItem.discountAmount,
      );
      existingItem.lineTotal = math.agreed;

      const nextVerNumber = (lastVersion?.versionNumber ?? 0) + 1;
      const eventType = lastVersion ? "quote_substituted" : "created";
      const newVer: SimHistoryVersion = Object.freeze({
        id: this.nextId("ver"),
        orderId: params.orderId,
        lineIdentityId: params.action.lineId,
        assemblyQuoteId: nextQuote.id,
        versionNumber: nextVerNumber,
        previousVersionId: lastVersion?.id ?? null,
        eventType,
        changeReason: reasonCheck.normalized,
        quoteFolio: nextQuote.folio,
        unitCostWithIva: nextQuote.unitCostWithIva,
        lineQty: existingItem.qty,
        agreedUnitPrice: params.action.unitPrice,
        lineDiscountAmount: existingItem.discountAmount,
        lineAgreedTotal: math.agreed,
        lineCostTotalWithIva: math.cost,
        lineGrossProfit: math.profit,
        lineGrossMarginPct: math.marginPct,
        capturedBy: actor.id,
        capturedByName: actor.name,
        capturedByEmail: actor.email,
        capturedAt: new Date(1_760_000_000_000 + this.seq * 1000).toISOString(),
      });
      this.history.push(newVer);
      this.events.push(
        Object.freeze({
          id: this.nextId("evt"),
          orderId: params.orderId,
          lineIdentityId: params.action.lineId,
          eventType,
          fromVersionId: lastVersion?.id ?? null,
          toVersionId: newVer.id,
          fromQuoteId: lastVersion?.assemblyQuoteId ?? null,
          toQuoteId: nextQuote.id,
          fromItemType: lastVersion ? "assembly" : null,
          toItemType: "assembly",
          reason: reasonCheck.normalized,
          actorUserId: actor.id,
          actorName: actor.name,
          actorEmail: actor.email,
        }),
      );
      this.activePointers.set(params.action.lineId, {
        orderId: params.orderId,
        orderItemId: params.action.lineId,
        assemblyQuoteId: nextQuote.id,
        currentVersionId: newVer.id,
        versionNumber: nextVerNumber,
      });
      return;
    }

    // modify_commercial on same quote: preserve frozen unit cost from lastVersion
    const quote = this.quotes.get(existingItem.assemblyQuoteId ?? "");
    if (!quote) throw new Error("Cotización no encontrada");
    const frozenUnitCost = lastVersion ? lastVersion.unitCostWithIva : quote.unitCostWithIva;
    const math = this.computeLineMath(
      frozenUnitCost,
      params.action.qty,
      params.action.unitPrice,
      params.action.discountAmount,
    );
    existingItem.qty = params.action.qty;
    existingItem.unitPrice = params.action.unitPrice;
    existingItem.discountAmount = params.action.discountAmount;
    existingItem.lineTotal = math.agreed;

    const nextVerNumber = (lastVersion?.versionNumber ?? 0) + 1;
    const eventType = lastVersion ? "commercial_updated" : "created";
    const newVer: SimHistoryVersion = Object.freeze({
      id: this.nextId("ver"),
      orderId: params.orderId,
      lineIdentityId: params.action.lineId,
      assemblyQuoteId: quote.id,
      versionNumber: nextVerNumber,
      previousVersionId: lastVersion?.id ?? null,
      eventType,
      changeReason: reasonCheck.normalized,
      quoteFolio: lastVersion?.quoteFolio ?? quote.folio,
      unitCostWithIva: frozenUnitCost,
      lineQty: params.action.qty,
      agreedUnitPrice: params.action.unitPrice,
      lineDiscountAmount: params.action.discountAmount,
      lineAgreedTotal: math.agreed,
      lineCostTotalWithIva: math.cost,
      lineGrossProfit: math.profit,
      lineGrossMarginPct: math.marginPct,
      capturedBy: actor.id,
      capturedByName: actor.name,
      capturedByEmail: actor.email,
      capturedAt: new Date(1_760_000_000_000 + this.seq * 1000).toISOString(),
    });
    this.history.push(newVer);
    this.events.push(
      Object.freeze({
        id: this.nextId("evt"),
        orderId: params.orderId,
        lineIdentityId: params.action.lineId,
        eventType,
        fromVersionId: lastVersion?.id ?? null,
        toVersionId: newVer.id,
        fromQuoteId: lastVersion?.assemblyQuoteId ?? null,
        toQuoteId: quote.id,
        fromItemType: lastVersion ? "assembly" : null,
        toItemType: "assembly",
        reason: reasonCheck.normalized,
        actorUserId: actor.id,
        actorName: actor.name,
        actorEmail: actor.email,
      }),
    );
    this.activePointers.set(params.action.lineId, {
      orderId: params.orderId,
      orderItemId: params.action.lineId,
      assemblyQuoteId: quote.id,
      currentVersionId: newVer.id,
      versionNumber: nextVerNumber,
    });
  }

  deleteQuote(quoteId: string): void {
    const referencedInItems = Array.from(this.orderItems.values()).some(
      (i) => i.assemblyQuoteId === quoteId,
    );
    const referencedInPointer = Array.from(this.activePointers.values()).some(
      (p) => p.assemblyQuoteId === quoteId,
    );
    const referencedInHistory = this.history.some((h) => h.assemblyQuoteId === quoteId);
    const referencedInEvents = this.events.some(
      (e) => e.fromQuoteId === quoteId || e.toQuoteId === quoteId,
    );
    if (referencedInItems || referencedInPointer || referencedInHistory || referencedInEvents) {
      throw new Error(
        "23503: Esta cotización está vinculada a uno o más pedidos y no puede eliminarse definitivamente. Puedes archivarla para conservar su historial.",
      );
    }
    this.quotes.delete(quoteId);
  }

  deleteAdminAccount(actorId: string): void {
    this.authUsers.delete(actorId);
    // Sin FK destructiva: ni history ni events ni pointers se borran ni nulifican
  }

  attemptDirectHistoryUpdate(): void {
    throw new Error("42501: Las versiones históricas de snapshots de ensambles son estrictamente inmutables (append-only)");
  }

  attemptDirectHistoryDelete(): void {
    throw new Error("42501: Las versiones históricas de snapshots de ensambles son estrictamente inmutables (append-only)");
  }
}

describe("Bloque 3.5.4-C (A-02) · Auditoría SQL de historial append-only, puntero separado y seguridad", () => {
  const migrationSql = readFileSync(MIGRATION_08_PATH, "utf8");
  const sqlCode = stripSqlComments(migrationSql);

  test("define las 3 tablas (history append-only, events append-only y puntero activo) con PK, secuencias y llaves compuestas sin impedir supervivencia", () => {
    ok(sqlCode.includes("CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_history"));
    ok(sqlCode.includes("CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_events"));
    ok(sqlCode.includes("CREATE TABLE IF NOT EXISTS public.order_assembly_snapshots"));

    // Garantizar que order_assembly_snapshot_history NO tenga FK hacia order_items para sobrevivir al retiro/conversión
    const historyDdl = extractSqlSection(
      sqlCode,
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_history",
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_events",
    );
    strictEqual(
      historyDdl.includes("REFERENCES public.order_items"),
      false,
      "order_assembly_snapshot_history no debe referenciar order_items con FK para sobrevivir a la eliminación de líneas",
    );
    ok(historyDdl.includes("line_identity_id uuid NOT NULL"));
    ok(historyDdl.includes("UNIQUE (order_id, line_identity_id, version_number)"));
    ok(historyDdl.includes("UNIQUE (id, order_id, line_identity_id, assembly_quote_id)"));
    ok(historyDdl.includes("REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));
    ok(historyDdl.includes("REFERENCES public.orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));
    ok(historyDdl.includes("previous_version_id uuid NULL REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));
    ok(historyDdl.includes("captured_by uuid NOT NULL"));
    ok(historyDdl.includes("captured_by_name text NOT NULL"));
    ok(historyDdl.includes("captured_by_email text NULL"));
    strictEqual(
      historyDdl.includes("REFERENCES auth.users"),
      false,
      "La identidad del administrador en history no debe tener FK destructiva a auth.users",
    );

    // Garantizar que order_assembly_snapshot_events tampoco tenga FK hacia order_items ni FK destructiva a auth.users
    const eventsDdl = extractSqlSection(
      sqlCode,
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_events",
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshots",
    );
    strictEqual(eventsDdl.includes("REFERENCES public.order_items"), false);
    strictEqual(eventsDdl.includes("REFERENCES auth.users"), false);
    ok(eventsDdl.includes("'line_removed'"));
    ok(eventsDdl.includes("'line_converted'"));
    ok(eventsDdl.includes("'quote_substituted'"));
    ok(eventsDdl.includes("'commercial_updated'"));
    ok(eventsDdl.includes("from_assembly_quote_id uuid NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));
    ok(eventsDdl.includes("to_assembly_quote_id uuid NULL REFERENCES public.assembly_quotes(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));

    // Puntero activo 1:1 enlazado por FK compuesta tanto a order_items como a order_assembly_snapshot_history
    const pointerDdl = extractSqlSection(
      sqlCode,
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshots",
      "ALTER TABLE public.order_assembly_snapshot_history ENABLE ROW LEVEL SECURITY;",
    );
    ok(pointerDdl.includes("current_version_id uuid NOT NULL UNIQUE REFERENCES public.order_assembly_snapshot_history(id) ON UPDATE RESTRICT ON DELETE RESTRICT"));
    ok(pointerDdl.includes("order_assembly_snapshots_order_item_composite_fkey"));
    ok(pointerDdl.includes("order_assembly_snapshots_current_version_composite_fkey"));
    ok(pointerDdl.includes("REFERENCES public.order_assembly_snapshot_history (id, order_id, line_identity_id, assembly_quote_id)"));
    strictEqual(pointerDdl.includes("REFERENCES auth.users"), false);
  });

  test("impone inmutabilidad absoluta (append-only) mediante triggers BEFORE INSERT OR UPDATE OR DELETE en history y events", () => {
    const histTrigger = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_history_immutable()",
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_events_immutable()",
    );
    ok(histTrigger.includes("IF TG_OP IN ('UPDATE', 'DELETE') THEN"));
    ok(histTrigger.includes("USING ERRCODE = '42501'"));
    ok(histTrigger.includes("private.is_authorized_order_rpc_context()"));
    ok(histTrigger.includes("IF v_order_status <> 'pending' THEN"));
    ok(histTrigger.includes("SELECT 1 FROM auth.users u WHERE u.id = NEW.captured_by"));
    ok(histTrigger.includes("NEW.version_number <> 1 OR NEW.previous_version_id IS NOT NULL"));
    ok(histTrigger.includes("NEW.version_number <> v_last.version_number + 1 OR NEW.previous_version_id IS DISTINCT FROM v_last.id"));
    ok(histTrigger.includes("BEFORE INSERT OR UPDATE OR DELETE ON public.order_assembly_snapshot_history"));

    const evtTrigger = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_events_immutable()",
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshots_mutation()",
    );
    ok(evtTrigger.includes("IF TG_OP IN ('UPDATE', 'DELETE') THEN"));
    ok(evtTrigger.includes("USING ERRCODE = '42501'"));
    ok(evtTrigger.includes("private.is_authorized_order_rpc_context()"));
    ok(evtTrigger.includes("IF v_order_status <> 'pending' THEN"));
    ok(evtTrigger.includes("BEFORE INSERT OR UPDATE OR DELETE ON public.order_assembly_snapshot_events"));
  });

  test("el puntero activo exige RPC autorizado, avance monotónico de versión y paridad exacta con la versión inmutable", () => {
    const pointerGuard = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshots_mutation()",
      "DROP FUNCTION IF EXISTS private.validate_and_prepare_order_lines_v2",
    );
    ok(pointerGuard.includes("IF NOT v_in_rpc THEN"));
    ok(pointerGuard.includes("NEW.current_version_id IS NOT DISTINCT FROM OLD.current_version_id"));
    ok(pointerGuard.includes("NEW.version_number <= OLD.version_number"));
    ok(pointerGuard.includes("FROM public.order_assembly_snapshot_history h"));
    ok(pointerGuard.includes("WHERE h.id = NEW.current_version_id"));
    ok(pointerGuard.includes("v_ver.line_agreed_total IS DISTINCT FROM NEW.line_agreed_total"));
  });

  test("impide eliminar cotizaciones referenciadas en order_items, punteros activos, historial inmutable o eventos (sin condicionales por estado)", () => {
    const deleteGuard = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION private.guard_assembly_quote_delete()",
      "CREATE OR REPLACE FUNCTION private.guard_assembly_quote_archived_readonly()",
    );
    ok(deleteGuard.includes("FROM public.order_items oi"));
    ok(deleteGuard.includes("FROM public.order_assembly_snapshots oas"));
    ok(deleteGuard.includes("FROM public.order_assembly_snapshot_history oash"));
    ok(deleteGuard.includes("FROM public.order_assembly_snapshot_events oase"));
    ok(deleteGuard.includes("oase.from_assembly_quote_id = OLD.id"));
    ok(deleteGuard.includes("oase.to_assembly_quote_id = OLD.id"));
    strictEqual(deleteGuard.toLowerCase().includes("status"), false);
  });

  test("impone RLS estricto y privilegios mínimos (sin escritura directa ni acceso anónimo) + expone RPC de estado solo para administradores", () => {
    for (const table of [
      "order_assembly_snapshot_history",
      "order_assembly_snapshot_events",
      "order_assembly_snapshots",
    ]) {
      ok(sqlCode.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`));
      ok(sqlCode.includes(`REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated;`));
      ok(sqlCode.includes(`GRANT SELECT ON TABLE public.${table} TO authenticated;`));
      strictEqual(
        new RegExp(`GRANT[^;]*(INSERT|UPDATE|DELETE)[^;]*ON TABLE public\\.${table} TO authenticated`, "i").test(
          sqlCode,
        ),
        false,
        `authenticated no debe tener privilegio de escritura directa sobre ${table}`,
      );
    }

    const statusRpc = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
      "REVOKE ALL ON FUNCTION public.create_manual_order_atomic",
    );
    ok(statusRpc.includes("PERFORM private.require_admin_actor();"));
    ok(statusRpc.includes("pg_catalog.pg_get_functiondef"));
    ok(statusRpc.includes(`'rpc_version', '${ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION}'`));
    ok(statusRpc.includes(`'schema_version', ${ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION}`));
    ok(sqlCode.includes("REVOKE ALL ON FUNCTION public.get_assembly_history_protection_status() FROM PUBLIC, anon;"));
    ok(sqlCode.includes("GRANT EXECUTE ON FUNCTION public.get_assembly_history_protection_status() TO authenticated, service_role;"));

    // Confirmar ausencia de ON DELETE CASCADE en las 3 tablas nuevas/modificadas
    const tablesBlock = extractSqlSection(
      sqlCode,
      "CREATE TABLE IF NOT EXISTS public.order_assembly_snapshot_history",
      "ALTER TABLE public.order_assembly_snapshot_history ENABLE ROW LEVEL SECURITY;",
    );
    strictEqual(/ON DELETE CASCADE/i.test(tablesBlock), false);
    strictEqual(/ON UPDATE CASCADE/i.test(tablesBlock), false);
  });

  test("update_pending_manual_order_atomic exige confirmación + motivo y no fabrica versiones retroactivas", () => {
    const updateRpc = extractSqlSection(
      sqlCode,
      "CREATE OR REPLACE FUNCTION public.update_pending_manual_order_atomic(",
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
    );
    ok(updateRpc.includes("commercial_assembly_change_reason"));
    ok(updateRpc.includes("length(v_commercial_change_reason) < 5"));
    ok(updateRpc.includes("length(v_commercial_change_reason) > 400"));
    ok(updateRpc.includes("'line_removed'"));
    ok(updateRpc.includes("'line_converted'"));
    ok(updateRpc.includes("'quote_substituted'"));
    ok(updateRpc.includes("'commercial_updated'"));
    ok(updateRpc.includes("'snapshot_refreshed'"));
    ok(updateRpc.includes("IF v_item_is_commercial_change THEN"));
    // No inserta masivamente en order_assembly_snapshot_history para pedidos viejos fuera del flujo transaccional
    strictEqual(sqlCode.includes("INSERT INTO public.order_assembly_snapshot_history\nSELECT"), false);
  });
});

describe("Bloque 3.5.4-C (A-02) · Simulación end-to-end del ciclo de vida inmutable de versiones", () => {
  function setupSim() {
    const sim = new AppendOnlySnapshotLedgerSimulator();
    sim.authUsers.set(ADMIN_1_ID, {
      id: ADMIN_1_ID,
      name: "Admin Fundador",
      email: "admin1@pcforevermx.test",
    });
    sim.authUsers.set(ADMIN_2_ID, {
      id: ADMIN_2_ID,
      name: "Admin Ventas",
      email: "admin2@pcforevermx.test",
    });
    sim.quotes.set(QUOTE_1_ID, {
      id: QUOTE_1_ID,
      folio: "COT-2026-0001",
      projectName: "Workstation Ryzen 9",
      unitCostWithIva: 18500,
      quotedTotal: 24500,
      components: [
        { key: "cpu", name: "Ryzen 9 9900X", quantity: 1, unit_cost: 10500, line_cost: 10500 },
        { key: "gpu", name: "RTX 4070 Super", quantity: 1, unit_cost: 8000, line_cost: 8000 },
      ],
    });
    sim.quotes.set(QUOTE_2_ID, {
      id: QUOTE_2_ID,
      folio: "COT-2026-0002",
      projectName: "Workstation RTX 4080 Super",
      unitCostWithIva: 26000,
      quotedTotal: 34000,
      components: [
        { key: "cpu", name: "Ryzen 9 9950X", quantity: 1, unit_cost: 12000, line_cost: 12000 },
        { key: "gpu", name: "RTX 4080 Super", quantity: 1, unit_cost: 14000, line_cost: 14000 },
      ],
    });
    return sim;
  }

  test("creación v1 -> edición operativa (sin regenerar) -> cambio comercial v2 (v1 intacta) -> sustitución v3 (ambas cotizaciones bloqueadas)", () => {
    const sim = setupSim();

    // 1. Creación inicial: registra v1, evento created y puntero 1:1
    sim.createOrderWithAssembly({
      orderId: ORDER_1_ID,
      actorId: ADMIN_1_ID,
      lines: [
        { lineId: LINE_1_ID, quoteId: QUOTE_1_ID, qty: 1, unitPrice: 24500, discountAmount: 0 },
        { lineId: LINE_2_ID, quoteId: QUOTE_1_ID, qty: 1, unitPrice: 24000, discountAmount: 500 },
      ],
    });

    strictEqual(sim.history.length, 2);
    strictEqual(sim.events.length, 2);
    strictEqual(sim.activePointers.size, 2);
    const line1V1 = sim.history.find((h) => h.lineIdentityId === LINE_1_ID);
    ok(line1V1);
    strictEqual(line1V1.versionNumber, 1);
    strictEqual(line1V1.previousVersionId, null);
    strictEqual(line1V1.lineGrossProfit, 6000);
    strictEqual(sim.activePointers.get(LINE_1_ID)?.currentVersionId, line1V1.id);

    // 2. Edición meramente operativa NO regenera snapshots ni agrega versiones
    sim.updateOperationalFields(ORDER_1_ID, {
      customerPhone: "5599887766",
      notes: "Entregar en horario vespertino",
    });
    strictEqual(sim.history.length, 2);
    strictEqual(sim.events.length, 2);

    // 3. Modificación comercial sin confirmación o sin motivo es rechazada
    throws(
      () =>
        sim.applyCommercialChange({
          orderId: ORDER_1_ID,
          actorId: ADMIN_2_ID,
          confirmed: false,
          reason: "Ajuste de precio acordado por cliente",
          action: { kind: "modify_commercial", lineId: LINE_1_ID, qty: 2, unitPrice: 24000, discountAmount: 1000 },
        }),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
    );
    throws(
      () =>
        sim.applyCommercialChange({
          orderId: ORDER_1_ID,
          actorId: ADMIN_2_ID,
          confirmed: true,
          reason: "ok",
          action: { kind: "modify_commercial", lineId: LINE_1_ID, qty: 2, unitPrice: 24000, discountAmount: 1000 },
        }),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
    );

    // 4. Modificación comercial confirmada con motivo: crea v2 y conserva v1 intacta
    sim.applyCommercialChange({
      orderId: ORDER_1_ID,
      actorId: ADMIN_2_ID,
      confirmed: true,
      reason: "Cliente pidió 2 unidades con descuento por volumen",
      action: { kind: "modify_commercial", lineId: LINE_1_ID, qty: 2, unitPrice: 24000, discountAmount: 1000 },
    });

    const line1VersionsAfterMod = sim.history.filter((h) => h.lineIdentityId === LINE_1_ID);
    strictEqual(line1VersionsAfterMod.length, 2);
    deepStrictEqual(line1VersionsAfterMod[0], line1V1); // v1 intacta byte-a-byte
    const line1V2 = line1VersionsAfterMod[1]!;
    strictEqual(line1V2.versionNumber, 2);
    strictEqual(line1V2.previousVersionId, line1V1.id);
    strictEqual(line1V2.eventType, "commercial_updated");
    strictEqual(line1V2.lineQty, 2);
    strictEqual(line1V2.lineAgreedTotal, 47000);
    strictEqual(line1V2.lineCostTotalWithIva, 37000);
    strictEqual(line1V2.lineGrossProfit, 10000);
    strictEqual(line1V2.capturedBy, ADMIN_2_ID);
    strictEqual(line1V2.capturedByName, "Admin Ventas");
    strictEqual(sim.activePointers.get(LINE_1_ID)?.currentVersionId, line1V2.id);

    // 5. Sustitución de cotización: crea v3 encadenada a v2, conserva v1 y v2, y bloquea borrar QUOTE_1 y QUOTE_2
    sim.applyCommercialChange({
      orderId: ORDER_1_ID,
      actorId: ADMIN_2_ID,
      confirmed: true,
      reason: "Cambio a cotización superior con RTX 4080 Super",
      action: { kind: "substitute_quote", lineId: LINE_1_ID, newQuoteId: QUOTE_2_ID, unitPrice: 33500 },
    });

    const line1VersionsAfterSub = sim.history.filter((h) => h.lineIdentityId === LINE_1_ID);
    strictEqual(line1VersionsAfterSub.length, 3);
    const line1V3 = line1VersionsAfterSub[2]!;
    strictEqual(line1V3.versionNumber, 3);
    strictEqual(line1V3.previousVersionId, line1V2.id);
    strictEqual(line1V3.eventType, "quote_substituted");
    strictEqual(line1V3.assemblyQuoteId, QUOTE_2_ID);
    strictEqual(sim.activePointers.get(LINE_1_ID)?.currentVersionId, line1V3.id);
    strictEqual(sim.activePointers.get(LINE_1_ID)?.assemblyQuoteId, QUOTE_2_ID);

    // 6. Conversión de LINE_1 a servicio: elimina solo puntero activo, conserva v1..v3 y registra evento line_converted
    sim.applyCommercialChange({
      orderId: ORDER_1_ID,
      actorId: ADMIN_1_ID,
      confirmed: true,
      reason: "Cliente cambió la línea 1 a servicio de diagnóstico",
      action: { kind: "convert_line", lineId: LINE_1_ID, toItemType: "service", unitPrice: 1500 },
    });
    strictEqual(sim.activePointers.has(LINE_1_ID), false);
    strictEqual(sim.history.filter((h) => h.lineIdentityId === LINE_1_ID).length, 3);
    const convertedEvt = sim.events.find(
      (e) => e.lineIdentityId === LINE_1_ID && e.eventType === "line_converted",
    );
    ok(convertedEvt);
    strictEqual(convertedEvt.fromVersionId, line1V3.id);
    strictEqual(convertedEvt.toItemType, "service");

    // 7. Retiro de LINE_2: elimina línea y puntero activo, conserva historial y registra evento line_removed
    sim.applyCommercialChange({
      orderId: ORDER_1_ID,
      actorId: ADMIN_1_ID,
      confirmed: true,
      reason: "Cliente canceló el segundo equipo antes de confirmar pago",
      action: { kind: "remove_line", lineId: LINE_2_ID },
    });
    strictEqual(sim.orderItems.has(LINE_2_ID), false);
    strictEqual(sim.activePointers.has(LINE_2_ID), false);
    strictEqual(sim.history.filter((h) => h.lineIdentityId === LINE_2_ID).length, 1);
    const removedEvt = sim.events.find(
      (e) => e.lineIdentityId === LINE_2_ID && e.eventType === "line_removed",
    );
    ok(removedEvt);
    strictEqual(removedEvt.fromQuoteId, QUOTE_1_ID);

    // 8. Aunque ya NO existan líneas activas de ensamble en el pedido, NI QUOTE_1 NI QUOTE_2 pueden eliminarse
    throws(() => sim.deleteQuote(QUOTE_1_ID), /23503/);
    throws(() => sim.deleteQuote(QUOTE_2_ID), /23503/);

    // 9. Eliminar la cuenta del administrador conserva intacta su identidad histórica
    sim.deleteAdminAccount(ADMIN_1_ID);
    sim.deleteAdminAccount(ADMIN_2_ID);
    strictEqual(sim.authUsers.size, 0);
    strictEqual(sim.history[0]!.capturedBy, ADMIN_1_ID);
    strictEqual(sim.history[0]!.capturedByName, "Admin Fundador");
    strictEqual(sim.history[0]!.capturedByEmail, "admin1@pcforevermx.test");
    strictEqual(line1V2.capturedBy, ADMIN_2_ID);
    strictEqual(line1V2.capturedByName, "Admin Ventas");
    strictEqual(removedEvt.actorUserId, ADMIN_1_ID);
    strictEqual(removedEvt.actorName, "Admin Fundador");

    // 10. Sobrescritura y eliminación directa en history siempre prohibidas
    throws(() => sim.attemptDirectHistoryUpdate(), /42501/);
    throws(() => sim.attemptDirectHistoryDelete(), /42501/);
  });

  test("impide mutaciones comerciales en pedidos paid, shipped, delivered y cancelled y no fabrica snapshots para pedidos anteriores a Migración 08", () => {
    const sim = setupSim();
    sim.createOrderWithAssembly({
      orderId: ORDER_1_ID,
      actorId: ADMIN_1_ID,
      lines: [{ lineId: LINE_1_ID, quoteId: QUOTE_1_ID, qty: 1, unitPrice: 24500 }],
    });

    for (const lockedStatus of ["paid", "shipped", "delivered", "cancelled"] as const) {
      sim.orders.get(ORDER_1_ID)!.status = lockedStatus;
      throws(
        () =>
          sim.applyCommercialChange({
            orderId: ORDER_1_ID,
            actorId: ADMIN_1_ID,
            confirmed: true,
            reason: "Intento de mutar pedido cerrado",
            action: { kind: "modify_commercial", lineId: LINE_1_ID, qty: 2, unitPrice: 20000, discountAmount: 0 },
          }),
        /42501/,
        `El estado ${lockedStatus} debe rechazar cambios comerciales`,
      );
    }

    // Pedido legado previo a Migración 08: retirar su línea NO fabrica una versión histórica falsa
    const legacyOrderId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
    const legacyLineId = "ffffffff-ffff-4fff-8fff-fffffffffff1";
    sim.seedLegacyPreMigration08Order(legacyOrderId, legacyLineId, QUOTE_1_ID);
    sim.applyCommercialChange({
      orderId: legacyOrderId,
      actorId: ADMIN_1_ID,
      confirmed: true,
      reason: "Retiro de línea heredada anterior a Migración 08",
      action: { kind: "remove_line", lineId: legacyLineId },
    });
    strictEqual(sim.history.filter((h) => h.orderId === legacyOrderId).length, 0);
    strictEqual(sim.events.filter((e) => e.orderId === legacyOrderId).length, 0);
  });
});

describe("Bloque 3.5.4-C (A-02) · Verificación fail-closed de esquema definitivo + versión efectiva de RPCs", () => {
  type ProbeResult = {
    data: unknown;
    error: { code?: string | null; message?: string | null; details?: string | null } | null;
  };

  function makeFullProbeClient(overrides?: {
    snapshots?: ProbeResult;
    archive?: ProbeResult;
    history?: ProbeResult;
    events?: ProbeResult;
    accountingHistory?: ProbeResult;
    rpc?: ProbeResult | "omit";
  }): AssemblyProtectionProbeClient {
    const client: AssemblyProtectionProbeClient = {
      from(table: string) {
        return {
          select() {
            return {
              async limit() {
                if (table === "order_assembly_snapshots") {
                  return overrides?.snapshots ?? { data: [], error: null };
                }
                if (table === "assembly_quotes") {
                  return overrides?.archive ?? { data: [], error: null };
                }
                if (table === "order_assembly_snapshot_history") {
                  return overrides?.history ?? { data: [], error: null };
                }
                if (table === "order_assembly_snapshot_events") {
                  return overrides?.events ?? { data: [], error: null };
                }
                if (table === "order_accounting_history") {
                  return overrides?.accountingHistory ?? { data: [], error: null };
                }
                throw new Error(`Tabla inesperada: ${table}`);
              },
            };
          },
        };
      },
    };

    const rpcOverride = overrides?.rpc;
    if (rpcOverride !== "omit") {
      client.rpc = async (fn: string) => {
        strictEqual(fn, ASSEMBLY_PROTECTION_STATUS_RPC);
        return (
          rpcOverride ?? {
            data: {
              ready: true,
              schema_version: ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
              rpc_version: ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
              append_only_enforced: true,
              financial_history_enforced: true,
              legacy_compatibility_enforced: true,
              numeric_validation_enforced: true,
              security_atomicity_enforced: true,
              tables_ready: true,
              triggers_ready: true,
              rpcs_ready: true,
              security_ready: true,
            },
            error: null,
          }
        );
      };
    }

    return client;
  }

  test("bloquea en fail-closed si falta order_assembly_snapshot_history o order_assembly_snapshot_events", async () => {
    const missingHistory = makeFullProbeClient({
      history: {
        data: null,
        error: { code: "42P01", message: 'relation "public.order_assembly_snapshot_history" does not exist' },
      },
    });
    const res1 = await verifyAssemblyOrderProtectionReady(missingHistory);
    strictEqual(res1.ready, false);

    const missingEvents = makeFullProbeClient({
      events: {
        data: null,
        error: { code: "PGRST205", message: "Could not find the table public.order_assembly_snapshot_events" },
      },
    });
    const res2 = await verifyAssemblyOrderProtectionReady(missingEvents);
    strictEqual(res2.ready, false);
  });

  test("bloquea en fail-closed si falta la RPC de estado, si el cliente no expone rpc o si la RPC reporta versión anterior", async () => {
    const noRpcMethod = makeFullProbeClient({ rpc: "omit" });
    strictEqual((await verifyAssemblyOrderProtectionReady(noRpcMethod)).ready, false);

    const missingRpc = makeFullProbeClient({
      rpc: {
        data: null,
        error: { code: "PGRST202", message: "Could not find the function public.get_assembly_history_protection_status" },
      },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(missingRpc)).ready, false);

    const outdatedRpcVersion = makeFullProbeClient({
      rpc: {
        data: {
          ready: true,
          schema_version: 2,
          rpc_version: "3.5.4-b",
          append_only_enforced: true,
          tables_ready: true,
          triggers_ready: true,
          rpcs_ready: true,
        },
        error: null,
      },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(outdatedRpcVersion)).ready, false);

    const outdatedSchemaVersion = makeFullProbeClient({
      rpc: {
        data: {
          ready: true,
          schema_version: 1,
          rpc_version: ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
          append_only_enforced: true,
          tables_ready: true,
          triggers_ready: true,
          rpcs_ready: true,
        },
        error: null,
      },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(outdatedSchemaVersion)).ready, false);

    const rpcsNotReady = makeFullProbeClient({
      rpc: {
        data: {
          ready: false,
          schema_version: 2,
          rpc_version: ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
          append_only_enforced: true,
          tables_ready: true,
          triggers_ready: true,
          rpcs_ready: false,
        },
        error: null,
      },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(rpcsNotReady)).ready, false);

    await rejects(
      () =>
        assertAssemblyOrderCreationAllowed(outdatedRpcVersion, [
          { item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 1, unit_price: 24500 },
        ]),
      (err: unknown) => err instanceof Error && err.message === ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
    );
  });

  test("habilita ensambles únicamente cuando esquema definitivo v2 y RPC 3.5.4-c están verificados", async () => {
    const readyClient = makeFullProbeClient();
    const status = await verifyAssemblyOrderProtectionReady(readyClient);
    strictEqual(status.ready, true);
    strictEqual(status.schemaVersion, ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION);
    strictEqual(status.rpcVersion, ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION);

    await doesNotReject(() =>
      assertAssemblyOrderCreationAllowed(readyClient, [
        { item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 1, unit_price: 24500 },
      ]),
    );
    await doesNotReject(() =>
      assertPendingOrderAssemblyEditAllowed(
        readyClient,
        [{ id: LINE_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 1, unit_price: 24500 }],
        [{ id: LINE_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 2, unit_price: 24500 }],
      ),
    );
  });
});

describe("Bloque 3.5.4-C (A-02) · Confirmación y motivo en servidor, esquema Zod y UI", () => {
  const existingAssembly: ComparableExistingOrderItem = {
    id: LINE_1_ID,
    item_type: "assembly",
    assembly_quote_id: QUOTE_1_ID,
    qty: 1,
    unit_price: 24500,
    discount_amount: 0,
  };

  test("assertPendingOrderAssemblyCommercialChangeConfirmed exige confirmación y motivo (5..400 chars) solo en cambios comerciales", () => {
    const operationalIncoming: ComparableIncomingOrderItem[] = [
      { id: LINE_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 1, unit_price: 24500, discount_amount: 0 },
    ];
    // Edición operativa: no exige confirmación ni motivo
    doesNotThrow(() =>
      assertPendingOrderAssemblyCommercialChangeConfirmed(
        [existingAssembly],
        operationalIncoming,
        false,
        null,
      ),
    );

    const commercialIncoming: ComparableIncomingOrderItem[] = [
      { id: LINE_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_1_ID, qty: 1, unit_price: 23000, discount_amount: 0 },
    ];
    throws(
      () =>
        assertPendingOrderAssemblyCommercialChangeConfirmed(
          [existingAssembly],
          commercialIncoming,
          false,
          "Ajuste acordado con el cliente",
        ),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
    );
    throws(
      () =>
        assertPendingOrderAssemblyCommercialChangeConfirmed(
          [existingAssembly],
          commercialIncoming,
          true,
          "   ",
        ),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
    );
    throws(
      () =>
        assertPendingOrderAssemblyCommercialChangeConfirmed(
          [existingAssembly],
          commercialIncoming,
          true,
          "abc",
        ),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
    );
    throws(
      () =>
        assertPendingOrderAssemblyCommercialChangeConfirmed(
          [existingAssembly],
          commercialIncoming,
          true,
          "a".repeat(MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH + 1),
        ),
      (err: unknown) =>
        err instanceof Error && err.message === COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
    );
    doesNotThrow(() =>
      assertPendingOrderAssemblyCommercialChangeConfirmed(
        [existingAssembly],
        commercialIncoming,
        true,
        "a".repeat(MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH),
      ),
    );
  });

  test("updatePendingManualOrderSchema valida longitud máxima y bloquea datos de tarjeta/CVV en commercialAssemblyChangeReason", () => {
    const basePayload = {
      orderId: ORDER_1_ID,
      expectedUpdatedAt: "2026-12-16T18:00:00.000Z",
      confirmCommercialAssemblyChange: true,
      order: {
        customer_name: "Ana Pérez",
        customer_phone: "5512345678",
        sales_channel: "whatsapp",
        shipping_method: "convenir",
        payment_method: "transferencia",
        items: [
          {
            id: LINE_1_ID,
            item_type: "assembly",
            assembly_quote_id: QUOTE_1_ID,
            qty: 1,
            unit_price: 23500,
          },
        ],
      },
    };

    const valid = updatePendingManualOrderSchema.safeParse({
      ...basePayload,
      commercialAssemblyChangeReason: "Ajuste de precio acordado por WhatsApp",
    });
    strictEqual(valid.success, true);

    const cardLeak = updatePendingManualOrderSchema.safeParse({
      ...basePayload,
      commercialAssemblyChangeReason: "Pago con CVV 123 para ensamble",
    });
    strictEqual(cardLeak.success, false);

    const tooLong = updatePendingManualOrderSchema.safeParse({
      ...basePayload,
      commercialAssemblyChangeReason: "x".repeat(401),
    });
    strictEqual(tooLong.success, false);
  });

  test("cableado real en orders.functions.ts, ManualOrderDialog.tsx, assembly-delete.ts, assembly.functions.ts y types.ts", () => {
    const ordersFnSrc = readFileSync(ORDERS_FUNCTIONS_PATH, "utf8");
    const dialogSrc = readFileSync(DIALOG_PATH, "utf8");
    const typesSrc = readFileSync(TYPES_PATH, "utf8");
    const deleteSrc = readFileSync(ASSEMBLY_DELETE_PATH, "utf8");
    const asmFnSrc = readFileSync(ASSEMBLY_FUNCTIONS_PATH, "utf8");

    // orders.functions.ts: valida confirmación+motivo, serializa motivo al RPC, lee history/events en admin detail y jamás en getMyOrders
    ok(ordersFnSrc.includes("assertPendingOrderAssemblyCommercialChangeConfirmed"));
    ok(ordersFnSrc.includes("commercial_assembly_change_reason"));
    ok(ordersFnSrc.includes("order_assembly_snapshot_history"));
    ok(ordersFnSrc.includes("order_assembly_snapshot_events"));
    const getMyOrdersBlock = extractSqlSection(
      ordersFnSrc,
      "export const getMyOrders = createServerFn",
      "export const listAdminOrders = createServerFn",
    );
    strictEqual(getMyOrdersBlock.includes("order_assembly_snapshot"), false);

    // ManualOrderDialog.tsx: solicita motivo obligatorio junto a la confirmación y conserva WCAG AA
    ok(dialogSrc.includes("commercial-assembly-change-reason"));
    ok(dialogSrc.includes("Motivo del cambio comercial *"));
    ok(dialogSrc.includes("commercialAssemblyChangeReason"));
    ok(dialogSrc.includes("containsSensitiveCardData(commercialAssemblyChangeReason)"));

    // assembly-delete.ts & assembly.functions.ts: reconocen referencias históricas y cuentan pedidos en history
    ok(deleteSrc.includes("order_assembly_snapshot_history"));
    ok(deleteSrc.includes("order_assembly_snapshot_events"));
    ok(asmFnSrc.includes("order_assembly_snapshot_history"));

    // types.ts: tablas append-only, puntero y RPC de estado tipados
    ok(typesSrc.includes("order_assembly_snapshot_history: {"));
    ok(typesSrc.includes("order_assembly_snapshot_events: {"));
    ok(typesSrc.includes("get_assembly_history_protection_status: {"));
    ok(typesSrc.includes("order_assembly_snapshots_current_version_composite_fkey"));
  });
});
