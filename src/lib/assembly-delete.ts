import { z } from "zod";
import { assertAdmin } from "@/lib/admin.shared";
import { quoteInputSchema, type AssemblyQuote } from "@/lib/assembly.shared";
import { assemblyTotals, DEFAULT_ROUNDING, type RoundingMode } from "@/lib/pricing";

export const deleteAssemblyQuoteInputSchema = z.object({
  id: z.string().uuid("ID de cotización inválido."),
});

export const archiveAssemblyQuoteInputSchema = z.object({
  id: z.string().uuid("ID de cotización inválido."),
});

export interface DeleteAssemblyQuoteContext {
  userId?: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
}

export const DELETE_QUOTE_GENERIC_ERROR = "No pudimos eliminar la cotización. Intenta nuevamente.";
export const DELETE_QUOTE_NOT_FOUND_ERROR =
  "No se encontró la cotización seleccionada o ya fue eliminada.";
export const DELETE_QUOTE_LINKED_ERROR =
  "Esta cotización está vinculada a uno o más pedidos y no puede eliminarse definitivamente. Puedes archivarla para conservar su historial.";

export const ARCHIVE_QUOTE_GENERIC_ERROR =
  "No pudimos actualizar el estado de archivo de la cotización. Intenta nuevamente.";
export const ARCHIVE_QUOTE_NOT_FOUND_ERROR =
  "No se encontró la cotización seleccionada.";
export const ARCHIVE_MIGRATION_PENDING_ERROR =
  "El archivado de cotizaciones requiere aplicar la migración SQL 08 en Supabase antes de usarse.";
export const ARCHIVED_QUOTE_READONLY_ERROR =
  "Esta cotización está archivada y se encuentra en modo de solo lectura. Restáurala o guárdala como una nueva cotización para editarla.";

type PgLikeError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
};

export function isMissingArchiveColumnError(error: PgLikeError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42703" || error.code === "PGRST204") return true;
  const msg = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return msg.includes("archived_at") || msg.includes("archived_by");
}

export function isArchivedQuoteReadonlyError(error: PgLikeError | null | undefined): boolean {
  if (!error) return false;
  const msg = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return (
    msg.includes("modo de solo lectura") ||
    (error.code === "42501" && msg.includes("archivada"))
  );
}

function isForeignKeyOrLinkedQuoteError(error: PgLikeError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "23503") return true;
  const msg = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return (
    msg.includes("order_items_assembly_quote_id_fkey") ||
    msg.includes("order_assembly_snapshots") ||
    msg.includes("order_assembly_snapshot_history") ||
    msg.includes("order_assembly_snapshot_events") ||
    msg.includes("vinculada a uno o más pedidos")
  );
}

function isMissingSnapshotTableError(error: PgLikeError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return (
    msg.includes("order_assembly_snapshots") ||
    msg.includes("order_assembly_snapshot_history") ||
    msg.includes("order_assembly_snapshot_events")
  );
}

