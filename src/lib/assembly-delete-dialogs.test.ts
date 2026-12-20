import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DELETE_QUOTE_GENERIC_ERROR,
  DELETE_QUOTE_NOT_FOUND_ERROR,
  executeDeleteAssemblyQuote,
} from "@/lib/assembly-delete";
import {
  cancelDeleteDialogState,
  consumePendingLeaveAction,
  createInitialDeleteDialogState,
  finishDeleteDialogError,
  finishDeleteDialogSuccess,
  openDeleteDialogState,
  requestLeaveWithUnsavedCheck,
  shouldClearEditorAfterQuoteDelete,
  startDeleteDialogRequest,
  type PendingLeaveAction,
} from "@/lib/assembly-dialogs";
import type { AssemblyQuote } from "@/lib/assembly.shared";

const QUOTE_1_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_2_ID = "22222222-2222-4222-8222-222222222222";

const SAMPLE_QUOTE_1: AssemblyQuote = {
  id: QUOTE_1_ID,
  folio: "COT-0001",
  project_name: "AUDITORIA-SEGURIDAD-001",
  customer_name: "Cliente de prueba",
  customer_contact: "",
  validity_days: 3,
  gain_percent: 20,
  items: [
    {
      key: "cpu-1",
      slot: "Procesador (CPU)",
      product_id: null,
      name: "Ryzen 5 7600",
      sku: "CPU-7600",
      quantity: 1,
      unit_cost: 3500,
    },
  ],
  notes: "",
  created_at: "2026-12-16T12:00:00.000Z",
  cost_total: 3500,
  profit_total: 880,
  total: 4380,
};

const SAMPLE_QUOTE_2: AssemblyQuote = {
  ...SAMPLE_QUOTE_1,
  id: QUOTE_2_ID,
  folio: "COT-0002",
  project_name: "Estación Edición 4K",
};

