import { toCents } from "@/lib/money";

/**
 * Mensaje único visible en frontend y servidor mientras la Migración 08
 * no esté instalada y verificada en Supabase.
 */
export const ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE =
  "La venta de ensambles estará disponible cuando se complete la actualización de protección del historial financiero";

export const ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE =
  "Cada línea de tipo ensamble debe vincular una cotización válida (assembly_quote_id).";

/**
 * Versión de esquema y versión efectiva de RPC exigidas para habilitar ventas
 * y cambios comerciales de ensambles con historial inmutable append-only,
 * validaciones numéricas estrictas y blindaje de seguridad/atomicidad/concurrencia (Bloque 3.5.4-G).
 */
export const ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION = 6;
export const ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION = "3.5.4-g";

export const MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH = 5;
export const MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH = 400;

export const COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE =
  "Modificar ensambles, cantidades o precios acordados en un pedido pendiente requiere confirmación comercial expresa.";

export const COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE =
  "Modificar comercialmente ensambles en un pedido pendiente requiere registrar un motivo claro (entre 5 y 400 caracteres).";

/**
 * Columnas mínimas introducidas por la Migración 08 que deben existir y ser
 * consultables por un administrador para considerar instalada la protección
 * del historial financiero de ensambles y comisiones (incluyendo puntero vigente,
 * libro append-only de versiones, bitácora de eventos, libro mayor contable y
 * procedencia histórica `record_origin`/`evidence_reference`).
 */
export const MIGRATION_08_SNAPSHOT_PROBE_COLUMNS =
  "id,schema_version,order_id,order_item_id,order_item_type,assembly_quote_id,current_version_id,version_number,record_origin,evidence_reference,change_reason,unit_cost_total_with_iva,line_cost_total_with_iva,line_gross_profit,line_gross_margin_pct,captured_by,captured_by_name";

export const MIGRATION_08_HISTORY_PROBE_COLUMNS =
  "id,schema_version,order_id,line_identity_id,assembly_quote_id,version_number,previous_version_id,event_type,record_origin,evidence_reference,change_reason,captured_by,captured_by_name,captured_at";

export const MIGRATION_08_EVENTS_PROBE_COLUMNS =
  "id,order_id,line_identity_id,event_type,from_version_id,to_version_id,from_assembly_quote_id,to_assembly_quote_id,reason,actor_user_id,actor_name,created_at";

export const MIGRATION_08_ACCOUNTING_HISTORY_PROBE_COLUMNS =
  "id,order_id,version_number,previous_version_id,event_type,change_categories,rate_policy_applied,reason,actor_user_id,actor_name,created_at";

export const MIGRATION_08_ARCHIVE_PROBE_COLUMNS = "id,archived_at,archived_by";

export const ASSEMBLY_PROTECTION_STATUS_RPC = "get_assembly_history_protection_status";

export function formatArchivedQuoteForbiddenInOrderError(folio: string): string {
  return `La cotización ${folio} está archivada y solo puede conservarse en su línea original del pedido. No puede incorporarse a pedidos nuevos ni a nuevas líneas.`;
}

export type AssemblyProtectionReadiness = {
  ready: boolean;
  reason: string | null;
  schemaVersion?: number | null;
  rpcVersion?: string | null;
};

type ProbeResult = {
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
};

export interface AssemblyProtectionProbeClient {
  from: (table: string) => {
    select: (columns: string) => {
      limit: (count: number) => PromiseLike<ProbeResult>;
    };
  };
  rpc?: (fn: typeof ASSEMBLY_PROTECTION_STATUS_RPC) => PromiseLike<ProbeResult>;
}

export type ComparableExistingOrderItem = {
  id: string;
  item_type: string;
  assembly_quote_id: string | null;
  qty: number;
  unit_price: number | string;
  discount_amount?: number | string | null | undefined;
};

