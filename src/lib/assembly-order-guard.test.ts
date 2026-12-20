import { doesNotReject, ok, rejects, strictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION,
  ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION,
  ASSEMBLY_PROTECTION_STATUS_RPC,
  ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE,
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  MIGRATION_08_ACCOUNTING_HISTORY_PROBE_COLUMNS,
  MIGRATION_08_ARCHIVE_PROBE_COLUMNS,
  MIGRATION_08_EVENTS_PROBE_COLUMNS,
  MIGRATION_08_HISTORY_PROBE_COLUMNS,
  MIGRATION_08_SNAPSHOT_PROBE_COLUMNS,
  assertAssemblyItemsHaveQuoteId,
  assertAssemblyOrderCreationAllowed,
  assertPendingOrderAssemblyEditAllowed,
  hasPendingOrderAssemblyCommercialChange,
  orderItemsContainAssembly,
  verifyAssemblyOrderProtectionReady,
  type AssemblyProtectionProbeClient,
  type ComparableExistingOrderItem,
  type ComparableIncomingOrderItem,
} from "@/lib/assembly-order-guard";
import { manualOrderItemInputSchema } from "@/lib/orders.shared";

const QUOTE_A_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_B_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "44444444-4444-4444-8444-444444444444";
const ITEM_1_ID = "55555555-5555-4555-8555-555555555551";
const ITEM_2_ID = "55555555-5555-4555-8555-555555555552";

const EXPECTED_BLOCK_MESSAGE =
  "La venta de ensambles estará disponible cuando se complete la actualización de protección del historial financiero";

type MockProbeResponse = {
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
};

const READY_RPC_RESPONSE: MockProbeResponse = {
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
};

function createProbeClient(handlers: {
  snapshots: MockProbeResponse | (() => Promise<MockProbeResponse>);
  archive: MockProbeResponse | (() => Promise<MockProbeResponse>);
  history?: MockProbeResponse | (() => Promise<MockProbeResponse>);
  events?: MockProbeResponse | (() => Promise<MockProbeResponse>);
  accountingHistory?: MockProbeResponse | (() => Promise<MockProbeResponse>);
  rpcStatus?: MockProbeResponse | (() => Promise<MockProbeResponse>);
}): {
  client: AssemblyProtectionProbeClient;
  calls: Array<{ table: string; columns: string; limit: number }>;
  rpcCalls: string[];
} {
  const calls: Array<{ table: string; columns: string; limit: number }> = [];
  const rpcCalls: string[] = [];

  const client: AssemblyProtectionProbeClient = {
    from(table: string) {
      return {
        select(columns: string) {
          return {
            async limit(count: number) {
              calls.push({ table, columns, limit: count });
              if (table === "order_assembly_snapshots") {
                return typeof handlers.snapshots === "function"
                  ? handlers.snapshots()
                  : handlers.snapshots;
              }
              if (table === "assembly_quotes") {
                return typeof handlers.archive === "function"
                  ? handlers.archive()
                  : handlers.archive;
              }
              if (table === "order_assembly_snapshot_history") {
                const handler = handlers.history ?? { data: [], error: null };
                return typeof handler === "function" ? handler() : handler;
              }
              if (table === "order_assembly_snapshot_events") {
                const handler = handlers.events ?? { data: [], error: null };
                return typeof handler === "function" ? handler() : handler;
              }
              if (table === "order_accounting_history") {
                const handler = handlers.accountingHistory ?? { data: [], error: null };
                return typeof handler === "function" ? handler() : handler;
              }
              throw new Error(`Tabla inesperada en sondeo: ${table}`);
            },
          };
        },
      };
    },
    async rpc(fn: string) {
      rpcCalls.push(fn);
      if (fn !== ASSEMBLY_PROTECTION_STATUS_RPC) {
        throw new Error(`RPC inesperado en sondeo: ${fn}`);
      }
      const handler = handlers.rpcStatus ?? READY_RPC_RESPONSE;
      return typeof handler === "function" ? handler() : handler;
    },
  };

  return { client, calls, rpcCalls };
}

