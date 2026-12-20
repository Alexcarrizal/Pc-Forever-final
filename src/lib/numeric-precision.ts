import type { CommissionAbsorptionMode } from "@/lib/financing";
import type { OrderItemType } from "@/lib/order-state";

/**
 * Módulo unificado de aritmética decimal exacta, límites numéricos y rentabilidad
 * para PCForeverMX (ETAPA 7A.8.5 · Bloque 3.5.4-F).
 *
 * Regla de redondeo unificada con PostgreSQL `round(numeric, n)`:
 *   HALF AWAY FROM ZERO (`1.005 -> 1.01`, `-1.005 -> -1.01`, `2.345 -> 2.35`, `-2.345 -> -2.35`).
 *
 * Todas las operaciones intermedias usan `BigInt` sobre representaciones decimales exactas
 * (jamás aritmética binaria IEEE-754 para multiplicaciones/divisiones monetarias), garantizando
 * paridad centavo a centavo con las funciones SQL de la Migración 08.
 */

export const NUMERIC_LIMITS = {
  MAX_UNIT_PRICE_MXN: 9_999_999.99,
  MAX_SHIPPING_COST_MXN: 999_999.99,
  MAX_FIXED_FEE_MXN: 9_999.99,
  MAX_ORDER_TOTAL_MXN: 999_999_999.99,
  MAX_LINE_QTY: 100,
  MAX_ORDER_UNITS: 500,
  MAX_ORDER_LINES: 100,
  MAX_COMPONENTS: 100,
  MAX_RECONSTRUCTION_COMPONENTS: 60,
  MAX_BASE_FEE_PCT: 50,
  MAX_ADDITIONAL_MSI_PCT: 50,
  MAX_FEE_IVA_PCT: 50,
  MAX_IVA_RATE_PCT: 100,
  MAX_QUOTED_GAIN_PERCENT: 1000,
  MAX_NEW_SALE_MARGIN_PCT: 99.99,
  MAX_LINE_GROSS_MARGIN_PCT: 100,
  DEFAULT_MEXICO_IVA_PCT: 16,
} as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuidText(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function assertFiniteNumber(value: unknown, fieldName: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`El campo ${fieldName} debe ser un número finito válido.`);
  }
  return value;
}

export function assertFiniteInRange(
  value: unknown,
  fieldName: string,
  min: number,
  max: number,
): number {
  const num = assertFiniteNumber(value, fieldName);
  if (num < min || num > max) {
    throw new Error(`El campo ${fieldName} está fuera del rango permitido (${min} a ${max}).`);
  }
  return num;
}

// -----------------------------------------------------------------------------
// Motor interno decimal exacto sobre BigInt (paridad 1:1 con PostgreSQL numeric)
// -----------------------------------------------------------------------------

type ExactDecimal = {
  /** Entero con signo en escala `10^scale`. */
  scaled: bigint;
  scale: number;
};

function pow10(exp: number): bigint {
  return 10n ** BigInt(exp);
}

/**
 * Convierte un número finito (o cadena decimal) en un decimal exacto `{ scaled, scale }`
 * sin errores de punto flotante binario.
 */
function toExactDecimal(input: number | string, fieldName = "valor"): ExactDecimal {
  let raw: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) {
      throw new Error(`El campo ${fieldName} debe ser un número finito válido.`);
    }
    raw = Object.is(input, -0) ? "0" : String(input);
  } else if (typeof input === "string") {
    raw = input.trim();
    if (!raw || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
      throw new Error(`El campo ${fieldName} no tiene un formato decimal válido.`);
    }
  } else {
    throw new Error(`El campo ${fieldName} debe ser numérico.`);
  }

  let negative = false;
  if (raw.startsWith("-")) {
    negative = true;
    raw = raw.slice(1);
  } else if (raw.startsWith("+")) {
    raw = raw.slice(1);
  }

  const [mantissaPart = "0", expPart] = raw.toLowerCase().split("e");
  const exponent = expPart ? Number.parseInt(expPart, 10) : 0;
  const [intPart = "0", fracPart = ""] = mantissaPart.split(".");
  const digits = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, "") || "0";

  let scale = fracPart.length - exponent;
  let scaled = BigInt(digits);

  if (scale < 0) {
    scaled *= pow10(-scale);
    scale = 0;
  }

  if (negative && scaled !== 0n) {
    scaled = -scaled;
  }

  return { scaled, scale };
}