export type ComparableIncomingOrderItem = {
  id?: string | null | undefined;
  item_type: string;
  assembly_quote_id?: string | null | undefined;
  qty: number;
  unit_price?: number | string | null | undefined;
  discount_amount?: number | string | null | undefined;
  refresh_assembly_snapshot?: boolean | undefined;
};

function normalizeNullableId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseFiniteCents(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return null;
  return toCents(parsed);
}

/**
 * Indica si un arreglo de líneas contiene al menos un artículo de tipo `assembly`.
 */
export function orderItemsContainAssembly(items: ReadonlyArray<{ item_type: string }>): boolean {
  return items.some((item) => item.item_type === "assembly");
}

/**
 * Valida en profundidad que toda línea de tipo `assembly` incluya `assembly_quote_id`.
 */
export function assertAssemblyItemsHaveQuoteId(
  items: ReadonlyArray<{ item_type: string; assembly_quote_id?: string | null | undefined }>,
): void {
  for (const item of items) {
    if (item.item_type === "assembly" && !normalizeNullableId(item.assembly_quote_id)) {
      throw new Error(ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE);
    }
  }
}

/**
 * Construye el mapa exacto `order_item_id -> assembly_quote_id` para las líneas de ensamble
 * que ya existían en un pedido pendiente antes de editarse.
 *
 * Esto garantiza que una cotización archivada solo pueda conservarse en su línea original exacta
 * y jamás incorporarse en pedidos nuevos, líneas nuevas ni líneas distintas del mismo pedido.
 */
export function buildAllowedArchivedLineQuoteMap(
  existingItems: readonly ComparableExistingOrderItem[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of existingItems) {
    if (item.item_type !== "assembly") continue;
    const itemId = normalizeNullableId(item.id);
    const quoteId = normalizeNullableId(item.assembly_quote_id);
    if (itemId && quoteId) {
      map.set(itemId, quoteId);
    }
  }
  return map;
}

/**
 * Indica si una línea entrante tiene permiso de referenciar una cotización archivada:
 * exclusivamente cuando conserva la identidad exacta `(order_item_id, assembly_quote_id)`
 * de una línea de ensamble original del pedido pendiente.
 */
export function isArchivedQuoteAllowedOnLine(
  line: {
    id?: string | null | undefined;
    item_type: string;
    assembly_quote_id?: string | null | undefined;
  },
  allowedLineQuoteMap?: ReadonlyMap<string, string>,
): boolean {
  if (!allowedLineQuoteMap || allowedLineQuoteMap.size === 0) return false;
  if (line.item_type !== "assembly") return false;
  const lineId = normalizeNullableId(line.id);
  const quoteId = normalizeNullableId(line.assembly_quote_id);
  if (!lineId || !quoteId) return false;
  return allowedLineQuoteMap.get(lineId) === quoteId;
}

/**
 * Valida el motivo de cambio comercial sobre ensambles en un pedido pendiente.
 */
export function normalizeCommercialAssemblyChangeReason(
  reason?: string | null,
): { valid: boolean; normalized: string | null } {
  if (typeof reason !== "string") {
    return { valid: false, normalized: null };
  }
  const trimmed = reason.trim();
  if (
    trimmed.length < MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH ||
    trimmed.length > MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH
  ) {
    return { valid: false, normalized: trimmed.length > 0 ? trimmed : null };
  }
  return { valid: true, normalized: trimmed };
}

/**
 * Exige confirmación comercial expresa y motivo válido cuando una edición de
 * pedido pendiente altera comercialmente cualquier línea de ensamble.
 * En ediciones operativas (sin cambio comercial de ensambles), no bloquea.
 */
export function assertPendingOrderAssemblyCommercialChangeConfirmed(
  existingItems: readonly ComparableExistingOrderItem[],
  incomingItems: readonly ComparableIncomingOrderItem[],
  confirmed?: boolean,
  reason?: string | null,
): void {
  if (!hasPendingOrderAssemblyCommercialChange(existingItems, incomingItems)) {
    return;
  }

  if (confirmed !== true) {
    throw new Error(COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE);
  }

  const checked = normalizeCommercialAssemblyChangeReason(reason);
  if (!checked.valid) {
    throw new Error(COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE);
  }
}