describe("Bloque 3.5.4-A (A-01) · Mensaje y sondeo fail-closed de Migración 08", () => {
  test("el mensaje de bloqueo coincide exactamente con el texto autorizado", () => {
    strictEqual(ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE, EXPECTED_BLOCK_MESSAGE);
  });

  test("verifyAssemblyOrderProtectionReady retorna ready=true solo si los sondeos de esquema y la versión efectiva de RPC responden sin error", async () => {
    const { client, calls, rpcCalls } = createProbeClient({
      snapshots: { data: [], error: null },
      archive: { data: [], error: null },
    });

    const result = await verifyAssemblyOrderProtectionReady(client);
    strictEqual(result.ready, true);
    strictEqual(result.reason, null);
    strictEqual(result.schemaVersion, ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION);
    strictEqual(result.rpcVersion, ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION);
    strictEqual(calls.length, 5);
    strictEqual(rpcCalls.length, 1);
    strictEqual(rpcCalls[0], ASSEMBLY_PROTECTION_STATUS_RPC);

    const snapshotCall = calls.find((c) => c.table === "order_assembly_snapshots");
    const archiveCall = calls.find((c) => c.table === "assembly_quotes");
    const historyCall = calls.find((c) => c.table === "order_assembly_snapshot_history");
    const eventsCall = calls.find((c) => c.table === "order_assembly_snapshot_events");
    const accountingHistoryCall = calls.find((c) => c.table === "order_accounting_history");
    ok(snapshotCall);
    ok(archiveCall);
    ok(historyCall);
    ok(eventsCall);
    ok(accountingHistoryCall);
    strictEqual(snapshotCall.columns, MIGRATION_08_SNAPSHOT_PROBE_COLUMNS);
    strictEqual(archiveCall.columns, MIGRATION_08_ARCHIVE_PROBE_COLUMNS);
    strictEqual(historyCall.columns, MIGRATION_08_HISTORY_PROBE_COLUMNS);
    strictEqual(eventsCall.columns, MIGRATION_08_EVENTS_PROBE_COLUMNS);
    strictEqual(accountingHistoryCall.columns, MIGRATION_08_ACCOUNTING_HISTORY_PROBE_COLUMNS);
    strictEqual(snapshotCall.limit, 1);
    strictEqual(archiveCall.limit, 1);
    strictEqual(historyCall.limit, 1);
    strictEqual(eventsCall.limit, 1);
    strictEqual(accountingHistoryCall.limit, 1);
  });

  test("fail-closed: retorna ready=false cuando falta order_assembly_snapshots (42P01 / PGRST205)", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const { client } = createProbeClient({
        snapshots: {
          data: null,
          error: {
            code,
            message: 'relation "public.order_assembly_snapshots" does not exist',
          },
        },
        archive: { data: [], error: null },
      });

      const result = await verifyAssemblyOrderProtectionReady(client);
      strictEqual(result.ready, false);
      ok(result.reason && result.reason.includes("order_assembly_snapshots"));
    }
  });

  test("fail-closed: retorna ready=false cuando faltan columnas archived_at/archived_by en assembly_quotes (42703 / PGRST204)", async () => {
    for (const code of ["42703", "PGRST204"]) {
      const { client } = createProbeClient({
        snapshots: { data: [], error: null },
        archive: {
          data: null,
          error: {
            code,
            message: "column assembly_quotes.archived_at does not exist",
          },
        },
      });

      const result = await verifyAssemblyOrderProtectionReady(client);
      strictEqual(result.ready, false);
      ok(result.reason && result.reason.includes("archived_at"));
    }
  });

  test("fail-closed: retorna ready=false ante errores de permisos, red, respuestas malformadas o excepciones", async () => {
    const permissionDenied = createProbeClient({
      snapshots: {
        data: null,
        error: { code: "42501", message: "permission denied for table order_assembly_snapshots" },
      },
      archive: { data: [], error: null },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(permissionDenied.client)).ready, false);

    const malformed = createProbeClient({
      snapshots: { data: null, error: null },
      archive: { data: [], error: null },
    });
    strictEqual((await verifyAssemblyOrderProtectionReady(malformed.client)).ready, false);

    const networkError = createProbeClient({
      snapshots: async () => {
        throw new Error("ECONNRESET");
      },
      archive: { data: [], error: null },
    });
    const netResult = await verifyAssemblyOrderProtectionReady(networkError.client);
    strictEqual(netResult.ready, false);
    strictEqual(netResult.reason, "ECONNRESET");
  });
});