function alignDecimals(a: ExactDecimal, b: ExactDecimal): {
  aScaled: bigint;
  bScaled: bigint;
  scale: number;
} {
  if (a.scale === b.scale) {
    return { aScaled: a.scaled, bScaled: b.scaled, scale: a.scale };
  }
  if (a.scale > b.scale) {
    return {
      aScaled: a.scaled,
      bScaled: b.scaled * pow10(a.scale - b.scale),
      scale: a.scale,
    };
  }
  return {
    aScaled: a.scaled * pow10(b.scale - a.scale),
    bScaled: b.scaled,
    scale: b.scale,
  };
}

function addExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const { aScaled, bScaled, scale } = alignDecimals(a, b);
  return { scaled: aScaled + bScaled, scale };
}

function subExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const { aScaled, bScaled, scale } = alignDecimals(a, b);
  return { scaled: aScaled - bScaled, scale };
}

function mulExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return { scaled: a.scaled * b.scaled, scale: a.scale + b.scale };
}

/**
 * Divide `numerator / denominator` (ambos `BigInt`, `denominator > 0n`) redondeando
 * con regla **half away from zero** (idéntica a PostgreSQL `round(numeric, n)`).
 */
export function divideBigIntHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new Error("División entre cero no permitida.");
  }
  const normalizedNum = denominator < 0n ? -numerator : numerator;
  const normalizedDen = denominator < 0n ? -denominator : denominator;
  const isNegative = normalizedNum < 0n;
  const absNum = isNegative ? -normalizedNum : normalizedNum;

  const quotient = absNum / normalizedDen;
  const remainder = absNum % normalizedDen;
  const rounded = remainder * 2n >= normalizedDen ? quotient + 1n : quotient;
  return isNegative && rounded !== 0n ? -rounded : rounded;
}

function roundExactToScale(dec: ExactDecimal, targetScale: number): ExactDecimal {
  if (!Number.isInteger(targetScale) || targetScale < 0 || targetScale > 12) {
    throw new Error("La escala de redondeo debe ser un entero entre 0 y 12.");
  }
  if (dec.scale === targetScale) {
    return dec;
  }
  if (dec.scale < targetScale) {
    return {
      scaled: dec.scaled * pow10(targetScale - dec.scale),
      scale: targetScale,
    };
  }
  const divisor = pow10(dec.scale - targetScale);
  return {
    scaled: divideBigIntHalfAwayFromZero(dec.scaled, divisor),
    scale: targetScale,
  };
}

function divideExactAndRound(
  numerator: ExactDecimal,
  denominator: ExactDecimal,
  targetScale: number,
): ExactDecimal {
  if (denominator.scaled === 0n) {
    throw new Error("División entre cero no permitida.");
  }
  // (num.scaled / 10^num.scale) / (den.scaled / 10^den.scale) * 10^targetScale
  // = (num.scaled * 10^(den.scale + targetScale - num.scale)) / den.scaled
  const shift = denominator.scale + targetScale - numerator.scale;
  let num = numerator.scaled;
  let den = denominator.scaled;
  if (shift >= 0) {
    num *= pow10(shift);
  } else {
    den *= pow10(-shift);
  }
  return {
    scaled: divideBigIntHalfAwayFromZero(num, den),
    scale: targetScale,
  };
}

function exactDecimalToNumber(dec: ExactDecimal): number {
  if (dec.scaled === 0n) return 0;
  const negative = dec.scaled < 0n;
  const digits = (negative ? -dec.scaled : dec.scaled).toString();
  if (dec.scale === 0) {
    const out = Number(negative ? `-${digits}` : digits);
    return Object.is(out, -0) ? 0 : out;
  }
  const padded = digits.padStart(dec.scale + 1, "0");
  const intPart = padded.slice(0, padded.length - dec.scale);
  const fracPart = padded.slice(padded.length - dec.scale);
  const out = Number(`${negative ? "-" : ""}${intPart}.${fracPart}`);
  return Object.is(out, -0) ? 0 : out;
}

/**
 * Redondea un número finito (o cadena decimal) usando regla **half away from zero**,
 * idéntica a `round(numeric, decimals)` en PostgreSQL.
 *
 * Ejemplos verificables:
 *   - `roundHalfAwayFromZero(1.005, 2) === 1.01`
 *   - `roundHalfAwayFromZero(-1.005, 2) === -1.01`
 *   - `roundHalfAwayFromZero(2.345, 2) === 2.35`
 *   - `roundHalfAwayFromZero(-2.345, 2) === -2.35`
 */
export function roundHalfAwayFromZero(value: number | string, decimals: number): number {
  const dec = toExactDecimal(value, "monto");
  return exactDecimalToNumber(roundExactToScale(dec, decimals));
}

/**
 * Convierte un importe decimal exacto a centavos enteros con redondeo half away from zero.
 */