/**
 * Detecta si una edición de pedido pendiente incorpora un nuevo ensamble,
 * elimina o convierte una línea de ensamble existente, o altera comercialmente
 * una línea de ensamble (cotización vinculada, cantidad, precio acordado,
 * descuento de línea o actualización explícita de snapshot).
 *
 * Compartida entre frontend (`ManualOrderDialog.tsx`) y servidor (`orders.functions.ts`)
 * para garantizar criterios idénticos.
 */
export function hasPendingOrderAssemblyCommercialChange(
  existingItems: readonly ComparableExistingOrderItem[],
  incomingItems: readonly ComparableIncomingOrderItem[],
): boolean {
  const existingById = new Map<string, ComparableExistingOrderItem>();
  for (const orig of existingItems) {
    existingById.set(orig.id, orig);
  }

  const keptIds = new Set<string>();

  for (const line of incomingItems) {
    const lineId = normalizeNullableId(line.id);
    if (lineId) {
      keptIds.add(lineId);
      const orig = existingById.get(lineId);
      if (!orig) {
        if (line.item_type === "assembly") return true;
        continue;
      }

      if (orig.item_type === "assembly" || line.item_type === "assembly") {
        const origQuoteId = normalizeNullableId(orig.assembly_quote_id);
        const nextQuoteId = normalizeNullableId(line.assembly_quote_id);
        const origUnitCents = parseFiniteCents(orig.unit_price);
        const nextUnitCents = parseFiniteCents(line.unit_price);
        const origDiscCents = parseFiniteCents(orig.discount_amount ?? 0) ?? 0;
        const nextDiscCents = parseFiniteCents(line.discount_amount ?? 0) ?? 0;

        if (
          orig.item_type !== line.item_type ||
          origQuoteId !== nextQuoteId ||
          orig.qty !== line.qty ||
          (nextUnitCents !== null && origUnitCents !== nextUnitCents) ||
          origDiscCents !== nextDiscCents ||
          Boolean(line.refresh_assembly_snapshot)
        ) {
          return true;
        }
      }
    } else if (line.item_type === "assembly") {
      return true;
    }
  }

  for (const orig of existingItems) {
    if (orig.item_type === "assembly" && !keptIds.has(orig.id)) {
      return true;
    }
  }

  return false;
}

function parseProtectionStatusRpcPayload(raw: unknown): {
  ready: boolean;
  schemaVersion: number | null;
  rpcVersion: string | null;
  appendOnlyEnforced: boolean;
  financialHistoryEnforced: boolean;
  legacyCompatibilityEnforced: boolean;
  numericValidationEnforced: boolean;
  securityAtomicityEnforced: boolean;
  tablesReady: boolean;
  triggersReady: boolean;
  rpcsReady: boolean;
  securityReady: boolean;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const schemaVersion =
    typeof obj["schema_version"] === "number" && Number.isFinite(obj["schema_version"])
      ? obj["schema_version"]
      : null;
  const rpcVersion =
    typeof obj["rpc_version"] === "string" && obj["rpc_version"].trim().length > 0
      ? obj["rpc_version"].trim()
      : null;
  return {
    ready: obj["ready"] === true,
    schemaVersion,
    rpcVersion,
    appendOnlyEnforced: obj["append_only_enforced"] === true,
    financialHistoryEnforced: obj["financial_history_enforced"] === true,
    legacyCompatibilityEnforced: obj["legacy_compatibility_enforced"] === true,
    numericValidationEnforced: obj["numeric_validation_enforced"] === true,
    securityAtomicityEnforced: obj["security_atomicity_enforced"] === true,
    tablesReady: obj["tables_ready"] === true,
    triggersReady: obj["triggers_ready"] === true,
    rpcsReady: obj["rpcs_ready"] === true,
    securityReady: obj["security_ready"] === true,
  };
}