describe("Bloque 3.5.4-A (A-01) · Guardia de creación de pedidos", () => {
  test("permite pedidos de productos, servicios y conceptos manuales aunque Migración 08 no esté instalada", async () => {
    const { client, calls } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing table" } },
      archive: { data: null, error: { code: "42703", message: "missing column" } },
    });

    const items: ComparableIncomingOrderItem[] = [
      { item_type: "product", qty: 1, unit_price: 4500 },
      { item_type: "service", qty: 1, unit_price: 800 },
      { item_type: "manual", qty: 1, unit_price: 350 },
    ];

    strictEqual(orderItemsContainAssembly(items), false);
    await doesNotReject(() => assertAssemblyOrderCreationAllowed(client, items));
    strictEqual(calls.length, 0);
  });

  test("bloquea creación de pedido con ensamble o mixto con el mensaje exacto cuando Migración 08 no está instalada", async () => {
    const { client } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing table" } },
      archive: { data: null, error: { code: "42703", message: "missing column" } },
    });

    await rejects(
      () =>
        assertAssemblyOrderCreationAllowed(client, [
          { item_type: "product", qty: 1, unit_price: 1200 },
          {
            item_type: "assembly",
            assembly_quote_id: QUOTE_A_ID,
            qty: 1,
            unit_price: 25000,
          },
        ]),
      (err: unknown) => err instanceof Error && err.message === EXPECTED_BLOCK_MESSAGE,
    );
  });

  test("bloquea creación de pedido con ensamble cuando el sondeo falla por red (fail-closed)", async () => {
    const { client } = createProbeClient({
      snapshots: async () => {
        throw new Error("timeout");
      },
      archive: { data: [], error: null },
    });

    await rejects(
      () =>
        assertAssemblyOrderCreationAllowed(client, [
          {
            item_type: "assembly",
            assembly_quote_id: QUOTE_A_ID,
            qty: 1,
            unit_price: 18900,
          },
        ]),
      (err: unknown) => err instanceof Error && err.message === EXPECTED_BLOCK_MESSAGE,
    );
  });

  test("exige assembly_quote_id en líneas de tipo assembly incluso si Migración 08 estuviera instalada", async () => {
    const { client, calls } = createProbeClient({
      snapshots: { data: [], error: null },
      archive: { data: [], error: null },
    });

    await rejects(
      () =>
        assertAssemblyOrderCreationAllowed(client, [
          {
            item_type: "assembly",
            assembly_quote_id: null,
            qty: 1,
            unit_price: 18900,
          },
        ]),
      (err: unknown) => err instanceof Error && err.message === ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE,
    );
    strictEqual(calls.length, 0);
  });

  test("permite crear pedido con ensamble válido cuando Migración 08 está instalada y verificada", async () => {
    const { client } = createProbeClient({
      snapshots: { data: [], error: null },
      archive: { data: [], error: null },
    });

    await doesNotReject(() =>
      assertAssemblyOrderCreationAllowed(client, [
        {
          item_type: "assembly",
          assembly_quote_id: QUOTE_A_ID,
          qty: 1,
          unit_price: 24500,
        },
      ]),
    );
  });
});