export function toExactCents(value: number | string, fieldName = "monto"): number {
  const dec = roundExactToScale(toExactDecimal(value, fieldName), 2);
  const asNum = Number(dec.scaled);
  if (!Number.isSafeInteger(asNum)) {
    throw new Error(`El campo ${fieldName} excede el rango seguro de centavos enteros.`);
  }
  return Object.is(asNum, -0) ? 0 : asNum;
}

/**
 * Convierte centavos enteros a importe decimal con 2 decimales exactos.
 */
export function fromExactCents(cents: number): number {
  if (!Number.isSafeInteger(cents)) {
    throw new Error("Los centavos deben ser un entero seguro.");
  }
  return exactDecimalToNumber({ scaled: BigInt(cents), scale: 2 });
}

// -----------------------------------------------------------------------------
// 1. Conversión y validación de costos con IVA y sin IVA (sin doble gravamen)
// -----------------------------------------------------------------------------

/**
 * Convierte un costo neto (sin IVA) a costo con IVA (por defecto 16% México).
 * Usa aritmética decimal exacta y redondeo half away from zero a 2 decimales.
 */
export function computeCostWithIva(
  netCostWithoutIva: number,
  ivaPct: number = NUMERIC_LIMITS.DEFAULT_MEXICO_IVA_PCT,
): number {
  const cleanCost = assertFiniteInRange(
    netCostWithoutIva,
    "costo sin IVA",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );
  const cleanIva = assertFiniteInRange(ivaPct, "IVA (%)", 0, NUMERIC_LIMITS.MAX_IVA_RATE_PCT);

  const costDec = toExactDecimal(cleanCost, "costo sin IVA");
  const factor = addExact(
    { scaled: 100n, scale: 0 },
    toExactDecimal(cleanIva, "IVA (%)"),
  );
  const res = divideExactAndRound(mulExact(costDec, factor), { scaled: 100n, scale: 0 }, 2);
  return exactDecimalToNumber(res);
}

/**
 * Desglosa un costo con IVA incluido para obtener su base neta sin IVA y el importe de IVA,
 * garantizando que `costWithoutIva + ivaAmount === costWithIva` centavo a centavo.
 */
export function computeCostWithoutIva(
  costWithIva: number,
  ivaPct: number = NUMERIC_LIMITS.DEFAULT_MEXICO_IVA_PCT,
): { costWithIva: number; costWithoutIva: number; ivaAmount: number } {
  const cleanCost = assertFiniteInRange(
    costWithIva,
    "costo con IVA",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );
  const cleanIva = assertFiniteInRange(ivaPct, "IVA (%)", 0, NUMERIC_LIMITS.MAX_IVA_RATE_PCT);

  const totalCents = toExactCents(cleanCost, "costo con IVA");
  const divisor = addExact(
    { scaled: 100n, scale: 0 },
    toExactDecimal(cleanIva, "IVA (%)"),
  );
  const netDec = divideExactAndRound(
    { scaled: BigInt(totalCents) * 100n, scale: 2 },
    divisor,
    2,
  );
  const netCents = Number(netDec.scaled);
  const ivaCents = totalCents - netCents;
  return {
    costWithIva: fromExactCents(totalCents),
    costWithoutIva: fromExactCents(netCents),
    ivaAmount: fromExactCents(ivaCents),
  };
}

// -----------------------------------------------------------------------------
// 2. Diferenciación estricta: Margen sobre precio de venta vs Ganancia sobre costo
// -----------------------------------------------------------------------------

/**
 * Margen bruto sobre precio de venta:
 *   `((agreedTotal - costTotal) / agreedTotal) * 100`
 *
 * - Si `agreedTotal === 0`: retorna `null` (denominador cero -> no definido; jamás Infinity ni 0 inventado).
 * - Admite utilidad cero (`0`) y pérdidas con margen negativo extremo (sin desbordar `numeric(16,4)`).
 */
export function calculateSaleMarginPct(
  agreedTotal: number,
  costTotal: number,
  decimals = 4,
): number | null {
  const cleanAgreed = assertFiniteInRange(
    agreedTotal,
    "importe pactado",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );
  const cleanCost = assertFiniteInRange(
    costTotal,
    "costo total",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );

  const agreedDec = roundExactToScale(toExactDecimal(cleanAgreed, "importe pactado"), 2);
  if (agreedDec.scaled <= 0n) {
    return null;
  }
  const costDec = roundExactToScale(toExactDecimal(cleanCost, "costo total"), 2);
  const profitDec = subExact(agreedDec, costDec);
  const pctDec = divideExactAndRound(
    mulExact(profitDec, { scaled: 100n, scale: 0 }),
    agreedDec,
    decimals,
  );
  return exactDecimalToNumber(pctDec);
}

