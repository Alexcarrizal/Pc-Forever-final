import { ok, rejects, strictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import {
  ARCHIVED_QUOTE_READONLY_ERROR,
  DELETE_QUOTE_LINKED_ERROR,
  executeSaveAssemblyQuote,
  isArchivedQuoteReadonlyError,
} from "@/lib/assembly-delete";
import {
  buildAllowedArchivedLineQuoteMap,
  formatArchivedQuoteForbiddenInOrderError,
  isArchivedQuoteAllowedOnLine,
  MIGRATION_08_SNAPSHOT_PROBE_COLUMNS,
  type ComparableExistingOrderItem,
} from "@/lib/assembly-order-guard";

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_A_ID = "22222222-2222-4222-8222-222222222221";
const QUOTE_B_ID = "22222222-2222-4222-8222-222222222222";
const ORDER_1_ID = "33333333-3333-4333-8333-333333333331";
const ORDER_2_ID = "33333333-3333-4333-8333-333333333332";
const ITEM_1_ID = "44444444-4444-4444-8444-444444444441";
const ITEM_2_ID = "44444444-4444-4444-8444-444444444442";
const ITEM_3_ID = "44444444-4444-4444-8444-444444444443";

function makeValidQuoteInput(overrides: Record<string, unknown> = {}) {
  return {
    project_name: "PC Workstation Pro",
    customer_name: "Laura Méndez",
    customer_contact: "5511223344",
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
    ],
    notes: "Incluye armado profesional.",
    ...overrides,
  };
}

type MockPgError = { code?: string; message: string; details?: string } | null;

function createSaveMockSupabase(config: {
  isAdmin: boolean;
  statusCheckResult?: {
    data: { id: string; archived_at?: string | null; archived_by?: string | null } | null;
    error: MockPgError;
  };
  recheckResult?: {
    data: { id: string; archived_at: string | null } | null;
    error: MockPgError;
  };
  updateResult?: {
    data: Record<string, unknown> | null;
    error: MockPgError;
  };
  insertResult?: {
    data: Record<string, unknown> | null;
    error: MockPgError;
  };
  legacyInsertResult?: {
    data: Record<string, unknown> | null;
    error: MockPgError;
  };
  orderItemLinks?: Array<{ order_id: string }>;
  snapshotLinks?: { data: Array<{ order_id: string }> | null; error: MockPgError };
}) {
  let updateCalls = 0;
  let insertCalls = 0;
  let selectCallsOnQuotes = 0;
  let updateUsedArchivedNullFilter = false;
  let lastSelectColumns = "";

  const supabase = {
    from(table: string) {
      if (table === "user_roles") {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({
            data: config.isAdmin ? { role: "admin" } : null,
            error: null,
          }),
        };
        return query;
      }

      if (table === "pricing_settings") {
        return {
          select: () => ({
            maybeSingle: async () => ({ data: { rounding: "10" }, error: null }),
          }),
        };
      }

      if (table === "order_items") {
        return {
          select: () => ({
            eq: async () => ({
              data: config.orderItemLinks ?? [],
              error: null,
            }),
          }),
        };
      }

      if (table === "order_assembly_snapshots") {
        return {
          select: () => ({
            eq: async () =>
              config.snapshotLinks ?? {
                data: [],
                error: null,
              },
          }),
        };
      }

      if (table === "assembly_quotes") {
        return {
          select: (cols: string) => ({
            eq: () => ({
              maybeSingle: async () => {
                selectCallsOnQuotes += 1;
                lastSelectColumns = cols;
                if (selectCallsOnQuotes === 1) {
                  return (
                    config.statusCheckResult ?? {
                      data: { id: QUOTE_A_ID, archived_at: null, archived_by: null },
                      error: null,
                    }
                  );
                }
                return (
                  config.recheckResult ?? {
                    data: { id: QUOTE_A_ID, archived_at: null },
                    error: null,
                  }
                );
              },
            }),
          }),
          update: () => ({
            eq: () => ({
              is: (col: string, val: unknown) => {
                if (col === "archived_at" && val === null) {
                  updateUsedArchivedNullFilter = true;
                }
                return {
                  select: (cols: string) => ({
                    maybeSingle: async () => {
                      updateCalls += 1;
                      lastSelectColumns = cols;
                      return (
                        config.updateResult ?? {
                          data: {
                            id: QUOTE_A_ID,
                            folio: "COT-0101",
                            created_at: "2026-12-16T10:00:00.000Z",
                            archived_at: null,
                            archived_by: null,
                          },
                          error: null,
                        }
                      );
                    },
                  }),
                };
              },
              select: (cols: string) => ({
                single: async () => {
                  updateCalls += 1;
                  lastSelectColumns = cols;
                  return (
                    config.updateResult ?? {
                      data: {
                        id: QUOTE_A_ID,
                        folio: "COT-0101",
                        created_at: "2026-12-16T10:00:00.000Z",
                      },
                      error: null,
                    }
                  );
                },
              }),
            }),
          }),
          insert: () => ({
            select: (cols: string) => ({
              single: async () => {
                insertCalls += 1;
                lastSelectColumns = cols;
                if (insertCalls === 2 && config.legacyInsertResult) {
                  return config.legacyInsertResult;
                }
                return (
                  config.insertResult ?? {
                    data: {
                      id: QUOTE_B_ID,
                      folio: "COT-0102",
                      created_at: "2026-12-17T12:00:00.000Z",
                      archived_at: null,
                      archived_by: null,
                    },
                    error: null,
                  }
                );
              },
            }),
          }),
        };
      }

      throw new Error(`Tabla inesperada en mock: ${table}`);
    },
  };

  return {
    supabase,
    getUpdateCalls: () => updateCalls,
    getInsertCalls: () => insertCalls,
    usedArchivedNullFilter: () => updateUsedArchivedNullFilter,
    getLastSelectColumns: () => lastSelectColumns,
  };
}

