import type {
  CommissionAbsorptionModalityKey,
  CommissionAbsorptionPoliciesMap,
  ProfitabilityAlertLevel,
  ProfitabilityRow,
} from "@/lib/financing";
import { isNullishLiteralString, normalizeOptionalText } from "@/lib/product-normalization";

export const TARIFF_REFERENCE_PLACEHOLDER = "Ej. Tarifa vigente del proveedor de pagos";

export const APPROXIMATE_INSTALLMENTS_COLUMN_LABEL = "Mensualidad aprox.";

export const APPROXIMATE_INSTALLMENTS_NOTICE =
  "Las mensualidades mostradas son aproximadas. Debido al redondeo a dos decimales, pueden existir diferencias de centavos. La distribución definitiva de los pagos dependerá del proveedor de pago. El importe total de la operación no se modifica.";

export const PROFITABILITY_STATUS_LABELS: Record<ProfitabilityAlertLevel, string> = {
  positive: "Saludable",
  low_margin: "Margen bajo",
  break_even: "Equilibrio",
  loss: "Pérdida",
  invalid_config: "Config. inválida",
};

/**
 * Normaliza la referencia tarifaria interna para persistencia o lectura de servidor.
 * Convierte `null`, `undefined`, espacios vacíos y literales residuales `"null"` / `"undefined"`
 * en `null`, sin alterar frases válidas (incluidas las que contienen palabras dentro de un texto).
 */
export function normalizeTariffReferenceForStorage(value: unknown): string | null {
  return normalizeOptionalText(value);
}

/**
 * Formatea la referencia tarifaria para un `<input>` controlado sin mostrar jamás `"null"` ni `"undefined"`.
 * Conserva espacios intermedios/finales mientras el administrador está escribiendo.
 */
export function formatTariffReferenceForInput(value: unknown): string {
  if (typeof value !== "string") return "";
  if (value.trim() === "" || isNullishLiteralString(value)) return "";
  return value;
}

/**
 * Procesa el valor capturado en `onChange` del campo de referencia tarifaria.
 * Si el campo queda vacío, devuelve `null`; mientras se edita texto válido, conserva la captura.
 */
export function sanitizeTariffReferenceOnChange(rawValue: string): string | null {
  if (rawValue === "") return null;
  if (isNullishLiteralString(rawValue)) return null;
  return rawValue;
}

export type FormattedMarginDisplay = {
  /** Texto visible en la columna de margen final. */
  label: string;
  /** Descripción accesible para lectores de pantalla. */
  ariaLabel: string;
  /** Signo económico real basado en centavos enteros (sin tolerancias artificiales). */
  sign: "negative" | "zero" | "positive";
  /** True cuando existe ganancia o pérdida real distinta de cero pero |margen| < 0.01%. */
  isSubCentPercent: boolean;
};

/**
 * Formatea el margen comercial neto para presentación administrativa sin alterar cálculos ni
 * convertir pérdidas o ganancias de un centavo en equilibrio (`0.00%`).
 *
 * Usa aritmética entera en centavos para detectar con exactitud `0 < |margen| < 0.01%`:
 * `|gainCents| / chargedCents * 100 < 0.01` <=> `|gainCents| * 10000 < chargedCents`.
 */
export function formatProfitabilityMarginDisplay(params: {
  estimatedGainMxn: number;
  chargedAmount: number;
  netMarginOnSalePct: number;
}): FormattedMarginDisplay {
  const gainCents = Number.isFinite(params.estimatedGainMxn)
    ? Math.round(params.estimatedGainMxn * 100)
    : 0;
  const chargedCents = Number.isFinite(params.chargedAmount)
    ? Math.round(params.chargedAmount * 100)
    : 0;

  if (chargedCents <= 0 || gainCents === 0) {
    return {
      label: "0.00%",
      ariaLabel: "0.00% (equilibrio exacto)",
      sign: "zero",
      isSubCentPercent: false,
    };
  }

  const absGainCents = Math.abs(gainCents);
  const isSubCentPercent = absGainCents * 10_000 < chargedCents;

  if (gainCents < 0) {
    if (isSubCentPercent) {
      return {
        label: "Negativo, inferior a 0.01%",
        ariaLabel: "Margen negativo, inferior a 0.01%",
        sign: "negative",
        isSubCentPercent: true,
      };
    }
    const safePct = Number.isFinite(params.netMarginOnSalePct)
      ? params.netMarginOnSalePct
      : (params.estimatedGainMxn / params.chargedAmount) * 100;
    const formatted = `${safePct.toFixed(2)}%`;
    return {
      label: formatted,
      ariaLabel: `Margen negativo de ${formatted}`,
      sign: "negative",
      isSubCentPercent: false,
    };
  }

  if (isSubCentPercent) {
    return {
      label: "Positivo, inferior a 0.01%",
      ariaLabel: "Margen positivo, inferior a 0.01%",
      sign: "positive",
      isSubCentPercent: true,
    };
  }

  const safePct = Number.isFinite(params.netMarginOnSalePct)
    ? params.netMarginOnSalePct
    : (params.estimatedGainMxn / params.chargedAmount) * 100;
  const formatted = `${safePct.toFixed(2)}%`;
  return {
    label: formatted,
    ariaLabel: `Margen positivo de ${formatted}`,
    sign: "positive",
    isSubCentPercent: false,
  };
}