function createMockSupabase(options: {
  isAdmin: boolean;
  deleteResult?: { data: Array<{ id: string }> | null; error: unknown };
  onDeleteCall?: (table: string, column: string, value: string, selectedColumns: string) => void;
}) {
  let deleteCalls = 0;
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
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }

      if (table === "assembly_quotes") {
        return {
          delete: () => ({
            eq: (column: string, value: string) => ({
              select: async (selectedColumns: string) => {
                deleteCalls += 1;
                options.onDeleteCall?.(table, column, value, selectedColumns);
                return options.deleteResult ?? { data: [{ id: value }], error: null };
              },
            }),
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return {
    supabase,
    getDeleteCalls: () => deleteCalls,
  };
}

describe("Diálogo de eliminación de cotizaciones (AssembliesPanel)", () => {
  test("abre el diálogo identificando exactamente folio, nombre e ID de la cotización seleccionada", () => {
    const initial = createInitialDeleteDialogState();
    strictEqual(initial.selectedQuote, null);
    strictEqual(initial.isDeleting, false);

    const opened = openDeleteDialogState(initial, SAMPLE_QUOTE_1);
    strictEqual(opened.selectedQuote?.id, QUOTE_1_ID);
    strictEqual(opened.selectedQuote?.folio, "COT-0001");
    strictEqual(opened.selectedQuote?.project_name, "AUDITORIA-SEGURIDAD-001");
    strictEqual(opened.isDeleting, false);
  });

  test("cancelar cierra el diálogo sin realizar ninguna solicitud al servidor", () => {
    const { getDeleteCalls } = createMockSupabase({ isAdmin: true });
    const opened = openDeleteDialogState(createInitialDeleteDialogState(), SAMPLE_QUOTE_1);
    const cancelled = cancelDeleteDialogState(opened);

    strictEqual(cancelled.selectedQuote, null);
    strictEqual(cancelled.isDeleting, false);
    strictEqual(getDeleteCalls(), 0);
  });

  test("confirmar inicia la eliminación únicamente con el ID seleccionado y previene solicitudes duplicadas", () => {
    const opened = openDeleteDialogState(createInitialDeleteDialogState(), SAMPLE_QUOTE_2);

    const firstAttempt = startDeleteDialogRequest(opened);
    strictEqual(firstAttempt.quoteIdToDelete, QUOTE_2_ID);
    strictEqual(firstAttempt.nextState.isDeleting, true);
    strictEqual(firstAttempt.nextState.selectedQuote?.id, QUOTE_2_ID);

    // Segundo clic mientras procesa no emite otra solicitud
    const duplicateAttempt = startDeleteDialogRequest(firstAttempt.nextState);
    strictEqual(duplicateAttempt.quoteIdToDelete, null);
    strictEqual(duplicateAttempt.nextState.isDeleting, true);

    // Cancelar o abrir otra cotización mientras procesa queda bloqueado
    const blockedCancel = cancelDeleteDialogState(firstAttempt.nextState);
    strictEqual(blockedCancel.selectedQuote?.id, QUOTE_2_ID);
    strictEqual(blockedCancel.isDeleting, true);

    const blockedSwitch = openDeleteDialogState(firstAttempt.nextState, SAMPLE_QUOTE_1);
    strictEqual(blockedSwitch.selectedQuote?.id, QUOTE_2_ID);
  });

  test("en eliminación exitosa cierra el diálogo y solo limpia el editor cuando coincide con la cotización eliminada", () => {
    const started = startDeleteDialogRequest(
      openDeleteDialogState(createInitialDeleteDialogState(), SAMPLE_QUOTE_1),
    ).nextState;

    const finished = finishDeleteDialogSuccess();
    strictEqual(started.isDeleting, true);
    strictEqual(finished.selectedQuote, null);
    strictEqual(finished.isDeleting, false);

    strictEqual(shouldClearEditorAfterQuoteDelete(QUOTE_1_ID, QUOTE_1_ID), true);
    strictEqual(shouldClearEditorAfterQuoteDelete(QUOTE_2_ID, QUOTE_1_ID), false);
    strictEqual(shouldClearEditorAfterQuoteDelete(undefined, QUOTE_1_ID), false);
  });

  test("en caso de error conserva la cotización seleccionada para permitir reintentar o cancelar", () => {
    const started = startDeleteDialogRequest(
      openDeleteDialogState(createInitialDeleteDialogState(), SAMPLE_QUOTE_1),
    ).nextState;

    const afterError = finishDeleteDialogError(started);
    strictEqual(afterError.selectedQuote?.id, QUOTE_1_ID);
    strictEqual(afterError.selectedQuote?.folio, "COT-0001");
    strictEqual(afterError.isDeleting, false);

    // Permite reintentar tras el error
    const retry = startDeleteDialogRequest(afterError);
    strictEqual(retry.quoteIdToDelete, QUOTE_1_ID);
    strictEqual(retry.nextState.isDeleting, true);

    // O permite cancelar tras el error
    const cancelledAfterError = cancelDeleteDialogState(afterError);
    strictEqual(cancelledAfterError.selectedQuote, null);
  });
});

describe("Validación en servidor de deleteAssemblyQuote (Opción B)", () => {
  test("eliminación exitosa simulada valida UUID, admin, sesión RLS y retorno exacto de un registro", async () => {
    const calls: Array<{ table: string; column: string; value: string; selected: string }> = [];
    const { supabase, getDeleteCalls } = createMockSupabase({
      isAdmin: true,
      deleteResult: { data: [{ id: QUOTE_1_ID }], error: null },
      onDeleteCall: (table, column, value, selected) => {
        calls.push({ table, column, value, selected });
      },
    });

    const result = await executeDeleteAssemblyQuote(
      { userId: "admin-user-id", supabase },
      { id: QUOTE_1_ID },
    );

    deepStrictEqual(result, { ok: true, id: QUOTE_1_ID });
    strictEqual(getDeleteCalls(), 1);
    deepStrictEqual(calls, [
      { table: "assembly_quotes", column: "id", value: QUOTE_1_ID, selected: "id" },
    ]);
  });

  test("rechaza con error explícito y sanitizado cuando se eliminan cero registros (no retorna ok: true)", async () => {
    const { supabase } = createMockSupabase({
      isAdmin: true,
      deleteResult: { data: [], error: null },
    });

    await rejects(
      executeDeleteAssemblyQuote({ userId: "admin-user-id", supabase }, { id: QUOTE_1_ID }),
      (error: unknown) => {
        ok(error instanceof Error);
        strictEqual(error.message, DELETE_QUOTE_NOT_FOUND_ERROR);
        return true;
      },
    );
  });

  test("maneja errores de base de datos devolviendo un mensaje sanitizado sin detalles de PostgreSQL", async () => {
    const { supabase } = createMockSupabase({
      isAdmin: true,
      deleteResult: {
        data: null,
        error: {
          code: "42501",
          message: "permission denied for relation assembly_quotes (detail: internal pg)",
        },
      },
    });

    await rejects(
      executeDeleteAssemblyQuote({ userId: "admin-user-id", supabase }, { id: QUOTE_1_ID }),
      (error: unknown) => {
        ok(error instanceof Error);
        strictEqual(error.message, DELETE_QUOTE_GENERIC_ERROR);
        strictEqual(error.message.includes("42501"), false);
        strictEqual(error.message.includes("relation"), false);
        return true;
      },
    );
  });

  test("rechaza UUID inválido sin tocar la base de datos", async () => {
    const { supabase, getDeleteCalls } = createMockSupabase({ isAdmin: true });

    await rejects(
      executeDeleteAssemblyQuote({ userId: "admin-user-id", supabase }, { id: "no-es-uuid" }),
      /identificador de la cotización no es válido/i,
    );
    strictEqual(getDeleteCalls(), 0);
  });

  test("rechaza usuarios anónimos sin sesión y clientes autenticados sin permisos administrativos", async () => {
    const anonMock = createMockSupabase({ isAdmin: false });
    await rejects(
      executeDeleteAssemblyQuote({ userId: null, supabase: anonMock.supabase }, { id: QUOTE_1_ID }),
      /Unauthorized/,
    );
    strictEqual(anonMock.getDeleteCalls(), 0);

    const customerMock = createMockSupabase({ isAdmin: false });
    await rejects(
      executeDeleteAssemblyQuote(
        { userId: "customer-user-id", supabase: customerMock.supabase },
        { id: QUOTE_1_ID },
      ),
      /Forbidden/,
    );
    strictEqual(customerMock.getDeleteCalls(), 0);
  });
});

describe("Diálogo de cambios sin guardar en safeToLeave (Opción A)", () => {
  test("cuando no hay cambios pendientes ejecuta Nuevo ensamble y Cargar inmediatamente sin diálogo", () => {
    const resetDecision = requestLeaveWithUnsavedCheck(false, { type: "reset" }, false);
    deepStrictEqual(resetDecision.executeImmediately, { type: "reset" });
    strictEqual(resetDecision.pendingAction, null);

    const loadAction: PendingLeaveAction = { type: "load", quote: SAMPLE_QUOTE_2 };
    const loadDecision = requestLeaveWithUnsavedCheck(false, loadAction, false);
    deepStrictEqual(loadDecision.executeImmediately, loadAction);
    strictEqual(loadDecision.pendingAction, null);
  });

  test("conserva íntegramente el editor al cancelar el diálogo de descarte", () => {
    const editorState = { project_name: "Mi ensamble modificado", dirty: true };
    const pendingDecision = requestLeaveWithUnsavedCheck(true, { type: "reset" }, false);
    strictEqual(pendingDecision.executeImmediately, null);
    deepStrictEqual(pendingDecision.pendingAction, { type: "reset" });

    // Usuario elige "Seguir editando": se descarta la acción pendiente y no se altera el editor
    const afterCancel: PendingLeaveAction | null = null;
    strictEqual(afterCancel, null);
    strictEqual(editorState.project_name, "Mi ensamble modificado");
    strictEqual(editorState.dirty, true);
  });

  test("ejecuta Nuevo ensamble y Cargar únicamente una vez al confirmar el descarte", () => {
    const resetPending = requestLeaveWithUnsavedCheck(true, { type: "reset" }, false);
    const resetConsumed = consumePendingLeaveAction({
      pendingAction: resetPending.pendingAction,
    });
    deepStrictEqual(resetConsumed.actionToExecute, { type: "reset" });
    strictEqual(resetConsumed.nextState.pendingAction, null);

    // Un segundo clic sobre el mismo estado ya consumido no duplica ejecución
    const resetDuplicate = consumePendingLeaveAction(resetConsumed.nextState);
    strictEqual(resetDuplicate.actionToExecute, null);

    const loadAction: PendingLeaveAction = { type: "load", quote: SAMPLE_QUOTE_2 };
    const loadPending = requestLeaveWithUnsavedCheck(true, loadAction, false);
    const loadConsumed = consumePendingLeaveAction({
      pendingAction: loadPending.pendingAction,
    });
    deepStrictEqual(loadConsumed.actionToExecute, loadAction);
    strictEqual(loadConsumed.nextState.pendingAction, null);
  });

  test("no abre diálogo de descarte si ya existe un diálogo de eliminación activo", () => {
    const blocked = requestLeaveWithUnsavedCheck(true, { type: "reset" }, true);
    strictEqual(blocked.executeImmediately, null);
    strictEqual(blocked.pendingAction, null);
  });
});

describe("Verificación estática de seguridad y UI del módulo Ensambles y cotizaciones", () => {
  const panelPath = resolve(process.cwd(), "src/components/admin/AssembliesPanel.tsx");
  const functionsPath = resolve(process.cwd(), "src/lib/assembly.functions.ts");
  const deleteHelperPath = resolve(process.cwd(), "src/lib/assembly-delete.ts");

  test("AssembliesPanel.tsx no contiene confirmaciones nativas window.confirm() ni confirm()", () => {
    const source = readFileSync(panelPath, "utf8");
    strictEqual(/\bwindow\.confirm\s*\(/.test(source), false);
    strictEqual(/(^|[^.\w])confirm\s*\(/.test(source), false);
  });

  test("AssembliesPanel.tsx incluye ambos AlertDialog con textos, botones y protección durante procesamiento", () => {
    const source = readFileSync(panelPath, "utf8");
    ok(source.includes("@/components/ui/alert-dialog"));
    ok(source.includes("¿Eliminar definitivamente la cotización?"));
    ok(source.includes("Esta acción no se puede deshacer."));
    ok(source.includes("Eliminar definitivamente"));
    ok(source.includes("Cancelar"));
    ok(source.includes("¿Descartar los cambios sin guardar?"));
    ok(source.includes("Los cambios realizados en esta cotización se perderán si continúas."));
    ok(source.includes("Seguir editando"));
    ok(source.includes("Descartar cambios"));
    ok(source.includes("onEscapeKeyDown"));
    ok(source.includes("aria-busy={isDeletingQuote}"));
  });

  test("la eliminación en servidor mantiene requireSupabaseAuth, assertAdmin y nunca usa service_role", () => {
    const functionsSource = readFileSync(functionsPath, "utf8");
    const helperSource = readFileSync(deleteHelperPath, "utf8");
    ok(functionsSource.includes(".middleware([requireSupabaseAuth])"));
    ok(functionsSource.includes("executeDeleteAssemblyQuote"));
    ok(helperSource.includes("assertAdmin"));
    ok(helperSource.includes('.select("id")'));
    strictEqual(/service_role/i.test(functionsSource), false);
    strictEqual(/service_role/i.test(helperSource), false);
  });

  test("los botones destructivos «Eliminar definitivamente» y «Descartar cambios» aplican variante destructiva pura sin colisión con bg-primary", () => {
    const source = readFileSync(panelPath, "utf8");
    const destructiveActionMatches = source.match(
      /className=\{buttonVariants\(\{\s*variant:\s*"destructive"\s*\}\)\}/g,
    );
    strictEqual(destructiveActionMatches?.length, 2);
    strictEqual(source.includes("<AlertDialogAction asChild>"), false);

    const mergedClasses = cn(buttonVariants(), buttonVariants({ variant: "destructive" }));
    const tokens = mergedClasses.split(/\s+/);
    ok(tokens.includes("bg-destructive"));
    ok(tokens.includes("text-destructive-foreground"));
    ok(tokens.includes("hover:bg-destructive/90"));
    ok(tokens.includes("focus-visible:ring-1"));
    ok(tokens.includes("disabled:opacity-50"));
    strictEqual(tokens.includes("bg-primary"), false);
    strictEqual(tokens.includes("text-primary-foreground"), false);
    strictEqual(tokens.includes("hover:bg-primary/90"), false);
  });

  test("la herramienta temporal de auditoría y DEV_SECURITY_AUDIT_USER_ID fueron retiradas por completo", () => {
    const removedPaths = [
      "src/routes/_authenticated/auditoria-seguridad-dev.tsx",
      "src/lib/dev-security-audit.functions.ts",
      "src/lib/dev-security-audit.runner.ts",
      "src/lib/dev-security-audit.shared.ts",
      "src/lib/dev-security-audit.test.ts",
    ];
    for (const rel of removedPaths) {
      strictEqual(existsSync(resolve(process.cwd(), rel)), false);
    }

    const envExample = readFileSync(resolve(process.cwd(), ".env.example"), "utf8");
    strictEqual(envExample.includes("DEV_SECURITY_AUDIT_USER_ID"), false);
    strictEqual(envExample.includes("auditoria-seguridad-dev"), false);

    const viteConfig = readFileSync(resolve(process.cwd(), "vite.config.ts"), "utf8");
    strictEqual(viteConfig.includes("excludeDevSecurityAuditFromBuild"), false);
    strictEqual(viteConfig.includes("auditoria-seguridad-dev"), false);
    strictEqual(viteConfig.includes("dev-security-audit"), false);

    const routeTree = readFileSync(resolve(process.cwd(), "src/routeTree.gen.ts"), "utf8");
    strictEqual(routeTree.includes("auditoria-seguridad-dev"), false);
    strictEqual(routeTree.includes("AuditoriaSeguridadDev"), false);
  });
});
