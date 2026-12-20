import {
  resolvePublicCommissionableModalityKey,
  type CommissionAbsorptionModalityKey,
  type CommissionAbsorptionMode,
  type FinancingConfig,
} from "@/lib/financing";
import { fromCents, toCents } from "@/lib/money";
import {
  calculateMarkupOnCostPct,
  calculateOrderCommissionExact,
  calculateSaleMarginPct,
  fromExactCents,
  roundHalfAwayFromZero,
  toExactCents,
} from "@/lib/numeric-precision";
import {
  defaultPaymentChannelForMethod,
  isMsiOrderPaymentMethod,
  type OrderPaymentChannel,
  type OrderPaymentMethod,
} from "@/lib/order-state";
import {
  calculateAdminOrderFinancials,
  type AdminOrderFinancialPreview,
} from "@/lib/orders-admin.shared";
import {
  calculateManualOrderTotals,
  COMMISSION_RATE_POLICIES,
  type CommissionRatePolicy,
  type OrderAdminAccountingRecord,
  type OrderShippingMethod,
} from "@/lib/orders.shared";
import {
  hasPendingOrderAssemblyCommercialChange,
  type ComparableExistingOrderItem,
  type ComparableIncomingOrderItem,
} from "@/lib/assembly-order-guard";

export { COMMISSION_RATE_POLICIES, type CommissionRatePolicy };

export const ORDER_EDIT_CATEGORIES = ["operational", "commercial", "financial"] as const;
export type OrderEditCategory = (typeof ORDER_EDIT_CATEGORIES)[number];

export const MIN_FINANCIAL_CHANGE_REASON_LENGTH = 5;
export const MAX_FINANCIAL_CHANGE_REASON_LENGTH = 400;

export const FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE =
  "Modificar condiciones financieras, tarifas o importes totales de un pedido pendiente requiere confirmación expresa tras revisar el impacto económico.";

export const FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE =
  "Registrar un cambio financiero o de tarifas en un pedido pendiente requiere un motivo claro (entre 5 y 400 caracteres).";

export function formatHistoricalRatesInapplicableError(input: {
  previousModality: string;
  previousChannel: string;
  nextModality: string;
  nextChannel: string;
}): string {
  return `Las tarifas históricas del pedido (${input.previousModality} / ${input.previousChannel}) no son aplicables a la nueva modalidad o canal (${input.nextModality} / ${input.nextChannel}). Elige explícitamente aplicar tarifas vigentes y confirma el impacto económico.`;
}