/**
 * Verifica de forma estrictamente fail-closed tanto el esquema definitivo de la
 * Migración 08 (puntero vigente `order_assembly_snapshots`, historial inmutable
 * `order_assembly_snapshot_history`, bitácora `order_assembly_snapshot_events`,
 * libro mayor contable append-only `order_accounting_history` y columnas de
 * archivado en `assembly_quotes`) como la versión efectiva de las funciones RPC
 * transaccionales mediante `public.get_assembly_history_protection_status()`.
 *
 * Política fail-closed:
 * - Ante cualquier error de esquema (`42P01`, `PGRST205`, `42703`, `PGRST204`),
 *   función RPC ausente (`42883`, `PGRST202`), versión de esquema o RPC anterior
 *   a la requerida, permisos, red, respuesta malformada o excepción inesperada,
 *   retorna `{ ready: false }` para bloquear ventas y cambios comerciales de ensambles.
 * - Nunca lanza excepciones hacia las consultas de opciones para no afectar
 *   pedidos normales de productos o servicios.
 */
export async function verifyAssemblyOrderProtectionReady(
  supabase: AssemblyProtectionProbeClient,
): Promise<AssemblyProtectionReadiness> {
  try {
    if (typeof supabase.rpc !== "function") {
      return {
        ready: false,
        reason:
          "El cliente de verificación no soporta comprobar la versión efectiva de las funciones RPC de protección histórica.",
        schemaVersion: null,
        rpcVersion: null,
      };
    }

    const [
      snapshotsProbe,
      archiveProbe,
      historyProbe,
      eventsProbe,
      accountingHistoryProbe,
      statusRpc,
    ] = await Promise.all([
      supabase
        .from("order_assembly_snapshots")
        .select(MIGRATION_08_SNAPSHOT_PROBE_COLUMNS)
        .limit(1),
      supabase.from("assembly_quotes").select(MIGRATION_08_ARCHIVE_PROBE_COLUMNS).limit(1),
      supabase
        .from("order_assembly_snapshot_history")
        .select(MIGRATION_08_HISTORY_PROBE_COLUMNS)
        .limit(1),
      supabase
        .from("order_assembly_snapshot_events")
        .select(MIGRATION_08_EVENTS_PROBE_COLUMNS)
        .limit(1),
      supabase
        .from("order_accounting_history")
        .select(MIGRATION_08_ACCOUNTING_HISTORY_PROBE_COLUMNS)
        .limit(1),
      supabase.rpc(ASSEMBLY_PROTECTION_STATUS_RPC),
    ]);

    if (snapshotsProbe.error || !Array.isArray(snapshotsProbe.data)) {
      return {
        ready: false,
        reason:
          snapshotsProbe.error?.message ??
          "La tabla public.order_assembly_snapshots aún no está disponible o actualizada al esquema definitivo.",
      };
    }

    if (archiveProbe.error || !Array.isArray(archiveProbe.data)) {
      return {
        ready: false,
        reason:
          archiveProbe.error?.message ??
          "Las columnas de archivado en public.assembly_quotes aún no están disponibles.",
      };
    }

    if (historyProbe.error || !Array.isArray(historyProbe.data)) {
      return {
        ready: false,
        reason:
          historyProbe.error?.message ??
          "La tabla append-only public.order_assembly_snapshot_history aún no está disponible.",
      };
    }

    if (eventsProbe.error || !Array.isArray(eventsProbe.data)) {
      return {
        ready: false,
        reason:
          eventsProbe.error?.message ??
          "La bitácora append-only public.order_assembly_snapshot_events aún no está disponible.",
      };
    }

    if (accountingHistoryProbe.error || !Array.isArray(accountingHistoryProbe.data)) {
      return {
        ready: false,
        reason:
          accountingHistoryProbe.error?.message ??
          "El libro mayor append-only public.order_accounting_history aún no está disponible.",
      };
    }

    if (statusRpc.error) {
      return {
        ready: false,
        reason:
          statusRpc.error.message ??
          "La función public.get_assembly_history_protection_status() aún no está instalada o verificada.",
      };
    }

    const status = parseProtectionStatusRpcPayload(statusRpc.data);
    if (!status) {
      return {
        ready: false,
        reason:
          "La verificación de versión efectiva de RPCs devolvió una respuesta malformada.",
      };
    }

    if (
      !status.ready ||
      !status.appendOnlyEnforced ||
      !status.financialHistoryEnforced ||
      !status.legacyCompatibilityEnforced ||
      !status.numericValidationEnforced ||
      !status.securityAtomicityEnforced ||
      !status.tablesReady ||
      !status.triggersReady ||
      !status.rpcsReady ||
      !status.securityReady ||
      status.schemaVersion == null ||
      status.schemaVersion < ASSEMBLY_PROTECTION_REQUIRED_SCHEMA_VERSION ||
      status.rpcVersion !== ASSEMBLY_PROTECTION_REQUIRED_RPC_VERSION
    ) {
      return {
        ready: false,
        reason: `Versión de esquema, RPC o seguridad insuficiente para ensambles (esquema=${String(status.schemaVersion)}, rpc=${String(status.rpcVersion)}, ready=${String(status.ready)}, security=${String(status.securityReady)}).`,
        schemaVersion: status.schemaVersion,
        rpcVersion: status.rpcVersion,
      };
    }

    return {
      ready: true,
      reason: null,
      schemaVersion: status.schemaVersion,
      rpcVersion: status.rpcVersion,
    };
  } catch (error) {
    return {
      ready: false,
      reason:
        error instanceof Error
          ? error.message
          : "No fue posible verificar el esquema y las funciones RPC de protección histórica de ensambles.",
    };
  }
}