/**
 * Porcentaje de ganancia sobre costo (markup):
 *   `((agreedTotal - costTotal) / costTotal) * 100`
 *
 * - Distinto del margen sobre precio de venta: p. ej. costo $100 y venta $125 equivale a
 *   **25.00% de ganancia sobre costo** y **20.00% de margen sobre venta**.
 * - Si `costTotal === 0`: retorna `null` (denominador cero -> no definido; jamás Infinity).
 */
export function calculateMarkupOnCostPct(
  agreedTotal: number,
  costTotal: number,
  decimals = 4,
): number | null {
  const cleanAgreed = assertFiniteInRange(
    agreedTotal,
    "importe pactado",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );
  const cleanCost = assertFiniteInRange(
    costTotal,
    "costo total",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );

  const costDec = roundExactToScale(toExactDecimal(cleanCost, "costo total"), 2);
  if (costDec.scaled <= 0n) {
    return null;
  }
  const agreedDec = roundExactToScale(toExactDecimal(cleanAgreed, "importe pactado"), 2);
  const profitDec = subExact(agreedDec, costDec);
  const pctDec = divideExactAndRound(
    mulExact(profitDec, { scaled: 100n, scale: 0 }),
    costDec,
    decimals,
  );
  return exactDecimalToNumber(pctDec);
}

export type LineProfitabilityMetrics = {
  agreedTotal: number;
  costTotalWithIva: number;
  grossProfit: number;
  /** Margen sobre precio de venta `((venta - costo) / venta) * 100`; `null` si `venta = 0`. */
  saleMarginPct: number | null;
  /** Ganancia sobre costo `((venta - costo) / costo) * 100`; `null` si `costo = 0`. */
  markupOnCostPct: number | null;
  isLoss: boolean;
  isBreakEven: boolean;
};

export function calculateLineProfitabilityMetrics(input: {
  agreedTotal: number;
  costTotalWithIva: number;
}): LineProfitabilityMetrics {
  const agreedCents = toExactCents(
    assertFiniteInRange(
      input.agreedTotal,
      "importe pactado",
      0,
      NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
    ),
    "importe pactado",
  );
  const costCents = toExactCents(
    assertFiniteInRange(
      input.costTotalWithIva,
      "costo total con IVA",
      0,
      NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
    ),
    "costo total con IVA",
  );
  const profitCents = agreedCents - costCents;
  const agreed = fromExactCents(agreedCents);
  const cost = fromExactCents(costCents);
  return {
    agreedTotal: agreed,
    costTotalWithIva: cost,
    grossProfit: fromExactCents(profitCents),
    saleMarginPct: calculateSaleMarginPct(agreed, cost, 4),
    markupOnCostPct: calculateMarkupOnCostPct(agreed, cost, 4),
    isLoss: profitCents < 0,
    isBreakEven: profitCents === 0,
  };
}

// -----------------------------------------------------------------------------
// 3. Reglas comerciales de precio cero y descuento del 100% (Objetivo 7)
// -----------------------------------------------------------------------------

export type LineCommercialValidationResult = {
  grossAmount: number;
  discountAmount: number;
  lineTotal: number;
  isZeroSalePrice: boolean;
  isFullDiscount: boolean;
};

/**
 * Valida reglas comerciales exactas de cantidad, precio unitario y descuento por línea:
 * - `product` y `assembly` exigen `unitPrice > 0`.
 * - `service` y `manual` admiten `unitPrice >= 0` (incluyendo cortesía / $0.00).
 * - El descuento de línea jamás puede ser negativo ni superar `unitPrice * qty`.
 * - Un descuento del 100% (`discountAmount === grossAmount`) produce `lineTotal = 0`,
 *   donde el margen sobre venta será obligatoriamente `null` (indefinido).
 */
