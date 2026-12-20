import {
  ASSEMBLY_PROFIT_DISCLAIMER,
  buildOrderAssemblyFinancialBreakdown,
  type AssemblyFinancialLineBreakdown,
  type OrderAssemblyBreakdownSummary,
} from "@/lib/assembly-financial-breakdown";
import { ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE } from "@/lib/assembly-order-guard";
import type { AssemblyQuote } from "@/lib/assembly.shared";
import { formatCurrencyMXN, PUBLIC_COMMISSION_PASS_THROUGH_ENABLED } from "@/lib/financing";
import {
  calculateMarkupOnCostPct,
  calculateSaleMarginPct,
  computeCostWithoutIva,
  fromExactCents,
  roundHalfAwayFromZero,
  toExactCents,
} from "@/lib/numeric-precision";
import {
  ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
  summarizeOrderProfitabilityAndCommissions,
  type OrderEditCategory,
  type OrderProfitabilitySummary,
  type PendingOrderEditClassification,
} from "@/lib/order-financial-protection";
import {
  assessOrderLegacyCompatibility,
  RECONSTRUCTED_SNAPSHOT_BADGE_LABEL,
  type OrderLegacyCompatibilityAssessment,
} from "@/lib/order-legacy-compatibility";
import { isPaidOrFulfilledStatus } from "@/lib/order-state";
import type {
  AdminOrderDetailRecord,
  CommissionRatePolicy,
  OrderAccountingHistoryRecord,
  OrderAssemblySnapshotComponent,
  OrderAssemblySnapshotEventRecord,
  OrderAssemblySnapshotHistoryRecord,
} from "@/lib/orders.shared";

// -----------------------------------------------------------------------------
// Constantes y políticas de interfaz administrativa (Bloque 3.5.4-H)
// -----------------------------------------------------------------------------

/**
 * Durante la auditoría de Fase 3.5.4 la ejecución en vivo de reconstrucciones
 * históricas permanece estrictamente bloqueada desde la interfaz administrativa
 * hasta verificar la Migración 08 v6 en PostgreSQL y contar con autorización expresa.
 */
export const LEGACY_RECONSTRUCTION_UI_EXECUTION_AUTHORIZED = false as const;

export const ADMIN_VALUE_UNAVAILABLE_LABEL = "No disponible";

export const CASH_IN_STORE_NO_COMMISSION_LABEL = "No aplica — efectivo en tienda";

export const LEGACY_RECONSTRUCTION_AUDIT_BLOCK_MESSAGE =
  "La interfaz de reconstrucción histórica está preparada para revisión administrativa, pero su ejecución permanece bloqueada hasta verificar la Migración 08 (contrato v6) en PostgreSQL y autorizar su activación.";

export const COMMISSION_PASS_THROUGH_LOCKED_NOTICE =
  "El traslado público de comisiones al cliente en catálogo y carrito permanece desactivado; los modos Cliente 100% y Compartida se muestran solo como referencia interna de acuerdos administrativos.";

// -----------------------------------------------------------------------------
// 1. Formato seguro: distingue explícitamente "No disponible" de $0.00 reales
//    y elimina cualquier salida "-$0", "-$0.00" o "-0.00%"
// -----------------------------------------------------------------------------

function normalizeRoundedZero(value: number, decimals = 2): number {
  const rounded = roundHalfAwayFromZero(value, decimals);
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

export function formatAdminMoneyOrUnavailable(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  const normalized = normalizeRoundedZero(value, 2);
  return formatCurrencyMXN(normalized);
}

export function formatAdminSignedMoneyOrUnavailable(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  const normalized = normalizeRoundedZero(value, 2);
  if (normalized === 0) return formatCurrencyMXN(0);
  return `${normalized > 0 ? "+" : "-"}${formatCurrencyMXN(Math.abs(normalized))}`;
}

/**
 * Formatea deducciones (comisiones o descuentos).
 * Si el importe es 0 o redondea a $0.00 (incluidos -0 o -0.004), muestra siempre "$0.00",
 * nunca "-$0" ni "-$0.00". Solo antepone "-" cuando el importe deducido supera $0.00.
 */
export function formatAdminDeductionMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  const normalized = normalizeRoundedZero(Math.abs(value), 2);
  if (normalized === 0) return formatCurrencyMXN(0);
  return `-${formatCurrencyMXN(normalized)}`;
}

export function formatAdminPercentOrUnavailable(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  const normalized = normalizeRoundedZero(value, decimals);
  return `${normalized.toFixed(decimals)}%`;
}

export function formatAdminSignedPercentOrUnavailable(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  const normalized = normalizeRoundedZero(value, decimals);
  if (normalized === 0) return `${(0).toFixed(decimals)}%`;
  return `${normalized > 0 ? "+" : "-"}${Math.abs(normalized).toFixed(decimals)}%`;
}

// -----------------------------------------------------------------------------
// 2. Sanitización de errores de servidor, concurrencia, permisos y esquema
// -----------------------------------------------------------------------------

export type AdminUiErrorCategory =
  | "concurrency"
  | "permission"
  | "schema_unavailable"
  | "idempotency_conflict"
  | "network"
  | "blocked_operation"
  | "validation"
  | "unknown";

export type SanitizedAdminUiError = {
  category: AdminUiErrorCategory;
  title: string;
  message: string;
  canRetry: boolean;
  suggestReload: boolean;
};

const INTERNAL_ERROR_LEAK_PATTERN =
  /\b(?:SQLSTATE|PG_EXCEPTION|pg_catalog|pg_proc|pg_class|pgrst\d+|relation\s+"|column\s+"|syntax\s+error\s+at|stack\s+trace|service_role|supabase_url|postgres:\/\/|bearer\s+[a-z0-9._-]+|eyJ[a-zA-Z0-9_-]{10,})\b/i;

function extractRawErrorText(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (error instanceof Error) return error.message.trim();
  if (error && typeof error === "object") {
    const obj = error as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof obj["message"] === "string" && obj["message"].trim()) {
      parts.push(obj["message"].trim());
    }
    if (typeof obj["code"] === "string" && obj["code"].trim()) {
      parts.push(obj["code"].trim());
    }
    if (typeof obj["details"] === "string" && obj["details"].trim()) {
      parts.push(obj["details"].trim());
    }
    return parts.join(" · ");
  }
  return "";
}

/**
 * Traduce cualquier error técnico o de negocio a un mensaje claro en español
 * para la interfaz administrativa, sin exponer SQL crudo, códigos internos ni secretos.
 */
