import { doesNotReject, ok, rejects, strictEqual, throws } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  assertAssemblyOrderCreationAllowed,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
} from "@/lib/assembly-order-guard";
import type { AssemblyQuote } from "@/lib/assembly.shared";
import { reconstructLegacyAssemblySnapshotSchema } from "@/lib/order-legacy-compatibility";
import { quoteWhatsAppText } from "@/lib/quote-pdf";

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
const ISOLATED_PG_SQL_PATH = resolve(
  process.cwd(),
  "docs/etapa-7a85/04-pruebas-aisladas-postgresql-354g.sql",
);
const ISOLATED_PG_CONCURRENCY_PATH = resolve(
  process.cwd(),
  "docs/etapa-7a85/05-concurrencia-postgresql-354g.mjs",
);
const ORDERS_FUNCTIONS_PATH = resolve(process.cwd(), "src/lib/orders.functions.ts");
const QUOTE_PRINT_PATH = resolve(process.cwd(), "src/components/admin/QuotePrint.tsx");
const QUOTE_PDF_PATH = resolve(process.cwd(), "src/lib/quote-pdf.ts");
const TYPES_PATH = resolve(process.cwd(), "src/integrations/supabase/types.ts");

function extractSqlSection(sql: string, startMarker: string, endMarker?: string): string {
  const start = sql.indexOf(startMarker);
  ok(start !== -1, `No se encontró el marcador SQL inicial: ${startMarker}`);
  if (!endMarker) return sql.slice(start);
  const end = sql.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, `No se encontró el marcador SQL final: ${endMarker}`);
  return sql.slice(start, end);
}

function stripSqlCommentsAndLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

function buildProbeClient(overrides?: {
  ready?: boolean;
  schemaVersion?: number;
  rpcVersion?: string;
  securityAtomicityEnforced?: boolean;
  securityReady?: boolean;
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
          ready: overrides?.ready ?? true,
          schema_version: overrides?.schemaVersion ?? ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
          rpc_version: overrides?.rpcVersion ?? ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
          append_only_enforced: true,
          financial_history_enforced: true,
          legacy_compatibility_enforced: true,
          numeric_validation_enforced: true,
          security_atomicity_enforced: overrides?.securityAtomicityEnforced ?? true,
          tables_ready: true,
          triggers_ready: true,
          rpcs_ready: true,
          security_ready: overrides?.securityReady ?? true,
        },
        error: null,
      };
    },
  };
}

// -----------------------------------------------------------------------------
// Simulador local en memoria de atomicidad, concurrencia, bloqueos, contexto
// firmado e idempotencia (NOTA: simulación local TS, distinta a ejecución real
// en PostgreSQL que permanece pendiente en servidor aislado).
// -----------------------------------------------------------------------------
class LocalSecurityAtomicitySimulator {
  private readonly installSecret = "local-install-secret-354g";
  private orders = new Map<
    string,
    {
      id: string;
      status: "pending" | "paid" | "shipped" | "delivered" | "cancelled";
      updatedAt: string;
      customerPhone: string;
      total: number;
    }
  >();
  private accounting = new Map<string, { orderId: string; total: number; commission: number; net: number }>();
  private items = new Map<
    string,
    { id: string; orderId: string; itemType: string; quoteId: string | null; qty: number }
  >();
  private snapshots = new Map<string, { lineId: string; orderId: string; versionNumber: number }>();
  private stock = new Map<string, number>();
  private events = new Map<
    string,
    { opKey: string; orderId: string; eventType: string; payloadHash: string }
  >();
  private activeRpcContext: {
    txId: string;
    adminId: string;
    rpcName: string;
    signature: string;
  } | null = null;
  private forgedSetting = false;

  seedProduct(id: string, qty: number): void {
    this.stock.set(id, qty);
  }

  attemptSpoofSetting(): void {
    this.forgedSetting = true;
  }

  private computeSignature(txId: string, adminId: string, rpcName: string): string {
    return `${this.installSecret}:${txId}:${adminId}:${rpcName}`;
  }

  private isAuthorizedContext(expectedRpc?: string): boolean {
    if (!this.activeRpcContext) return false;
    const expectedSig = this.computeSignature(
      this.activeRpcContext.txId,
      this.activeRpcContext.adminId,
      this.activeRpcContext.rpcName,
    );
    if (this.activeRpcContext.signature !== expectedSig) return false;
    if (expectedRpc && this.activeRpcContext.rpcName !== expectedRpc) return false;
    return true;
  }

  attemptDirectOrderInsert(): void {
    // Incluso si alguien manipula pcforever.in_order_rpc='1', sin contexto firmado debe fallar
    if (this.forgedSetting && !this.isAuthorizedContext()) {
      throw new Error("42501: contexto de RPC no autorizado (suplantación rechazada)");
    }
    if (!this.isAuthorizedContext()) {
      throw new Error("42501: escritura directa prohibida");
    }
  }

