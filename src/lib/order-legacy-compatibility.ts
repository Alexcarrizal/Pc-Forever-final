import { z } from "zod";

import {
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  type ComparableExistingOrderItem,
  type ComparableIncomingOrderItem,
} from "@/lib/assembly-order-guard";
import { toCents } from "@/lib/money";
import {
  calculateMarkupOnCostPct,
  calculateSaleMarginPct,
  fromExactCents,
  NUMERIC_LIMITS,
  toExactCents,
  validateAndNormalizeComponentKeys,
  type NormalizedSnapshotComponent,
} from "@/lib/numeric-precision";
import type { PendingOrderEditClassification } from "@/lib/order-financial-protection";
import {
  containsSensitiveCardData,
  type CommissionRatePolicy,
  type OrderAccountingHistoryRecord,
  type OrderAdminAccountingRecord,
  type OrderAssemblySnapshotHistoryRecord,
  type OrderAssemblySnapshotRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";

// -----------------------------------------------------------------------------
// Mensajes y etiquetas de compatibilidad histórica (Hallazgo A-03 / Bloque 3.5.4-E)
// -----------------------------------------------------------------------------

export const LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL =
  "Información financiera histórica no disponible (registro anterior a Migración 08)";

export const LEGACY_COMMISSION_UNAVAILABLE_LABEL =
  "Comisión histórica no disponible (pedido anterior a Migración 08)";

export const LEGACY_NET_UNAVAILABLE_LABEL =
  "Ingreso neto histórico no disponible (pedido anterior a Migración 08)";

export const LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL =
  "Registro anterior a la Migración 08: no existe bitácora histórica previa de cambios contables (se conserva el registro contable original sin fabricar historial retroactivo).";

export const LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL =
  "Información financiera de ensamble no disponible (pedido histórico anterior a Migración 08; no se fabrican costos ni utilidades en $0.00).";

export const LEGACY_ASSEMBLY_NULL_QUOTE_LABEL =
  "Cotización original no disponible (assembly_quote_id nulo anterior a Migración 08; referencia histórica preservada sin alterar).";

export const RECONSTRUCTED_SNAPSHOT_BADGE_LABEL = "Reconstrucción posterior (no original)";

export const LEGACY_AMBIGUOUS_ASSEMBLY_EDIT_BLOCKED_MESSAGE =
  "No se permite modificar comercialmente líneas históricas de ensamble que carecen de snapshot financiero original o de una cotización válida (assembly_quote_id). Conserva las modificaciones exclusivamente operativas o registra primero una reconstrucción histórica verificable.";

export const LEGACY_MISSING_ACCOUNTING_EDIT_BLOCKED_MESSAGE =
  "Este pedido histórico carece de registro contable original (order_admin_accounting). Sólo se permiten consultas y modificaciones operativas seguras sin recalcular condiciones financieras.";

export const TRANSITION_UNSAFE_OPERATIONAL_EDIT_BLOCKED_MESSAGE =
  "Para proteger las comisiones históricas durante la transición a la Migración 08, la edición operativa de datos de cliente, dirección, código postal o notas de línea en pedidos pendientes está bloqueada temporalmente hasta completar la actualización. Puedes actualizar paquetería, guía, referencia de pago y notas del pedido desde «Editar datos operativos».";

export const TRANSITION_HISTORICAL_RATES_BLOCKED_MESSAGE =
  "Conservar tarifas históricas al modificar importes o condiciones financieras de pedidos pendientes con comisión requiere completar la actualización de protección del historial financiero (Migración 08), ya que las funciones anteriores recalcularían las comisiones con las tarifas vigentes.";

export const RECONSTRUCTION_CONFIRMATION_REQUIRED_MESSAGE =
  "Registrar una reconstrucción histórica requiere confirmación expresa reconociendo que no sustituye un snapshot original.";

export const RECONSTRUCTION_EVIDENCE_REQUIRED_MESSAGE =
  "La reconstrucción histórica exige una referencia de evidencia verificable clara (entre 10 y 500 caracteres).";

export const RECONSTRUCTION_REASON_REQUIRED_MESSAGE =
  "La reconstrucción histórica exige un motivo claro (entre 5 y 400 caracteres).";

/**
 * Campos operativos que `update_order_operational_fields_atomic` (ya presente desde la Migración 03/07)
 * actualiza de forma 100% atómica SIN recalcular comisiones ni tocar `order_items`.
 */
export const TRANSITION_SAFE_OPERATIONAL_FIELDS = [
  "shipping_carrier",
  "tracking_number",
  "payment_reference",
  "notes",
  "admin_notes",
] as const;

const TRANSITION_SAFE_OPERATIONAL_FIELD_SET = new Set<string>(TRANSITION_SAFE_OPERATIONAL_FIELDS);

function normalizeNullableId(value?: string | null): string | null {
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

// -----------------------------------------------------------------------------
// 1. Diagnóstico de compatibilidad histórica para visualización y auditoría
// -----------------------------------------------------------------------------

export type OrderLegacyCompatibilityAssessment = {
  /** `true` si el pedido carece totalmente de registro en `order_admin_accounting`. */
  isLegacyWithoutAccounting: boolean;
  /** `true` si existe `order_admin_accounting` pero no hay entradas en `order_accounting_history`. */
  isLegacyWithoutAccountingHistory: boolean;
  /** `true` si existe al menos una línea `assembly` sin snapshot ni historial. */
  hasLegacyAssemblyWithoutSnapshot: boolean;
  /** `true` si existe al menos una línea `assembly` heredada con `assembly_quote_id === null`. */
  hasLegacyAssemblyWithNullQuoteId: boolean;
  /** IDs de líneas `assembly` sin snapshot ni versión histórica. */
  legacyAssemblyItemIdsWithoutSnapshot: string[];
  /** IDs de líneas `assembly` cuyo `assembly_quote_id` quedó nulo antes de la Migración 08. */
  legacyAssemblyItemIdsWithNullQuoteId: string[];
  /** IDs de líneas `assembly` cuyo snapshot proviene de una reconstrucción posterior verificada. */
  reconstructedSnapshotItemIds: string[];
  /** `true` si falta cualquier información financiera histórica (jamás debe mostrarse como $0.00). */
  hasAnyHistoricalUnavailableFinancialData: boolean;
  /** Avisos explicativos listos para UI administrativa. */
  summaryNotices: string[];
};

export function assessOrderLegacyCompatibility(input: {
  orderItems: readonly Pick<OrderLineItemRecord, "id" | "item_type" | "assembly_quote_id">[];
  accounting: OrderAdminAccountingRecord | null;
  accountingHistory?: readonly OrderAccountingHistoryRecord[] | undefined;
  assemblySnapshots?: readonly Pick<OrderAssemblySnapshotRecord, "order_item_id" | "record_origin">[] | undefined;
  assemblySnapshotHistory?:
    | readonly Pick<OrderAssemblySnapshotHistoryRecord, "line_identity_id" | "record_origin">[]
    | undefined;
}): OrderLegacyCompatibilityAssessment {
  const accountingHistory = input.accountingHistory ?? [];
  const assemblySnapshots = input.assemblySnapshots ?? [];
  const assemblySnapshotHistory = input.assemblySnapshotHistory ?? [];

  const isLegacyWithoutAccounting = input.accounting === null;
  const isLegacyWithoutAccountingHistory =
    !isLegacyWithoutAccounting && accountingHistory.length === 0;

  const snapshotItemIds = new Set<string>();
  const reconstructedIds = new Set<string>();

  for (const snap of assemblySnapshots) {
    snapshotItemIds.add(snap.order_item_id);
    if (snap.record_origin === "reconstructed") {
      reconstructedIds.add(snap.order_item_id);
    }
  }
  for (const hist of assemblySnapshotHistory) {
    snapshotItemIds.add(hist.line_identity_id);
    if (hist.record_origin === "reconstructed") {
      reconstructedIds.add(hist.line_identity_id);
    }
  }

  const legacyAssemblyItemIdsWithoutSnapshot: string[] = [];
  const legacyAssemblyItemIdsWithNullQuoteId: string[] = [];

  for (const item of input.orderItems) {
    if (item.item_type !== "assembly") continue;
    if (!snapshotItemIds.has(item.id)) {
      legacyAssemblyItemIdsWithoutSnapshot.push(item.id);
    }
    if (!normalizeNullableId(item.assembly_quote_id)) {
      legacyAssemblyItemIdsWithNullQuoteId.push(item.id);
    }
  }

  const hasLegacyAssemblyWithoutSnapshot = legacyAssemblyItemIdsWithoutSnapshot.length > 0;
  const hasLegacyAssemblyWithNullQuoteId = legacyAssemblyItemIdsWithNullQuoteId.length > 0;
  const hasAnyHistoricalUnavailableFinancialData =
    isLegacyWithoutAccounting ||
    hasLegacyAssemblyWithoutSnapshot ||
    hasLegacyAssemblyWithNullQuoteId;

  const summaryNotices: string[] = [];
  if (isLegacyWithoutAccounting) {
    summaryNotices.push(LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL);
  }
  if (hasLegacyAssemblyWithoutSnapshot) {
    summaryNotices.push(LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL);
  }
  if (hasLegacyAssemblyWithNullQuoteId) {
    summaryNotices.push(LEGACY_ASSEMBLY_NULL_QUOTE_LABEL);
  }
  if (isLegacyWithoutAccountingHistory) {
    summaryNotices.push(LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL);
  }

  return {
    isLegacyWithoutAccounting,
    isLegacyWithoutAccountingHistory,
    hasLegacyAssemblyWithoutSnapshot,
    hasLegacyAssemblyWithNullQuoteId,
    legacyAssemblyItemIdsWithoutSnapshot,
    legacyAssemblyItemIdsWithNullQuoteId,
    reconstructedSnapshotItemIds: Array.from(reconstructedIds),
    hasAnyHistoricalUnavailableFinancialData,
    summaryNotices,
  };
}

// -----------------------------------------------------------------------------
// 2. Bloqueo de modificaciones comerciales ambiguas en ensambles históricos
// -----------------------------------------------------------------------------

export type AmbiguousLegacyAssemblyEditCheck =
  | {
      blocked: false;
      reason: null;
      affectedLineIds: string[];
    }
  | {
      blocked: true;
      reason: string;
      affectedLineIds: string[];
      missingSnapshotLineIds: string[];
      missingQuoteIdLineIds: string[];
    };

/**
 * Detecta y bloquea cualquier modificación comercial ambigua (cantidad, precio acordado,
 * descuento, cambio de cotización, refresco de snapshot, conversión de tipo o retiro)
 * sobre líneas históricas de ensamble que carecen de snapshot financiero previo o de
 * una cotización válida (`assembly_quote_id`).
 *
 * Permite modificaciones puramente operativas sobre el pedido y modificaciones comerciales
 * únicamente sobre otras líneas no ambiguas (sin fabricar snapshots retroactivos).
 */
export function detectAmbiguousLegacyAssemblyCommercialEdit(input: {
  existingItems: readonly ComparableExistingOrderItem[];
  incomingItems: readonly ComparableIncomingOrderItem[];
  existingSnapshots: readonly Pick<OrderAssemblySnapshotRecord, "order_item_id">[];
  existingSnapshotHistory?: readonly Pick<OrderAssemblySnapshotHistoryRecord, "line_identity_id">[] | undefined;
}): AmbiguousLegacyAssemblyEditCheck {
  const existingById = new Map<string, ComparableExistingOrderItem>();
  for (const item of input.existingItems) {
    existingById.set(item.id, item);
  }

  const lineIdsWithSnapshot = new Set<string>();
  for (const snap of input.existingSnapshots) {
    lineIdsWithSnapshot.add(snap.order_item_id);
  }
  for (const hist of input.existingSnapshotHistory ?? []) {
    lineIdsWithSnapshot.add(hist.line_identity_id);
  }

  const keptIds = new Set<string>();
  const missingSnapshotLineIds: string[] = [];
  const missingQuoteIdLineIds: string[] = [];

  for (const line of input.incomingItems) {
    const lineId = normalizeNullableId(line.id);
    if (!lineId) continue;
    keptIds.add(lineId);

    const orig = existingById.get(lineId);
    if (!orig || orig.item_type !== "assembly") continue;

    const origQuoteId = normalizeNullableId(orig.assembly_quote_id);
    const nextQuoteId = normalizeNullableId(line.assembly_quote_id);
    const origUnitCents = parseFiniteCents(orig.unit_price);
    const nextUnitCents = parseFiniteCents(line.unit_price);
    const origDiscCents = parseFiniteCents(orig.discount_amount ?? 0) ?? 0;
    const nextDiscCents = parseFiniteCents(line.discount_amount ?? 0) ?? 0;

    const isCommerciallyModified =
      orig.item_type !== line.item_type ||
      origQuoteId !== nextQuoteId ||
      orig.qty !== line.qty ||
      (nextUnitCents !== null && origUnitCents !== nextUnitCents) ||
      origDiscCents !== nextDiscCents ||
      Boolean(line.refresh_assembly_snapshot);

    if (!isCommerciallyModified) continue;

    const hasSnapshot = lineIdsWithSnapshot.has(orig.id);
    const hasQuoteId = origQuoteId !== null;
    if (!hasSnapshot) missingSnapshotLineIds.push(orig.id);
    if (!hasQuoteId) missingQuoteIdLineIds.push(orig.id);
  }

  // Retiro de una línea histórica de ensamble sin snapshot o sin assembly_quote_id válido
  for (const orig of input.existingItems) {
    if (orig.item_type !== "assembly" || keptIds.has(orig.id)) continue;
    const hasSnapshot = lineIdsWithSnapshot.has(orig.id);
    const hasQuoteId = normalizeNullableId(orig.assembly_quote_id) !== null;
    if (!hasSnapshot) missingSnapshotLineIds.push(orig.id);
    if (!hasQuoteId) missingQuoteIdLineIds.push(orig.id);
  }

  const affectedLineIds = Array.from(new Set([...missingSnapshotLineIds, ...missingQuoteIdLineIds]));
  if (affectedLineIds.length > 0) {
    return {
      blocked: true,
      reason: LEGACY_AMBIGUOUS_ASSEMBLY_EDIT_BLOCKED_MESSAGE,
      affectedLineIds,
      missingSnapshotLineIds: Array.from(new Set(missingSnapshotLineIds)),
      missingQuoteIdLineIds: Array.from(new Set(missingQuoteIdLineIds)),
    };
  }

  return {
    blocked: false,
    reason: null,
    affectedLineIds: [],
  };
}

/**
 * Verifica que las líneas entrantes de una edición de pedido pendiente sólo puedan
 * llevar `assembly_quote_id = null` cuando corresponden exactamente a una línea histórica
 * preexistente cuyo `assembly_quote_id` ya era `null` y no se está alterando comercialmente.
 */
export function assertIncomingAssemblyQuoteIdsSafeForPendingEdit(
  existingItems: readonly ComparableExistingOrderItem[],
  incomingItems: readonly ComparableIncomingOrderItem[],
): void {
  const legacyNullAssemblyIds = new Set<string>();
  for (const item of existingItems) {
    if (item.item_type === "assembly" && !normalizeNullableId(item.assembly_quote_id)) {
      legacyNullAssemblyIds.add(item.id);
    }
  }

  for (const line of incomingItems) {
    if (line.item_type !== "assembly") continue;
    if (normalizeNullableId(line.assembly_quote_id)) continue;

    const lineId = normalizeNullableId(line.id);
    if (!lineId || !legacyNullAssemblyIds.has(lineId)) {
      throw new Error(
        "Cada línea de tipo ensamble debe vincular una cotización válida (assembly_quote_id).",
      );
    }
  }
}

// -----------------------------------------------------------------------------
// 3. Protección de transición entre Migración 07 y Migración 08 (Objetivos 8 y 9)
// -----------------------------------------------------------------------------

export type PreMigration08TransitionDecision =
  | {
      action: "allow_migration_08";
      reason: null;
    }
  | {
      action: "route_safe_operational_rpc";
      reason: null;
    }
  | {
      action: "allow_legacy_rpc_non_assembly";
      reason: null;
    }
  | {
      action:
        | "block_assembly_migration_08"
        | "block_transition_operational"
        | "block_transition_historical_rates"
        | "block_missing_accounting";
      reason: string;
    };

/**
 * Decide de manera determinista y estrictamente fail-closed cómo ejecutar una edición
 * de pedido pendiente durante la transición entre la Migración 07 y la Migración 08:
 *
 * - Si la Migración 08 (v4 / `3.5.4-e`) ya está verificada en PostgreSQL -> `allow_migration_08`.
 * - Si NO está verificada todavía:
 *   1. Cualquier cambio comercial de ensamble -> `block_assembly_migration_08`.
 *   2. Si es puramente operativo:
 *      - Si todos los campos modificados pertenecen a `TRANSITION_SAFE_OPERATIONAL_FIELDS`
 *        (`shipping_carrier`, `tracking_number`, `payment_reference`, `notes`, `admin_notes`)
 *        -> `route_safe_operational_rpc` (usa `update_order_operational_fields_atomic`,
 *        100% atómico y sin recálculo de comisiones ni recreación de líneas).
 *      - Si toca otros campos operativos (cliente, teléfono, correo, dirección, CP, notas de línea)
 *        -> `block_transition_operational`: impide invocar la RPC heredada de Migración 07
 *        (que siempre recalcularía comisiones y reemplazaría `order_items`) y JAMÁS recurre
 *        a escrituras directas no atómicas.
 *   3. Si es comercial/financiero (sin ensambles):
 *      - Si falta `order_admin_accounting` -> `block_missing_accounting`.
 *      - Si solicita `keep_historical` sobre un pedido con modalidad comisionable o comisión > 0
 *        -> `block_transition_historical_rates` (la RPC de Migración 07 ignoraría `keep_historical`
 *        y sobrescribiría las tasas históricas con `pricing_settings` vigentes).
 *      - En pedidos no comisionables o con política explícita `use_current` confirmada
 *        -> `allow_legacy_rpc_non_assembly`.
 */
export function evaluatePreMigration08PendingOrderTransition(input: {
  migration08Ready: boolean;
  classification: PendingOrderEditClassification;
  ratePolicy: CommissionRatePolicy;
  existingAccounting: Pick<OrderAdminAccountingRecord, "internal_commission_amount"> | null;
}): PreMigration08TransitionDecision {
  const { migration08Ready, classification, ratePolicy, existingAccounting } = input;

  if (migration08Ready) {
    if (!classification.isPurelyOperational && existingAccounting === null) {
      return {
        action: "block_missing_accounting",
        reason: LEGACY_MISSING_ACCOUNTING_EDIT_BLOCKED_MESSAGE,
      };
    }
    return { action: "allow_migration_08", reason: null };
  }

  if (classification.hasAssemblyCommercialChange) {
    return {
      action: "block_assembly_migration_08",
      reason: ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
    };
  }

  if (classification.isPurelyOperational) {
    const allFieldsSafeForOperationalRpc = classification.changedOperationalFields.every((field) =>
      TRANSITION_SAFE_OPERATIONAL_FIELD_SET.has(field),
    );
    if (allFieldsSafeForOperationalRpc) {
      return { action: "route_safe_operational_rpc", reason: null };
    }
    return {
      action: "block_transition_operational",
      reason: TRANSITION_UNSAFE_OPERATIONAL_EDIT_BLOCKED_MESSAGE,
    };
  }

  if (existingAccounting === null) {
    return {
      action: "block_missing_accounting",
      reason: LEGACY_MISSING_ACCOUNTING_EDIT_BLOCKED_MESSAGE,
    };
  }

  const existingCommissionCents = toCents(Number(existingAccounting.internal_commission_amount ?? 0));
  const hasCommissionRisk =
    classification.previousModalityKey !== null ||
    classification.nextModalityKey !== null ||
    existingCommissionCents > 0;

  if (ratePolicy === "keep_historical" && hasCommissionRisk) {
    return {
      action: "block_transition_historical_rates",
      reason: TRANSITION_HISTORICAL_RATES_BLOCKED_MESSAGE,
    };
  }

  return { action: "allow_legacy_rpc_non_assembly", reason: null };
}

// -----------------------------------------------------------------------------
// 4. Esquema de validación para reconstrucción histórica verificable (Objetivo 6)
// -----------------------------------------------------------------------------

export const reconstructLegacyComponentSchema = z.object({
  key: z.string().trim().max(80).optional(),
  slot: z.string().trim().min(1).max(80).default("Componente"),
  product_id: z.string().uuid("ID de producto inválido.").nullable().optional(),
  name: z
    .string()
    .trim()
    .min(1, "Indica el nombre del componente según la evidencia histórica.")
    .max(200, "El nombre del componente es demasiado largo."),
  sku: z.string().trim().max(80).nullable().optional(),
  quantity: z.number().int().min(1, "La cantidad mínima es 1.").max(100, "Cantidad máxima 100."),
  unit_cost: z
    .number()
    .finite("Costo unitario histórico inválido.")
    .min(0, "El costo unitario histórico no puede ser negativo.")
    .max(9_999_999.99, "Costo unitario fuera de rango."),
});

export const reconstructLegacyAssemblySnapshotSchema = z
  .object({
    orderId: z.string().uuid("ID de pedido inválido."),
    orderItemId: z.string().uuid("ID de línea de ensamble inválido."),
    evidenceReference: z
      .string()
      .trim()
      .min(10, RECONSTRUCTION_EVIDENCE_REQUIRED_MESSAGE)
      .max(500, RECONSTRUCTION_EVIDENCE_REQUIRED_MESSAGE)
      .refine((value) => !containsSensitiveCardData(value), {
        message: "No ingreses números de tarjeta ni códigos CVV/CVC en la evidencia verificable.",
      }),
    reason: z
      .string()
      .trim()
      .min(5, RECONSTRUCTION_REASON_REQUIRED_MESSAGE)
      .max(400, RECONSTRUCTION_REASON_REQUIRED_MESSAGE)
      .refine((value) => !containsSensitiveCardData(value), {
        message: "No ingreses números de tarjeta ni códigos CVV/CVC en el motivo de reconstrucción.",
      }),
    confirmReconstruction: z.literal(true, {
      message: RECONSTRUCTION_CONFIRMATION_REQUIRED_MESSAGE,
    }),
    components: z
      .array(reconstructLegacyComponentSchema)
      .min(1, "Debes capturar al menos un componente con costo histórico respaldado por evidencia.")
      .max(
        NUMERIC_LIMITS.MAX_RECONSTRUCTION_COMPONENTS,
        `Máximo ${NUMERIC_LIMITS.MAX_RECONSTRUCTION_COMPONENTS} componentes por reconstrucción histórica.`,
      ),
    quoteFolio: z.string().trim().max(80).nullable().optional(),
    quoteProjectName: z.string().trim().max(200).nullable().optional(),
    quoteCustomerName: z.string().trim().max(160).nullable().optional(),
    quotedGainPercent: z
      .number()
      .finite()
      .min(0)
      .max(NUMERIC_LIMITS.MAX_QUOTED_GAIN_PERCENT)
      .optional(),
    quotedUnitTotal: z
      .number()
      .finite()
      .min(0)
      .max(NUMERIC_LIMITS.MAX_UNIT_PRICE_MXN)
      .nullable()
      .optional(),
    quoteNotes: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .refine((value) => !containsSensitiveCardData(value), {
        message: "No ingreses números de tarjeta ni códigos CVV/CVC en las notas de reconstrucción.",
      }),
    operationKey: z
      .string()
      .trim()
      .min(6, "La clave de operación para idempotencia debe tener al menos 6 caracteres.")
      .max(120, "La clave de operación para idempotencia es demasiado larga.")
      .nullable()
      .optional(),
  })
  .superRefine((data, ctx) => {
    try {
      validateAndNormalizeComponentKeys(data.components, "legacy-comp");
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["components"],
        message: error instanceof Error ? error.message : "Componentes históricos inválidos.",
      });
    }
  });

