import {
  resolveProductAvailability,
  type ProductAvailabilityInput,
  type ProductAvailabilityResult,
} from "@/lib/product-availability";

/**
 * Helpers públicos de financiamiento (MSI) para la tienda.
 *
 * IMPORTANTE: Este módulo NO contiene ni importa tasas internas de comisión,
 * IVA sobre comisiones, costos de proveedor, márgenes ni credenciales privadas.
 */

/** Plazos MSI configurables y soportados en la tienda (3 a 24 MSI). */
export const FINANCING_MSI_MONTHS = [3, 6, 9, 12, 18, 24] as const;
export type FinancingMsiMonths = (typeof FINANCING_MSI_MONTHS)[number];
export type FinancingMsiMonthKey = `${FinancingMsiMonths}`;

export const DEFAULT_MSI_ENABLED = true;
export const DEFAULT_MSI_MIN_AMOUNT = 500;

export type PublicFinancingStatus = "ready" | "error";

export type PublicFinancingOptions = {
  msiEnabled: boolean;
  minAmount: number;
  enabledMonths: FinancingMsiMonths[];
  /**
   * `ready` (u omitido por compatibilidad): configuración verificada.
   * `error`: fallo al leer la configuración; se ocultan ofertas MSI no verificadas
   * sin bloquear el catálogo general y permitiendo reintentar.
   */
  status?: PublicFinancingStatus;
  /**
   * Presente únicamente cuando existe al menos una modalidad con autorización
   * normativa y contractual verificada para diferenciar su importe público.
   * Bajo Modo A (PC Forever absorbe 100%) esta clave se omite por completo.
   */
  differentiatedModalities?:
    | Partial<Record<PublicCommissionableModalityKey, PublicDifferentiatedModalityDisplay>>
    | undefined;
};

export type PublicMsiOption = {
  months: FinancingMsiMonths;
  monthlyPayment: number;
};

export const EMPTY_PUBLIC_FINANCING: PublicFinancingOptions = {
  msiEnabled: false,
  minAmount: DEFAULT_MSI_MIN_AMOUNT,
  enabledMonths: [],
  status: "ready",
};

export const UNAVAILABLE_PUBLIC_FINANCING: PublicFinancingOptions = {
  msiEnabled: false,
  minAmount: DEFAULT_MSI_MIN_AMOUNT,
  enabledMonths: [],
  status: "error",
};

export const FINANCING_DISCLAIMER =
  "Sujeto a disponibilidad del enlace de pago, monto mínimo de compra y tarjetas participantes.";

/** Las 8 formas de pago comerciales autorizadas para PCForeverMX (sin pasarela directa integrada). */
export const PUBLIC_PAYMENT_METHODS = [
  "efectivo",
  "transferencia",
  "tarjeta_debito",
  "tarjeta_credito",
  "msi",
  "enlace_pago",
  "apartado",
  "convenir",
] as const;

export type PublicPaymentMethodKey = (typeof PUBLIC_PAYMENT_METHODS)[number];

export type PublicPaymentMethodMeta = {
  id: PublicPaymentMethodKey;
  label: string;
  shortLabel: string;
  hint: string;
  requiresCardOrLink: boolean;
  isLayaway: boolean;
  isMsi: boolean;
};