export async function executeSaveAssemblyQuote(
  context: DeleteAssemblyQuoteContext,
  input: unknown,
): Promise<AssemblyQuote> {
  const parsed = quoteInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Revisa los datos de la cotización");
  }

  if (!context.userId || typeof context.userId !== "string") {
    throw new Error("Unauthorized");
  }

  await assertAdmin({
    userId: context.userId,
    supabase: context.supabase,
  });

  const { id, ...draft } = parsed.data;

  const settings = await context.supabase
    .from("pricing_settings")
    .select("rounding")
    .maybeSingle();
  if (settings.error) {
    throw new Error("No pudimos cargar el redondeo de precios. Intenta nuevamente.");
  }

  const rounding = (settings.data?.rounding ?? DEFAULT_ROUNDING) as RoundingMode;
  const totals = assemblyTotals(draft.items, draft.gain_percent, rounding);
  const values = {
    ...draft,
    cost_total: totals.cost,
    profit_total: totals.gain,
    total: totals.total,
  };

  let savedRow: Record<string, unknown> | null = null;

  if (id) {
    // 1. Verificar estado de archivo en modo fail-closed antes de permitir UPDATE.
    let archiveColumnsAvailable = true;
    const statusCheck = await context.supabase
      .from("assembly_quotes")
      .select("id,archived_at,archived_by")
      .eq("id", id)
      .maybeSingle();

    if (statusCheck.error) {
      if (isMissingArchiveColumnError(statusCheck.error)) {
        archiveColumnsAvailable = false;
        const legacyCheck = await context.supabase
          .from("assembly_quotes")
          .select("id")
          .eq("id", id)
          .maybeSingle();
        if (legacyCheck.error) {
          throw new Error(
            "No pudimos verificar el estado actual de la cotización. Intenta nuevamente.",
          );
        }
        if (!legacyCheck.data) {
          throw new Error(ARCHIVE_QUOTE_NOT_FOUND_ERROR);
        }
      } else {
        throw new Error(
          "No pudimos verificar el estado actual de la cotización. Intenta nuevamente.",
        );
      }
    } else {
      if (!statusCheck.data) {
        throw new Error(ARCHIVE_QUOTE_NOT_FOUND_ERROR);
      }
      if (statusCheck.data.archived_at != null) {
        throw new Error(ARCHIVED_QUOTE_READONLY_ERROR);
      }
    }

    // 2. Ejecutar UPDATE exigiendo `archived_at IS NULL` (cuando existe la columna) y
    //    leyendo los valores reales devueltos por PostgreSQL (nunca `archived_at: null` fijo).
    const updateRes = archiveColumnsAvailable
      ? await context.supabase
          .from("assembly_quotes")
          .update(values)
          .eq("id", id)
          .is("archived_at", null)
          .select("id,folio,created_at,archived_at,archived_by")
          .maybeSingle()
      : await context.supabase
          .from("assembly_quotes")
          .update(values)
          .eq("id", id)
          .select("id,folio,created_at")
          .single();

    if (updateRes.error) {
      if (isArchivedQuoteReadonlyError(updateRes.error)) {
        throw new Error(ARCHIVED_QUOTE_READONLY_ERROR);
      }
      throw new Error(
        "No pudimos guardar la cotización. Tus datos permanecen en el formulario; intenta nuevamente.",
      );
    }

    if (!updateRes.data) {
      // Si la fila dejó de cumplir `archived_at IS NULL` por archivado concurrente, informar modo solo lectura.
      if (archiveColumnsAvailable) {
        const recheck = await context.supabase
          .from("assembly_quotes")
          .select("id,archived_at")
          .eq("id", id)
          .maybeSingle();
        if (recheck.data?.archived_at != null) {
          throw new Error(ARCHIVED_QUOTE_READONLY_ERROR);
        }
      }
      throw new Error(ARCHIVE_QUOTE_NOT_FOUND_ERROR);
    }

    savedRow = updateRes.data as Record<string, unknown>;
  } else {
    // Guardar como nueva cotización (sin `id`): crea un UUID y folio nuevo leyendo el estado real de BD.
    const insertWithArchive = await context.supabase
      .from("assembly_quotes")
      .insert({ ...values, created_by: context.userId })
      .select("id,folio,created_at,archived_at,archived_by")
      .single();

    if (insertWithArchive.error && isMissingArchiveColumnError(insertWithArchive.error)) {
      const insertLegacy = await context.supabase
        .from("assembly_quotes")
        .insert({ ...values, created_by: context.userId })
        .select("id,folio,created_at")
        .single();
      if (insertLegacy.error || !insertLegacy.data) {
        throw new Error(
          "No pudimos guardar la cotización. Tus datos permanecen en el formulario; intenta nuevamente.",
        );
      }
      savedRow = insertLegacy.data as Record<string, unknown>;
    } else if (insertWithArchive.error || !insertWithArchive.data) {
      throw new Error(
        "No pudimos guardar la cotización. Tus datos permanecen en el formulario; intenta nuevamente.",
      );
    } else {
      savedRow = insertWithArchive.data as Record<string, unknown>;
    }
  }

  let linkedOrdersCount = 0;
  if (id) {
    const linkedOrderIds = new Set<string>();
    const { data: linkedRows } = await context.supabase
      .from("order_items")
      .select("order_id")
      .eq("assembly_quote_id", id);
    if (Array.isArray(linkedRows)) {
      for (const row of linkedRows) {
        if (row?.order_id) linkedOrderIds.add(String(row.order_id));
      }
    }

    const snapLinks = await context.supabase
      .from("order_assembly_snapshots")
      .select("order_id")
      .eq("assembly_quote_id", id);
    if (!snapLinks.error && Array.isArray(snapLinks.data)) {
      for (const row of snapLinks.data) {
        if (row?.order_id) linkedOrderIds.add(String(row.order_id));
      }
    } else if (snapLinks.error && !isMissingSnapshotTableError(snapLinks.error)) {
      // No bloquear la respuesta si falla una consulta auxiliar de conteo, pero no ignorar otros tipos.
    }

    linkedOrdersCount = linkedOrderIds.size;
  }

  return {
    ...draft,
    id: String(savedRow["id"]),
    folio: String(savedRow["folio"]),
    created_at: String(savedRow["created_at"]),
    cost_total: totals.cost,
    profit_total: totals.gain,
    total: totals.total,
    archived_at: typeof savedRow["archived_at"] === "string" ? savedRow["archived_at"] : null,
    archived_by: typeof savedRow["archived_by"] === "string" ? savedRow["archived_by"] : null,
    linked_orders_count: linkedOrdersCount,
  } as AssemblyQuote;
}