export type ModalityRowStatusPresentation = {
  /** True si la modalidad cumple el importe mínimo requerido (o no tiene mínimo MSI). */
  isEligibleByMinimum: boolean;
  /** True si la modalidad está activa en tienda pública. */
  isEnabledInStore: boolean;
  /** Importe mínimo aplicable en MXN para esta modalidad (0 si no aplica). */
  requiredMinAmountMxn: number;
  /** Etiqueta primaria con máxima jerarquía visual en la columna «Estado». */
  primaryKind: "invalid_config" | "not_eligible" | ProfitabilityAlertLevel;
  primaryLabel: string;
  /** Etiqueta secundaria explícita para cálculos hipotéticos cuando no es elegible. */
  hypotheticalEstimateLabel: string | null;
  /** Etiqueta de estado comercial de rentabilidad subyacente (siempre preservada). */
  profitabilityLabel: string;
};

/**
 * Resuelve la jerarquía visual de estado para una fila de la calculadora de rentabilidad:
 * - Si la configuración es inválida, prioriza «Config. inválida».
 * - Si la modalidad MSI no cumple el importe mínimo requerido, prioriza «No elegible»
 *   sobre el estado de rentabilidad e identifica la rentabilidad como estimación hipotética.
 * - Si es elegible, muestra el estado de rentabilidad correspondiente.
 */
export function resolveModalityRowStatusPresentation(params: {
  row: Pick<
    ProfitabilityRow,
    "modalityKey" | "msiMonths" | "enabledInStore" | "meetsMsiMinimum" | "alertLevel"
  >;
  globalMsiMinAmount: number;
  absorptionPolicies?: Partial<CommissionAbsorptionPoliciesMap> | null | undefined;
}): ModalityRowStatusPresentation {
  const { row, globalMsiMinAmount, absorptionPolicies } = params;
  const profitabilityLabel = PROFITABILITY_STATUS_LABELS[row.alertLevel];

  let requiredMinAmountMxn = 0;
  if (row.msiMonths != null) {
    const policy = absorptionPolicies?.[row.modalityKey as CommissionAbsorptionModalityKey];
    requiredMinAmountMxn =
      policy && typeof policy.min_amount === "number" && Number.isFinite(policy.min_amount)
        ? policy.min_amount
        : globalMsiMinAmount;
  }

  if (row.alertLevel === "invalid_config") {
    return {
      isEligibleByMinimum: row.meetsMsiMinimum,
      isEnabledInStore: row.enabledInStore,
      requiredMinAmountMxn,
      primaryKind: "invalid_config",
      primaryLabel: profitabilityLabel,
      hypotheticalEstimateLabel: null,
      profitabilityLabel,
    };
  }

  const isEligibleByMinimum = row.msiMonths == null ? true : row.meetsMsiMinimum;
  if (!isEligibleByMinimum) {
    return {
      isEligibleByMinimum: false,
      isEnabledInStore: row.enabledInStore,
      requiredMinAmountMxn,
      primaryKind: "not_eligible",
      primaryLabel: "No elegible",
      hypotheticalEstimateLabel: `Estimación: ${profitabilityLabel}`,
      profitabilityLabel,
    };
  }

  return {
    isEligibleByMinimum: true,
    isEnabledInStore: row.enabledInStore,
    requiredMinAmountMxn,
    primaryKind: row.alertLevel,
    primaryLabel: profitabilityLabel,
    hypotheticalEstimateLabel: null,
    profitabilityLabel,
  };
}