export const PUBLIC_PAYMENT_METHOD_CATALOG: readonly PublicPaymentMethodMeta[] = [
  {
    id: "efectivo",
    label: "Efectivo",
    shortLabel: "Efectivo",
    hint: "Pago directo en tienda o entrega, sin comisión adicional.",
    requiresCardOrLink: false,
    isLayaway: false,
    isMsi: false,
  },
  {
    id: "transferencia",
    label: "Transferencia bancaria",
    shortLabel: "Transferencia",
    hint: "Transferencia SPEI verificada manualmente, sin comisión adicional.",
    requiresCardOrLink: false,
    isLayaway: false,
    isMsi: false,
  },
  {
    id: "tarjeta_debito",
    label: "Tarjeta de débito",
    shortLabel: "Tarjeta de débito",
    hint: "Pago con tarjeta de débito en 1 exhibición (terminal física o enlace manual, sin recargos).",
    requiresCardOrLink: true,
    isLayaway: false,
    isMsi: false,
  },
  {
    id: "tarjeta_credito",
    label: "Tarjeta de crédito",
    shortLabel: "Tarjeta de crédito",
    hint: "Pago con tarjeta de crédito en 1 exhibición (terminal física o enlace manual, sin recargos).",
    requiresCardOrLink: true,
    isLayaway: false,
    isMsi: false,
  },
  {
    id: "msi",
    label: "Meses sin intereses",
    shortLabel: "MSI",
    hint: FINANCING_DISCLAIMER,
    requiresCardOrLink: true,
    isLayaway: false,
    isMsi: true,
  },
  {
    id: "enlace_pago",
    label: "Enlace de pago manual",
    shortLabel: "Enlace de pago",
    hint: "Te enviamos un enlace seguro para pagar con tarjeta a distancia, sin recargos.",
    requiresCardOrLink: true,
    isLayaway: false,
    isMsi: false,
  },
  {
    id: "apartado",
    label: "Apartado",
    shortLabel: "Apartado",
    hint: "Modalidad informativa coordinada directamente por WhatsApp (no reserva inventario automáticamente).",
    requiresCardOrLink: false,
    isLayaway: true,
    isMsi: false,
  },
  {
    id: "convenir",
    label: "Pago a convenir",
    shortLabel: "A convenir",
    hint: "Definimos la forma de pago directamente por WhatsApp.",
    requiresCardOrLink: false,
    isLayaway: false,
    isMsi: false,
  },
] as const;

export const DEFAULT_ENABLED_PAYMENT_METHODS: readonly PublicPaymentMethodKey[] = [
  ...PUBLIC_PAYMENT_METHODS,
];

export const DEFAULT_LAYAWAY_ENABLED = true;

export const DEFAULT_LAYAWAY_INFO_TEXT =
  "Consulta disponibilidad y condiciones de apartado directamente por WhatsApp. El apartado se coordina de forma personalizada y no reserva inventario automáticamente.";

/** Normaliza la lista de formas de pago habilitadas manteniendo el orden canónico y descartando claves desconocidas. */
export function normalizeEnabledPaymentMethods(
  methods?: readonly unknown[] | null,
): PublicPaymentMethodKey[] {
  if (!Array.isArray(methods)) return [...PUBLIC_PAYMENT_METHODS];
  const allowed = new Set<string>(PUBLIC_PAYMENT_METHODS);
  const selected = new Set<string>();
  for (const item of methods) {
    if (typeof item === "string" && allowed.has(item)) {
      selected.add(item);
    }
  }
  const filtered = PUBLIC_PAYMENT_METHODS.filter((m) => selected.has(m));
  return filtered.length > 0 ? filtered : [...PUBLIC_PAYMENT_METHODS];
}

type ScaledDecimal = { int: bigint; scale: number };

function parseDecimalString(raw: string): ScaledDecimal {
  const negative = raw.startsWith("-");
  const clean = negative ? raw.slice(1) : raw;
  const [whole = "0", frac = ""] = clean.split(".");
  const digits = `${whole}${frac}`.replace(/^0+(?=\d)/, "") || "0";
  const int = BigInt(digits) * (negative ? -1n : 1n);
  return { int, scale: frac.length };
}

function toScaledDecimal(value: number): ScaledDecimal {
  if (!Number.isFinite(value) || value === 0) return { int: 0n, scale: 0 };
  const str = value.toString();
  if (str.includes("e") || str.includes("E")) {
    const fixed = value.toFixed(12).replace(/\.?0+$/, "");
    return parseDecimalString(fixed);
  }
  return parseDecimalString(str);
}

function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("Denominador monetario inválido.");
  if (numerator === 0n) return 0n;
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const quotient = (absNum * 2n + denominator) / (denominator * 2n);
  return negative ? -quotient : quotient;
}

function amountToExactCents(amount: number): bigint {
  if (!Number.isFinite(amount) || amount <= 0) return 0n;
  const scaled = toScaledDecimal(amount);
  if (scaled.scale <= 2) {
    return scaled.int * 10n ** BigInt(2 - scaled.scale);
  }
  return divideHalfUp(scaled.int, 10n ** BigInt(scaled.scale - 2));
}