export function validateZeroPriceAndDiscountRule(input: {
  itemType: OrderItemType;
  qty: number;
  unitPrice: number;
  discountAmount?: number | undefined;
}): LineCommercialValidationResult {
  if (!Number.isInteger(input.qty) || input.qty < 1 || input.qty > NUMERIC_LIMITS.MAX_LINE_QTY) {
    throw new Error(`La cantidad debe ser un entero entre 1 y ${NUMERIC_LIMITS.MAX_LINE_QTY}.`);
  }

  const unitPrice = assertFiniteInRange(
    input.unitPrice,
    "precio unitario",
    0,
    NUMERIC_LIMITS.MAX_UNIT_PRICE_MXN,
  );
  const discountRaw = input.discountAmount ?? 0;
  const discount = assertFiniteInRange(
    discountRaw,
    "descuento de línea",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );

  const unitCents = toExactCents(unitPrice, "precio unitario");
  if ((input.itemType === "product" || input.itemType === "assembly") && unitCents <= 0) {
    throw new Error(
      input.itemType === "assembly"
        ? "El ensamble requiere un precio unitario mayor a $0."
        : "El producto requiere un precio unitario mayor a $0.",
    );
  }

  const grossCents = unitCents * input.qty;
  const discountCents = toExactCents(discount, "descuento de línea");
  if (discountCents > grossCents) {
    throw new Error("El descuento de la línea no puede superar el importe bruto del artículo.");
  }

  const lineTotalCents = grossCents - discountCents;
  return {
    grossAmount: fromExactCents(grossCents),
    discountAmount: fromExactCents(discountCents),
    lineTotal: fromExactCents(lineTotalCents),
    isZeroSalePrice: unitCents === 0,
    isFullDiscount: grossCents > 0 && discountCents === grossCents,
  };
}

// -----------------------------------------------------------------------------
// 4. Comisiones exactas en 2 pasos (paridad 1:1 con SQL `compute_commission_from_frozen_rates`)
// -----------------------------------------------------------------------------

export type ExactCommissionInput = {
  total: number;
  isCommissionable: boolean;
  paymentBaseFeePct: number;
  paymentAdditionalMsiPct: number;
  paymentFixedFeeMxn: number;
  paymentFeeIvaPct: number;
  commissionAbsorptionMode?: CommissionAbsorptionMode | string | null | undefined;
  merchantAbsorptionPct?: number | null | undefined;
  customerAbsorptionPct?: number | null | undefined;
};