  private runAtomic<T>(adminId: string, rpcName: string, fn: () => T): T {
    const snapOrders = new Map(Array.from(this.orders.entries()).map(([k, v]) => [k, { ...v }]));
    const snapAcc = new Map(Array.from(this.accounting.entries()).map(([k, v]) => [k, { ...v }]));
    const snapItems = new Map(Array.from(this.items.entries()).map(([k, v]) => [k, { ...v }]));
    const snapSnaps = new Map(Array.from(this.snapshots.entries()).map(([k, v]) => [k, { ...v }]));
    const snapStock = new Map(this.stock.entries());
    const snapEvents = new Map(Array.from(this.events.entries()).map(([k, v]) => [k, { ...v }]));

    const txId = `tx-${Math.random().toString(36).slice(2)}`;
    this.activeRpcContext = {
      txId,
      adminId,
      rpcName,
      signature: this.computeSignature(txId, adminId, rpcName),
    };

    try {
      return fn();
    } catch (err) {
      // Rollback atómico completo
      this.orders = snapOrders;
      this.accounting = snapAcc;
      this.items = snapItems;
      this.snapshots = snapSnaps;
      this.stock = snapStock;
      this.events = snapEvents;
      throw err;
    } finally {
      this.activeRpcContext = null;
    }
  }

  createOrder(params: {
    adminId: string;
    orderId: string;
    opKey: string;
    customerPhone: string;
    total: number;
    productId?: string;
    failMidTx?: boolean;
  }): { idempotent: boolean; orderId: string; updatedAt: string } {
    const payloadHash = JSON.stringify({
      customerPhone: params.customerPhone,
      total: params.total,
      productId: params.productId ?? null,
    });

    const prev = this.events.get(params.opKey);
    if (prev) {
      if (prev.eventType !== "created" || prev.payloadHash !== payloadHash) {
        throw new Error("22023: Conflicto de idempotencia en create_manual_order_atomic");
      }
      const existing = this.orders.get(prev.orderId)!;
      return { idempotent: true, orderId: existing.id, updatedAt: existing.updatedAt };
    }

    return this.runAtomic(params.adminId, "create_manual_order_atomic", () => {
      const updatedAt = "2026-12-17T10:00:00.000Z";
      this.orders.set(params.orderId, {
        id: params.orderId,
        status: "pending",
        updatedAt,
        customerPhone: params.customerPhone,
        total: params.total,
      });
      this.accounting.set(params.orderId, {
        orderId: params.orderId,
        total: params.total,
        commission: 0,
        net: params.total,
      });
      this.items.set(`item-${params.orderId}`, {
        id: `item-${params.orderId}`,
        orderId: params.orderId,
        itemType: "assembly",
        quoteId: "q-1",
        qty: 1,
      });
      this.snapshots.set(`item-${params.orderId}`, {
        lineId: `item-${params.orderId}`,
        orderId: params.orderId,
        versionNumber: 1,
      });

      if (params.failMidTx) {
        throw new Error("P0002: fallo simulado en mitad de transacción");
      }

      this.events.set(params.opKey, {
        opKey: params.opKey,
        orderId: params.orderId,
        eventType: "created",
        payloadHash,
      });

      return { idempotent: false, orderId: params.orderId, updatedAt };
    });
  }

  editPendingOrder(params: {
    adminId: string;
    orderId: string;
    expectedUpdatedAt: string;
    nextUpdatedAt: string;
    customerPhone: string;
  }): { updatedAt: string } {
    return this.runAtomic(params.adminId, "update_pending_manual_order_atomic", () => {
      const order = this.orders.get(params.orderId);
      if (!order) throw new Error("P0002: Pedido no encontrado");
      if (order.status !== "pending") {
        throw new Error("42501: Sólo pueden editarse pedidos en estado pendiente");
      }
      if (order.updatedAt !== params.expectedUpdatedAt) {
        throw new Error("40001: El pedido fue modificado simultáneamente por otro administrador");
      }
      order.customerPhone = params.customerPhone;
      order.updatedAt = params.nextUpdatedAt;
      return { updatedAt: order.updatedAt };
    });
  }