function centsToMxnNumber(cents: bigint): number {
  return Number(cents) / 100;
}

/** Formatea un importe en pesos mexicanos (MXN) con exactamente dos decimales. */
export function formatCurrencyMXN(value: number): string {
  const finite = Number.isFinite(value) ? value : 0;
  // Evita cualquier salida "-$0.00" ante -0 o valores negativos que redondean a cero (p. ej. -0.004)
  const roundedCents = Math.round(finite * 100);
  const safe = roundedCents === 0 ? 0 : roundedCents / 100;
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

/** Normaliza y ordena los plazos MSI habilitados contra los 6 plazos permitidos. */
export function normalizeMsiEnabledMonths(
  months?: readonly number[] | null,
): FinancingMsiMonths[] {
  if (!Array.isArray(months)) return [...FINANCING_MSI_MONTHS];
  const allowed = new Set<number>(FINANCING_MSI_MONTHS);
  const valid = Array.from(new Set(months.filter((m) => allowed.has(m)))).sort((a, b) => a - b);
  return valid as FinancingMsiMonths[];
}

/**
 * Normalización estricta de plazos configurados en BD: si el campo falta o no es un arreglo,
 * devuelve `[]` y nunca inventa plazos habilitados.
 */
export function normalizeStrictMsiEnabledMonths(months: unknown): FinancingMsiMonths[] {
  if (!Array.isArray(months)) return [];
  const allowed = new Set<number>(FINANCING_MSI_MONTHS);
  const valid = Array.from(
    new Set(
      months
        .map((m) => (typeof m === "number" ? m : Number(m)))
        .filter((m) => Number.isInteger(m) && allowed.has(m)),
    ),
  ).sort((a, b) => a - b);
  return valid as FinancingMsiMonths[];
}

/** Indica si la configuración pública de financiamiento se leyó y verificó correctamente. */
export function isPublicFinancingVerified(
  config?: PublicFinancingOptions | null,
): config is PublicFinancingOptions {
  return Boolean(config && config.status !== "error");
}

/**
 * Calcula la mensualidad de un importe a N meses sin intereses sin agregar
 * recargos al cliente, redondeada consistentemente a centavos (MXN).
 */
export function computeMonthlyInstallment(saleAmount: number, months: number): number {
  if (!Number.isFinite(saleAmount) || saleAmount <= 0) return 0;
  if (!Number.isInteger(months) || months <= 0) {
    throw new Error(`Plazo mensual inválido (${months}).`);
  }
  const saleCents = amountToExactCents(saleAmount);
  const monthlyCents = divideHalfUp(saleCents, BigInt(months));
  return centsToMxnNumber(monthlyCents);
}

/** Devuelve los plazos MSI activos y elegibles para un importe dado. */
export function getEligiblePublicMsiOptions(
  amount: number,
  config?: PublicFinancingOptions | null,
): PublicMsiOption[] {
  if (!isPublicFinancingVerified(config) || !config.msiEnabled) return [];
  if (!Number.isFinite(amount) || amount <= 0) return [];
  if (!Number.isFinite(config.minAmount) || config.minAmount < 0) return [];

  const amountCents = amountToExactCents(amount);
  const minCents = config.minAmount === 0 ? 0n : amountToExactCents(config.minAmount);
  if (amountCents < minCents) return [];

  const activeMonths = normalizeStrictMsiEnabledMonths(config.enabledMonths);
  if (activeMonths.length === 0) return [];

  return activeMonths.map((months) => ({
    months,
    monthlyPayment: computeMonthlyInstallment(amount, months),
  }));
}

/** Devuelve el plazo máximo habilitado y elegible para un importe dado, o null. */
export function getMaxPublicMsiOption(
  amount: number,
  config?: PublicFinancingOptions | null,
): PublicMsiOption | null {
  const options = getEligiblePublicMsiOptions(amount, config);
  return options.length > 0 ? options[options.length - 1]! : null;
}

/** Devuelve el plazo máximo habilitado globalmente (sin evaluar importe), o null si MSI está desactivado o no verificado. */
export function getMaxEnabledMsiMonths(
  config?: PublicFinancingOptions | null,
): FinancingMsiMonths | null {
  if (!isPublicFinancingVerified(config) || !config.msiEnabled) return null;
  const activeMonths = normalizeStrictMsiEnabledMonths(config.enabledMonths);
  return activeMonths.length > 0 ? activeMonths[activeMonths.length - 1]! : null;
}

/** Formatea una lista legible de plazos en español (ej. "3, 6, 9, 12, 18 y 24 meses"). */
export function formatMsiTermsList(months: readonly number[]): string {
  const sorted = normalizeStrictMsiEnabledMonths(months);
  if (sorted.length === 0) return "";
  if (sorted.length === 1) return `${sorted[0]} meses`;
  return `${sorted.slice(0, -1).join(", ")} y ${sorted[sorted.length - 1]} meses`;
}

// -----------------------------------------------------------------------------
// Elegibilidad MSI centralizada por producto (catálogo, tarjetas, detalle y carrito)
// -----------------------------------------------------------------------------

export type ProductMsiEligibilityInput = ProductAvailabilityInput & {
  /** Precio anterior tachado (si existe y es mayor al precio vigente, indica promoción activa). */
  old_price?: number | null | undefined;
};

export type ProductMsiIneligibleReason =
  | "financing_unverified"
  | "financing_disabled"
  | "no_enabled_terms"
  | "not_purchasable"
  | "below_min_amount"
  | null;

export type ProductMsiEligibilityResult = {
  eligible: boolean;
  availability: ProductAvailabilityResult;
  /** Plazos MSI válidos y elegibles para este producto (orden ascendente). */
  options: PublicMsiOption[];
  /** Plazo máximo válido y elegible para este producto, o null. */
  maxOption: PublicMsiOption | null;
  /** Indica si el producto tiene promoción activa (`old_price > price`). */
  isPromotional: boolean;
  /** Indica si el producto es elegible bajo modalidad sobre pedido (`backorder`). */
  isBackorder: boolean;
  /** Motivo por el cual no aplica MSI (null cuando es elegible). */
  ineligibleReason: ProductMsiIneligibleReason;
};

/**
 * Función única y centralizada que determina los plazos MSI disponibles para un producto.
 *
 * Considera de forma consistente:
 * - Configuración pública verificada (no inventa plazos ante error de lectura).
 * - Financiamiento habilitado (`msiEnabled`) y plazos autorizados (`enabledMonths`).
 * - Disponibilidad real centralizada (`resolveProductAvailability`):
 *   - Productos inactivos, con precio <= $0 / costo cero o agotados (`tracked` con stock 0)
 *     NUNCA son elegibles para MSI.
 *   - Productos `tracked` en existencia, `untracked` disponibles y `backorder` (sobre pedido)
 *     son elegibles según las reglas comerciales vigentes, conservando su clasificación real.
 * - Precio vigente del producto (incluyendo precio promocional cuando `old_price > price`)
 *   evaluado contra el importe mínimo `minAmount`.
 */
export function evaluateProductMsiEligibility(
  product: ProductMsiEligibilityInput,
  config?: PublicFinancingOptions | null,
): ProductMsiEligibilityResult {
  const availability = resolveProductAvailability(product);
  const price = Number(product.price);
  const oldPrice = product.old_price == null ? null : Number(product.old_price);
  const isPromotional = Boolean(
    availability.purchasable &&
      oldPrice !== null &&
      Number.isFinite(oldPrice) &&
      oldPrice > price,
  );
  const isBackorder = availability.status === "backorder";

  if (!isPublicFinancingVerified(config)) {
    return {
      eligible: false,
      availability,
      options: [],
      maxOption: null,
      isPromotional,
      isBackorder,
      ineligibleReason: "financing_unverified",
    };
  }

  if (!config.msiEnabled) {
    return {
      eligible: false,
      availability,
      options: [],
      maxOption: null,
      isPromotional,
      isBackorder,
      ineligibleReason: "financing_disabled",
    };
  }

  const activeMonths = normalizeStrictMsiEnabledMonths(config.enabledMonths);
  if (activeMonths.length === 0) {
    return {
      eligible: false,
      availability,
      options: [],
      maxOption: null,
      isPromotional,
      isBackorder,
      ineligibleReason: "no_enabled_terms",
    };
  }

  if (!availability.purchasable) {
    return {
      eligible: false,
      availability,
      options: [],
      maxOption: null,
      isPromotional,
      isBackorder,
      ineligibleReason: "not_purchasable",
    };
  }

  const options = getEligiblePublicMsiOptions(price, config);
  if (options.length === 0) {
    return {
      eligible: false,
      availability,
      options: [],
      maxOption: null,
      isPromotional,
      isBackorder,
      ineligibleReason: "below_min_amount",
    };
  }

  return {
    eligible: true,
    availability,
    options,
    maxOption: options[options.length - 1]!,
    isPromotional,
    isBackorder,
    ineligibleReason: null,
  };
}

export type PublicCommissionableModalityKey =
  | "tarjeta_debito"
  | "tarjeta_credito"
  | "enlace_pago"
  | "msi_3"
  | "msi_6"
  | "msi_9"
  | "msi_12"
  | "msi_18"
  | "msi_24";

export type PublicDifferentiatedModalityDisplay = {
  modalityKey: PublicCommissionableModalityKey;
  enabled: boolean;
  minAmount: number;
  hasDifferentiatedPrice: boolean;
  /** Nunca true cuando existe cargo al cliente; impide etiquetar como "meses sin intereses". */
  canLabelAsMsi: boolean;
  displayLabel: string;
  /** Monto final autorizado calculado por el servidor para un importe base específico (opcional). */
  authorizedFinalAmount?: number | undefined;
};

export type PublicPaymentModalityDisplay = {
  modalityKey: PublicCommissionableModalityKey | null;
  originalAmount: number;
  finalAmount: number;
  monthlyInstallment: number | null;
  months: FinancingMsiMonths | null;
  hasDifferentiatedPrice: boolean;
  canLabelAsMsi: boolean;
  displayPaymentLabel: string;
  termsSummary: string | null;
};

/**
 * Resuelve la clave de modalidad comisionable correspondiente a una forma de pago
 * pública y un plazo mensual opcional. Efectivo, transferencia, apartado y convenir
 * nunca son comisionables y devuelven `null`.
 */
export function resolvePublicCommissionableModalityKey(
  paymentMethod: PublicPaymentMethodKey | string,
  msiMonths?: number | null,
): PublicCommissionableModalityKey | null {
  if (paymentMethod === "tarjeta_debito") return "tarjeta_debito";
  if (paymentMethod === "tarjeta_credito") return "tarjeta_credito";
  if (paymentMethod === "enlace_pago") return "enlace_pago";
  if (paymentMethod === "msi" && msiMonths != null) {
    if ((FINANCING_MSI_MONTHS as readonly number[]).includes(msiMonths)) {
      return `msi_${msiMonths as FinancingMsiMonths}`;
    }
  }
  return null;
}

/**
 * Indica si existe alguna modalidad públicamente autorizada con precio diferenciado.
 * Con el Modo A vigente (PC Forever absorbe el 100%) o sin autorización normativa/contractual,
 * siempre devuelve `false`.
 */
export function hasAnyPublicDifferentiatedModality(
  config?: PublicFinancingOptions | null,
): boolean {
  if (!config?.differentiatedModalities) return false;
  return Object.values(config.differentiatedModalities).some(
    (entry) => Boolean(entry && entry.enabled && entry.hasDifferentiatedPrice),
  );
}

/**
 * Devuelve la leyenda comercial coherente con la política pública vigente.
 * Nunca afirma "sin recargos" si existe una modalidad públicamente autorizada con importe diferenciado.
 */
export function getPublicPricePolicyCopy(
  publicPrice: number,
  config?: PublicFinancingOptions | null,
  options?: { includePaymentLinkHint?: boolean },
): string {
  const linkHint = options?.includePaymentLinkHint
    ? " Si prefieres pagar a distancia, solicita tu enlace de pago manual por WhatsApp."
    : "";
  if (hasAnyPublicDifferentiatedModality(config)) {
    return `El precio público de catálogo es ${formatCurrencyMXN(publicPrice)}. Algunas modalidades de pago autorizadas pueden mostrar un importe total distinto antes de confirmar tu solicitud.${linkHint}`;
  }
  return `Respetamos el precio público publicado (${formatCurrencyMXN(publicPrice)}) sin recargos por pago con tarjeta o enlace manual.${linkHint}`;
}

/**
 * Resuelve de forma centralizada el importe público a mostrar en catálogo, ficha de producto,
 * carrito y mensajes de WhatsApp, garantizando coherencia al centavo y bloqueando el etiquetado
 * "meses sin intereses" cuando una modalidad autorizada incluya cargo al cliente.
 */
export function resolvePublicPaymentModalityDisplay(input: {
  baseAmount: number;
  paymentMethod: PublicPaymentMethodKey | string;
  paymentLabel: string;
  msiMonths?: FinancingMsiMonths | null;
  financing?: PublicFinancingOptions | null;
}): PublicPaymentModalityDisplay {
  const safeBase = Number.isFinite(input.baseAmount) && input.baseAmount > 0
    ? centsToMxnNumber(amountToExactCents(input.baseAmount))
    : 0;
  const modalityKey = resolvePublicCommissionableModalityKey(
    input.paymentMethod,
    input.msiMonths ?? null,
  );
  const diff = modalityKey ? input.financing?.differentiatedModalities?.[modalityKey] : undefined;
  const hasDiff = Boolean(
    diff &&
      diff.enabled &&
      diff.hasDifferentiatedPrice &&
      diff.authorizedFinalAmount != null &&
      Number.isFinite(diff.authorizedFinalAmount) &&
      diff.authorizedFinalAmount > safeBase,
  );
  const finalAmount = hasDiff
    ? centsToMxnNumber(amountToExactCents(diff!.authorizedFinalAmount!))
    : safeBase;

  const months =
    input.paymentMethod === "msi" && input.msiMonths != null ? input.msiMonths : null;
  const monthlyInstallment =
    months !== null && finalAmount > 0 ? computeMonthlyInstallment(finalAmount, months) : null;

  // Regla comercial y normativa: jamás etiquetar como "meses sin intereses" si existe cargo al cliente.
  const canLabelAsMsi = months !== null ? !hasDiff && (diff?.canLabelAsMsi ?? true) : false;

  const displayPaymentLabel =
    months !== null
      ? canLabelAsMsi
        ? `${input.paymentLabel} · ${months} MSI`
        : `${months} mensualidades (con costo de financiamiento)`
      : input.paymentMethod === "msi"
        ? `${input.paymentLabel} · Selecciona un plazo`
        : input.paymentLabel;

  const termsSummary =
    months !== null && monthlyInstallment !== null
      ? canLabelAsMsi
        ? `${months} MSI de ${formatCurrencyMXN(monthlyInstallment)} / mes · Total ${formatCurrencyMXN(finalAmount)}`
        : `${months} mensualidades de ${formatCurrencyMXN(monthlyInstallment)} / mes · Total ${formatCurrencyMXN(finalAmount)}`
      : null;

  return {
    modalityKey,
    originalAmount: safeBase,
    finalAmount,
    monthlyInstallment,
    months,
    hasDifferentiatedPrice: hasDiff,
    canLabelAsMsi,
    displayPaymentLabel,
    termsSummary,
  };
}

/**
 * Evalúa selección múltiple de plazos MSI con lógica OR dentro del grupo MSI:
 * si `selectedMonths` está vacío, no filtra; si tiene uno o más plazos, exige que
 * el producto sea elegible para al menos uno de los plazos seleccionados.
 */
export function matchesSelectedMsiTerms(
  eligibility: Pick<ProductMsiEligibilityResult, "eligible" | "options">,
  selectedMonths: readonly number[],
): boolean {
  if (selectedMonths.length === 0) return true;
  if (!eligibility.eligible || eligibility.options.length === 0) return false;
  const availableSet = new Set<number>(eligibility.options.map((opt) => opt.months));
  return selectedMonths.some((months) => availableSet.has(months));
}