export type ExactCommissionResult = {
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

/**
 * Implementa la fórmula exacta en 2 pasos (aritmética decimal BigInt + redondeo half away from zero)
 * idéntica centavo a centavo a `private.compute_commission_from_frozen_rates(...)` en PostgreSQL:
 *   1. `pctBeforeIva = round(total * (base + add) / 100, 2)`
 *   2. `beforeIva    = round(pctBeforeIva + fixed, 2)`
 *   3. `feeIva       = round(beforeIva * iva / 100, 2)`
 *   4. `feeMxn       = round(beforeIva + feeIva, 2)`
 *
 * Rechaza explícitamente `NaN`, `Infinity`, valores negativos, tasas fuera de rango y
 * modos de absorción desconocidos (jamás normaliza silenciosamente).
 */
export function calculateOrderCommissionExact(input: ExactCommissionInput): ExactCommissionResult {
  const cleanTotal = assertFiniteInRange(
    input.total,
    "total del pedido",
    0,
    NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN,
  );
  const totalDec = roundExactToScale(toExactDecimal(cleanTotal, "total del pedido"), 2);
  const safeTotal = exactDecimalToNumber(totalDec);

  if (!input.isCommissionable) {
    return {
      total: safeTotal,
      baseFeePct: 0,
      additionalMsiPct: 0,
      fixedFeeMxn: 0,
      feeIvaPct: 0,
      internalCommissionPct: 0,
      internalCommissionAmount: 0,
      estimatedNetAmount: safeTotal,
      commissionAbsorptionMode: "pc_forever_100",
      merchantAbsorptionPct: 100,
      customerAbsorptionPct: 0,
      merchantAbsorbedCommissionAmount: 0,
      customerAbsorbedCommissionAmount: 0,
      originalAmount: safeTotal,
      agreedFinalAmount: safeTotal,
      commissionExceedsSale: false,
    };
  }

  const base = assertFiniteInRange(
    input.paymentBaseFeePct,
    "tasa base de comisión (%)",
    0,
    NUMERIC_LIMITS.MAX_BASE_FEE_PCT,
  );
  const add = assertFiniteInRange(
    input.paymentAdditionalMsiPct,
    "sobretasa MSI (%)",
    0,
    NUMERIC_LIMITS.MAX_ADDITIONAL_MSI_PCT,
  );
  const fixed = assertFiniteInRange(
    input.paymentFixedFeeMxn,
    "cargo fijo de comisión (MXN)",
    0,
    NUMERIC_LIMITS.MAX_FIXED_FEE_MXN,
  );
  const iva = assertFiniteInRange(
    input.paymentFeeIvaPct,
    "IVA de comisión (%)",
    0,
    NUMERIC_LIMITS.MAX_FEE_IVA_PCT,
  );

  const rawMode = input.commissionAbsorptionMode ?? "pc_forever_100";
  if (rawMode !== "pc_forever_100" && rawMode !== "customer_100" && rawMode !== "shared") {
    throw new Error(`Modo de absorción de comisión inválido (${String(rawMode)}).`);
  }
  const mode: CommissionAbsorptionMode = rawMode;

  const baseDec = roundExactToScale(toExactDecimal(base, "tasa base"), 4);
  const addDec = roundExactToScale(toExactDecimal(add, "sobretasa MSI"), 4);
  const fixedDec = roundExactToScale(toExactDecimal(fixed, "cargo fijo"), 2);
  const ivaDec = roundExactToScale(toExactDecimal(iva, "IVA comisión"), 4);

  const combinedRateDec = addExact(baseDec, addDec);
  const ivaFactor = addExact({ scaled: 100n, scale: 0 }, ivaDec);
  const totalWithIvaPctDec = divideExactAndRound(
    mulExact(combinedRateDec, ivaFactor),
    { scaled: 100n, scale: 0 },
    6,
  );
  const totalWithIvaPct = exactDecimalToNumber(totalWithIvaPctDec);

  if (totalWithIvaPct >= 100) {
    throw new Error("La tasa histórica total con IVA debe ser menor al 100%.");
  }

  let merchantPct = 100;
  let customerPct = 0;
  let customerPctDec: ExactDecimal = { scaled: 0n, scale: 2 };

  if (mode === "customer_100") {
    merchantPct = 0;
    customerPct = 100;
    customerPctDec = { scaled: 10000n, scale: 2 };
  } else if (mode === "shared") {
    const rawCustomerPct = assertFiniteInRange(
      input.customerAbsorptionPct,
      "porcentaje de absorción del cliente",
      0.01,
      99.99,
    );
    customerPctDec = roundExactToScale(
      toExactDecimal(rawCustomerPct, "porcentaje de absorción del cliente"),
      2,
    );
    customerPct = exactDecimalToNumber(customerPctDec);

    const rawMerchantPct =
      input.merchantAbsorptionPct != null
        ? assertFiniteInRange(
            input.merchantAbsorptionPct,
            "porcentaje de absorción del comercio",
            0.01,
            99.99,
          )
        : exactDecimalToNumber(subExact({ scaled: 10000n, scale: 2 }, customerPctDec));
    const merchantPctDec = roundExactToScale(
      toExactDecimal(rawMerchantPct, "porcentaje de absorción del comercio"),
      2,
    );
    merchantPct = exactDecimalToNumber(merchantPctDec);

    if (
      customerPct <= 0 ||
      customerPct >= 100 ||
      merchantPctDec.scaled + customerPctDec.scaled !== 10000n
    ) {
      throw new Error(
        `Porcentajes históricos inválidos para absorción compartida (comercio ${merchantPct}%, cliente ${customerPct}%).`,
      );
    }
  }

  let feeDec: ExactDecimal = { scaled: 0n, scale: 2 };
  if (
    totalDec.scaled > 0n &&
    (baseDec.scaled > 0n || addDec.scaled > 0n || fixedDec.scaled > 0n)
  ) {
    const pctBeforeIva = divideExactAndRound(
      mulExact(totalDec, combinedRateDec),
      { scaled: 100n, scale: 0 },
      2,
    );
    const beforeIva = roundExactToScale(addExact(pctBeforeIva, fixedDec), 2);
    const feeIva = divideExactAndRound(mulExact(beforeIva, ivaDec), { scaled: 100n, scale: 0 }, 2);
    feeDec = roundExactToScale(addExact(beforeIva, feeIva), 2);
  }

  let merchantAbsDec: ExactDecimal;
  let customerAbsDec: ExactDecimal;
  let originalDec: ExactDecimal;

  if (mode === "pc_forever_100") {
    merchantAbsDec = feeDec;
    customerAbsDec = { scaled: 0n, scale: 2 };
    originalDec = totalDec;
  } else if (mode === "customer_100") {
    merchantAbsDec = { scaled: 0n, scale: 2 };
    customerAbsDec = feeDec;
    const diff = subExact(totalDec, customerAbsDec);
    originalDec = diff.scaled < 0n ? { scaled: 0n, scale: 2 } : diff;
  } else {
    customerAbsDec = divideExactAndRound(
      mulExact(feeDec, customerPctDec),
      { scaled: 100n, scale: 0 },
      2,
    );
    const merchDiff = subExact(feeDec, customerAbsDec);
    merchantAbsDec = merchDiff.scaled < 0n ? { scaled: 0n, scale: 2 } : merchDiff;
    const origDiff = subExact(totalDec, customerAbsDec);
    originalDec = origDiff.scaled < 0n ? { scaled: 0n, scale: 2 } : origDiff;
  }

  const estNetDec = roundExactToScale(subExact(totalDec, feeDec), 2);

  return {
    total: safeTotal,
    baseFeePct: exactDecimalToNumber(baseDec),
    additionalMsiPct: exactDecimalToNumber(addDec),
    fixedFeeMxn: exactDecimalToNumber(fixedDec),
    feeIvaPct: exactDecimalToNumber(ivaDec),
    internalCommissionPct: totalWithIvaPct,
    internalCommissionAmount: exactDecimalToNumber(feeDec),
    estimatedNetAmount: exactDecimalToNumber(estNetDec),
    commissionAbsorptionMode: mode,
    merchantAbsorptionPct: merchantPct,
    customerAbsorptionPct: customerPct,
    merchantAbsorbedCommissionAmount: exactDecimalToNumber(merchantAbsDec),
    customerAbsorbedCommissionAmount: exactDecimalToNumber(customerAbsDec),
    originalAmount: exactDecimalToNumber(originalDec),
    agreedFinalAmount: safeTotal,
    commissionExceedsSale: feeDec.scaled > totalDec.scaled,
  };
}

// -----------------------------------------------------------------------------
// 5. Prorrateo exacto centavo a centavo (Hamilton / resto mayor) (Objetivo 10)
// -----------------------------------------------------------------------------

/**
 * Distribuye un importe entero en centavos (`totalCents >= 0`) proporcionalmente entre
 * líneas con peso positivo usando el método del resto mayor (Hamilton) con desempate
 * determinista por `sort_order` y `id`.
 *
 * Garantía matemática: la suma de todas las asignaciones es **exactamente** `totalCents`
 * siempre que exista al menos una línea con `weightCents > 0`, sin perder ni duplicar
 * un solo centavo.
 */
export function allocateOrderCentsHamilton(
  totalCents: number,
  items: ReadonlyArray<{ id: string; sort_order: number; weightCents: number }>,
): Map<string, number> {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new Error("El importe en centavos a prorratear debe ser un entero no negativo.");
  }

  const result = new Map<string, number>();
  for (const item of items) {
    if (!Number.isSafeInteger(item.weightCents) || item.weightCents < 0) {
      throw new Error(`El peso en centavos de la línea ${item.id} debe ser un entero no negativo.`);
    }
    result.set(item.id, 0);
  }

  if (totalCents === 0 || items.length === 0) {
    return result;
  }

  const positiveItems = items
    .filter((item) => item.weightCents > 0)
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));

  const totalWeight = positiveItems.reduce((sum, item) => sum + BigInt(item.weightCents), 0n);
  if (totalWeight <= 0n) {
    return result;
  }

  const shares = positiveItems.map((item) => {
    const numerator = BigInt(totalCents) * BigInt(item.weightCents);
    const floorShare = Number(numerator / totalWeight);
    const remainder = numerator % totalWeight;
    return {
      id: item.id,
      sort_order: item.sort_order,
      floorShare,
      remainder,
    };
  });

  let allocated = 0;
  for (const share of shares) {
    result.set(share.id, share.floorShare);
    allocated += share.floorShare;
  }

  const leftover = totalCents - allocated;
  if (leftover > 0) {
    const byRemainder = [...shares].sort((a, b) => {
      if (a.remainder !== b.remainder) {
        return a.remainder > b.remainder ? -1 : 1;
      }
      return a.sort_order - b.sort_order || a.id.localeCompare(b.id);
    });

    for (let i = 0; i < leftover && i < byRemainder.length; i += 1) {
      const target = byRemainder[i];
      if (target) {
        result.set(target.id, (result.get(target.id) ?? 0) + 1);
      }
    }
  }

  return result;
}