export function formatAdminUiError(
  error: unknown,
  fallbackMessage = "No se pudo completar la operación solicitada. Intenta nuevamente.",
): SanitizedAdminUiError {
  const raw = extractRawErrorText(error);
  const lower = raw.toLowerCase();

  if (!raw) {
    return {
      category: "unknown",
      title: "Operación no completada",
      message: fallbackMessage,
      canRetry: true,
      suggestReload: false,
    };
  }

  // Concurrencia / bloqueo / expected_updated_at / 40001
  if (
    /\b40001\b/.test(raw) ||
    lower.includes("serialization") ||
    lower.includes("deadlock") ||
    lower.includes("modificado por otro administrador") ||
    lower.includes("expected_updated_at") ||
    lower.includes("recarga el pedido") ||
    lower.includes("conflicto de concurrencia")
  ) {
    return {
      category: "concurrency",
      title: "Conflicto de edición simultánea",
      message:
        "El registro fue modificado recientemente por otra sesión o administrador. Recarga los datos actuales antes de volver a guardar.",
      canRetry: true,
      suggestReload: true,
    };
  }

  // Idempotencia / reutilización con contenido distinto
  if (
    lower.includes("idempot") ||
    lower.includes("payload_hash") ||
    lower.includes("clave de operación ya fue utilizada") ||
    lower.includes("contenido diferente")
  ) {
    return {
      category: "idempotency_conflict",
      title: "Operación duplicada o ya procesada",
      message:
        "Esta solicitud ya fue registrada con parámetros distintos o está en curso. Recarga el pedido para confirmar el estado actual antes de reintentar.",
      canRetry: false,
      suggestReload: true,
    };
  }

  // Permisos / sesión / RLS / 42501
  if (
    /\b42501\b/.test(raw) ||
    lower.includes("permission denied") ||
    lower.includes("row-level security") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("no tienes permisos") ||
    lower.includes("solo administradores") ||
    lower.includes("inicia sesión") ||
    lower.includes("jwt expired")
  ) {
    return {
      category: "permission",
      title: "Permisos o sesión requeridos",
      message:
        "Tu sesión administrativa expiró o no cuenta con permisos suficientes para esta operación. Vuelve a iniciar sesión e inténtalo de nuevo.",
      canRetry: false,
      suggestReload: true,
    };
  }

  // Esquema / RPC faltante o incompatible (Migración 08)
  if (
    /\b(42p01|42703|42883|pgrst202|pgrst205)\b/i.test(raw) ||
    lower.includes("migración 08") ||
    lower.includes("actualización de protección del historial financiero") ||
    lower.includes("schema cache") ||
    lower.includes("could not find the function") ||
    lower.includes("does not exist")
  ) {
    return {
      category: "schema_unavailable",
      title: "Actualización de protección pendiente",
      message: ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
      canRetry: false,
      suggestReload: false,
    };
  }

  // Red / timeout / servicio temporalmente inaccesible
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econnrefused") ||
    lower.includes("fetch failed") ||
    lower.includes("503") ||
    lower.includes("502")
  ) {
    return {
      category: "network",
      title: "Error de conexión",
      message:
        "No se pudo conectar con el servidor en este momento. Verifica tu conexión e intenta nuevamente.",
      canRetry: true,
      suggestReload: false,
    };
  }

  // Operaciones bloqueadas por reglas de negocio seguras
  if (
    lower.includes("no se puede eliminar") ||
    lower.includes("solo lectura") ||
    lower.includes("está bloqueada") ||
    lower.includes("permanece bloqueada") ||
    lower.includes("no se permite modificar") ||
    lower.includes("cotización archivada") ||
    lower.includes("requiere confirmación") ||
    lower.includes("requiere un motivo")
  ) {
    return {
      category: "blocked_operation",
      title: "Operación protegida",
      message: INTERNAL_ERROR_LEAK_PATTERN.test(raw) ? fallbackMessage : raw,
      canRetry: false,
      suggestReload: false,
    };
  }

  // Si el texto contiene detalles internos de Postgres/red/tokens, jamás filtrarlo
  if (INTERNAL_ERROR_LEAK_PATTERN.test(raw) || /\b(?:ERROR:|DETAIL:|HINT:|CONTEXT:)\b/.test(raw)) {
    return {
      category: "unknown",
      title: "No se pudo completar la operación",
      message: fallbackMessage,
      canRetry: true,
      suggestReload: false,
    };
  }

  return {
    category: "validation",
    title: "Revisa la información capturada",
    message: raw.length > 280 ? `${raw.slice(0, 277)}...` : raw,
    canRetry: true,
    suggestReload: false,
  };
}

// -----------------------------------------------------------------------------
// 3. Presentación clara de los 3 modos de absorción de comisión
// -----------------------------------------------------------------------------

export type CommissionAbsorptionPresentation = {
  mode: "pc_forever_100" | "customer_100" | "shared";
  codeLabel: string;
  title: string;
  shortBadge: string;
  merchantPct: number;
  customerPct: number;
  summary: string;
  publicPassThroughEnabled: boolean;
  publicPolicyNote: string;
};

export function getCommissionAbsorptionPresentation(input: {
  mode?: string | null | undefined;
  merchantPct?: number | null | undefined;
  customerPct?: number | null | undefined;
}): CommissionAbsorptionPresentation {
  const mode: "pc_forever_100" | "customer_100" | "shared" =
    input.mode === "customer_100"
      ? "customer_100"
      : input.mode === "shared"
        ? "shared"
        : "pc_forever_100";

  const merchantPct =
    input.merchantPct != null && Number.isFinite(Number(input.merchantPct))
      ? roundHalfAwayFromZero(Number(input.merchantPct), 2)
      : mode === "pc_forever_100"
        ? 100
        : mode === "customer_100"
          ? 0
          : 50;

  const customerPct =
    input.customerPct != null && Number.isFinite(Number(input.customerPct))
      ? roundHalfAwayFromZero(Number(input.customerPct), 2)
      : roundHalfAwayFromZero(100 - merchantPct, 2);

  if (mode === "customer_100") {
    return {
      mode,
      codeLabel: "Modo B",
      title: "Cliente absorbe 100%",
      shortBadge: "Cliente 100%",
      merchantPct,
      customerPct,
      summary: `PC Forever absorbe ${merchantPct}% y el cliente cubre ${customerPct}% de la comisión registrada en este acuerdo administrativo.`,
      publicPassThroughEnabled: PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
      publicPolicyNote: COMMISSION_PASS_THROUGH_LOCKED_NOTICE,
    };
  }

  if (mode === "shared") {
    return {
      mode,
      codeLabel: "Modo C",
      title: "Absorción compartida",
      shortBadge: `Compartida (${merchantPct}% / ${customerPct}%)`,
      merchantPct,
      customerPct,
      summary: `Comisión repartida: PC Forever absorbe ${merchantPct}% y el cliente cubre ${customerPct}%.`,
      publicPassThroughEnabled: PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
      publicPolicyNote: COMMISSION_PASS_THROUGH_LOCKED_NOTICE,
    };
  }

  return {
    mode: "pc_forever_100",
    codeLabel: "Modo A",
    title: "PC Forever absorbe 100%",
    shortBadge: "PC Forever 100%",
    merchantPct,
    customerPct,
    summary:
      "PC Forever absorbe el 100% de la comisión de cobro; el cliente paga exactamente el precio público acordado sin recargos.",
    publicPassThroughEnabled: PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
    publicPolicyNote:
      "Política pública vigente: precio sin recargos por tarjeta ni traslado público de comisión.",
  };
}

// -----------------------------------------------------------------------------
// 4. Vista financiera privada consolidada (costos con/sin IVA, margen vs ganancia)
// -----------------------------------------------------------------------------

export type PrivateAssemblyLineFinancialView = AssemblyFinancialLineBreakdown & {
  unitCostWithoutIva: number | null;
  unitCostIvaAmount: number | null;
  lineCostWithoutIva: number | null;
  lineCostIvaAmount: number | null;
  lineOriginalQuotedTotal: number | null;
};

export type ActualCommissionDisplayStatus =
  | "reconciled"
  | "not_applicable_cash_in_store"
  | "pending_reconciliation"
  | "unavailable";

export type ActualCommissionDisplayState = {
  status: ActualCommissionDisplayStatus;
  commissionValueLabel: string;
  commissionSubtext: string;
  netValueLabel: string;
  netSubtext: string;
};

/**
 * Resuelve la presentación de comisión real e ingreso neto real sin alterar registros
 * contables ni inventar conciliaciones:
 * - Si existe `actual_commission_amount` registrado, se muestra el dato real intacto.
 * - Si no existe `accounting`, muestra "No disponible".
 * - Si el pedido está pagado/en cumplimiento en efectivo en tienda con comisión estimada 0%
 *   y sin comisión de procesamiento aplicable, muestra "No aplica — efectivo en tienda".
 * - En el resto de modalidades sin conciliar, muestra "Pendiente de conciliar".
 */