  confirmPayment(params: {
    adminId: string;
    orderId: string;
    opKey: string;
    paymentReference: string;
    productId: string;
    qty: number;
  }): { idempotent: boolean; status: string } {
    const payloadHash = JSON.stringify({
      orderId: params.orderId,
      paymentReference: params.paymentReference,
    });
    const prev = this.events.get(params.opKey);
    if (prev) {
      if (
        prev.orderId !== params.orderId ||
        prev.eventType !== "payment_confirmed" ||
        prev.payloadHash !== payloadHash
      ) {
        throw new Error("22023: Conflicto de idempotencia en confirm_manual_order_payment_atomic");
      }
      return { idempotent: true, status: this.orders.get(params.orderId)!.status };
    }

    return this.runAtomic(params.adminId, "confirm_manual_order_payment_atomic", () => {
      const order = this.orders.get(params.orderId);
      if (!order) throw new Error("P0002: Pedido no encontrado");
      if (order.status !== "pending") {
        throw new Error("42501: Pedido ya no está pendiente");
      }
      const available = this.stock.get(params.productId) ?? 0;
      if (available < params.qty) {
        throw new Error("P0001: Inventario insuficiente");
      }
      this.stock.set(params.productId, available - params.qty);
      order.status = "paid";
      order.updatedAt = "2026-12-17T10:05:00.000Z";
      this.events.set(params.opKey, {
        opKey: params.opKey,
        orderId: params.orderId,
        eventType: "payment_confirmed",
        payloadHash,
      });
      return { idempotent: false, status: "paid" };
    });
  }

  counts() {
    return {
      orders: this.orders.size,
      accounting: this.accounting.size,
      items: this.items.size,
      snapshots: this.snapshots.size,
      events: this.events.size,
    };
  }

  getStock(productId: string): number {
    return this.stock.get(productId) ?? 0;
  }
}

describe("Bloque 3.5.4-G · Contrato fail-closed v6 / 3.5.4-g y seguridad en tiempo real", () => {
  test("1. Exige schema_version = 6, rpc_version = '3.5.4-g', security_atomicity_enforced y security_ready", async () => {
    strictEqual(ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION, 6);
    strictEqual(ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION, "3.5.4-g");

    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbeClient({ schemaVersion: 5, rpcVersion: "3.5.4-f" }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbeClient({ securityAtomicityEnforced: false }))).ready,
      false,
    );
    strictEqual(
      (await verifyAssemblyOrderProtectionReady(buildProbeClient({ securityReady: false }))).ready,
      false,
    );
    strictEqual((await verifyAssemblyOrderProtectionReady(buildProbeClient())).ready, true);

    await rejects(
      () =>
        assertAssemblyOrderCreationAllowed(
          buildProbeClient({ securityAtomicityEnforced: false }),
          [{ item_type: "assembly", assembly_quote_id: "11111111-1111-4111-8111-111111111111", qty: 1, unit_price: 15000 }],
        ),
      (err: unknown) => err instanceof Error && err.message === ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
    );

    await doesNotReject(() =>
      assertAssemblyOrderCreationAllowed(
        buildProbeClient(),
        [{ item_type: "assembly", assembly_quote_id: "11111111-1111-4111-8111-111111111111", qty: 1, unit_price: 15000 }],
      ),
    );
  });

  test("2. Esquema Zod de reconstrucción histórica acepta operationKey opcional y rechaza claves demasiado cortas", () => {
    const baseInput = {
      orderId: "11111111-1111-4111-8111-111111111111",
      orderItemId: "22222222-2222-4222-8222-222222222222",
      evidenceReference: "Factura proveedor #FAC-2026-8812 verificada en archivo",
      reason: "Reconstrucción auditada por cierre fiscal",
      confirmReconstruction: true as const,
      components: [{ slot: "CPU", name: "Ryzen 7 9700X", quantity: 1, unit_cost: 6500 }],
    };

    ok(reconstructLegacyAssemblySnapshotSchema.safeParse(baseInput).success);
    ok(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...baseInput,
        operationKey: "recon-2026-0001",
      }).success,
    );
    strictEqual(
      reconstructLegacyAssemblySnapshotSchema.safeParse({
        ...baseInput,
        operationKey: "short",
      }).success,
      false,
    );
  });
});