describe("Bloque 3.5.4-B · Integridad referencial, llaves compuestas y anti-cascada en Migración 08", () => {
  const migration08Path = resolve(
    process.cwd(),
    "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
  );
  const rawSql = readFileSync(migration08Path, "utf8");
  const sqlCodeOnly = rawSql.replace(/--[^\n]*/g, "");

  test("reemplaza ON DELETE SET NULL y ON DELETE CASCADE por ON DELETE RESTRICT en order_items y order_admin_accounting", () => {
    ok(sqlCodeOnly.includes("ADD CONSTRAINT order_items_assembly_quote_id_fkey"));
    ok(sqlCodeOnly.includes("ADD CONSTRAINT order_items_order_id_fkey"));
    ok(sqlCodeOnly.includes("ADD CONSTRAINT order_admin_accounting_order_id_fkey"));
    strictEqual(/\bON\s+DELETE\s+CASCADE\b/i.test(sqlCodeOnly), false);
    ok(
      /order_items_assembly_quote_id_fkey[\s\S]*?ON\s+UPDATE\s+RESTRICT[\s\S]*?ON\s+DELETE\s+RESTRICT/i.test(
        sqlCodeOnly,
      ),
    );
    ok(
      /order_items_order_id_fkey[\s\S]*?ON\s+UPDATE\s+RESTRICT[\s\S]*?ON\s+DELETE\s+RESTRICT/i.test(
        sqlCodeOnly,
      ),
    );
    ok(
      /order_admin_accounting_order_id_fkey[\s\S]*?ON\s+UPDATE\s+RESTRICT[\s\S]*?ON\s+DELETE\s+RESTRICT/i.test(
        sqlCodeOnly,
      ),
    );
  });

  test("impone coherencia item_type/assembly_quote_id y llave foránea compuesta en order_assembly_snapshots", () => {
    ok(sqlCodeOnly.includes("order_items_assembly_quote_type_coherent"));
    ok(sqlCodeOnly.includes("order_items_id_order_type_quote_unique"));
    ok(sqlCodeOnly.includes("UNIQUE (id, order_id, item_type, assembly_quote_id)"));
    ok(sqlCodeOnly.includes("order_item_type text NOT NULL DEFAULT 'assembly'"));
    ok(
      sqlCodeOnly.includes(
        "order_assembly_snapshots_item_type_assembly CHECK (order_item_type = 'assembly')",
      ),
    );
    ok(sqlCodeOnly.includes("order_assembly_snapshots_order_item_composite_fkey"));
    ok(
      sqlCodeOnly.includes(
        "FOREIGN KEY (order_item_id, order_id, order_item_type, assembly_quote_id)",
      ),
    );
    ok(
      sqlCodeOnly.includes(
        "REFERENCES public.order_items (id, order_id, item_type, assembly_quote_id)",
      ),
    );
    // Preparación referencial para el bloque C sin implementar todavía el versionado completo
    ok(sqlCodeOnly.includes("order_assembly_snapshots_id_order_item_quote_unique"));
    ok(sqlCodeOnly.includes("UNIQUE (id, order_id, order_item_id, assembly_quote_id)"));
    strictEqual(sqlCodeOnly.includes("order_assembly_snapshot_versions"), false);
  });

  test("refuerza triggers en order_items y order_assembly_snapshots y bloquea borrado de cotizaciones en cualquier estado del pedido", () => {
    ok(sqlCodeOnly.includes("trg_order_items_guard_history"));
    ok(sqlCodeOnly.includes("private.guard_order_items_history_protection()"));
    ok(sqlCodeOnly.includes("trg_order_assembly_snapshots_guard"));
    ok(sqlCodeOnly.includes("v_item.order_id IS DISTINCT FROM NEW.order_id"));
    ok(sqlCodeOnly.includes("v_item.item_type IS DISTINCT FROM 'assembly'"));
    ok(sqlCodeOnly.includes("v_item.assembly_quote_id IS DISTINCT FROM NEW.assembly_quote_id"));
    ok(sqlCodeOnly.includes("No se permite reasignar la identidad referencial"));
    // Trigger BEFORE DELETE en assembly_quotes verifica order_items y snapshots sin filtrar por estado
    const deleteGuardMatch = sqlCodeOnly.match(
      /CREATE OR REPLACE FUNCTION private\.guard_assembly_quote_delete\(\)[\s\S]*?\$\$;/,
    );
    ok(deleteGuardMatch);
    ok(deleteGuardMatch[0].includes("FROM public.order_items"));
    ok(deleteGuardMatch[0].includes("FROM public.order_assembly_snapshots"));
    strictEqual(deleteGuardMatch[0].includes("status"), false);
    ok(deleteGuardMatch[0].includes(DELETE_QUOTE_LINKED_ERROR));
  });

  test("compatibiliza archived_by ON DELETE SET NULL con assembly_quotes_archive_coherence y aplica solo lectura a cotizaciones archivadas", () => {
    ok(sqlCodeOnly.includes("assembly_quotes_archive_coherence"));
    ok(sqlCodeOnly.includes("(archived_at IS NULL AND archived_by IS NULL)"));
    ok(sqlCodeOnly.includes("OR archived_at IS NOT NULL"));
    ok(sqlCodeOnly.includes("trg_assembly_quotes_guard_archived_readonly"));
    ok(sqlCodeOnly.includes("BEFORE INSERT OR UPDATE ON public.assembly_quotes"));
    ok(sqlCodeOnly.includes("OLD.archived_by IS NOT NULL"));
    ok(sqlCodeOnly.includes("AND NEW.archived_by IS NULL"));
    ok(sqlCodeOnly.includes("NEW.archived_at IS NOT DISTINCT FROM OLD.archived_at"));
    ok(sqlCodeOnly.includes(ARCHIVED_QUOTE_READONLY_ERROR));
  });

  test("validate_and_prepare_order_lines_v2 exige coincidencia exacta de línea original (order_item_id, order_id, item_type, assembly_quote_id) para cotizaciones archivadas", () => {
    ok(
      sqlCodeOnly.includes(
        "DROP FUNCTION IF EXISTS private.validate_and_prepare_order_lines_v2(jsonb, uuid[]);",
      ),
    );
    ok(sqlCodeOnly.includes("p_existing_order_id uuid DEFAULT NULL"));
    ok(sqlCodeOnly.includes("oi.id = v_item_id"));
    ok(sqlCodeOnly.includes("oi.order_id = p_existing_order_id"));
    ok(sqlCodeOnly.includes("oi.item_type = 'assembly'"));
    ok(sqlCodeOnly.includes("oi.assembly_quote_id = v_quote.id"));
    ok(
      sqlCodeOnly.includes(
        "REVOKE ALL ON FUNCTION private.validate_and_prepare_order_lines_v2(jsonb, uuid) FROM PUBLIC, anon, authenticated;",
      ),
    );
    ok(
      sqlCodeOnly.includes(
        "GRANT EXECUTE ON FUNCTION private.validate_and_prepare_order_lines_v2(jsonb, uuid) TO service_role;",
      ),
    );
  });

  test("update_pending_manual_order_atomic elimina snapshot antes de cambiar item_type o assembly_quote_id para respetar FK compuesta ON UPDATE RESTRICT", () => {
    ok(sqlCodeOnly.includes("v_quote_replaced :="));
    const idxDeleteBeforeUpdate = sqlCodeOnly.indexOf(
      "IF v_existing_item.item_type = 'assembly'\n         AND ((v_line ->> 'item_type') <> 'assembly' OR v_quote_replaced) THEN",
    );
    const idxUpdateOrderItems = sqlCodeOnly.indexOf("UPDATE public.order_items\n      SET");
    ok(idxDeleteBeforeUpdate > 0);
    ok(idxUpdateOrderItems > idxDeleteBeforeUpdate);
  });
});