export function resolveActualCommissionDisplay(
  detail: Pick<
    AdminOrderDetailRecord,
    "status" | "payment_method" | "payment_channel" | "accounting"
  >,
): ActualCommissionDisplayState {
  const acc = detail.accounting;
  if (!acc) {
    return {
      status: "unavailable",
      commissionValueLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
      commissionSubtext: "Registro histórico sin contabilidad de comisiones",
      netValueLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
      netSubtext: "Registro histórico sin cálculo de ingreso neto",
    };
  }

  const hasActualCommission =
    acc.actual_commission_amount != null && Number.isFinite(Number(acc.actual_commission_amount));
  const hasActualNet =
    acc.actual_net_amount != null && Number.isFinite(Number(acc.actual_net_amount));

  if (hasActualCommission) {
    return {
      status: "reconciled",
      commissionValueLabel: formatAdminMoneyOrUnavailable(Number(acc.actual_commission_amount)),
      commissionSubtext: acc.commission_reconciled_at
        ? `Conciliada el ${new Date(acc.commission_reconciled_at).toLocaleDateString("es-MX")}`
        : "Comisión real registrada en contabilidad",
      netValueLabel: hasActualNet
        ? formatAdminMoneyOrUnavailable(Number(acc.actual_net_amount))
        : ADMIN_VALUE_UNAVAILABLE_LABEL,
      netSubtext: hasActualNet
        ? "Calculado sobre comisión real conciliada"
        : "Neto real no registrado",
    };
  }

  const isCashMethod =
    detail.payment_method === "efectivo" || acc.modality_key_snapshot === "efectivo";
  const effectiveChannel = acc.payment_channel_snapshot ?? detail.payment_channel ?? null;
  const isInStoreChannel =
    effectiveChannel === "mostrador" || effectiveChannel === null || effectiveChannel === "";
  const estimatedPct = normalizeRoundedZero(Number(acc.internal_commission_pct ?? 0), 4);
  const estimatedAmount = normalizeRoundedZero(Number(acc.internal_commission_amount ?? 0), 2);
  const fixedFee = normalizeRoundedZero(Number(acc.payment_fixed_fee_mxn ?? 0), 2);
  const baseFeePct = normalizeRoundedZero(Number(acc.payment_base_fee_pct ?? 0), 4);
  const additionalMsiPct = normalizeRoundedZero(Number(acc.payment_additional_msi_pct ?? 0), 4);
  const noProcessingCommissionApplicable =
    estimatedPct === 0 &&
    estimatedAmount === 0 &&
    fixedFee === 0 &&
    baseFeePct === 0 &&
    additionalMsiPct === 0;

  if (
    isPaidOrFulfilledStatus(detail.status) &&
    isCashMethod &&
    isInStoreChannel &&
    noProcessingCommissionApplicable
  ) {
    return {
      status: "not_applicable_cash_in_store",
      commissionValueLabel: CASH_IN_STORE_NO_COMMISSION_LABEL,
      commissionSubtext: "Pago en efectivo en tienda sin comisión de procesamiento",
      netValueLabel: hasActualNet
        ? formatAdminMoneyOrUnavailable(Number(acc.actual_net_amount))
        : CASH_IN_STORE_NO_COMMISSION_LABEL,
      netSubtext: hasActualNet
        ? "Neto real registrado en contabilidad"
        : "Sin comisión de procesamiento aplicable; consulta el ingreso neto estimado",
    };
  }

  return {
    status: "pending_reconciliation",
    commissionValueLabel: "Pendiente de conciliar",
    commissionSubtext: "Se captura tras liquidación del procesador",
    netValueLabel: hasActualNet
      ? formatAdminMoneyOrUnavailable(Number(acc.actual_net_amount))
      : "Pendiente de conciliar",
    netSubtext: hasActualNet
      ? "Calculado sobre comisión real conciliada"
      : "Disponible al registrar la comisión real",
  };
}

export type HistoricalCostAvailabilityView = {
  hasVerifiableHistoricalCost: boolean;
  historicalCostLabel: string;
  historicalGrossProfitLabel: string;
  historicalMarginLabel: string;
  historicalMarkupOnCostLabel: string;
  explanation: string;
};

export type PrivateOrderFinancialSummary = {
  legacyAssessment: OrderLegacyCompatibilityAssessment;
  assemblyBreakdown: OrderAssemblyBreakdownSummary;
  profitability: OrderProfitabilitySummary;
  assemblyLines: PrivateAssemblyLineFinancialView[];
  /** Presentación de comisión real e ingreso neto real sin inventar conciliaciones. */
  actualCommissionDisplay: ActualCommissionDisplayState;
  /** Disponibilidad explícita de costo, utilidad bruta, margen y ganancia histórica. */
  historicalCostView: HistoricalCostAvailabilityView;
  /** Suma bruta de artículos antes de descuentos de línea y globales. */
  itemsOriginalSubtotal: number;
  /** Suma de descuentos aplicados a nivel línea. */
  lineDiscountsTotal: number;
  /** Descuento administrativo global a nivel pedido. */
  orderLevelDiscount: number;
  /** Suma total de descuentos (línea + pedido). */
  totalDiscounts: number;
  /** Costo de envío (null si está pendiente por acordar). */
  shippingCost: number | null;
  /** Importe original registrado en contabilidad o calculado antes de descuento global. */
  originalOrderAmount: number;
  /** Importe final acordado cobrado al cliente. */
  agreedOrderAmount: number;
  /** Costos históricos de ensambles (null si faltan snapshots; jamás $0.00 inventado). */
  assemblyCostWithIva: number | null;
  assemblyCostWithoutIva: number | null;
  assemblyCostIvaAmount: number | null;
  /** Utilidad bruta de ensambles (venta pactada - costo con IVA). */
  assemblyGrossProfit: number | null;
  /** Margen sobre precio de venta: `(venta - costo) / venta * 100`. */
  assemblySaleMarginPct: number | null;
  /** Ganancia sobre costo (markup): `(venta - costo) / costo * 100`. */
  assemblyMarkupOnCostPct: number | null;
  /** Comisiones e ingreso neto (null cuando falta contabilidad histórica). */
  estimatedCommissionPct: number | null;
  estimatedCommissionAmount: number | null;
  actualCommissionAmount: number | null;
  merchantAbsorbedCommissionAmount: number | null;
  customerAbsorbedCommissionAmount: number | null;
  estimatedNetRevenue: number | null;
  actualNetRevenue: number | null;
  absorption: CommissionAbsorptionPresentation | null;
  /** Utilidad operativa de ensambles después de comisión asignada (NO es utilidad neta contable final). */
  assemblyProfitAfterCommission: number | null;
  assemblyProfitAfterDiscountAndCommission: number | null;
  isFinalAccountingNetProfit: false;
  profitDisclaimer: string;
  orderProfitDisclaimer: string;
};