/**
 * Guardia del servidor para `createManualOrder`:
 * - Pedidos sin líneas `assembly` (productos, servicios, manuales) continúan sin bloqueo.
 * - Si existe cualquier línea `assembly`, exige `assembly_quote_id` y verifica
 *   en modo fail-closed que la Migración 08 definitiva y sus RPCs estén instaladas y verificadas.
 */
export async function assertAssemblyOrderCreationAllowed(
  supabase: AssemblyProtectionProbeClient,
  items: readonly ComparableIncomingOrderItem[],
): Promise<void> {
  if (!orderItemsContainAssembly(items)) {
    return;
  }

  assertAssemblyItemsHaveQuoteId(items);

  const readiness = await verifyAssemblyOrderProtectionReady(supabase);
  if (!readiness.ready) {
    throw new Error(ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE);
  }
}

/**
 * Guardia del servidor para `updatePendingManualOrder`:
 * - Si la edición incorpora un ensamble nuevo o modifica comercialmente cualquier
 *   línea de ensamble (incluyendo eliminación, cambio de tipo, cotización, cantidad,
 *   precio acordado, descuento o refresco de snapshot), exige `assembly_quote_id`
 *   en las líneas `assembly` resultantes y bloquea en modo fail-closed mientras el
 *   esquema definitivo y las RPCs de la Migración 08 no estén instaladas y verificadas.
 * - Ediciones sobre pedidos sin ensambles y cambios meramente operativos que no
 *   alteran comercialmente líneas de ensamble permanecen habilitados.
 */
export async function assertPendingOrderAssemblyEditAllowed(
  supabase: AssemblyProtectionProbeClient,
  existingItems: readonly ComparableExistingOrderItem[],
  incomingItems: readonly ComparableIncomingOrderItem[],
): Promise<void> {
  if (!hasPendingOrderAssemblyCommercialChange(existingItems, incomingItems)) {
    return;
  }

  assertAssemblyItemsHaveQuoteId(incomingItems);

  const readiness = await verifyAssemblyOrderProtectionReady(supabase);
  if (!readiness.ready) {
    throw new Error(ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE);
  }
}