describe("Bloque 3.5.4-B · Solo lectura en servidor y corrección de saveAssemblyQuote", () => {
  test("bloquea la modificación de una cotización archivada antes de ejecutar UPDATE", async () => {
    const mock = createSaveMockSupabase({
      isAdmin: true,
      statusCheckResult: {
        data: {
          id: QUOTE_A_ID,
          archived_at: "2026-12-16T15:00:00.000Z",
          archived_by: ADMIN_ID,
        },
        error: null,
      },
    });

    await rejects(
      executeSaveAssemblyQuote(
        { userId: ADMIN_ID, supabase: mock.supabase },
        makeValidQuoteInput({ id: QUOTE_A_ID, gain_percent: 30 }),
      ),
      (err: unknown) => err instanceof Error && err.message === ARCHIVED_QUOTE_READONLY_ERROR,
    );
    strictEqual(mock.getUpdateCalls(), 0);
  });

  test("bloquea edición si la cotización fue archivada concurrentemente entre lectura y UPDATE", async () => {
    const mock = createSaveMockSupabase({
      isAdmin: true,
      statusCheckResult: {
        data: { id: QUOTE_A_ID, archived_at: null, archived_by: null },
        error: null,
      },
      updateResult: { data: null, error: null },
      recheckResult: {
        data: { id: QUOTE_A_ID, archived_at: "2026-12-17T08:00:00.000Z" },
        error: null,
      },
    });

    await rejects(
      executeSaveAssemblyQuote(
        { userId: ADMIN_ID, supabase: mock.supabase },
        makeValidQuoteInput({ id: QUOTE_A_ID }),
      ),
      (err: unknown) => err instanceof Error && err.message === ARCHIVED_QUOTE_READONLY_ERROR,
    );
    strictEqual(mock.usedArchivedNullFilter(), true);
    strictEqual(mock.getUpdateCalls(), 1);
  });

  test("traduce error 42501 del trigger de solo lectura al mensaje controlado", async () => {
    strictEqual(
      isArchivedQuoteReadonlyError({
        code: "42501",
        message: "Esta cotización está archivada y se encuentra en modo de solo lectura.",
      }),
      true,
    );

    const mock = createSaveMockSupabase({
      isAdmin: true,
      updateResult: {
        data: null,
        error: {
          code: "42501",
          message: "Esta cotización está archivada y se encuentra en modo de solo lectura.",
        },
      },
    });

    await rejects(
      executeSaveAssemblyQuote(
        { userId: ADMIN_ID, supabase: mock.supabase },
        makeValidQuoteInput({ id: QUOTE_A_ID }),
      ),
      (err: unknown) => err instanceof Error && err.message === ARCHIVED_QUOTE_READONLY_ERROR,
    );
  });

  test("fail-closed: si falla la verificación previa de estado de archivo no intenta UPDATE", async () => {
    const mock = createSaveMockSupabase({
      isAdmin: true,
      statusCheckResult: {
        data: null,
        error: { code: "08006", message: "connection failure" },
      },
    });

    await rejects(
      executeSaveAssemblyQuote(
        { userId: ADMIN_ID, supabase: mock.supabase },
        makeValidQuoteInput({ id: QUOTE_A_ID }),
      ),
      /verificar el estado actual/i,
    );
    strictEqual(mock.getUpdateCalls(), 0);
  });

  test("devuelve archived_at y archived_by reales desde BD (jamás forzados a null) y agrega vínculos de snapshots", async () => {
    const mock = createSaveMockSupabase({
      isAdmin: true,
      updateResult: {
        data: {
          id: QUOTE_A_ID,
          folio: "COT-0101",
          created_at: "2026-12-16T10:00:00.000Z",
          archived_at: "2026-12-17T01:02:03.000Z",
          archived_by: ADMIN_ID,
        },
        error: null,
      },
      orderItemLinks: [{ order_id: ORDER_1_ID }],
      snapshotLinks: {
        data: [{ order_id: ORDER_1_ID }, { order_id: ORDER_2_ID }],
        error: null,
      },
    });

    const saved = await executeSaveAssemblyQuote(
      { userId: ADMIN_ID, supabase: mock.supabase },
      makeValidQuoteInput({ id: QUOTE_A_ID }),
    );

    strictEqual(saved.archived_at, "2026-12-17T01:02:03.000Z");
    strictEqual(saved.archived_by, ADMIN_ID);
    strictEqual(saved.linked_orders_count, 2);
    ok(mock.getLastSelectColumns().includes("archived_at"));
    ok(mock.getLastSelectColumns().includes("archived_by"));
  });

  test("Guardar como nueva cotización (sin id) crea una cotización nueva activa y degrada limpio si faltan columnas de archivo", async () => {
    const postMigration = createSaveMockSupabase({
      isAdmin: true,
      insertResult: {
        data: {
          id: QUOTE_B_ID,
          folio: "COT-0200",
          created_at: "2026-12-17T12:00:00.000Z",
          archived_at: null,
          archived_by: null,
        },
        error: null,
      },
    });

    const created = await executeSaveAssemblyQuote(
      { userId: ADMIN_ID, supabase: postMigration.supabase },
      makeValidQuoteInput(),
    );
    strictEqual(created.id, QUOTE_B_ID);
    strictEqual(created.folio, "COT-0200");
    strictEqual(created.archived_at, null);
    strictEqual(created.linked_orders_count, 0);
    strictEqual(postMigration.getInsertCalls(), 1);

    const preMigration = createSaveMockSupabase({
      isAdmin: true,
      insertResult: {
        data: null,
        error: { code: "42703", message: 'column "archived_at" does not exist' },
      },
      legacyInsertResult: {
        data: {
          id: QUOTE_B_ID,
          folio: "COT-0201",
          created_at: "2026-12-17T12:05:00.000Z",
        },
        error: null,
      },
    });

    const createdLegacy = await executeSaveAssemblyQuote(
      { userId: ADMIN_ID, supabase: preMigration.supabase },
      makeValidQuoteInput(),
    );
    strictEqual(createdLegacy.folio, "COT-0201");
    strictEqual(createdLegacy.archived_at, null);
    strictEqual(preMigration.getInsertCalls(), 2);
  });

  test("rechaza usuarios anónimos o sin permisos de administrador", async () => {
    const anonMock = createSaveMockSupabase({ isAdmin: false });
    await rejects(
      executeSaveAssemblyQuote(
        { userId: null, supabase: anonMock.supabase },
        makeValidQuoteInput(),
      ),
      /Unauthorized/,
    );

    const nonAdminMock = createSaveMockSupabase({ isAdmin: false });
    await rejects(
      executeSaveAssemblyQuote(
        { userId: "customer-1", supabase: nonAdminMock.supabase },
        makeValidQuoteInput(),
      ),
      /Forbidden/,
    );
    strictEqual(nonAdminMock.getInsertCalls(), 0);
    strictEqual(nonAdminMock.getUpdateCalls(), 0);
  });
});