export function buildPrivateOrderFinancialSummary(
  detail: AdminOrderDetailRecord,
): PrivateOrderFinancialSummary {
  const legacyAssessment = assessOrderLegacyCompatibility({
    orderItems: detail.order_items,
    accounting: detail.accounting,
    accountingHistory: detail.accounting_history,
    assemblySnapshots: detail.assembly_snapshots,
    assemblySnapshotHistory: detail.assembly_snapshot_history,
  });

  const assemblyBreakdown = buildOrderAssemblyFinancialBreakdown({
    orderItems: detail.order_items,
    snapshots: detail.assembly_snapshots,
    snapshotHistory: detail.assembly_snapshot_history,
    accounting: detail.accounting,
    orderDiscountAmount: Number(detail.discount_amount ?? 0),
  });

  const profitability = summarizeOrderProfitabilityAndCommissions({
    orderTotal: Number(detail.total ?? 0),
    accounting: detail.accounting,
    assemblySnapshots: assemblyBreakdown.lines
      .filter((line) => line.hasSnapshot && line.lineCostWithIva !== null)
      .map((line) => ({
        line_agreed_total: line.lineAgreedTotal,
        line_cost_total_with_iva: line.lineCostWithIva!,
      })),
  });

  let itemsOriginalCents = 0;
  let lineDiscountsCents = 0;
  for (const item of detail.order_items) {
    const unitCents = toExactCents(Number(item.unit_price ?? 0));
    const qty = Math.max(0, Math.trunc(Number(item.qty ?? 0)));
    const discCents = Math.max(0, toExactCents(Number(item.discount_amount ?? 0)));
    itemsOriginalCents += unitCents * qty;
    lineDiscountsCents += discCents;
  }

  const orderLevelDiscountCents = Math.max(0, toExactCents(Number(detail.discount_amount ?? 0)));
  const totalDiscountsCents = lineDiscountsCents + orderLevelDiscountCents;
  const shippingCost = detail.shipping_cost_pending ? null : Number(detail.shipping_cost ?? 0);
  const agreedOrderAmount =
    detail.accounting?.agreed_final_amount != null &&
    Number.isFinite(Number(detail.accounting.agreed_final_amount))
      ? Number(detail.accounting.agreed_final_amount)
      : Number(detail.total ?? 0);

  const originalOrderAmount =
    detail.accounting?.original_amount != null &&
    Number.isFinite(Number(detail.accounting.original_amount))
      ? Number(detail.accounting.original_amount)
      : fromExactCents(
          itemsOriginalCents + (shippingCost != null ? toExactCents(shippingCost) : 0),
        );

  const assemblyLines: PrivateAssemblyLineFinancialView[] = assemblyBreakdown.lines.map((line) => {
    const unitSplit =
      line.unitCostWithIva != null ? computeCostWithoutIva(line.unitCostWithIva, 16) : null;
    const lineSplit =
      line.lineCostWithIva != null ? computeCostWithoutIva(line.lineCostWithIva, 16) : null;
    const lineOriginalQuotedTotal =
      line.quotedUnitTotal != null
        ? fromExactCents(toExactCents(line.quotedUnitTotal) * line.lineQty)
        : null;

    return {
      ...line,
      unitCostWithoutIva: unitSplit?.costWithoutIva ?? null,
      unitCostIvaAmount: unitSplit?.ivaAmount ?? null,
      lineCostWithoutIva: lineSplit?.costWithoutIva ?? null,
      lineCostIvaAmount: lineSplit?.ivaAmount ?? null,
      lineOriginalQuotedTotal,
    };
  });

  const totalCostSplit =
    assemblyBreakdown.totalAssemblyCostWithIva != null
      ? computeCostWithoutIva(assemblyBreakdown.totalAssemblyCostWithIva, 16)
      : null;

  const acc = detail.accounting;
  const absorption = acc
    ? getCommissionAbsorptionPresentation({
        mode: acc.commission_absorption_mode,
        merchantPct: acc.merchant_absorption_pct,
        customerPct: acc.customer_absorption_pct,
      })
    : null;

  const estimatedCommissionPct =
    acc && Number.isFinite(Number(acc.internal_commission_pct))
      ? roundHalfAwayFromZero(Number(acc.internal_commission_pct), 4)
      : null;

  const merchantAbsorbedCommissionAmount =
    acc &&
    (acc.merchant_absorbed_commission_amount != null ||
      acc.internal_commission_amount != null)
      ? Number(acc.merchant_absorbed_commission_amount ?? acc.internal_commission_amount)
      : null;

  const customerAbsorbedCommissionAmount =
    acc && acc.customer_absorbed_commission_amount != null
      ? Number(acc.customer_absorbed_commission_amount)
      : acc
        ? 0
        : null;

  const actualCommissionDisplay = resolveActualCommissionDisplay(detail);

  const hasVerifiableHistoricalCost =
    assemblyLines.length > 0 &&
    assemblyLines.every((line) => line.hasSnapshot && line.lineCostWithIva != null) &&
    detail.order_items.length === assemblyLines.length;

  const historicalCostView: HistoricalCostAvailabilityView = hasVerifiableHistoricalCost
    ? {
        hasVerifiableHistoricalCost: true,
        historicalCostLabel: formatAdminMoneyOrUnavailable(assemblyBreakdown.totalAssemblyCostWithIva),
        historicalGrossProfitLabel: formatAdminMoneyOrUnavailable(
          assemblyBreakdown.totalAssemblyGrossProfit,
        ),
        historicalMarginLabel: formatAdminPercentOrUnavailable(
          assemblyBreakdown.totalAssemblyGrossMarginPct,
        ),
        historicalMarkupOnCostLabel: formatAdminPercentOrUnavailable(
          assemblyBreakdown.totalAssemblyMarkupOnCostPct,
        ),
        explanation: "Costos históricos congelados mediante snapshots verificables del pedido.",
      }
    : {
        hasVerifiableHistoricalCost: false,
        historicalCostLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
        historicalGrossProfitLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
        historicalMarginLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
        historicalMarkupOnCostLabel: ADMIN_VALUE_UNAVAILABLE_LABEL,
        explanation:
          "Este pedido histórico anterior a la Migración 08 no cuenta con costo histórico verificable registrado. No se consulta el costo actual del catálogo ni se fabrican snapshots retroactivos.",
      };

  return {
    legacyAssessment,
    assemblyBreakdown,
    profitability,
    assemblyLines,
    actualCommissionDisplay,
    historicalCostView,
    itemsOriginalSubtotal: fromExactCents(itemsOriginalCents),
    lineDiscountsTotal: fromExactCents(lineDiscountsCents),
    orderLevelDiscount: fromExactCents(orderLevelDiscountCents),
    totalDiscounts: fromExactCents(totalDiscountsCents),
    shippingCost,
    originalOrderAmount,
    agreedOrderAmount,
    assemblyCostWithIva: assemblyBreakdown.totalAssemblyCostWithIva,
    assemblyCostWithoutIva: totalCostSplit?.costWithoutIva ?? null,
    assemblyCostIvaAmount: totalCostSplit?.ivaAmount ?? null,
    assemblyGrossProfit: assemblyBreakdown.totalAssemblyGrossProfit,
    assemblySaleMarginPct: assemblyBreakdown.totalAssemblyGrossMarginPct,
    assemblyMarkupOnCostPct: assemblyBreakdown.totalAssemblyMarkupOnCostPct,
    estimatedCommissionPct,
    estimatedCommissionAmount: profitability.estimatedCommissionAmount,
    actualCommissionAmount: profitability.actualCommissionAmount,
    merchantAbsorbedCommissionAmount,
    customerAbsorbedCommissionAmount,
    estimatedNetRevenue: profitability.estimatedNetRevenue,
    actualNetRevenue: profitability.actualNetRevenue,
    absorption,
    assemblyProfitAfterCommission: assemblyBreakdown.totalAssemblyProfitAfterCommission,
    assemblyProfitAfterDiscountAndCommission:
      assemblyBreakdown.totalAssemblyProfitAfterDiscountAndCommission,
    isFinalAccountingNetProfit: false,
    profitDisclaimer: ASSEMBLY_PROFIT_DISCLAIMER,
    orderProfitDisclaimer: ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
  };
}

// -----------------------------------------------------------------------------
// 5. Historial visual y clasificación de versiones (ensambles y contabilidad)
// -----------------------------------------------------------------------------

export type VersionStatusBadgeKind =
  | "original"
  | "vigente"
  | "sustituido"
  | "retirado"
  | "convertido"
  | "reconstruido";

export type VersionStatusTag = {
  kind: VersionStatusBadgeKind;
  label: string;
};

export type AssemblyHistoryVersionView = {
  id: string;
  lineIdentityId: string;
  versionNumber: number;
  previousVersionId: string | null;
  assemblyQuoteId: string | null;
  quoteFolio: string;
  quoteProjectName: string;
  eventType: OrderAssemblySnapshotHistoryRecord["event_type"];
  eventLabel: string;
  recordOrigin: "original" | "reconstructed";
  evidenceReference: string | null;
  changeReason: string;
  actorName: string;
  actorEmail: string | null;
  capturedAt: string;
  lineQty: number;
  unitCostWithIva: number;
  unitCostWithoutIva: number;
  lineCostWithIva: number;
  lineCostWithoutIva: number;
  lineCostIvaAmount: number;
  quotedUnitTotal: number;
  agreedUnitPrice: number;
  lineDiscountAmount: number;
  lineAgreedTotal: number;
  lineGrossProfit: number;
  saleMarginPct: number | null;
  markupOnCostPct: number | null;
  components: OrderAssemblySnapshotComponent[];
  isCurrentPointer: boolean;
  isLineActive: boolean;
  tags: VersionStatusTag[];
  raw: OrderAssemblySnapshotHistoryRecord;
};

export type AssemblyLifecycleEventView = {
  id: string;
  lineIdentityId: string;
  eventType: OrderAssemblySnapshotEventRecord["event_type"];
  label: string;
  statusTag: VersionStatusTag | null;
  reason: string;
  actorName: string;
  actorEmail: string | null;
  createdAt: string;
  fromItemType: string | null;
  toItemType: string | null;
  fromQuoteId: string | null;
  toQuoteId: string | null;
};

export type AssemblyLineHistoryGroup = {
  lineIdentityId: string;
  displayName: string;
  quoteFolio: string;
  isLineActive: boolean;
  lineOutcomeTag: VersionStatusTag;
  versions: AssemblyHistoryVersionView[];
  lifecycleEvents: AssemblyLifecycleEventView[];
};

const ASSEMBLY_EVENT_LABELS: Record<OrderAssemblySnapshotEventRecord["event_type"], string> = {
  created: "Captura inicial del ensamble",
  commercial_updated: "Modificación comercial",
  quote_substituted: "Sustitución de cotización",
  snapshot_refreshed: "Actualización explícita de snapshot",
  reconstructed: "Reconstrucción histórica verificada",
  line_removed: "Línea de ensamble retirada del pedido",
  line_converted: "Línea convertida a otro tipo de artículo",
};

export function classifyAssemblyHistoryVersionTags(input: {
  version: Pick<
    OrderAssemblySnapshotHistoryRecord,
    "id" | "version_number" | "event_type" | "record_origin"
  >;
  isCurrentPointer: boolean;
  isLatestVersionOfLine: boolean;
  isLineActive: boolean;
  terminalEventType: "line_removed" | "line_converted" | null;
}): VersionStatusTag[] {
  const tags: VersionStatusTag[] = [];
  const isReconstructed =
    input.version.record_origin === "reconstructed" || input.version.event_type === "reconstructed";

  if (isReconstructed) {
    tags.push({ kind: "reconstruido", label: RECONSTRUCTED_SNAPSHOT_BADGE_LABEL });
  } else if (input.version.version_number === 1 || input.version.event_type === "created") {
    tags.push({ kind: "original", label: "Original" });
  }

  if (input.isLineActive && input.isCurrentPointer) {
    tags.push({ kind: "vigente", label: "Vigente" });
  } else if (!input.isLineActive && input.isLatestVersionOfLine) {
    if (input.terminalEventType === "line_converted") {
      tags.push({ kind: "convertido", label: "Convertido" });
    } else {
      tags.push({ kind: "retirado", label: "Retirado" });
    }
  } else if (!input.isCurrentPointer) {
    tags.push({ kind: "sustituido", label: "Sustituido" });
  }

  return tags;
}