export type ReconstructLegacyAssemblySnapshotInput = z.infer<
  typeof reconstructLegacyAssemblySnapshotSchema
>;

export type ValidatedLegacyReconstructionSummary = {
  components: NormalizedSnapshotComponent[];
  unitCostTotalWithIva: number;
  lineCostTotalWithIva: number;
  lineAgreedTotal: number;
  lineGrossProfit: number;
  lineGrossMarginPct: number | null;
  lineMarkupOnCostPct: number | null;
  quotedUnitTotal: number;
  quotedUnitProfit: number;
};

/**
 * Valida la coherencia numérica de una reconstrucción histórica contra la evidencia
 * y contra la línea original del pedido (`order_items`), impidiendo:
 * - Reconstruir líneas que no son de tipo `assembly` o que no pertenecen al pedido.
 * - Aceptar cantidades, precios o descuentos incoherentes en la línea original.
 * - Usar componentes duplicados o costos fuera de rango.
 */
export function validateLegacyReconstructionAgainstOrderLine(
  input: ReconstructLegacyAssemblySnapshotInput,
  orderLine: Pick<
    OrderLineItemRecord,
    "id" | "order_id" | "item_type" | "qty" | "unit_price" | "discount_amount" | "line_total"
  >,
): ValidatedLegacyReconstructionSummary {
  const parsed = reconstructLegacyAssemblySnapshotSchema.parse(input);

  if (orderLine.order_id !== parsed.orderId || orderLine.id !== parsed.orderItemId) {
    throw new Error("La línea indicada no corresponde al pedido original de la reconstrucción.");
  }
  if (orderLine.item_type !== "assembly") {
    throw new Error("Solo se pueden reconstruir snapshots para líneas de tipo ensamble.");
  }
  if (
    !Number.isInteger(orderLine.qty) ||
    orderLine.qty < 1 ||
    orderLine.qty > NUMERIC_LIMITS.MAX_LINE_QTY
  ) {
    throw new Error("La cantidad registrada en la línea original del pedido está fuera de rango.");
  }

  const agreedUnitCents = toExactCents(Number(orderLine.unit_price), "precio unitario original");
  const lineDiscountCents = toExactCents(
    Number(orderLine.discount_amount ?? 0),
    "descuento de línea original",
  );
  const grossLineCents = agreedUnitCents * orderLine.qty;
  if (agreedUnitCents < 0 || lineDiscountCents < 0 || lineDiscountCents > grossLineCents) {
    throw new Error(
      "Los importes de la línea histórica original son incoherentes (precio o descuento fuera de rango).",
    );
  }
  const expectedLineTotalCents = grossLineCents - lineDiscountCents;
  const recordedLineTotalCents = toExactCents(Number(orderLine.line_total), "total de línea original");
  if (recordedLineTotalCents !== expectedLineTotalCents) {
    throw new Error(
      `El total de la línea original ($${fromExactCents(recordedLineTotalCents).toFixed(2)}) no coincide con cantidad × precio − descuento ($${fromExactCents(expectedLineTotalCents).toFixed(2)}).`,
    );
  }

  const { components, unitCostTotalWithIva } = validateAndNormalizeComponentKeys(
    parsed.components,
    "legacy-comp",
  );

  const unitCostCents = toExactCents(unitCostTotalWithIva, "costo unitario con IVA");
  const lineCostCents = unitCostCents * orderLine.qty;
  const maxOrderCents = toExactCents(NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN);
  if (lineCostCents > maxOrderCents) {
    throw new Error("El costo total reconstruido de la línea excede el límite permitido.");
  }

  const lineAgreedTotal = fromExactCents(recordedLineTotalCents);
  const lineCostTotalWithIva = fromExactCents(lineCostCents);
  const lineGrossProfit = fromExactCents(recordedLineTotalCents - lineCostCents);
  const lineGrossMarginPct = calculateSaleMarginPct(lineAgreedTotal, lineCostTotalWithIva, 4);
  const lineMarkupOnCostPct = calculateMarkupOnCostPct(lineAgreedTotal, lineCostTotalWithIva, 4);

  const quotedUnitTotalCents =
    parsed.quotedUnitTotal != null
      ? toExactCents(parsed.quotedUnitTotal, "total unitario cotizado")
      : agreedUnitCents;
  const quotedUnitTotal = fromExactCents(quotedUnitTotalCents);
  const quotedUnitProfit = fromExactCents(quotedUnitTotalCents - unitCostCents);

  return {
    components,
    unitCostTotalWithIva,
    lineCostTotalWithIva,
    lineAgreedTotal,
    lineGrossProfit,
    lineGrossMarginPct,
    lineMarkupOnCostPct,
    quotedUnitTotal,
    quotedUnitProfit,
  };
}