describe("Bloque 3.5.4-B · Validación exacta de identidad para cotizaciones archivadas en pedidos", () => {
  const existingItems: ComparableExistingOrderItem[] = [
    {
      id: ITEM_1_ID,
      item_type: "assembly",
      assembly_quote_id: QUOTE_A_ID,
      qty: 1,
      unit_price: 22000,
      discount_amount: 0,
    },
    {
      id: ITEM_2_ID,
      item_type: "product",
      assembly_quote_id: null,
      qty: 1,
      unit_price: 3000,
      discount_amount: 0,
    },
    {
      id: ITEM_3_ID,
      item_type: "assembly",
      assembly_quote_id: QUOTE_B_ID,
      qty: 1,
      unit_price: 18000,
      discount_amount: 0,
    },
  ];

  const allowedMap = buildAllowedArchivedLineQuoteMap(existingItems);

  test("permite conservar una cotización archivada exclusivamente en su línea original exacta", () => {
    strictEqual(allowedMap.size, 2);
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: ITEM_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        allowedMap,
      ),
      true,
    );
  });

  test("impide incorporar una cotización archivada en pedidos nuevos, nuevas líneas o líneas distintas", () => {
    // Pedido nuevo (mapa vacío o indefinido)
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: null, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        undefined,
      ),
      false,
    );
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: ITEM_1_ID, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        new Map(),
      ),
      false,
    );

    // Nueva línea en el MISMO pedido pendiente reutilizando una cotización archivada ya presente en otra línea
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: null, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        allowedMap,
      ),
      false,
    );

    // Conversión de línea de producto existente a cotización archivada
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: ITEM_2_ID, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        allowedMap,
      ),
      false,
    );

    // Reasignación de otra línea de ensamble existente (ITEM_3 tenía QUOTE_B) hacia QUOTE_A archivada
    strictEqual(
      isArchivedQuoteAllowedOnLine(
        { id: ITEM_3_ID, item_type: "assembly", assembly_quote_id: QUOTE_A_ID },
        allowedMap,
      ),
      false,
    );

    ok(formatArchivedQuoteForbiddenInOrderError("COT-0099").includes("COT-0099"));
    ok(formatArchivedQuoteForbiddenInOrderError("COT-0099").includes("línea original"));
  });
});