export function buildAssemblyVersionTimeline(
  detail: AdminOrderDetailRecord,
): AssemblyLineHistoryGroup[] {
  const activeItemById = new Map(detail.order_items.map((item) => [item.id, item]));
  const currentPointerByLineId = new Map(
    detail.assembly_snapshots.map((snap) => [snap.order_item_id, snap]),
  );

  const historyByLine = new Map<string, OrderAssemblySnapshotHistoryRecord[]>();
  for (const record of detail.assembly_snapshot_history ?? []) {
    const arr = historyByLine.get(record.line_identity_id) ?? [];
    arr.push(record);
    historyByLine.set(record.line_identity_id, arr);
  }

  // Respaldo para pedidos con puntero vigente pero sin filas de history cargadas
  for (const snap of detail.assembly_snapshots) {
    if (historyByLine.has(snap.order_item_id)) continue;
    historyByLine.set(snap.order_item_id, [
      {
        id: snap.current_version_id ?? snap.id,
        schema_version: snap.schema_version,
        order_id: snap.order_id,
        line_identity_id: snap.order_item_id,
        assembly_quote_id: snap.assembly_quote_id || null,
        version_number: snap.version_number ?? 1,
        previous_version_id: null,
        event_type: snap.record_origin === "reconstructed" ? "reconstructed" : "created",
        record_origin: snap.record_origin ?? "original",
        evidence_reference: snap.evidence_reference ?? null,
        change_reason: snap.change_reason ?? "Captura inicial al crear el pedido",
        quote_folio: snap.quote_folio,
        quote_project_name: snap.quote_project_name,
        quote_customer_name: snap.quote_customer_name,
        quote_customer_contact: snap.quote_customer_contact,
        quote_validity_days: snap.quote_validity_days,
        quote_notes: snap.quote_notes,
        quote_created_at: snap.quote_created_at,
        quote_updated_at: snap.quote_updated_at,
        components: snap.components,
        unit_cost_total_with_iva: snap.unit_cost_total_with_iva,
        quoted_gain_percent: snap.quoted_gain_percent,
        quoted_unit_profit: snap.quoted_unit_profit,
        quoted_unit_total: snap.quoted_unit_total,
        line_qty: snap.line_qty,
        agreed_unit_price: snap.agreed_unit_price,
        line_discount_amount: snap.line_discount_amount,
        line_agreed_total: snap.line_agreed_total,
        line_cost_total_with_iva: snap.line_cost_total_with_iva,
        line_gross_profit: snap.line_gross_profit,
        line_gross_margin_pct: snap.line_gross_margin_pct,
        captured_by: snap.captured_by,
        captured_by_name: snap.captured_by_name ?? "Administrador",
        captured_by_email: snap.captured_by_email ?? null,
        captured_at: snap.captured_at,
      },
    ]);
  }

  const eventsByLine = new Map<string, OrderAssemblySnapshotEventRecord[]>();
  for (const ev of detail.assembly_snapshot_events ?? []) {
    const arr = eventsByLine.get(ev.line_identity_id) ?? [];
    arr.push(ev);
    eventsByLine.set(ev.line_identity_id, arr);
  }

  const allLineIds = new Set<string>([
    ...historyByLine.keys(),
    ...eventsByLine.keys(),
  ]);

  const groups: AssemblyLineHistoryGroup[] = [];

  for (const lineIdentityId of allLineIds) {
    const activeItem = activeItemById.get(lineIdentityId) ?? null;
    const isLineActive = Boolean(activeItem && activeItem.item_type === "assembly");
    const pointer = currentPointerByLineId.get(lineIdentityId) ?? null;

    const rawEvents = [...(eventsByLine.get(lineIdentityId) ?? [])].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
    const terminalEvent = rawEvents.find(
      (ev) => ev.event_type === "line_removed" || ev.event_type === "line_converted",
    );
    const terminalEventType: "line_removed" | "line_converted" | null =
      terminalEvent?.event_type === "line_converted"
        ? "line_converted"
        : terminalEvent?.event_type === "line_removed"
          ? "line_removed"
          : !isLineActive && activeItem && activeItem.item_type !== "assembly"
            ? "line_converted"
            : !isLineActive
              ? "line_removed"
              : null;

    const rawVersions = [...(historyByLine.get(lineIdentityId) ?? [])].sort(
      (a, b) => b.version_number - a.version_number,
    );
    const maxVersion = rawVersions[0]?.version_number ?? 0;

    const versions: AssemblyHistoryVersionView[] = rawVersions.map((ver) => {
      const isCurrentPointer = Boolean(
        isLineActive &&
          ((pointer?.current_version_id && pointer.current_version_id === ver.id) ||
            (!pointer?.current_version_id && pointer && ver.version_number === maxVersion) ||
            (!pointer &&
              ver.record_origin === "reconstructed" &&
              ver.version_number === maxVersion)),
      );
      const unitSplit = computeCostWithoutIva(Number(ver.unit_cost_total_with_iva), 16);
      const lineSplit = computeCostWithoutIva(Number(ver.line_cost_total_with_iva), 16);
      const saleMarginPct = calculateSaleMarginPct(
        Number(ver.line_agreed_total),
        Number(ver.line_cost_total_with_iva),
        4,
      );
      const markupOnCostPct = calculateMarkupOnCostPct(
        Number(ver.line_agreed_total),
        Number(ver.line_cost_total_with_iva),
        4,
      );

      return {
        id: ver.id,
        lineIdentityId,
        versionNumber: ver.version_number,
        previousVersionId: ver.previous_version_id,
        assemblyQuoteId: ver.assembly_quote_id,
        quoteFolio: ver.quote_folio,
        quoteProjectName: ver.quote_project_name,
        eventType: ver.event_type,
        eventLabel: ASSEMBLY_EVENT_LABELS[ver.event_type] ?? ver.event_type,
        recordOrigin: ver.record_origin === "reconstructed" ? "reconstructed" : "original",
        evidenceReference: ver.evidence_reference ?? null,
        changeReason: ver.change_reason,
        actorName: ver.captured_by_name || "Administrador",
        actorEmail: ver.captured_by_email ?? null,
        capturedAt: ver.captured_at,
        lineQty: ver.line_qty,
        unitCostWithIva: Number(ver.unit_cost_total_with_iva),
        unitCostWithoutIva: unitSplit.costWithoutIva,
        lineCostWithIva: Number(ver.line_cost_total_with_iva),
        lineCostWithoutIva: lineSplit.costWithoutIva,
        lineCostIvaAmount: lineSplit.ivaAmount,
        quotedUnitTotal: Number(ver.quoted_unit_total),
        agreedUnitPrice: Number(ver.agreed_unit_price),
        lineDiscountAmount: Number(ver.line_discount_amount),
        lineAgreedTotal: Number(ver.line_agreed_total),
        lineGrossProfit: Number(ver.line_gross_profit),
        saleMarginPct,
        markupOnCostPct,
        components: ver.components ?? [],
        isCurrentPointer,
        isLineActive,
        tags: classifyAssemblyHistoryVersionTags({
          version: ver,
          isCurrentPointer,
          isLatestVersionOfLine: ver.version_number === maxVersion,
          isLineActive,
          terminalEventType,
        }),
        raw: ver,
      };
    });

    const lifecycleEvents: AssemblyLifecycleEventView[] = rawEvents.map((ev) => ({
      id: ev.id,
      lineIdentityId,
      eventType: ev.event_type,
      label: ASSEMBLY_EVENT_LABELS[ev.event_type] ?? ev.event_type,
      statusTag:
        ev.event_type === "line_removed"
          ? { kind: "retirado", label: "Retirado" }
          : ev.event_type === "line_converted"
            ? { kind: "convertido", label: "Convertido" }
            : ev.event_type === "reconstructed"
              ? { kind: "reconstruido", label: "Reconstruido" }
              : null,
      reason: ev.reason,
      actorName: ev.actor_name || "Administrador",
      actorEmail: ev.actor_email ?? null,
      createdAt: ev.created_at,
      fromItemType: ev.from_item_type,
      toItemType: ev.to_item_type,
      fromQuoteId: ev.from_assembly_quote_id,
      toQuoteId: ev.to_assembly_quote_id,
    }));

    const latestVersion = versions[0];
    const lineOutcomeTag: VersionStatusTag = isLineActive
      ? latestVersion?.recordOrigin === "reconstructed"
        ? { kind: "reconstruido", label: "Activa · Reconstruida" }
        : { kind: "vigente", label: "Línea vigente" }
      : terminalEventType === "line_converted"
        ? { kind: "convertido", label: "Línea convertida" }
        : { kind: "retirado", label: "Línea retirada" };

    groups.push({
      lineIdentityId,
      displayName: activeItem?.name || latestVersion?.quoteProjectName || "Ensamble histórico",
      quoteFolio: latestVersion?.quoteFolio || "Sin folio",
      isLineActive,
      lineOutcomeTag,
      versions,
      lifecycleEvents,
    });
  }

  return groups.sort((a, b) => {
    if (a.isLineActive !== b.isLineActive) return a.isLineActive ? -1 : 1;
    return a.quoteFolio.localeCompare(b.quoteFolio);
  });
}