export async function executeDeleteAssemblyQuote(
  context: DeleteAssemblyQuoteContext,
  input: unknown,
): Promise<{ ok: true; id: string }> {
  const parsed = deleteAssemblyQuoteInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }

  if (!context.userId || typeof context.userId !== "string") {
    throw new Error("Unauthorized");
  }

  await assertAdmin({
    userId: context.userId,
    supabase: context.supabase,
  });

  // Nivel 2 (servidor): comprobar vínculos en order_items antes de intentar DELETE físico.
  const { data: linkedRows, error: linkCheckError } = await context.supabase
    .from("order_items")
    .select("id")
    .eq("assembly_quote_id", parsed.data.id)
    .limit(1);

  if (linkCheckError) {
    throw new Error(DELETE_QUOTE_GENERIC_ERROR);
  }

  if (Array.isArray(linkedRows) && linkedRows.length > 0) {
    throw new Error(DELETE_QUOTE_LINKED_ERROR);
  }

  const { data: deletedRows, error } = await context.supabase
    .from("assembly_quotes")
    .delete()
    .eq("id", parsed.data.id)
    .select("id");

  if (error) {
    if (isForeignKeyOrLinkedQuoteError(error)) {
      throw new Error(DELETE_QUOTE_LINKED_ERROR);
    }
    throw new Error(DELETE_QUOTE_GENERIC_ERROR);
  }

  if (
    !Array.isArray(deletedRows) ||
    deletedRows.length !== 1 ||
    deletedRows[0]?.id !== parsed.data.id
  ) {
    throw new Error(DELETE_QUOTE_NOT_FOUND_ERROR);
  }

  return { ok: true, id: deletedRows[0].id };
}

export async function executeArchiveAssemblyQuote(
  context: DeleteAssemblyQuoteContext,
  input: unknown,
): Promise<{ ok: true; id: string; archived_at: string; archived_by: string }> {
  const parsed = archiveAssemblyQuoteInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }

  if (!context.userId || typeof context.userId !== "string") {
    throw new Error("Unauthorized");
  }

  await assertAdmin({
    userId: context.userId,
    supabase: context.supabase,
  });

  const archivedAt = new Date().toISOString();
  const { data: updatedRows, error } = await context.supabase
    .from("assembly_quotes")
    .update({
      archived_at: archivedAt,
      archived_by: context.userId,
    })
    .eq("id", parsed.data.id)
    .select("id,archived_at,archived_by");

  if (error) {
    if (isMissingArchiveColumnError(error)) {
      throw new Error(ARCHIVE_MIGRATION_PENDING_ERROR);
    }
    if (isArchivedQuoteReadonlyError(error)) {
      throw new Error(ARCHIVED_QUOTE_READONLY_ERROR);
    }
    throw new Error(ARCHIVE_QUOTE_GENERIC_ERROR);
  }

  if (
    !Array.isArray(updatedRows) ||
    updatedRows.length !== 1 ||
    updatedRows[0]?.id !== parsed.data.id
  ) {
    throw new Error(ARCHIVE_QUOTE_NOT_FOUND_ERROR);
  }

  return {
    ok: true,
    id: updatedRows[0].id,
    archived_at: updatedRows[0].archived_at ?? archivedAt,
    archived_by: updatedRows[0].archived_by ?? context.userId,
  };
}

export async function executeRestoreAssemblyQuote(
  context: DeleteAssemblyQuoteContext,
  input: unknown,
): Promise<{ ok: true; id: string; archived_at: null; archived_by: null }> {
  const parsed = archiveAssemblyQuoteInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }

  if (!context.userId || typeof context.userId !== "string") {
    throw new Error("Unauthorized");
  }

  await assertAdmin({
    userId: context.userId,
    supabase: context.supabase,
  });

  const { data: updatedRows, error } = await context.supabase
    .from("assembly_quotes")
    .update({
      archived_at: null,
      archived_by: null,
    })
    .eq("id", parsed.data.id)
    .select("id,archived_at,archived_by");

  if (error) {
    if (isMissingArchiveColumnError(error)) {
      throw new Error(ARCHIVE_MIGRATION_PENDING_ERROR);
    }
    throw new Error(ARCHIVE_QUOTE_GENERIC_ERROR);
  }

  if (
    !Array.isArray(updatedRows) ||
    updatedRows.length !== 1 ||
    updatedRows[0]?.id !== parsed.data.id
  ) {
    throw new Error(ARCHIVE_QUOTE_NOT_FOUND_ERROR);
  }

  return {
    ok: true,
    id: updatedRows[0].id,
    archived_at: null,
    archived_by: null,
  };
}