describe("Bloque 3.5.4-G · Auditoría estática de Migración 08 (seguridad, bloqueos, TRUNCATE, idempotencia y coherencia)", () => {
  const sql = readFileSync(MIGRATION_08_PATH, "utf8");

  test("3. Contexto firmado por transacción impide suplantar pcforever.in_order_rpc='1' en todos los triggers", () => {
    ok(sql.includes("CREATE OR REPLACE FUNCTION private.rpc_context_secret()"));
    ok(sql.includes("CREATE OR REPLACE FUNCTION private.enter_order_rpc_context("));
    ok(sql.includes("CREATE OR REPLACE FUNCTION private.is_authorized_order_rpc_context("));
    ok(sql.includes("txid_current()"));
    ok(sql.includes("pg_backend_pid()"));
    ok(sql.includes("private.has_role(v_actor_id, 'admin'::public.app_role)"));

    // Ningún trigger debe confiar en `current_setting('pcforever.in_order_rpc', true) = '1'` directamente
    strictEqual(
      sql.includes("current_setting('pcforever.in_order_rpc', true) = '1'"),
      false,
      "Ningún trigger debe validar pcforever.in_order_rpc sin firma criptográfica de transacción",
    );

    // Verificar que las 7 funciones RPC mutadoras entran mediante enter_order_rpc_context
    for (const rpcName of [
      "create_manual_order_atomic",
      "update_pending_manual_order_atomic",
      "update_order_operational_fields_atomic",
      "confirm_manual_order_payment_atomic",
      "cancel_manual_order_atomic",
      "transition_manual_order_status_atomic",
      "reconstruct_legacy_assembly_snapshot_atomic",
    ]) {
      ok(
        sql.includes(`PERFORM private.enter_order_rpc_context(v_admin_id, '${rpcName}');`),
        `Falta enter_order_rpc_context firmado en ${rpcName}`,
      );
    }
  });

  test("4. Protección BEFORE TRUNCATE activa en las 9 tablas históricas/transaccionales y secuencia orders_number_seq revocada", () => {
    ok(sql.includes("CREATE OR REPLACE FUNCTION private.forbid_historical_table_truncate()"));
    ok(sql.includes("REVOKE ALL ON SEQUENCE public.orders_number_seq FROM PUBLIC, anon, authenticated;"));

    const expectedTruncateTriggers = [
      "trg_orders_forbid_truncate",
      "trg_order_items_forbid_truncate",
      "trg_order_admin_accounting_forbid_truncate",
      "trg_order_inventory_movements_forbid_truncate",
      "trg_order_events_forbid_truncate",
      "trg_order_assembly_snapshots_forbid_truncate",
      "trg_order_assembly_snapshot_history_forbid_truncate",
      "trg_order_assembly_snapshot_events_forbid_truncate",
      "trg_order_accounting_history_forbid_truncate",
    ];

    for (const trg of expectedTruncateTriggers) {
      ok(sql.includes(`CREATE TRIGGER ${trg}`), `Falta trigger BEFORE TRUNCATE: ${trg}`);
    }

    // Reafirmación de REVOKE ALL sobre las 5 tablas heredadas de pedidos
    const revokeLegacyBlock = extractSqlSection(
      sql,
      "REVOKE ALL ON TABLE\n  public.orders,",
      "GRANT SELECT ON TABLE\n  public.orders,",
    );
    for (const tbl of [
      "public.orders",
      "public.order_items",
      "public.order_admin_accounting",
      "public.order_inventory_movements",
      "public.order_events",
    ]) {
      ok(revokeLegacyBlock.includes(tbl), `Falta REVOKE ALL reafirmado en ${tbl}`);
    }
    ok(revokeLegacyBlock.includes("FROM PUBLIC, anon, authenticated;"));
  });

  test("5. Integridad de cadena previous_version_id, coincidencia completa de 32 campos del puntero activo y coherencia de absorción (Objetivos 9 y 14)", () => {
    const snapHistoryGuard = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshot_history_immutable()",
      "REVOKE ALL ON FUNCTION private.guard_order_assembly_snapshot_history_immutable()",
    );
    ok(snapHistoryGuard.includes("v_prev_ref.order_id IS DISTINCT FROM NEW.order_id"));
    ok(snapHistoryGuard.includes("v_prev_ref.line_identity_id IS DISTINCT FROM NEW.line_identity_id"));
    ok(snapHistoryGuard.includes("FOR UPDATE"));

    const accHistoryGuard = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.guard_order_accounting_history_mutation()",
      "REVOKE ALL ON FUNCTION private.guard_order_accounting_history_mutation()",
    );
    ok(accHistoryGuard.includes("v_prev_ref.order_id IS DISTINCT FROM NEW.order_id"));
    ok(accHistoryGuard.includes("FOR UPDATE"));

    const pointerGuard = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.guard_order_assembly_snapshots_mutation()",
      "REVOKE ALL ON FUNCTION private.guard_order_assembly_snapshots_mutation()",
    );
    for (const col of [
      "schema_version",
      "order_id",
      "assembly_quote_id",
      "version_number",
      "record_origin",
      "evidence_reference",
      "change_reason",
      "quote_folio",
      "quote_project_name",
      "quote_customer_name",
      "quote_customer_contact",
      "quote_validity_days",
      "quote_notes",
      "quote_created_at",
      "quote_updated_at",
      "components",
      "unit_cost_total_with_iva",
      "quoted_gain_percent",
      "quoted_unit_profit",
      "quoted_unit_total",
      "line_qty",
      "agreed_unit_price",
      "line_discount_amount",
      "line_agreed_total",
      "line_cost_total_with_iva",
      "line_gross_profit",
      "line_gross_margin_pct",
      "captured_by",
      "captured_by_name",
      "captured_by_email",
      "captured_at",
    ]) {
      ok(
        pointerGuard.includes(`v_ver.${col} IS DISTINCT FROM NEW.${col}`),
        `Falta validar igualdad exacta del campo ${col} entre puntero activo e historial`,
      );
    }

    // Coherencia financiera de absorción y no duplicación de comisión (Objetivo 14)
    const accIntegrityGuard = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION private.validate_order_accounting_integrity()",
      "REVOKE ALL ON FUNCTION private.validate_order_accounting_integrity()",
    );
    ok(accIntegrityGuard.includes("SECURITY DEFINER"));
    ok(accIntegrityGuard.includes("SET search_path = public, private, auth, pg_temp"));
    ok(accIntegrityGuard.includes("merchant_absorbed_commission_amount + NEW.customer_absorbed_commission_amount"));
    ok(accIntegrityGuard.includes("abs(NEW.original_amount - v_expected_original) > 0.01"));
    ok(accIntegrityGuard.includes("estimated_net_amount"));
    ok(accIntegrityGuard.includes("agreed_final_amount"));
  });

  test("6. Los 7 validadores privados del Bloque F + guardias privadas están revocados de PUBLIC/anon/authenticated y las 8 RPCs públicas tienen SECURITY DEFINER + pg_temp + require_admin_actor", () => {
    const sevenBlockFValidators = [
      "is_valid_uuid_text(text)",
      "is_finite_numeric(numeric)",
      "parse_strict_uuid(jsonb, text, text, boolean)",
      "parse_strict_boolean(jsonb, text, text, boolean)",
      "parse_strict_integer(jsonb, text, text, integer, integer, boolean)",
      "parse_strict_finite_numeric(jsonb, text, text, numeric, numeric, integer, boolean, numeric)",
      "validate_and_normalize_snapshot_components(jsonb, text, text)",
    ];

    for (const sig of sevenBlockFValidators) {
      ok(
        sql.includes(`REVOKE ALL ON FUNCTION private.${sig} FROM PUBLIC, anon, authenticated;`),
        `El validador privado private.${sig} debe estar revocado de PUBLIC, anon y authenticated`,
      );
    }

    const publicRpcs = [
      "create_manual_order_atomic",
      "update_pending_manual_order_atomic",
      "update_order_operational_fields_atomic",
      "confirm_manual_order_payment_atomic",
      "cancel_manual_order_atomic",
      "transition_manual_order_status_atomic",
      "reconstruct_legacy_assembly_snapshot_atomic",
      "get_assembly_history_protection_status",
    ];

    for (const rpc of publicRpcs) {
      const idx = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${rpc}(`);
      ok(idx !== -1, `Falta definición de public.${rpc}`);
      const headerSlice = sql.slice(idx, idx + 900);
      ok(headerSlice.includes("SECURITY DEFINER"), `public.${rpc} debe ser SECURITY DEFINER`);
      ok(headerSlice.includes("pg_temp"), `public.${rpc} debe fijar search_path incluyendo pg_temp`);
      ok(headerSlice.includes("private.require_admin_actor()"), `public.${rpc} debe exigir private.require_admin_actor()`);
      ok(
        sql.includes(`REVOKE ALL ON FUNCTION public.${rpc}(`) &&
          sql.includes(`GRANT EXECUTE ON FUNCTION public.${rpc}(`),
        `public.${rpc} debe declarar explícitamente REVOKE ALL y GRANT EXECUTE`,
      );
    }
  });

  test("7. Jerarquía global de bloqueos, idempotencia con hash de contenido y verificación real en tiempo de ejecución en get_assembly_history_protection_status()", () => {
    // Verificar idempotencia con payload_hash y detección de conflicto en create, confirm, cancel, transition y reconstruct
    for (const rpc of [
      "create_manual_order_atomic",
      "confirm_manual_order_payment_atomic",
      "cancel_manual_order_atomic",
      "transition_manual_order_status_atomic",
      "reconstruct_legacy_assembly_snapshot_atomic",
    ]) {
      const startMarker = `CREATE OR REPLACE FUNCTION public.${rpc}(`;
      const idx = sql.indexOf(startMarker);
      ok(idx !== -1);
      const nextFnIdx = sql.indexOf("CREATE OR REPLACE FUNCTION public.", idx + startMarker.length);
      const fnBody = nextFnIdx === -1 ? sql.slice(idx) : sql.slice(idx, nextFnIdx);

      ok(fnBody.includes("pg_advisory_xact_lock(hashtext('pcforever:order_op:' ||"), `${rpc} debe usar namespace unificado de advisory lock`);
      ok(fnBody.includes("v_payload_hash"), `${rpc} debe calcular hash canónico de contenido para idempotencia`);
      ok(fnBody.includes("Conflicto de idempotencia"), `${rpc} debe rechazar reutilización de clave con contenido distinto`);
    }

    // Verificar orden determinista en update_pending_manual_order_atomic (orders -> order_admin_accounting -> order_items ORDER BY id ASC FOR UPDATE)
    const updatePendingBody = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION public.update_pending_manual_order_atomic(",
      "CREATE OR REPLACE FUNCTION public.update_order_operational_fields_atomic(",
    );
    const lockOrdersIdx = updatePendingBody.indexOf("FROM public.orders WHERE id = p_order_id FOR UPDATE");
    const lockAccIdx = updatePendingBody.indexOf("FROM public.order_admin_accounting\n  WHERE order_id = p_order_id\n  FOR UPDATE");
    const lockItemsIdx = updatePendingBody.indexOf("ORDER BY oi.id ASC\n  FOR UPDATE");
    ok(lockOrdersIdx > 0 && lockAccIdx > lockOrdersIdx && lockItemsIdx > lockAccIdx);

    // Verificar que get_assembly_history_protection_status() hace inspecciones reales en runtime (no booleanos fijos)
    const statusBody = extractSqlSection(
      sql,
      "CREATE OR REPLACE FUNCTION public.get_assembly_history_protection_status()",
      "REVOKE ALL ON FUNCTION public.create_manual_order_atomic",
    );
    ok(statusBody.includes("pg_catalog.has_table_privilege"));
    ok(statusBody.includes("pg_catalog.has_sequence_privilege"));
    ok(statusBody.includes("pg_catalog.has_function_privilege"));
    ok(statusBody.includes("p.prosecdef"));
    ok(statusBody.includes("p.proconfig"));
    ok(statusBody.includes("trg_orders_forbid_truncate"));
    ok(statusBody.includes("'schema_version', 6"));
    ok(statusBody.includes("'rpc_version', '3.5.4-g'"));
    ok(statusBody.includes("'security_atomicity_enforced'"));
    ok(statusBody.includes("'security_ready'"));
  });
});

describe("Bloque 3.5.4-G · Simulación local en memoria de atomicidad, concurrencia, spoof e idempotencia", () => {
  test("8. Simulación local: rollback atómico sin residuos, suplantación rechazada, conflicto 40001 e idempotencia con rechazo de payload distinto", () => {
    const sim = new LocalSecurityAtomicitySimulator();
    sim.seedProduct("prod-1", 5);

    // A) Suplantación de pcforever.in_order_rpc='1' sin firma es rechazada
    sim.attemptSpoofSetting();
    throws(() => sim.attemptDirectOrderInsert(), /42501/);

    // B) Fallo en mitad de transacción revierte TODAS las entidades sin dejar residuos
    throws(
      () =>
        sim.createOrder({
          adminId: "admin-1",
          orderId: "ord-fail",
          opKey: "op-fail-1",
          customerPhone: "5511111111",
          total: 12000,
          failMidTx: true,
        }),
      /P0002/,
    );
    strictEqual(sim.counts().orders, 0);
    strictEqual(sim.counts().accounting, 0);
    strictEqual(sim.counts().items, 0);
    strictEqual(sim.counts().snapshots, 0);
    strictEqual(sim.counts().events, 0);

    // C) Creación + reintento idéntico -> idempotent=true; misma clave con distinto payload -> 22023
    const created = sim.createOrder({
      adminId: "admin-1",
      orderId: "ord-1",
      opKey: "op-create-1",
      customerPhone: "5511111111",
      total: 12000,
    });
    strictEqual(created.idempotent, false);

    const replayed = sim.createOrder({
      adminId: "admin-1",
      orderId: "ord-999",
      opKey: "op-create-1",
      customerPhone: "5511111111",
      total: 12000,
    });
    strictEqual(replayed.idempotent, true);
    strictEqual(replayed.orderId, "ord-1");

    throws(
      () =>
        sim.createOrder({
          adminId: "admin-1",
          orderId: "ord-2",
          opKey: "op-create-1",
          customerPhone: "5599999999",
          total: 12000,
        }),
      /22023/,
    );

    // D) Dos ediciones con mismo expectedUpdatedAt -> 1 gana, 2da falla con 40001
    const edit1 = sim.editPendingOrder({
      adminId: "admin-1",
      orderId: "ord-1",
      expectedUpdatedAt: created.updatedAt,
      nextUpdatedAt: "2026-12-17T10:01:00.000Z",
      customerPhone: "5522222222",
    });
    strictEqual(edit1.updatedAt, "2026-12-17T10:01:00.000Z");

    throws(
      () =>
        sim.editPendingOrder({
          adminId: "admin-2",
          orderId: "ord-1",
          expectedUpdatedAt: created.updatedAt,
          nextUpdatedAt: "2026-12-17T10:02:00.000Z",
          customerPhone: "5533333333",
        }),
      /40001/,
    );

    // E) Pago falla por inventario insuficiente -> rollback mantiene pedido pending y stock intacto
    throws(
      () =>
        sim.confirmPayment({
          adminId: "admin-1",
          orderId: "ord-1",
          opKey: "op-pay-fail",
          paymentReference: "REF-1",
          productId: "prod-1",
          qty: 99,
        }),
      /P0001/,
    );
    strictEqual(sim.getStock("prod-1"), 5);

    // F) Pago exitoso + reintento idéntico + rechazo de reutilización con otra referencia + rechazo de edición posterior
    const paid = sim.confirmPayment({
      adminId: "admin-1",
      orderId: "ord-1",
      opKey: "op-pay-1",
      paymentReference: "REF-1",
      productId: "prod-1",
      qty: 2,
    });
    strictEqual(paid.idempotent, false);
    strictEqual(sim.getStock("prod-1"), 3);

    const paidReplay = sim.confirmPayment({
      adminId: "admin-1",
      orderId: "ord-1",
      opKey: "op-pay-1",
      paymentReference: "REF-1",
      productId: "prod-1",
      qty: 2,
    });
    strictEqual(paidReplay.idempotent, true);
    strictEqual(sim.getStock("prod-1"), 3);

    throws(
      () =>
        sim.confirmPayment({
          adminId: "admin-1",
          orderId: "ord-1",
          opKey: "op-pay-1",
          paymentReference: "REF-OTRA",
          productId: "prod-1",
          qty: 2,
        }),
      /22023/,
    );

    throws(
      () =>
        sim.editPendingOrder({
          adminId: "admin-1",
          orderId: "ord-1",
          expectedUpdatedAt: "2026-12-17T10:05:00.000Z",
          nextUpdatedAt: "2026-12-17T10:06:00.000Z",
          customerPhone: "5544444444",
        }),
      /42501/,
    );
  });
});

describe("Bloque 3.5.4-G · Privacidad de datos sensibles, scripts 01/02 solo lectura y paquete aislado PostgreSQL", () => {
  test("9. Aislamiento de privacidad: costos, utilidades, comisiones y evidencia histórica nunca se filtran a cliente, WhatsApp ni impresión/PDF", () => {
    const ordersFnSrc = readFileSync(ORDERS_FUNCTIONS_PATH, "utf8");
    const quotePrintSrc = readFileSync(QUOTE_PRINT_PATH, "utf8");
    const quotePdfSrc = readFileSync(QUOTE_PDF_PATH, "utf8");
    const typesSrc = readFileSync(TYPES_PATH, "utf8");

    const forbiddenPrivateFields = [
      "order_admin_accounting",
      "order_accounting_history",
      "order_assembly_snapshots",
      "order_assembly_snapshot_history",
      "order_assembly_snapshot_events",
      "internal_commission",
      "estimated_net_amount",
      "actual_commission_amount",
      "unit_cost_total_with_iva",
      "line_gross_profit",
      "line_gross_margin_pct",
      "evidence_reference",
      "admin_notes",
    ];

    // 1) ORDER_CUSTOMER_SAFE_COLUMNS en orders.functions.ts no incluye campos privados
    const customerSafeColsBlock = extractSqlSection(
      ordersFnSrc,
      "const ORDER_CUSTOMER_SAFE_COLUMNS =",
      ";",
    );
    for (const field of forbiddenPrivateFields) {
      strictEqual(
        customerSafeColsBlock.includes(field),
        false,
        `ORDER_CUSTOMER_SAFE_COLUMNS no debe exponer ${field}`,
      );
    }

    // 2) getMyOrders solo consulta tablas públicas de cliente y columnas seguras
    const getMyOrdersBlock = extractSqlSection(
      ordersFnSrc,
      "export const getMyOrders = createServerFn",
      "export const listAdminOrders = createServerFn",
    );
    for (const field of forbiddenPrivateFields) {
      strictEqual(
        getMyOrdersBlock.includes(field),
        false,
        `getMyOrders no debe consultar ni devolver ${field}`,
      );
    }

    // 3) QuotePrint.tsx y quote-pdf.ts nunca imprimen costos, ganancias ni evidencia privada
    for (const forbidden of [
      "unit_cost",
      "cost_total",
      "profit_total",
      "gain_percent",
      "line_gross_profit",
      "evidence_reference",
      "internal_commission",
    ]) {
      strictEqual(quotePrintSrc.includes(forbidden), false, `QuotePrint.tsx no debe incluir ${forbidden}`);
      strictEqual(quotePdfSrc.includes(forbidden), false, `quote-pdf.ts no debe incluir ${forbidden}`);
    }

    // 4) quoteWhatsAppText solo muestra descripción pública y precio total (nunca costos ni utilidad)
    const sampleQuote: AssemblyQuote = {
      id: "11111111-1111-4111-8111-111111111111",
      folio: "COT-2026-0099",
      project_name: "PC Gamer 4K",
      customer_name: "Ana López",
      customer_contact: "5512345678",
      validity_days: 7,
      gain_percent: 25,
      cost_total: 26000,
      profit_total: 6500,
      total: 32500,
      notes: "",
      created_at: "2026-12-17T10:00:00.000Z",
      archived_at: null,
      archived_by: null,
      items: [
        {
          key: "cpu",
          slot: "Procesador",
          product_id: null,
          name: "Ryzen 7 9800X3D",
          sku: null,
          quantity: 1,
          unit_cost: 26000,
        },
      ],
    };
    const wa = quoteWhatsAppText(sampleQuote);
    ok(wa.includes("COT-2026-0099"));
    ok(wa.includes("32,500"));
    strictEqual(wa.includes("26,000"), false);
    strictEqual(wa.includes("6,500"), false);
    strictEqual(/costo|utilidad|margen|comisi[oó]n|evidencia/i.test(wa), false);

    // 5) types.ts y orders.functions.ts propagan p_operation_key en reconstruct_legacy_assembly_snapshot_atomic
    ok(typesSrc.includes("p_operation_key?: string | null;"));
    ok(ordersFnSrc.includes("p_operation_key: data.operationKey ?? null"));
  });

  test("10. Scripts 01/02 son 100% solo lectura y el paquete de pruebas aisladas PostgreSQL rechaza cualquier URL remota o de Supabase", async () => {
    const preSql = readFileSync(PRE_VERIFY_SQL_PATH, "utf8");
    const postSql = readFileSync(POST_VERIFY_SQL_PATH, "utf8");
    const isolatedSql = readFileSync(ISOLATED_PG_SQL_PATH, "utf8");
    const isolatedMjs = readFileSync(ISOLATED_PG_CONCURRENCY_PATH, "utf8");

    const forbiddenWriteRegex =
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i;

    strictEqual(forbiddenWriteRegex.test(stripSqlCommentsAndLiterals(preSql)), false);
    strictEqual(forbiddenWriteRegex.test(stripSqlCommentsAndLiterals(postSql)), false);

    ok(preSql.includes("has_table_privilege"));
    ok(preSql.includes("has_sequence_privilege"));
    ok(postSql.includes("has_table_privilege"));
    ok(postSql.includes("has_function_privilege"));
    ok(postSql.includes("trg_*_forbid_truncate"));
    ok(postSql.includes("security_atomicity_enforced = true"));
    ok(postSql.includes("guard_order_accounting_history_mutation"));

    // Paquete aislado PostgreSQL contiene salvaguardas estrictas y todos los escenarios obligatorios
    ok(isolatedSql.includes("app.allow_isolated_pg_tests"));
    ok(isolatedSql.includes("TRUNCATE TABLE public.%I"));
    ok(isolatedSql.includes("pcforever.in_order_rpc"));
    ok(isolatedSql.includes("get_assembly_history_protection_status()"));
    ok(isolatedMjs.includes("assertIsolatedLocalPostgresUrl"));
    ok(isolatedMjs.includes("supabase\\.co"));

    // Verificar en tiempo real que assertIsolatedLocalPostgresUrl rechaza URLs de Supabase y hosts remotos
    const concurrencyModule = await import(
      new URL("../../docs/etapa-7a85/05-concurrencia-postgresql-354g.mjs", import.meta.url).href
    );
    const { assertIsolatedLocalPostgresUrl } = concurrencyModule as {
      assertIsolatedLocalPostgresUrl: (url: string | undefined, allowFlag: string | undefined) => string;
    };

    throws(
      () => assertIsolatedLocalPostgresUrl("postgres://postgres:pw@127.0.0.1:5432/test", undefined),
      /ALLOW_ISOLATED_PG_TESTS/,
    );
    throws(
      () =>
        assertIsolatedLocalPostgresUrl(
          "postgres://postgres:pw@db.abcdefghijk.supabase.co:5432/postgres",
          "1",
        ),
      /Supabase/,
    );
    throws(
      () => assertIsolatedLocalPostgresUrl("postgres://postgres:pw@10.0.0.5:5432/postgres", "1"),
      /host no permitido/,
    );
    strictEqual(
      assertIsolatedLocalPostgresUrl("postgres://postgres:pw@127.0.0.1:5432/pcforever_isolated", "1"),
      "postgres://postgres:pw@127.0.0.1:5432/pcforever_isolated",
    );
  });
});