// -----------------------------------------------------------------------------
// 6. Historial visual de contabilidad del pedido
// -----------------------------------------------------------------------------

export type AccountingVersionView = {
  id: string;
  versionNumber: number;
  eventType: OrderAccountingHistoryRecord["event_type"];
  eventLabel: string;
  ratePolicyApplied: OrderAccountingHistoryRecord["rate_policy_applied"];
  ratePolicyLabel: string;
  changeCategories: string[];
  reason: string;
  actorName: string;
  actorEmail: string | null;
  createdAt: string;
  isCurrent: boolean;
  tags: VersionStatusTag[];
  previousSnapshot: Record<string, string | number | boolean | null> | null;
  newSnapshot: Record<string, string | number | boolean | null>;
  deltaSummary: Record<string, string | number | boolean | null>;
  raw: OrderAccountingHistoryRecord;
};

const ACCOUNTING_EVENT_LABELS: Record<OrderAccountingHistoryRecord["event_type"], string> = {
  created: "Registro contable inicial",
  commercial_updated: "Actualización por cambio comercial",
  financial_updated: "Actualización de condiciones financieras",
  commercial_and_financial_updated: "Actualización comercial y financiera",
  reconciled: "Conciliación de comisión real",
};

const RATE_POLICY_LABELS: Record<OrderAccountingHistoryRecord["rate_policy_applied"], string> = {
  initial_snapshot: "Tarifas capturadas al crear pedido",
  keep_historical: "Tarifas históricas conservadas",
  use_current: "Tarifas vigentes aplicadas",
  reconciliation_only: "Conciliación de comisión real",
};

export function buildAccountingVersionTimeline(
  detail: AdminOrderDetailRecord,
): AccountingVersionView[] {
  const sorted = [...(detail.accounting_history ?? [])].sort(
    (a, b) => b.version_number - a.version_number,
  );
  const maxVersion = sorted[0]?.version_number ?? 0;

  return sorted.map((entry) => {
    const isCurrent = entry.version_number === maxVersion;
    const tags: VersionStatusTag[] = [];
    if (entry.version_number === 1 || entry.event_type === "created") {
      tags.push({ kind: "original", label: "Original" });
    }
    if (isCurrent) {
      tags.push({ kind: "vigente", label: "Vigente" });
    } else {
      tags.push({ kind: "sustituido", label: "Sustituido" });
    }

    return {
      id: entry.id,
      versionNumber: entry.version_number,
      eventType: entry.event_type,
      eventLabel: ACCOUNTING_EVENT_LABELS[entry.event_type] ?? entry.event_type,
      ratePolicyApplied: entry.rate_policy_applied,
      ratePolicyLabel: RATE_POLICY_LABELS[entry.rate_policy_applied] ?? entry.rate_policy_applied,
      changeCategories: entry.change_categories ?? [],
      reason: entry.reason,
      actorName: entry.actor_name || "Administrador",
      actorEmail: entry.actor_email ?? null,
      createdAt: entry.created_at,
      isCurrent,
      tags,
      previousSnapshot: entry.previous_snapshot,
      newSnapshot: entry.new_snapshot,
      deltaSummary: entry.delta_summary,
      raw: entry,
    };
  });
}

// -----------------------------------------------------------------------------
// 7. Comparador de versiones de solo lectura (ensambles y contabilidad)
// -----------------------------------------------------------------------------

export type VersionFieldDiff = {
  key: string;
  label: string;
  kind: "money" | "percent" | "number" | "text";
  beforeDisplay: string;
  afterDisplay: string;
  deltaDisplay: string | null;
  changed: boolean;
  direction: "up" | "down" | "neutral";
};

export type AssemblyComponentDiff = {
  key: string;
  slot: string;
  name: string;
  status: "added" | "removed" | "modified" | "unchanged";
  beforeQty: number | null;
  afterQty: number | null;
  beforeUnitCost: number | null;
  afterUnitCost: number | null;
  beforeLineCost: number | null;
  afterLineCost: number | null;
  lineCostDelta: number;
};

export type AssemblyVersionComparison = {
  fromVersion: AssemblyHistoryVersionView;
  toVersion: AssemblyHistoryVersionView;
  fieldDiffs: VersionFieldDiff[];
  componentDiffs: AssemblyComponentDiff[];
  hasAnyChange: boolean;
  isReadOnly: true;
};

function makeNumericDiff(input: {
  key: string;
  label: string;
  kind: "money" | "percent" | "number";
  before: number | null;
  after: number | null;
}): VersionFieldDiff {
  const beforeNum = input.before;
  const afterNum = input.after;
  const changed = beforeNum !== afterNum;

  if (input.kind === "money") {
    const delta =
      beforeNum != null && afterNum != null
        ? fromExactCents(toExactCents(afterNum) - toExactCents(beforeNum))
        : null;
    return {
      key: input.key,
      label: input.label,
      kind: "money",
      beforeDisplay: formatAdminMoneyOrUnavailable(beforeNum),
      afterDisplay: formatAdminMoneyOrUnavailable(afterNum),
      deltaDisplay: delta != null && delta !== 0 ? formatAdminSignedMoneyOrUnavailable(delta) : null,
      changed: delta != null ? delta !== 0 : changed,
      direction: delta == null || delta === 0 ? "neutral" : delta > 0 ? "up" : "down",
    };
  }

  if (input.kind === "percent") {
    const delta =
      beforeNum != null && afterNum != null
        ? roundHalfAwayFromZero(afterNum - beforeNum, 2)
        : null;
    return {
      key: input.key,
      label: input.label,
      kind: "percent",
      beforeDisplay: formatAdminPercentOrUnavailable(beforeNum),
      afterDisplay: formatAdminPercentOrUnavailable(afterNum),
      deltaDisplay:
        delta != null && delta !== 0 ? formatAdminSignedPercentOrUnavailable(delta) : null,
      changed: delta != null ? delta !== 0 : changed,
      direction: delta == null || delta === 0 ? "neutral" : delta > 0 ? "up" : "down",
    };
  }

  const delta = beforeNum != null && afterNum != null ? afterNum - beforeNum : null;
  return {
    key: input.key,
    label: input.label,
    kind: "number",
    beforeDisplay: beforeNum != null ? String(beforeNum) : ADMIN_VALUE_UNAVAILABLE_LABEL,
    afterDisplay: afterNum != null ? String(afterNum) : ADMIN_VALUE_UNAVAILABLE_LABEL,
    deltaDisplay: delta != null && delta !== 0 ? `${delta > 0 ? "+" : ""}${delta}` : null,
    changed: delta != null ? delta !== 0 : changed,
    direction: delta == null || delta === 0 ? "neutral" : delta > 0 ? "up" : "down",
  };
}