describe("Bloque 3.5.4-A (A-01) · Guardia de edición de pedidos pendientes", () => {
  const existingProductItem: ComparableExistingOrderItem = {
    id: ITEM_1_ID,
    item_type: "product",
    assembly_quote_id: null,
    qty: 1,
    unit_price: 3500,
    discount_amount: 0,
  };

  const existingAssemblyItem: ComparableExistingOrderItem = {
    id: ITEM_2_ID,
    item_type: "assembly",
    assembly_quote_id: QUOTE_A_ID,
    qty: 1,
    unit_price: 24000,
    discount_amount: 500,
  };

  test("permite editar pedidos de productos/servicios sin ensambles aunque Migración 08 no esté instalada", async () => {
    const { client, calls } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing" } },
      archive: { data: null, error: { code: "42703", message: "missing" } },
    });

    const incoming: ComparableIncomingOrderItem[] = [
      { id: ITEM_1_ID, item_type: "product", qty: 2, unit_price: 3500, discount_amount: 100 },
      { item_type: "service", qty: 1, unit_price: 600, discount_amount: 0 },
    ];

    strictEqual(hasPendingOrderAssemblyCommercialChange([existingProductItem], incoming), false);
    await doesNotReject(() =>
      assertPendingOrderAssemblyEditAllowed(client, [existingProductItem], incoming),
    );
    strictEqual(calls.length, 0);
  });

  test("bloquea incorporar un ensamble a un pedido pendiente existente cuando Migración 08 no está instalada", async () => {
    const { client } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing" } },
      archive: { data: null, error: { code: "42703", message: "missing" } },
    });

    const incoming: ComparableIncomingOrderItem[] = [
      { id: ITEM_1_ID, item_type: "product", qty: 1, unit_price: 3500, discount_amount: 0 },
      {
        item_type: "assembly",
        assembly_quote_id: QUOTE_A_ID,
        qty: 1,
        unit_price: 24000,
        discount_amount: 0,
      },
    ];

    strictEqual(hasPendingOrderAssemblyCommercialChange([existingProductItem], incoming), true);
    await rejects(
      () => assertPendingOrderAssemblyEditAllowed(client, [existingProductItem], incoming),
      (err: unknown) => err instanceof Error && err.message === EXPECTED_BLOCK_MESSAGE,
    );
  });

  test("detecta y bloquea todas las modificaciones comerciales sobre un ensamble existente antes de Migración 08", async () => {
    const { client } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing" } },
      archive: { data: null, error: { code: "42703", message: "missing" } },
    });

    const commercialVariants: Array<{
      label: string;
      incoming: ComparableIncomingOrderItem[];
    }> = [
      {
        label: "cambio de cantidad",
        incoming: [{ ...existingAssemblyItem, qty: 2 }],
      },
      {
        label: "cambio de precio acordado",
        incoming: [{ ...existingAssemblyItem, unit_price: 25500 }],
      },
      {
        label: "cambio de descuento",
        incoming: [{ ...existingAssemblyItem, discount_amount: 1000 }],
      },
      {
        label: "cambio de cotización vinculada",
        incoming: [{ ...existingAssemblyItem, assembly_quote_id: QUOTE_B_ID }],
      },
      {
        label: "solicitud de refresco de snapshot",
        incoming: [{ ...existingAssemblyItem, refresh_assembly_snapshot: true }],
      },
      {
        label: "eliminación de la línea de ensamble",
        incoming: [{ item_type: "service", qty: 1, unit_price: 500, discount_amount: 0 }],
      },
      {
        label: "conversión de línea de ensamble a otro tipo",
        incoming: [
          {
            id: ITEM_2_ID,
            item_type: "manual",
            assembly_quote_id: null,
            qty: 1,
            unit_price: 24000,
            discount_amount: 500,
          },
        ],
      },
    ];

    for (const variant of commercialVariants) {
      strictEqual(
        hasPendingOrderAssemblyCommercialChange([existingAssemblyItem], variant.incoming),
        true,
        `Debe detectar cambio comercial en: ${variant.label}`,
      );
      await rejects(
        () =>
          assertPendingOrderAssemblyEditAllowed(client, [existingAssemblyItem], variant.incoming),
        (err: unknown) => err instanceof Error && err.message === EXPECTED_BLOCK_MESSAGE,
        `Debe bloquear en fail-closed para: ${variant.label}`,
      );
    }
  });

  test("no marca cambio comercial cuando la línea de ensamble existente queda intacta en centavos y solo se agrega un servicio", async () => {
    const { client, calls } = createProbeClient({
      snapshots: { data: null, error: { code: "42P01", message: "missing" } },
      archive: { data: null, error: { code: "42703", message: "missing" } },
    });

    const incoming: ComparableIncomingOrderItem[] = [
      {
        id: ITEM_2_ID,
        item_type: "assembly",
        assembly_quote_id: QUOTE_A_ID,
        qty: 1,
        unit_price: "24000.00",
        discount_amount: "500.00",
      },
      { item_type: "service", qty: 1, unit_price: 450, discount_amount: 0 },
    ];

    strictEqual(hasPendingOrderAssemblyCommercialChange([existingAssemblyItem], incoming), false);
    await doesNotReject(() =>
      assertPendingOrderAssemblyEditAllowed(client, [existingAssemblyItem], incoming),
    );
    strictEqual(calls.length, 0);
  });

  test("permite ediciones comerciales de ensambles cuando Migración 08 está instalada y verificada", async () => {
    const { client } = createProbeClient({
      snapshots: { data: [], error: null },
      archive: { data: [], error: null },
    });

    await doesNotReject(() =>
      assertPendingOrderAssemblyEditAllowed(
        client,
        [existingAssemblyItem],
        [{ ...existingAssemblyItem, unit_price: 26000 }],
      ),
    );
  });
});