// -----------------------------------------------------------------------------
// 6. Validación estricta y generación de llaves únicas de componentes (Objetivos 8 y 9)
// -----------------------------------------------------------------------------

export type RawSnapshotComponentInput = {
  key?: string | null | undefined;
  slot?: string | null | undefined;
  product_id?: string | null | undefined;
  name?: string | null | undefined;
  sku?: string | null | undefined;
  quantity: number;
  unit_cost: number;
};

export type NormalizedSnapshotComponent = {
  key: string;
  slot: string;
  product_id: string | null;
  name: string;
  sku: string | null;
  quantity: number;
  unit_cost: number;
  line_cost: number;
};

/**
 * Valida estrictamente los componentes de un snapshot de ensamble (paridad exacta con
 * `private.validate_and_normalize_snapshot_components` en PostgreSQL):
 * - Usa contador independiente de componente (`1..N`) para generar llaves estables
 *   `${fallbackPrefix}-${compIdx}` cuando `key` viene omitida o vacía.
 * - Rechaza llaves duplicadas.
 * - Valida `product_id` como UUID válido cuando está presente.
 * - Rechaza `NaN`, `Infinity`, cantidades fuera de `1..100`, costos negativos o fuera de rango
 *   y nombres vacíos (jamás normaliza silenciosamente entradas inválidas).
 */