export function compareAssemblySnapshotVersions(
  fromVersion: AssemblyHistoryVersionView,
  toVersion: AssemblyHistoryVersionView,
): AssemblyVersionComparison {
  const fieldDiffs: VersionFieldDiff[] = [
    {
      key: "quote_folio",
      label: "Cotización / Folio",
      kind: "text",
      beforeDisplay: fromVersion.quoteFolio,
      afterDisplay: toVersion.quoteFolio,
      deltaDisplay: null,
      changed:
        fromVersion.quoteFolio !== toVersion.quoteFolio ||
        fromVersion.assemblyQuoteId !== toVersion.assemblyQuoteId,
      direction: "neutral",
    },
    makeNumericDiff({
      key: "line_qty",
      label: "Cantidad de ensambles",
      kind: "number",
      before: fromVersion.lineQty,
      after: toVersion.lineQty,
    }),
    makeNumericDiff({
      key: "unit_cost_without_iva",
      label: "Costo unitario sin IVA",
      kind: "money",
      before: fromVersion.unitCostWithoutIva,
      after: toVersion.unitCostWithoutIva,
    }),
    makeNumericDiff({
      key: "unit_cost_with_iva",
      label: "Costo unitario con IVA",
      kind: "money",
      before: fromVersion.unitCostWithIva,
      after: toVersion.unitCostWithIva,
    }),
    makeNumericDiff({
      key: "line_cost_with_iva",
      label: "Costo total con IVA",
      kind: "money",
      before: fromVersion.lineCostWithIva,
      after: toVersion.lineCostWithIva,
    }),
    makeNumericDiff({
      key: "agreed_unit_price",
      label: "Precio unitario pactado",
      kind: "money",
      before: fromVersion.agreedUnitPrice,
      after: toVersion.agreedUnitPrice,
    }),
    makeNumericDiff({
      key: "line_discount_amount",
      label: "Descuento de línea",
      kind: "money",
      before: fromVersion.lineDiscountAmount,
      after: toVersion.lineDiscountAmount,
    }),
    makeNumericDiff({
      key: "line_agreed_total",
      label: "Importe pactado de línea",
      kind: "money",
      before: fromVersion.lineAgreedTotal,
      after: toVersion.lineAgreedTotal,
    }),
    makeNumericDiff({
      key: "line_gross_profit",
      label: "Utilidad bruta",
      kind: "money",
      before: fromVersion.lineGrossProfit,
      after: toVersion.lineGrossProfit,
    }),
    makeNumericDiff({
      key: "sale_margin_pct",
      label: "Margen sobre venta (%)",
      kind: "percent",
      before: fromVersion.saleMarginPct,
      after: toVersion.saleMarginPct,
    }),
    makeNumericDiff({
      key: "markup_on_cost_pct",
      label: "Ganancia sobre costo (%)",
      kind: "percent",
      before: fromVersion.markupOnCostPct,
      after: toVersion.markupOnCostPct,
    }),
  ];

  const beforeMap = new Map(fromVersion.components.map((c) => [c.key, c]));
  const afterMap = new Map(toVersion.components.map((c) => [c.key, c]));
  const allKeys = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()]));

  const componentDiffs: AssemblyComponentDiff[] = allKeys.map((key) => {
    const before = beforeMap.get(key) ?? null;
    const after = afterMap.get(key) ?? null;

    if (!before && after) {
      return {
        key,
        slot: after.slot,
        name: after.name,
        status: "added",
        beforeQty: null,
        afterQty: after.quantity,
        beforeUnitCost: null,
        afterUnitCost: Number(after.unit_cost),
        beforeLineCost: null,
        afterLineCost: Number(after.line_cost),
        lineCostDelta: Number(after.line_cost),
      };
    }

    if (before && !after) {
      return {
        key,
        slot: before.slot,
        name: before.name,
        status: "removed",
        beforeQty: before.quantity,
        afterQty: null,
        beforeUnitCost: Number(before.unit_cost),
        afterUnitCost: null,
        beforeLineCost: Number(before.line_cost),
        afterLineCost: null,
        lineCostDelta: -Number(before.line_cost),
      };
    }

    const b = before!;
    const a = after!;
    const lineCostDelta = fromExactCents(
      toExactCents(Number(a.line_cost)) - toExactCents(Number(b.line_cost)),
    );
    const modified =
      b.name !== a.name ||
      b.quantity !== a.quantity ||
      toExactCents(Number(b.unit_cost)) !== toExactCents(Number(a.unit_cost)) ||
      lineCostDelta !== 0;

    return {
      key,
      slot: a.slot || b.slot,
      name: a.name || b.name,
      status: modified ? "modified" : "unchanged",
      beforeQty: b.quantity,
      afterQty: a.quantity,
      beforeUnitCost: Number(b.unit_cost),
      afterUnitCost: Number(a.unit_cost),
      beforeLineCost: Number(b.line_cost),
      afterLineCost: Number(a.line_cost),
      lineCostDelta,
    };
  });

  const hasAnyChange =
    fieldDiffs.some((d) => d.changed) || componentDiffs.some((c) => c.status !== "unchanged");

  return {
    fromVersion,
    toVersion,
    fieldDiffs,
    componentDiffs,
    hasAnyChange,
    isReadOnly: true,
  };
}

export type AccountingVersionComparison = {
  fromVersion: AccountingVersionView;
  toVersion: AccountingVersionView;
  fieldDiffs: VersionFieldDiff[];
  hasAnyChange: boolean;
  isReadOnly: true;
};

function readSnapshotNumber(
  snap: Record<string, string | number | boolean | null> | null,
  key: string,
): number | null {
  if (!snap) return null;
  const val = snap[key];
  if (val === null || val === undefined || val === "") return null;
  const num = typeof val === "number" ? val : Number.parseFloat(String(val));
  return Number.isFinite(num) ? num : null;
}

function readSnapshotText(
  snap: Record<string, string | number | boolean | null> | null,
  key: string,
): string {
  if (!snap) return ADMIN_VALUE_UNAVAILABLE_LABEL;
  const val = snap[key];
  if (val === null || val === undefined || String(val).trim() === "") {
    return ADMIN_VALUE_UNAVAILABLE_LABEL;
  }
  return String(val);
}

export function compareAccountingHistoryVersions(
  fromVersion: AccountingVersionView,
  toVersion: AccountingVersionView,
): AccountingVersionComparison {
  const beforeSnap = fromVersion.newSnapshot;
  const afterSnap = toVersion.newSnapshot;

  const textField = (key: string, label: string): VersionFieldDiff => {
    const b = readSnapshotText(beforeSnap, key);
    const a = readSnapshotText(afterSnap, key);
    return {
      key,
      label,
      kind: "text",
      beforeDisplay: b,
      afterDisplay: a,
      deltaDisplay: null,
      changed: b !== a,
      direction: "neutral",
    };
  };

  const fieldDiffs: VersionFieldDiff[] = [
    textField("modality_key_snapshot", "Modalidad de cobro"),
    textField("payment_channel_snapshot", "Canal de cobro"),
    textField("commission_absorption_mode", "Modo de absorción"),
    makeNumericDiff({
      key: "agreed_final_amount",
      label: "Importe final acordado",
      kind: "money",
      before: readSnapshotNumber(beforeSnap, "agreed_final_amount"),
      after: readSnapshotNumber(afterSnap, "agreed_final_amount"),
    }),
    makeNumericDiff({
      key: "internal_commission_pct",
      label: "Tasa de comisión (%)",
      kind: "percent",
      before: readSnapshotNumber(beforeSnap, "internal_commission_pct"),
      after: readSnapshotNumber(afterSnap, "internal_commission_pct"),
    }),
    makeNumericDiff({
      key: "internal_commission_amount",
      label: "Comisión estimada",
      kind: "money",
      before: readSnapshotNumber(beforeSnap, "internal_commission_amount"),
      after: readSnapshotNumber(afterSnap, "internal_commission_amount"),
    }),
    makeNumericDiff({
      key: "estimated_net_amount",
      label: "Ingreso neto estimado",
      kind: "money",
      before: readSnapshotNumber(beforeSnap, "estimated_net_amount"),
      after: readSnapshotNumber(afterSnap, "estimated_net_amount"),
    }),
    makeNumericDiff({
      key: "actual_commission_amount",
      label: "Comisión real conciliada",
      kind: "money",
      before: readSnapshotNumber(beforeSnap, "actual_commission_amount"),
      after: readSnapshotNumber(afterSnap, "actual_commission_amount"),
    }),
    makeNumericDiff({
      key: "actual_net_amount",
      label: "Ingreso neto real",
      kind: "money",
      before: readSnapshotNumber(beforeSnap, "actual_net_amount"),
      after: readSnapshotNumber(afterSnap, "actual_net_amount"),
    }),
  ];

  return {
    fromVersion,
    toVersion,
    fieldDiffs,
    hasAnyChange: fieldDiffs.some((d) => d.changed),
    isReadOnly: true,
  };
}

// -----------------------------------------------------------------------------
// 8. Clasificación visual de ediciones y selección explícita de tarifas
// -----------------------------------------------------------------------------