describe("Bloque 3.5.4-A (A-01) · Esquema Zod y defensa en profundidad de assembly_quote_id", () => {
  test("manualOrderItemInputSchema rechaza item_type='assembly' sin assembly_quote_id incluso con name y unit_price", () => {
    const resNull = manualOrderItemInputSchema.safeParse({
      item_type: "assembly",
      assembly_quote_id: null,
      name: "PC Gamer sin cotización",
      qty: 1,
      unit_price: 19500,
    });
    strictEqual(resNull.success, false);

    const resOmitted = manualOrderItemInputSchema.safeParse({
      item_type: "assembly",
      name: "PC Gamer omitido",
      qty: 1,
      unit_price: 19500,
    });
    strictEqual(resOmitted.success, false);
  });

  test("manualOrderItemInputSchema acepta item_type='assembly' con assembly_quote_id UUID válido y rechaza unit_price <= 0", () => {
    const valid = manualOrderItemInputSchema.safeParse({
      item_type: "assembly",
      assembly_quote_id: QUOTE_A_ID,
      qty: 1,
      unit_price: 21000,
    });
    strictEqual(valid.success, true);

    const zeroPrice = manualOrderItemInputSchema.safeParse({
      item_type: "assembly",
      assembly_quote_id: QUOTE_A_ID,
      qty: 1,
      unit_price: 0,
    });
    strictEqual(zeroPrice.success, false);
  });

  test("manualOrderItemInputSchema mantiene operativos product, service y manual", () => {
    strictEqual(
      manualOrderItemInputSchema.safeParse({
        item_type: "product",
        product_id: PRODUCT_ID,
        qty: 1,
      }).success,
      true,
    );
    strictEqual(
      manualOrderItemInputSchema.safeParse({
        item_type: "service",
        service_id: SERVICE_ID,
        qty: 1,
        unit_price: 500,
      }).success,
      true,
    );
    strictEqual(
      manualOrderItemInputSchema.safeParse({
        item_type: "manual",
        name: "Instalación especial",
        qty: 1,
        unit_price: 900,
      }).success,
      true,
    );
  });

  test("assertAssemblyItemsHaveQuoteId rechaza cadenas vacías o nulas", () => {
    let threw = false;
    try {
      assertAssemblyItemsHaveQuoteId([{ item_type: "assembly", assembly_quote_id: "   " }]);
    } catch (error) {
      threw = error instanceof Error && error.message === ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE;
    }
    strictEqual(threw, true);
  });
});

describe("Bloque 3.5.4-A (A-01) · Cableado real en servidor (orders.functions.ts) y UI (ManualOrderDialog.tsx)", () => {
  const ordersFunctionsSrc = readFileSync(resolve("src/lib/orders.functions.ts"), "utf8");
  const dialogSrc = readFileSync(resolve("src/components/admin/ManualOrderDialog.tsx"), "utf8");

  test("orders.functions.ts integra el sondeo en getManualOrderFormOptions y los guardias en createManualOrder y updatePendingManualOrder", () => {
    ok(ordersFunctionsSrc.includes("verifyAssemblyOrderProtectionReady"));
    ok(ordersFunctionsSrc.includes("assertAssemblyOrderCreationAllowed"));
    ok(ordersFunctionsSrc.includes("assertPendingOrderAssemblyEditAllowed"));
    ok(ordersFunctionsSrc.includes("assemblyOrdersReady"));
    ok(ordersFunctionsSrc.includes("assemblyOrdersBlockedMessage"));
    ok(ordersFunctionsSrc.includes("if (existingItemsErr || !Array.isArray(existingRows))"));
    ok(
      ordersFunctionsSrc.includes(
        "No pudimos verificar las líneas actuales del pedido antes de guardar cambios. Intenta nuevamente.",
      ),
    );
    ok(ordersFunctionsSrc.includes("create_manual_order_atomic"));
    ok(ordersFunctionsSrc.includes("update_pending_manual_order_atomic"));
    ok(
      ordersFunctionsSrc.includes(
        "Limitación conocida previa a aplicar la Migración 08 en PostgreSQL",
      ),
    );
  });

  test("ManualOrderDialog.tsx es fail-closed por defecto, muestra el mensaje exacto, deshabilita controles de ensamble y preserva contraste WCAG AA", () => {
    ok(dialogSrc.includes("ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE"));
    ok(dialogSrc.includes("hasPendingOrderAssemblyCommercialChange"));
    ok(dialogSrc.includes("optionsQuery.data?.assemblyOrdersReady === true"));
    ok(dialogSrc.includes("isAssemblyActionBlockedByMigration08"));
    ok(dialogSrc.includes("disabled={!assemblyOrdersReady}"));
    ok(dialogSrc.includes("border-amber-300 bg-amber-50"));
    ok(dialogSrc.includes("text-amber-950"));
    ok(dialogSrc.includes("dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"));
    ok(dialogSrc.includes("text-amber-700 dark:text-amber-300"));
  });
});