export function validateAndNormalizeComponentKeys(
  components: readonly RawSnapshotComponentInput[],
  fallbackPrefix = "component",
): { components: NormalizedSnapshotComponent[]; unitCostTotalWithIva: number } {
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error("El snapshot de ensamble requiere al menos un componente válido.");
  }
  if (components.length > NUMERIC_LIMITS.MAX_COMPONENTS) {
    throw new Error(
      `Un ensamble no puede exceder ${NUMERIC_LIMITS.MAX_COMPONENTS} componentes.`,
    );
  }

  const seenKeys = new Set<string>();
  const normalized: NormalizedSnapshotComponent[] = [];
  let totalCostCents = 0;

  for (let i = 0; i < components.length; i += 1) {
    const comp = components[i];
    if (!comp || typeof comp !== "object") {
      throw new Error(`El componente #${i + 1} debe ser un objeto válido.`);
    }

    const compIdx = i + 1;
    const rawName = typeof comp.name === "string" ? comp.name.trim() : "";
    if (!rawName || rawName.length > 200) {
      throw new Error(
        `El componente #${compIdx} debe incluir un nombre válido (1 a 200 caracteres).`,
      );
    }

    const rawSlot = typeof comp.slot === "string" ? comp.slot.trim() : "";
    if (rawSlot.length > 80) {
      throw new Error(`El slot del componente #${compIdx} excede el máximo de 80 caracteres.`);
    }
    const slot = rawSlot.length > 0 ? rawSlot : "Componente";

    const rawKey = typeof comp.key === "string" ? comp.key.trim() : "";
    if (rawKey.length > 80) {
      throw new Error(`La llave del componente #${compIdx} excede el máximo de 80 caracteres.`);
    }
    const key = rawKey.length > 0 ? rawKey : `${fallbackPrefix}-${compIdx}`;
    if (seenKeys.has(key)) {
      throw new Error(
        `El componente #${compIdx} tiene una llave duplicada (${key}). Cada componente del ensamble debe tener una llave única.`,
      );
    }
    seenKeys.add(key);

    let productId: string | null = null;
    if (comp.product_id != null && comp.product_id !== "") {
      if (!isValidUuidText(comp.product_id)) {
        throw new Error(`El componente #${compIdx} contiene un product_id con formato UUID inválido.`);
      }
      productId = comp.product_id.trim();
    }

    const rawSku = typeof comp.sku === "string" ? comp.sku.trim() : "";
    if (rawSku.length > 80) {
      throw new Error(`El SKU del componente #${compIdx} excede el máximo de 80 caracteres.`);
    }
    const sku = rawSku.length > 0 ? rawSku : null;

    if (
      !Number.isInteger(comp.quantity) ||
      comp.quantity < 1 ||
      comp.quantity > NUMERIC_LIMITS.MAX_LINE_QTY
    ) {
      throw new Error(
        `La cantidad del componente #${compIdx} debe ser un entero entre 1 y ${NUMERIC_LIMITS.MAX_LINE_QTY}.`,
      );
    }

    const unitCost = assertFiniteInRange(
      comp.unit_cost,
      `costo unitario del componente #${compIdx}`,
      0,
      NUMERIC_LIMITS.MAX_UNIT_PRICE_MXN,
    );
    const unitCostCents = toExactCents(unitCost, `costo unitario del componente #${compIdx}`);
    const lineCostCents = unitCostCents * comp.quantity;
    totalCostCents += lineCostCents;

    if (totalCostCents > toExactCents(NUMERIC_LIMITS.MAX_ORDER_TOTAL_MXN)) {
      throw new Error("El costo unitario acumulado de los componentes excede el límite permitido.");
    }

    normalized.push({
      key,
      slot,
      product_id: productId,
      name: rawName,
      sku,
      quantity: comp.quantity,
      unit_cost: fromExactCents(unitCostCents),
      line_cost: fromExactCents(lineCostCents),
    });
  }

  return {
    components: normalized,
    unitCostTotalWithIva: fromExactCents(totalCostCents),
  };
}