describe("Bloque 3.5.4-B · Cableado en servidor, UI, tipos y sonda de Migración 08", () => {
  const assemblyFnSrc = readFileSync(resolve("src/lib/assembly.functions.ts"), "utf8");
  const ordersFnSrc = readFileSync(resolve("src/lib/orders.functions.ts"), "utf8");
  const assembliesPanelSrc = readFileSync(
    resolve("src/components/admin/AssembliesPanel.tsx"),
    "utf8",
  );
  const manualDialogSrc = readFileSync(
    resolve("src/components/admin/ManualOrderDialog.tsx"),
    "utf8",
  );
  const supabaseTypesSrc = readFileSync(resolve("src/integrations/supabase/types.ts"), "utf8");

  test("assembly.functions.ts delega en executeSaveAssemblyQuote y ya no devuelve archived_at: null fijo", () => {
    ok(assemblyFnSrc.includes("executeSaveAssemblyQuote"));
    strictEqual(assemblyFnSrc.includes("archived_at: null"), false);
    ok(assemblyFnSrc.includes('from("order_assembly_snapshots")'));
  });

  test("orders.functions.ts valida identidad exacta de líneas archivadas y rechaza IDs de línea duplicados", () => {
    ok(ordersFnSrc.includes("buildAllowedArchivedLineQuoteMap"));
    ok(ordersFnSrc.includes("isArchivedQuoteAllowedOnLine"));
    ok(ordersFnSrc.includes("Identificador de línea duplicado"));
    strictEqual(ordersFnSrc.includes("allowedArchivedQuoteIds"), false);
  });

  test("AssembliesPanel.tsx aplica modo solo lectura completo en cotizaciones archivadas con soporte claro/oscuro y conserva duplicación y restauración", () => {
    ok(assembliesPanelSrc.includes("Modo de solo lectura · Cotización archivada"));
    ok(assembliesPanelSrc.includes("if (isEditingArchivedQuote) return;"));
    ok(
      assembliesPanelSrc.includes("disabled={!valid || save.isPending || isEditingArchivedQuote}"),
    );
    ok(assembliesPanelSrc.includes("disabled={isEditingArchivedQuote}"));
    ok(assembliesPanelSrc.includes("readOnly={isEditingArchivedQuote}"));
    ok(assembliesPanelSrc.includes("Guardar como nueva cotización"));
    ok(assembliesPanelSrc.includes("Restaurar"));
    ok(assembliesPanelSrc.includes("border-amber-300 bg-amber-50"));
    ok(
      assembliesPanelSrc.includes(
        "dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100",
      ),
    );
  });

  test("ManualOrderDialog.tsx, sonda de Migración 08 y types.ts están alineados con el esquema endurecido", () => {
    ok(manualDialogSrc.includes("buildAllowedArchivedLineQuoteMap"));
    ok(manualDialogSrc.includes("isArchivedQuoteAllowedOnLine"));
    ok(MIGRATION_08_SNAPSHOT_PROBE_COLUMNS.includes("order_item_type"));
    ok(supabaseTypesSrc.includes("order_item_type: string;"));
    ok(supabaseTypesSrc.includes("order_assembly_snapshots_order_item_composite_fkey"));
  });
});