function normalizeOptionalString(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeEmail(value?: string | null): string | null {
  const clean = normalizeOptionalString(value);
  return clean ? clean.toLowerCase() : null;
}

function parseFiniteCents(value: number | string | null | undefined): number {
  if (value == null || value === "") return 0;
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return 0;
  return toCents(parsed);
}

function normalizeModalityKeyForPayment(
  paymentMethod: string,
  msiMonths: number | null | undefined,
): CommissionAbsorptionModalityKey | null {
  return resolvePublicCommissionableModalityKey(paymentMethod, msiMonths ?? null);
}

function normalizeAbsorptionMode(raw?: string | null): CommissionAbsorptionMode {
  if (raw === "pc_forever_100" || raw === "customer_100" || raw === "shared") {
    return raw;
  }
  return "pc_forever_100";
}

export type ComparableExistingOrderState = {
  user_id?: string | null | undefined;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  sales_channel?: string | null | undefined;
  shipping_method: string;
  shipping_address: string | null;
  shipping_postal_code?: string | null | undefined;
  shipping_references?: string | null | undefined;
  shipping_carrier?: string | null | undefined;
  tracking_number?: string | null | undefined;
  shipping_cost?: number | string | null | undefined;
  shipping_cost_pending?: boolean | null | undefined;
  payment_method: string;
  payment_channel?: string | null | undefined;
  msi_months: number | null;
  payment_reference?: string | null | undefined;
  discount_amount?: number | string | null | undefined;
  subtotal?: number | string | null | undefined;
  total: number | string;
  notes?: string | null | undefined;
};

export type ComparableExistingOrderLineWithDetails = ComparableExistingOrderItem & {
  product_id?: string | null | undefined;
  service_id?: string | null | undefined;
  name?: string | null | undefined;
  sku?: string | null | undefined;
  notes?: string | null | undefined;
};

export type ComparableIncomingOrderState = {
  user_id?: string | null | undefined;
  customer_name: string;
  customer_phone: string;
  customer_email?: string | null | undefined;
  sales_channel: string;
  shipping_method: OrderShippingMethod;
  shipping_address?: string | null | undefined;
  shipping_postal_code?: string | null | undefined;
  shipping_references?: string | null | undefined;
  shipping_carrier?: string | null | undefined;
  tracking_number?: string | null | undefined;
  shipping_cost?: number | null | undefined;
  shipping_cost_pending?: boolean | null | undefined;
  payment_method: OrderPaymentMethod | string;
  payment_channel?: OrderPaymentChannel | string | null | undefined;
  msi_months?: number | null | undefined;
  is_historical_sale?: boolean | null | undefined;
  payment_reference?: string | null | undefined;
  discount_amount?: number | null | undefined;
  discount_reason?: string | null | undefined;
  notes?: string | null | undefined;
  admin_notes?: string | null | undefined;
  items: ReadonlyArray<
    ComparableIncomingOrderItem & {
      product_id?: string | null | undefined;
      service_id?: string | null | undefined;
      name?: string | null | undefined;
      sku?: string | null | undefined;
      notes?: string | null | undefined;
    }
  >;
};

export type PendingOrderEditClassification = {
  categories: OrderEditCategory[];
  isPurelyOperational: boolean;
  hasOperationalChange: boolean;
  hasCommercialChange: boolean;
  hasAssemblyCommercialChange: boolean;
  hasNonAssemblyCommercialChange: boolean;
  hasFinancialChange: boolean;
  changedOperationalFields: string[];
  changedCommercialFields: string[];
  changedFinancialFields: string[];
  previousModalityKey: CommissionAbsorptionModalityKey | null;
  nextModalityKey: CommissionAbsorptionModalityKey | null;
  previousPaymentChannel: string;
  nextPaymentChannel: string;
  historicalRatesApplicable: boolean;
  historicalRatesInapplicableReason: string | null;
  requiresCommercialAssemblyConfirmation: boolean;
  requiresFinancialConfirmation: boolean;
  requiresCurrentTariffValidation: boolean;
  previousTotal: number;
  projectedTotal: number;
};

/**
 * Clasifica de manera determinista cualquier edición de un pedido pendiente en tres
 * categorías estrictas (idéntica a la clasificación en `update_pending_manual_order_atomic`):
 *   - `operational`: contacto, dirección, CP, referencias, paquetería, guía, referencia de pago,
 *     notas, motivo de descuento (si no cambia monto) y notas operativas de líneas.
 *   - `commercial`: alta/baja/sustitución de líneas, cantidades, precios unitarios, descuentos
 *     de línea o refresco explícito de snapshot de ensamble.
 *   - `financial`: forma de pago, plazo MSI, canal de cobro, método/costo de envío o descuento global.
 */
export function classifyPendingOrderEdit(input: {
  existingOrder: ComparableExistingOrderState;
  existingItems: readonly ComparableExistingOrderLineWithDetails[];
  existingAccounting: Pick<
    OrderAdminAccountingRecord,
    | "discount_reason"
    | "admin_notes"
    | "modality_key_snapshot"
    | "payment_channel_snapshot"
  > | null;
  incomingOrder: ComparableIncomingOrderState;
  ratePolicy?: CommissionRatePolicy | undefined;
}): PendingOrderEditClassification {
  const { existingOrder, existingItems, existingAccounting, incomingOrder } = input;
  const ratePolicy: CommissionRatePolicy = input.ratePolicy ?? "keep_historical";

  const changedOperationalFields: string[] = [];
  const changedCommercialFields: string[] = [];
  const changedFinancialFields: string[] = [];

  // 1. Campos operativos del pedido
  if (normalizeOptionalString(existingOrder.user_id) !== normalizeOptionalString(incomingOrder.user_id)) {
    changedOperationalFields.push("user_id");
  }
  if (normalizeOptionalString(existingOrder.customer_name) !== normalizeOptionalString(incomingOrder.customer_name)) {
    changedOperationalFields.push("customer_name");
  }
  if (normalizeOptionalString(existingOrder.customer_phone) !== normalizeOptionalString(incomingOrder.customer_phone)) {
    changedOperationalFields.push("customer_phone");
  }
  if (normalizeEmail(existingOrder.customer_email) !== normalizeEmail(incomingOrder.customer_email)) {
    changedOperationalFields.push("customer_email");
  }
  if (
    (existingOrder.sales_channel ?? "whatsapp") !== (incomingOrder.sales_channel ?? "whatsapp")
  ) {
    changedOperationalFields.push("sales_channel");
  }
  if (
    normalizeOptionalString(existingOrder.shipping_address) !==
    normalizeOptionalString(incomingOrder.shipping_address)
  ) {
    changedOperationalFields.push("shipping_address");
  }
  if (
    normalizeOptionalString(existingOrder.shipping_postal_code) !==
    normalizeOptionalString(incomingOrder.shipping_postal_code)
  ) {
    changedOperationalFields.push("shipping_postal_code");
  }
  if (
    normalizeOptionalString(existingOrder.shipping_references) !==
    normalizeOptionalString(incomingOrder.shipping_references)
  ) {
    changedOperationalFields.push("shipping_references");
  }
  if (
    normalizeOptionalString(existingOrder.shipping_carrier) !==
    normalizeOptionalString(incomingOrder.shipping_carrier)
  ) {
    changedOperationalFields.push("shipping_carrier");
  }
  if (
    normalizeOptionalString(existingOrder.tracking_number) !==
    normalizeOptionalString(incomingOrder.tracking_number)
  ) {
    changedOperationalFields.push("tracking_number");
  }
  if (
    normalizeOptionalString(existingOrder.payment_reference) !==
    normalizeOptionalString(incomingOrder.payment_reference)
  ) {
    changedOperationalFields.push("payment_reference");
  }
  if (normalizeOptionalString(existingOrder.notes) !== normalizeOptionalString(incomingOrder.notes)) {
    changedOperationalFields.push("notes");
  }
  if (
    normalizeOptionalString(existingAccounting?.admin_notes) !==
    normalizeOptionalString(incomingOrder.admin_notes)
  ) {
    changedOperationalFields.push("admin_notes");
  }
  const incomingEffectiveDiscountReason =
    parseFiniteCents(incomingOrder.discount_amount ?? 0) > 0
      ? normalizeOptionalString(incomingOrder.discount_reason)
      : null;
  if (
    normalizeOptionalString(existingAccounting?.discount_reason) !== incomingEffectiveDiscountReason
  ) {
    changedOperationalFields.push("discount_reason");
  }

  // 2. Campos financieros del pedido
  const prevPaymentMethod = existingOrder.payment_method;
  const nextPaymentMethod = incomingOrder.payment_method;
  const prevMsiMonths = isMsiOrderPaymentMethod(prevPaymentMethod)
    ? (existingOrder.msi_months ?? null)
    : null;
  const nextMsiMonths = isMsiOrderPaymentMethod(nextPaymentMethod)
    ? (incomingOrder.msi_months ?? null)
    : null;

  const prevPaymentChannel =
    normalizeOptionalString(existingAccounting?.payment_channel_snapshot) ??
    normalizeOptionalString(existingOrder.payment_channel) ??
    defaultPaymentChannelForMethod(prevPaymentMethod as OrderPaymentMethod);
  const nextPaymentChannel =
    normalizeOptionalString(incomingOrder.payment_channel) ??
    defaultPaymentChannelForMethod(nextPaymentMethod as OrderPaymentMethod);

  const prevShippingPending =
    Boolean(existingOrder.shipping_cost_pending) && existingOrder.shipping_method !== "recoger_tienda";
  const nextShippingPending =
    Boolean(incomingOrder.shipping_cost_pending) && incomingOrder.shipping_method !== "recoger_tienda";
  const prevShippingCostCents =
    prevShippingPending || existingOrder.shipping_method === "recoger_tienda"
      ? 0
      : parseFiniteCents(existingOrder.shipping_cost ?? 0);
  const nextShippingCostCents =
    nextShippingPending || incomingOrder.shipping_method === "recoger_tienda"
      ? 0
      : parseFiniteCents(incomingOrder.shipping_cost ?? 0);
  const prevDiscountCents = parseFiniteCents(existingOrder.discount_amount ?? 0);
  const nextDiscountCents = parseFiniteCents(incomingOrder.discount_amount ?? 0);

  if (prevPaymentMethod !== nextPaymentMethod) {
    changedFinancialFields.push("payment_method");
  }
  if (prevMsiMonths !== nextMsiMonths) {
    changedFinancialFields.push("msi_months");
  }
  if (prevPaymentChannel !== nextPaymentChannel) {
    changedFinancialFields.push("payment_channel");
  }
  if (existingOrder.shipping_method !== incomingOrder.shipping_method) {
    changedFinancialFields.push("shipping_method");
  }
  if (prevShippingPending !== nextShippingPending) {
    changedFinancialFields.push("shipping_cost_pending");
  }
  if (prevShippingCostCents !== nextShippingCostCents) {
    changedFinancialFields.push("shipping_cost");
  }
  if (prevDiscountCents !== nextDiscountCents) {
    changedFinancialFields.push("discount_amount");
  }

  // 3. Campos comerciales de líneas (y notas operativas de líneas)
  const existingById = new Map<string, ComparableExistingOrderLineWithDetails>();
  for (const orig of existingItems) {
    existingById.set(orig.id, orig);
  }

  const hasAssemblyCommercialChange = hasPendingOrderAssemblyCommercialChange(
    existingItems,
    incomingOrder.items,
  );
  if (hasAssemblyCommercialChange) {
    changedCommercialFields.push("assembly_lines");
  }

  let hasNonAssemblyCommercialChange = false;
  let hasLineOperationalNoteChange = false;
  const keptIds = new Set<string>();

  for (const line of incomingOrder.items) {
    const lineId = normalizeOptionalString(line.id);
    if (!lineId) {
      if (line.item_type !== "assembly") {
        hasNonAssemblyCommercialChange = true;
      }
      continue;
    }
    keptIds.add(lineId);
    const orig = existingById.get(lineId);
    if (!orig) {
      if (line.item_type !== "assembly") {
        hasNonAssemblyCommercialChange = true;
      }
      continue;
    }

    if (normalizeOptionalString(orig.notes) !== normalizeOptionalString(line.notes)) {
      hasLineOperationalNoteChange = true;
    }

    if (orig.item_type !== "assembly" && line.item_type !== "assembly") {
      const origUnitCents = parseFiniteCents(orig.unit_price);
      const nextUnitCents =
        line.unit_price == null || line.unit_price === ""
          ? origUnitCents
          : parseFiniteCents(line.unit_price);
      const origDiscCents = parseFiniteCents(orig.discount_amount ?? 0);
      const nextDiscCents = parseFiniteCents(line.discount_amount ?? 0);
      if (
        orig.item_type !== line.item_type ||
        normalizeOptionalString(orig.product_id) !== normalizeOptionalString(line.product_id) ||
        normalizeOptionalString(orig.service_id) !== normalizeOptionalString(line.service_id) ||
        orig.qty !== line.qty ||
        origUnitCents !== nextUnitCents ||
        origDiscCents !== nextDiscCents ||
        (line.name != null &&
          normalizeOptionalString(orig.name) !== normalizeOptionalString(line.name))
      ) {
        hasNonAssemblyCommercialChange = true;
      }
    }
  }

  for (const orig of existingItems) {
    if (!keptIds.has(orig.id) && orig.item_type !== "assembly") {
      hasNonAssemblyCommercialChange = true;
    }
  }

  if (hasNonAssemblyCommercialChange) {
    changedCommercialFields.push("order_lines");
  }
  if (hasLineOperationalNoteChange) {
    changedOperationalFields.push("line_notes");
  }

  const hasCommercialChange = hasAssemblyCommercialChange || hasNonAssemblyCommercialChange;
  const hasFinancialChange = changedFinancialFields.length > 0;
  const hasOperationalChange =
    changedOperationalFields.length > 0 || (!hasCommercialChange && !hasFinancialChange);
  const isPurelyOperational = !hasCommercialChange && !hasFinancialChange;

  // 4. Totales proyectados en centavos (sin consultar precios actuales si el unit_price ya existe)
  const previousTotalCents = parseFiniteCents(existingOrder.total);
  let projectedTotalCents = previousTotalCents;

  if (!isPurelyOperational) {
    try {
      const projected = calculateManualOrderTotals({
        items: incomingOrder.items.map((line) => {
          const fallbackOrig = line.id ? existingById.get(line.id) : undefined;
          const unitPriceNum =
            typeof line.unit_price === "number"
              ? line.unit_price
              : typeof line.unit_price === "string" && line.unit_price.trim() !== ""
                ? Number.parseFloat(line.unit_price)
                : fallbackOrig
                  ? Number(fallbackOrig.unit_price)
                  : 0;
          const discNum =
            typeof line.discount_amount === "number"
              ? line.discount_amount
              : typeof line.discount_amount === "string" && line.discount_amount.trim() !== ""
                ? Number.parseFloat(line.discount_amount)
                : 0;
          return {
            qty: Math.max(1, Math.trunc(line.qty)),
            unit_price: Number.isFinite(unitPriceNum) ? unitPriceNum : 0,
            discount_amount: Number.isFinite(discNum) ? discNum : 0,
          };
        }),
        discount_amount: fromCents(nextDiscountCents),
        shipping_method: incomingOrder.shipping_method,
        shipping_cost: fromCents(nextShippingCostCents),
        shipping_cost_pending: nextShippingPending,
      });
      projectedTotalCents = toCents(projected.total);
    } catch {
      projectedTotalCents = previousTotalCents;
    }
  }

  // 5. Aplicabilidad de tarifas históricas (jamás sustituir en silencio)
  const previousModalityKey =
    (existingAccounting?.modality_key_snapshot as CommissionAbsorptionModalityKey | null | undefined) ??
    normalizeModalityKeyForPayment(prevPaymentMethod, prevMsiMonths);
  const nextModalityKey = normalizeModalityKeyForPayment(nextPaymentMethod, nextMsiMonths);

  const historicalRatesApplicable =
    nextModalityKey === null ||
    (previousModalityKey !== null &&
      nextModalityKey === previousModalityKey &&
      nextPaymentChannel === prevPaymentChannel);

  const historicalRatesInapplicableReason = historicalRatesApplicable
    ? null
    : formatHistoricalRatesInapplicableError({
        previousModality: previousModalityKey ?? prevPaymentMethod,
        previousChannel: prevPaymentChannel,
        nextModality: nextModalityKey ?? nextPaymentMethod,
        nextChannel: nextPaymentChannel,
      });

  // 6. Categorías, confirmación requerida y validación de tarifas actuales
  const categories: OrderEditCategory[] = [];
  if (hasOperationalChange) categories.push("operational");
  if (hasCommercialChange) categories.push("commercial");
  if (hasFinancialChange || ratePolicy === "use_current") categories.push("financial");

  const requiresFinancialConfirmation =
    !isPurelyOperational &&
    (hasFinancialChange ||
      ratePolicy === "use_current" ||
      (hasCommercialChange && projectedTotalCents !== previousTotalCents));

  const requiresCurrentTariffValidation =
    !isPurelyOperational &&
    !incomingOrder.is_historical_sale &&
    (prevPaymentMethod !== nextPaymentMethod ||
      prevMsiMonths !== nextMsiMonths ||
      ratePolicy === "use_current");

  return {
    categories,
    isPurelyOperational,
    hasOperationalChange,
    hasCommercialChange,
    hasAssemblyCommercialChange,
    hasNonAssemblyCommercialChange,
    hasFinancialChange,
    changedOperationalFields,
    changedCommercialFields,
    changedFinancialFields,
    previousModalityKey,
    nextModalityKey,
    previousPaymentChannel: prevPaymentChannel,
    nextPaymentChannel,
    historicalRatesApplicable,
    historicalRatesInapplicableReason,
    requiresCommercialAssemblyConfirmation: hasAssemblyCommercialChange,
    requiresFinancialConfirmation,
    requiresCurrentTariffValidation,
    previousTotal: fromCents(previousTotalCents),
    projectedTotal: fromCents(projectedTotalCents),
  };
}

/**
 * Valida el motivo obligatorio de cambio financiero/contable (5 a 400 caracteres).
 */
export function normalizeFinancialChangeReason(
  reason?: string | null,
): { valid: boolean; normalized: string | null } {
  if (typeof reason !== "string") {
    return { valid: false, normalized: null };
  }
  const trimmed = reason.trim();
  if (
    trimmed.length < MIN_FINANCIAL_CHANGE_REASON_LENGTH ||
    trimmed.length > MAX_FINANCIAL_CHANGE_REASON_LENGTH
  ) {
    return { valid: false, normalized: trimmed.length > 0 ? trimmed : null };
  }
  return { valid: true, normalized: trimmed };
}

/**
 * Guardia compartida (frontend y servidor) que valida:
 * 1) Que `keep_historical` nunca se use cuando las tarifas históricas no son aplicables
 *    (impidiendo cualquier sustitución silenciosa por tarifas actuales).
 * 2) Que cualquier cambio financiero, cambio de política de tarifas o variación del total
 *    exija confirmación expresa y motivo válido.
 */
export function assertPendingOrderFinancialChangeConfirmed(input: {
  classification: PendingOrderEditClassification;
  ratePolicy?: CommissionRatePolicy | undefined;
  confirmed?: boolean | undefined;
  reason?: string | null | undefined;
}): void {
  const { classification, confirmed, reason } = input;
  const ratePolicy: CommissionRatePolicy = input.ratePolicy ?? "keep_historical";

  if (classification.isPurelyOperational) {
    return;
  }

  if (ratePolicy === "keep_historical" && !classification.historicalRatesApplicable) {
    throw new Error(
      classification.historicalRatesInapplicableReason ??
        "Las tarifas históricas no son aplicables a la nueva modalidad o canal de pago. Elige explícitamente aplicar tarifas vigentes.",
    );
  }

  if (!classification.requiresFinancialConfirmation) {
    return;
  }

  if (confirmed !== true) {
    throw new Error(FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE);
  }

  const checked = normalizeFinancialChangeReason(reason);
  if (!checked.valid) {
    throw new Error(FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE);
  }
}

export type FrozenHistoricalRatesInput = {
  total: number;
  isCommissionable: boolean;
  paymentBaseFeePct: number;
  paymentAdditionalMsiPct: number;
  paymentFixedFeeMxn: number;
  paymentFeeIvaPct: number;
  commissionAbsorptionMode?: CommissionAbsorptionMode | string | null;
  merchantAbsorptionPct?: number | null;
  customerAbsorptionPct?: number | null;
};

export type FrozenHistoricalFinancialResult = {
  total: number;
  baseFeePct: number;
  additionalMsiPct: number;
  fixedFeeMxn: number;
  feeIvaPct: number;
  internalCommissionPct: number;
  internalCommissionAmount: number;
  estimatedNetAmount: number;
  commissionAbsorptionMode: CommissionAbsorptionMode;
  merchantAbsorptionPct: number;
  customerAbsorptionPct: number;
  merchantAbsorbedCommissionAmount: number;
  customerAbsorbedCommissionAmount: number;
  originalAmount: number;
  agreedFinalAmount: number;
  commissionExceedsSale: boolean;
};

function roundTo2(value: number): number {
  return roundHalfAwayFromZero(value, 2);
}

function roundTo6(value: number): number {
  return roundHalfAwayFromZero(value, 6);
}

/**
 * Recalcula comisión e importe neto usando EXCLUSIVAMENTE las tarifas históricas congeladas
 * del pedido (jamás lee `pricing_settings`).
 *
 * Delega en `calculateOrderCommissionExact` (aritmética decimal exacta BigInt + redondeo
 * half away from zero en 2 pasos) con paridad 1:1 respecto a
 * `private.compute_commission_from_frozen_rates(...)` en PostgreSQL.
 * Conserva intactos los 3 modos de absorción (`pc_forever_100`, `customer_100`, `shared`)
 * y rechaza explícitamente `NaN`, `Infinity`, valores negativos o tasas fuera de rango.
 */
export function calculateOrderFinancialsFromHistoricalRates(
  input: FrozenHistoricalRatesInput,
): FrozenHistoricalFinancialResult {
  return calculateOrderCommissionExact(input);
}

export type OrderFinancialSnapshotSummary = {
  total: number;
  paymentMethod: string;
  paymentChannel: string;
  msiMonths: number | null;
  modalityKey: CommissionAbsorptionModalityKey | null;
  internalCommissionPct: number;
  fixedFeeMxn: number;
  internalCommissionAmount: number;
  estimatedNetAmount: number;
  commissionAbsorptionMode: CommissionAbsorptionMode;
  merchantAbsorptionPct: number;
  customerAbsorptionPct: number;
  merchantAbsorbedCommissionAmount: number;
  customerAbsorbedCommissionAmount: number;
};

export type OrderFinancialChangeImpact = {
  ratePolicy: CommissionRatePolicy;
  canKeepHistoricalRates: boolean;
  historicalRatesNotice: string | null;
  before: OrderFinancialSnapshotSummary;
  after: OrderFinancialSnapshotSummary;
  deltas: {
    totalDelta: number;
    commissionDelta: number;
    estimatedNetDelta: number;
    commissionPctDelta: number;
  };
};

/**
 * Construye la comparativa económica exacta «Antes → Después» para mostrar al administrador
 * antes de confirmar un cambio comercial o financiero en un pedido pendiente.
 */
export function buildOrderFinancialChangeImpact(input: {
  classification: PendingOrderEditClassification;
  existingOrder: ComparableExistingOrderState;
  existingAccounting: OrderAdminAccountingRecord | null;
  incomingOrder: ComparableIncomingOrderState;
  currentTariffPreview: AdminOrderFinancialPreview | null;
  financingConfig: FinancingConfig | null;
  ratePolicy: CommissionRatePolicy;
}): OrderFinancialChangeImpact {
  const {
    classification,
    existingOrder,
    existingAccounting,
    incomingOrder,
    currentTariffPreview,
    financingConfig,
    ratePolicy,
  } = input;

  const beforeTotal = roundTo2(Number(existingOrder.total ?? 0));
  const beforeCommission = roundTo2(Number(existingAccounting?.internal_commission_amount ?? 0));
  const beforeEstNet =
    existingAccounting?.estimated_net_amount != null
      ? roundTo2(Number(existingAccounting.estimated_net_amount))
      : roundTo2(beforeTotal - beforeCommission);
  const beforeMode = normalizeAbsorptionMode(existingAccounting?.commission_absorption_mode);
  const beforeMerchPct =
    existingAccounting?.merchant_absorption_pct != null
      ? Number(existingAccounting.merchant_absorption_pct)
      : beforeMode === "customer_100"
        ? 0
        : 100;
  const beforeCustPct =
    existingAccounting?.customer_absorption_pct != null
      ? Number(existingAccounting.customer_absorption_pct)
      : beforeMode === "customer_100"
        ? 100
        : 0;

  const before: OrderFinancialSnapshotSummary = {
    total: beforeTotal,
    paymentMethod: existingOrder.payment_method,
    paymentChannel: classification.previousPaymentChannel,
    msiMonths: isMsiOrderPaymentMethod(existingOrder.payment_method)
      ? (existingOrder.msi_months ?? null)
      : null,
    modalityKey: classification.previousModalityKey,
    internalCommissionPct: Number(existingAccounting?.internal_commission_pct ?? 0),
    fixedFeeMxn: Number(existingAccounting?.payment_fixed_fee_mxn ?? 0),
    internalCommissionAmount: beforeCommission,
    estimatedNetAmount: beforeEstNet,
    commissionAbsorptionMode: beforeMode,
    merchantAbsorptionPct: beforeMerchPct,
    customerAbsorptionPct: beforeCustPct,
    merchantAbsorbedCommissionAmount:
      existingAccounting?.merchant_absorbed_commission_amount != null
        ? Number(existingAccounting.merchant_absorbed_commission_amount)
        : beforeMode === "customer_100"
          ? 0
          : beforeCommission,
    customerAbsorbedCommissionAmount:
      existingAccounting?.customer_absorbed_commission_amount != null
        ? Number(existingAccounting.customer_absorbed_commission_amount)
        : beforeMode === "customer_100"
          ? beforeCommission
          : 0,
  };

  // En edición puramente operativa, el "Después" conserva exactamente el "Antes" sin recálculo.
  if (classification.isPurelyOperational) {
    return {
      ratePolicy: "keep_historical",
      canKeepHistoricalRates: true,
      historicalRatesNotice:
        "Modificación operativa: se conservarán intactos todos los costos, comisiones históricas y snapshots sin recalcular.",
      before,
      after: { ...before },
      deltas: {
        totalDelta: 0,
        commissionDelta: 0,
        estimatedNetDelta: 0,
        commissionPctDelta: 0,
      },
    };
  }

  let after: OrderFinancialSnapshotSummary;

  if (ratePolicy === "keep_historical" && classification.historicalRatesApplicable) {
    const frozen = calculateOrderFinancialsFromHistoricalRates({
      total: classification.projectedTotal,
      isCommissionable: classification.nextModalityKey !== null,
      paymentBaseFeePct: Number(existingAccounting?.payment_base_fee_pct ?? 0),
      paymentAdditionalMsiPct: Number(existingAccounting?.payment_additional_msi_pct ?? 0),
      paymentFixedFeeMxn: Number(existingAccounting?.payment_fixed_fee_mxn ?? 0),
      paymentFeeIvaPct: Number(existingAccounting?.payment_fee_iva_pct ?? 0),
      commissionAbsorptionMode: existingAccounting?.commission_absorption_mode ?? "pc_forever_100",
      merchantAbsorptionPct: existingAccounting?.merchant_absorption_pct ?? 100,
      customerAbsorptionPct: existingAccounting?.customer_absorption_pct ?? 0,
    });
    after = {
      total: frozen.total,
      paymentMethod: incomingOrder.payment_method,
      paymentChannel: classification.nextPaymentChannel,
      msiMonths: isMsiOrderPaymentMethod(incomingOrder.payment_method)
        ? (incomingOrder.msi_months ?? null)
        : null,
      modalityKey: classification.nextModalityKey,
      internalCommissionPct: frozen.internalCommissionPct,
      fixedFeeMxn: frozen.fixedFeeMxn,
      internalCommissionAmount: frozen.internalCommissionAmount,
      estimatedNetAmount: frozen.estimatedNetAmount,
      commissionAbsorptionMode: frozen.commissionAbsorptionMode,
      merchantAbsorptionPct: frozen.merchantAbsorptionPct,
      customerAbsorptionPct: frozen.customerAbsorptionPct,
      merchantAbsorbedCommissionAmount: frozen.merchantAbsorbedCommissionAmount,
      customerAbsorbedCommissionAmount: frozen.customerAbsorbedCommissionAmount,
    };
  } else {
    const preview =
      currentTariffPreview ??
      (financingConfig
        ? calculateAdminOrderFinancials({
            items: incomingOrder.items.map((line) => ({
              qty: Math.max(1, Math.trunc(line.qty)),
              unit_price:
                typeof line.unit_price === "number"
                  ? line.unit_price
                  : Number.parseFloat(String(line.unit_price ?? 0)) || 0,
              discount_amount:
                typeof line.discount_amount === "number"
                  ? line.discount_amount
                  : Number.parseFloat(String(line.discount_amount ?? 0)) || 0,
            })),
            discount_amount: Number(incomingOrder.discount_amount ?? 0),
            shipping_method: incomingOrder.shipping_method,
            shipping_cost: Number(incomingOrder.shipping_cost ?? 0),
            shipping_cost_pending: Boolean(incomingOrder.shipping_cost_pending),
            payment_method: incomingOrder.payment_method as OrderPaymentMethod,
            payment_channel: classification.nextPaymentChannel as OrderPaymentChannel,
            msi_months: isMsiOrderPaymentMethod(incomingOrder.payment_method)
              ? (incomingOrder.msi_months ?? null)
              : null,
            financingConfig,
          })
        : null);

    after = {
      total: preview ? preview.total : classification.projectedTotal,
      paymentMethod: incomingOrder.payment_method,
      paymentChannel: classification.nextPaymentChannel,
      msiMonths: isMsiOrderPaymentMethod(incomingOrder.payment_method)
        ? (incomingOrder.msi_months ?? null)
        : null,
      modalityKey: preview?.modalityKeySnapshot ?? classification.nextModalityKey,
      internalCommissionPct: preview?.internalCommissionPct ?? 0,
      fixedFeeMxn: preview?.internalCommission?.fixedFeeAmount ?? 0,
      internalCommissionAmount: preview?.internalCommissionAmount ?? 0,
      estimatedNetAmount: preview?.estimatedNetAmount ?? classification.projectedTotal,
      commissionAbsorptionMode: preview?.commissionAbsorptionMode ?? "pc_forever_100",
      merchantAbsorptionPct: preview?.merchantAbsorptionPct ?? 100,
      customerAbsorptionPct: preview?.customerAbsorptionPct ?? 0,
      merchantAbsorbedCommissionAmount: preview?.merchantAbsorbedCommissionAmount ?? 0,
      customerAbsorbedCommissionAmount: preview?.customerAbsorbedCommissionAmount ?? 0,
    };
  }

  return {
    ratePolicy,
    canKeepHistoricalRates: classification.historicalRatesApplicable,
    historicalRatesNotice: classification.historicalRatesInapplicableReason,
    before,
    after,
    deltas: {
      totalDelta: roundTo2(after.total - before.total),
      commissionDelta: roundTo2(after.internalCommissionAmount - before.internalCommissionAmount),
      estimatedNetDelta: roundTo2(after.estimatedNetAmount - before.estimatedNetAmount),
      commissionPctDelta: roundTo6(after.internalCommissionPct - before.internalCommissionPct),
    },
  };
}

export const ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER =
  "Utilidad operativa después de comisión de pago (no equivale a utilidad neta contable final; no descuenta gastos operativos, subsidios de envío ni impuestos adicionales).";

export type OrderProfitabilitySummary = {
  /** Total cobrado al cliente en el pedido (incluye productos, servicios, ensambles y envío). */
  orderTotal: number;
  /** Importe pactado de las líneas de ensamble (snapshot vigente). */
  assemblyAgreedTotal: number;
  /** Costo total con IVA de los componentes de ensambles (snapshot vigente). */
  assemblyCostTotalWithIva: number;
  /** Utilidad bruta de ensambles = importe pactado - costo con IVA (ANTES de comisiones de cobro). */
  assemblyGrossProfit: number;
  /** Margen bruto sobre precio de venta de ensambles (`(venta - costo) / venta * 100`; `null` si venta = 0). */
  assemblyGrossMarginPct: number | null;
  /** Porcentaje de ganancia sobre costo de ensambles (`(venta - costo) / costo * 100`; `null` si costo = 0). */
  assemblyMarkupOnCostPct: number | null;
  /** Comisión de cobro estimada a nivel pedido (`null` si no existe contabilidad histórica; jamás $0.00 inventado). */
  estimatedCommissionAmount: number | null;
  /** Comisión real conciliada a nivel pedido (`null` si aún no ha sido conciliada). */
  actualCommissionAmount: number | null;
  /** Ingreso neto estimado a nivel pedido (`total - comisión estimada`; `null` si falta contabilidad histórica). */
  estimatedNetRevenue: number | null;
  /** Ingreso neto real conciliado (`null` si aún no ha sido conciliado). */
  actualNetRevenue: number | null;
  /** Base efectiva usada para el resumen neto (`actual`, `estimated` o `unavailable` en legados sin contabilidad). */
  commissionBasis: "actual" | "estimated" | "unavailable";
  /** Comisión efectiva única a nivel pedido (`null` si falta contabilidad histórica). */
  effectiveCommissionAmount: number | null;
  /**
   * Utilidad operativa de referencia después de comisión única del pedido
   * (utilidad bruta de ensambles menos comisión del pedido; `null` si falta contabilidad histórica).
   * Jamás debe presentarse como utilidad neta contable final.
   */
  assemblyGrossMinusOrderCommission: number | null;
  /** Bandera explícita de auditoría: este indicador NO es utilidad neta contable final. */
  isFinalAccountingNetProfit: false;
  /** Aviso explícito para distinguir utilidad operativa tras comisión vs utilidad neta contable final. */
  profitAfterCommissionDisclaimer: string;
  /** Bandera explícita para auditoría: jamás se duplican comisiones entre pedido y ensambles. */
  commissionsAppliedOnceAtOrderLevel: true;
};

/**
 * Resume la rentabilidad del pedido distinguiendo claramente utilidad bruta de ensambles,
 * margen sobre venta vs ganancia sobre costo, comisión estimada, comisión real conciliada,
 * ingreso neto y utilidad operativa después de comisión, garantizando que:
 * 1) La comisión de cobro se descuente UNA SOLA VEZ a nivel pedido y nunca se duplique.
 * 2) Si `accounting === null` (pedido histórico sin contabilidad), los importes de comisión
 *    e ingreso neto se devuelvan como `null` y JAMÁS como `$0.00`.
 */
export function summarizeOrderProfitabilityAndCommissions(input: {
  orderTotal: number;
  accounting: Pick<
    OrderAdminAccountingRecord,
    | "internal_commission_amount"
    | "estimated_net_amount"
    | "actual_commission_amount"
    | "actual_net_amount"
  > | null;
  assemblySnapshots: ReadonlyArray<{
    line_agreed_total: number;
    line_cost_total_with_iva: number;
    line_gross_profit?: number;
  }>;
}): OrderProfitabilitySummary {
  const orderTotalCents = toExactCents(input.orderTotal, "total del pedido");
  let assemblyAgreedCents = 0;
  let assemblyCostCents = 0;

  for (const snap of input.assemblySnapshots) {
    assemblyAgreedCents += toExactCents(snap.line_agreed_total, "importe pactado de ensamble");
    assemblyCostCents += toExactCents(
      snap.line_cost_total_with_iva,
      "costo total con IVA de ensamble",
    );
  }

  const assemblyAgreedTotal = fromExactCents(assemblyAgreedCents);
  const assemblyCostTotalWithIva = fromExactCents(assemblyCostCents);
  const assemblyGrossProfitCents = assemblyAgreedCents - assemblyCostCents;
  const assemblyGrossMarginPct = calculateSaleMarginPct(
    assemblyAgreedTotal,
    assemblyCostTotalWithIva,
    4,
  );
  const assemblyMarkupOnCostPct = calculateMarkupOnCostPct(
    assemblyAgreedTotal,
    assemblyCostTotalWithIva,
    4,
  );

  if (input.accounting === null) {
    return {
      orderTotal: fromExactCents(orderTotalCents),
      assemblyAgreedTotal,
      assemblyCostTotalWithIva,
      assemblyGrossProfit: fromExactCents(assemblyGrossProfitCents),
      assemblyGrossMarginPct,
      assemblyMarkupOnCostPct,
      estimatedCommissionAmount: null,
      actualCommissionAmount: null,
      estimatedNetRevenue: null,
      actualNetRevenue: null,
      commissionBasis: "unavailable",
      effectiveCommissionAmount: null,
      assemblyGrossMinusOrderCommission: null,
      isFinalAccountingNetProfit: false,
      profitAfterCommissionDisclaimer: ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
      commissionsAppliedOnceAtOrderLevel: true,
    };
  }

  const hasEstComm =
    input.accounting.internal_commission_amount != null &&
    Number.isFinite(Number(input.accounting.internal_commission_amount));
  const estCommCents = hasEstComm
    ? toExactCents(Number(input.accounting.internal_commission_amount), "comisión estimada")
    : null;
  const estNetCents =
    input.accounting.estimated_net_amount != null &&
    Number.isFinite(Number(input.accounting.estimated_net_amount))
      ? toExactCents(Number(input.accounting.estimated_net_amount), "ingreso neto estimado")
      : estCommCents != null
        ? orderTotalCents - estCommCents
        : null;

  const hasActualComm =
    input.accounting.actual_commission_amount != null &&
    Number.isFinite(Number(input.accounting.actual_commission_amount));
  const actualCommCents = hasActualComm
    ? toExactCents(Number(input.accounting.actual_commission_amount), "comisión real conciliada")
    : null;
  const actualNetCents =
    input.accounting.actual_net_amount != null &&
    Number.isFinite(Number(input.accounting.actual_net_amount))
      ? toExactCents(Number(input.accounting.actual_net_amount), "ingreso neto real")
      : actualCommCents != null
        ? orderTotalCents - actualCommCents
        : null;

  const effectiveCommissionCents = actualCommCents ?? estCommCents;
  const commissionBasis: "actual" | "estimated" | "unavailable" = hasActualComm
    ? "actual"
    : estCommCents != null
      ? "estimated"
      : "unavailable";

  return {
    orderTotal: fromExactCents(orderTotalCents),
    assemblyAgreedTotal,
    assemblyCostTotalWithIva,
    assemblyGrossProfit: fromExactCents(assemblyGrossProfitCents),
    assemblyGrossMarginPct,
    assemblyMarkupOnCostPct,
    estimatedCommissionAmount: estCommCents != null ? fromExactCents(estCommCents) : null,
    actualCommissionAmount: actualCommCents != null ? fromExactCents(actualCommCents) : null,
    estimatedNetRevenue: estNetCents != null ? fromExactCents(estNetCents) : null,
    actualNetRevenue: actualNetCents != null ? fromExactCents(actualNetCents) : null,
    commissionBasis,
    effectiveCommissionAmount:
      effectiveCommissionCents != null ? fromExactCents(effectiveCommissionCents) : null,
    assemblyGrossMinusOrderCommission:
      effectiveCommissionCents != null
        ? fromExactCents(assemblyGrossProfitCents - effectiveCommissionCents)
        : null,
    isFinalAccountingNetProfit: false,
    profitAfterCommissionDisclaimer: ORDER_PROFIT_AFTER_COMMISSION_DISCLAIMER,
    commissionsAppliedOnceAtOrderLevel: true,
  };
}