const ORDER_FIELD_LABELS: Record<string, string> = {
  user_id: "Cuenta de cliente vinculada",
  customer_name: "Nombre del cliente",
  customer_phone: "Teléfono",
  customer_email: "Correo electrónico",
  sales_channel: "Canal de venta",
  shipping_address: "Dirección de entrega",
  shipping_postal_code: "Código postal",
  shipping_references: "Referencias de entrega",
  shipping_carrier: "Paquetería",
  tracking_number: "Número de guía",
  payment_reference: "Referencia de pago",
  discount_reason: "Motivo de descuento",
  notes: "Notas del pedido",
  admin_notes: "Notas internas",
  item_notes: "Notas de artículos",
  assembly_items: "Líneas de ensamble (cotización, cantidad, precio o descuento)",
  order_items: "Artículos, cantidades, precios o descuentos de línea",
  shipping_method: "Método de entrega o envío",
  shipping_cost_pending: "Estado de envío por acordar",
  shipping_cost: "Costo de envío",
  payment_method: "Forma de pago",
  payment_channel: "Canal de cobro",
  msi_months: "Plazo MSI",
  discount_amount: "Descuento administrativo global",
};

export type PendingEditCategorySummary = {
  category: OrderEditCategory;
  title: string;
  description: string;
  fields: string[];
  requiresProtection: boolean;
};

export function describePendingOrderEditCategories(
  classification: PendingOrderEditClassification | null,
): PendingEditCategorySummary[] {
  if (!classification) return [];

  const list: PendingEditCategorySummary[] = [];

  if (classification.hasOperationalChange) {
    list.push({
      category: "operational",
      title: "Modificación operativa",
      description:
        "Actualiza contacto, entrega, guía o notas sin recalcular costos, precios, comisiones ni snapshots históricos.",
      fields: classification.changedOperationalFields.map((f) => ORDER_FIELD_LABELS[f] ?? f),
      requiresProtection: false,
    });
  }

  if (classification.hasCommercialChange) {
    list.push({
      category: "commercial",
      title: "Modificación comercial",
      description: classification.hasAssemblyCommercialChange
        ? "Modifica líneas de ensamble o artículos. Las versiones históricas anteriores se conservan intactas y se exige motivo y confirmación expresa."
        : "Modifica cantidades, precios o descuentos de artículos del pedido.",
      fields: classification.changedCommercialFields.map((f) => ORDER_FIELD_LABELS[f] ?? f),
      requiresProtection: true,
    });
  }

  if (classification.hasFinancialChange) {
    list.push({
      category: "financial",
      title: "Modificación financiera",
      description:
        "Afecta forma de pago, plazo MSI, canal de cobro, envío o descuento global. Se requiere revisar el impacto económico, elegir política de tarifas y confirmar con motivo.",
      fields: classification.changedFinancialFields.map((f) => ORDER_FIELD_LABELS[f] ?? f),
      requiresProtection: true,
    });
  }

  return list;
}

export type RatePolicyUiState = {
  /** Política efectiva seleccionada por el usuario (`null` cuando las históricas no aplican y aún no elige explícitamente `use_current`). */
  explicitSelection: CommissionRatePolicy | null;
  canKeepHistorical: boolean;
  /** `true` si el usuario debe seleccionar explícitamente «Aplicar tarifas vigentes» antes de poder guardar. */
  requiresExplicitCurrentSelection: boolean;
  /** Mensaje claro explicando por qué debe decidir explícitamente. */
  decisionMessage: string | null;
};

/**
 * Garantiza que la UI NUNCA seleccione silenciosamente «Aplicar tarifas vigentes actuales»
 * cuando cambia la modalidad o canal y las tarifas históricas dejan de aplicar.
 */
export function resolveRatePolicyUiState(input: {
  classification: PendingOrderEditClassification | null;
  userSelectedPolicy: CommissionRatePolicy | null;
}): RatePolicyUiState {
  const cls = input.classification;
  if (!cls || !cls.requiresFinancialConfirmation) {
    return {
      explicitSelection: input.userSelectedPolicy ?? "keep_historical",
      canKeepHistorical: true,
      requiresExplicitCurrentSelection: false,
      decisionMessage: null,
    };
  }

  if (cls.historicalRatesApplicable) {
    return {
      explicitSelection: input.userSelectedPolicy ?? "keep_historical",
      canKeepHistorical: true,
      requiresExplicitCurrentSelection: false,
      decisionMessage: null,
    };
  }

  if (input.userSelectedPolicy === "use_current") {
    return {
      explicitSelection: "use_current",
      canKeepHistorical: false,
      requiresExplicitCurrentSelection: false,
      decisionMessage: cls.historicalRatesInapplicableReason,
    };
  }

  return {
    explicitSelection: null,
    canKeepHistorical: false,
    requiresExplicitCurrentSelection: true,
    decisionMessage:
      cls.historicalRatesInapplicableReason ??
      "Las tarifas históricas no son aplicables al nuevo método o canal de pago. Selecciona explícitamente «Aplicar tarifas vigentes actuales» para continuar.",
  };
}

// -----------------------------------------------------------------------------
// 9. Compuerta fail-closed para la UI de reconstrucción histórica
// -----------------------------------------------------------------------------

export type OrderProtectionReadinessState = {
  isLoading: boolean;
  isError: boolean;
  ready: boolean;
  contractVersion?: number | null;
  message?: string | null;
};

export type ReconstructionUiGateResult = {
  canExecute: boolean;
  blockedReason: string;
  readinessLabel: string;
};

export function evaluateReconstructionUiGate(
  protection: OrderProtectionReadinessState,
): ReconstructionUiGateResult {
  if (!LEGACY_RECONSTRUCTION_UI_EXECUTION_AUTHORIZED) {
    return {
      canExecute: false,
      blockedReason: LEGACY_RECONSTRUCTION_AUDIT_BLOCK_MESSAGE,
      readinessLabel: "Ejecución bloqueada (auditoría en curso)",
    };
  }

  if (protection.isLoading) {
    return {
      canExecute: false,
      blockedReason:
        "Verificando estado de protección del historial financiero en el servidor. La ejecución permanece bloqueada hasta confirmar disponibilidad.",
      readinessLabel: "Verificando seguridad del servidor...",
    };
  }

  if (protection.isError || !protection.ready) {
    return {
      canExecute: false,
      blockedReason: protection.message || ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
      readinessLabel: "Migración 08 v6 pendiente o no verificada",
    };
  }

  return {
    canExecute: true,
    blockedReason: "",
    readinessLabel: "Contrato v6 verificado",
  };
}

// -----------------------------------------------------------------------------
// 10. Helpers para AssembliesPanel (filtros de vínculo y métricas con/sin IVA)
// -----------------------------------------------------------------------------

export type QuoteLinkFilter = "all" | "linked" | "unlinked";

export function filterQuotesByLinkStatus(
  quotes: readonly AssemblyQuote[],
  linkFilter: QuoteLinkFilter,
): AssemblyQuote[] {
  if (linkFilter === "linked") {
    return quotes.filter((q) => (q.linked_orders_count ?? 0) > 0);
  }
  if (linkFilter === "unlinked") {
    return quotes.filter((q) => (q.linked_orders_count ?? 0) === 0);
  }
  return [...quotes];
}

export type AssemblyQuoteProfitMetrics = {
  costWithIva: number;
  costWithoutIva: number;
  costIvaAmount: number;
  salePrice: number;
  grossProfit: number;
  /** Margen sobre precio de venta: `(precio - costo) / precio * 100`. */
  saleMarginPct: number | null;
  /** Ganancia sobre costo (markup): `(precio - costo) / costo * 100`. */
  markupOnCostPct: number | null;
};

export function computeAssemblyQuoteProfitMetrics(input: {
  costWithIva: number;
  salePrice: number;
}): AssemblyQuoteProfitMetrics {
  const split = computeCostWithoutIva(input.costWithIva, 16);
  const grossProfit = fromExactCents(
    toExactCents(input.salePrice) - toExactCents(split.costWithIva),
  );
  return {
    costWithIva: split.costWithIva,
    costWithoutIva: split.costWithoutIva,
    costIvaAmount: split.ivaAmount,
    salePrice: fromExactCents(toExactCents(input.salePrice)),
    grossProfit,
    saleMarginPct: calculateSaleMarginPct(input.salePrice, split.costWithIva, 4),
    markupOnCostPct: calculateMarkupOnCostPct(input.salePrice, split.costWithIva, 4),
  };
}
