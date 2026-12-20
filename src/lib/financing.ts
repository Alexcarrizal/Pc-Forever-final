import { z } from "zod";

import {
  FINANCING_MSI_MONTHS,
  normalizeMsiEnabledMonths,
  type FinancingMsiMonthKey,
  type FinancingMsiMonths,
  type PublicCommissionableModalityKey,
  type PublicPaymentMethodKey,
} from "@/lib/financing-public";

export {
  DEFAULT_MSI_ENABLED,
  DEFAULT_MSI_MIN_AMOUNT,
  EMPTY_PUBLIC_FINANCING,
  FINANCING_DISCLAIMER,
  FINANCING_MSI_MONTHS,
  computeMonthlyInstallment,
  formatCurrencyMXN,
  formatMsiTermsList,
  getEligiblePublicMsiOptions,
  getMaxEnabledMsiMonths,
  getMaxPublicMsiOption,
  getPublicPricePolicyCopy,
  hasAnyPublicDifferentiatedModality,
  normalizeMsiEnabledMonths,
  resolvePublicCommissionableModalityKey,
  resolvePublicPaymentModalityDisplay,
  type FinancingMsiMonthKey,
  type FinancingMsiMonths,
  type PublicCommissionableModalityKey,
  type PublicDifferentiatedModalityDisplay,
  type PublicFinancingOptions,
  type PublicMsiOption,
  type PublicPaymentModalityDisplay,
} from "@/lib/financing-public";

export type MsiRatesMap = Record<FinancingMsiMonthKey, number>;

/** Canales con tarifa de aceptación diferenciable opcionalmente (nunca asumida sin configuración explícita). */
export const PAYMENT_COMMISSION_CHANNELS = ["terminal_fisica", "enlace_manual"] as const;
export type PaymentCommissionChannel = (typeof PAYMENT_COMMISSION_CHANNELS)[number];

export const PAYMENT_COMMISSION_CHANNEL_LABELS: Record<PaymentCommissionChannel, string> = {
  terminal_fisica: "Terminal física (presencial)",
  enlace_manual: "Enlace de pago manual (a distancia)",
};

export type PaymentChannelTariffOverride = {
  payment_fee?: number | null | undefined;
  payment_fixed_fee?: number | null | undefined;
  msi_rates?: Partial<Record<FinancingMsiMonthKey, number | undefined>> | null | undefined;
};

export type PaymentChannelRatesMap = Partial<
  Record<PaymentCommissionChannel, PaymentChannelTariffOverride | undefined>
>;

/** Mapa neutro (0%) utilizado únicamente para normalizar estructuras parciales en el navegador sin exponer tasas comerciales privadas. */
const ZERO_MSI_RATES: MsiRatesMap = {
  "3": 0,
  "6": 0,
  "9": 0,
  "12": 0,
  "18": 0,
  "24": 0,
};

/** Las 9 modalidades comisionables configurables de forma independiente en administración. */
export const COMMISSION_ABSORPTION_MODALITIES = [
  "tarjeta_debito",
  "tarjeta_credito",
  "enlace_pago",
  "msi_3",
  "msi_6",
  "msi_9",
  "msi_12",
  "msi_18",
  "msi_24",
] as const;

export type CommissionAbsorptionModalityKey =
  (typeof COMMISSION_ABSORPTION_MODALITIES)[number];

export const COMMISSION_ABSORPTION_MODES = [
  "pc_forever_100",
  "customer_100",
  "shared",
] as const;

export type CommissionAbsorptionMode = (typeof COMMISSION_ABSORPTION_MODES)[number];

export const COMMISSION_ABSORPTION_MODE_LABELS: Record<CommissionAbsorptionMode, string> = {
  pc_forever_100: "Modo A · PC Forever absorbe 100%",
  customer_100: "Modo B · Cliente absorbe 100%",
  shared: "Modo C · Compartida",
};

export type CommissionAbsorptionModalityMeta = {
  key: CommissionAbsorptionModalityKey;
  label: string;
  shortLabel: string;
  defaultChannel: PaymentCommissionChannel;
  allowedChannels: readonly PaymentCommissionChannel[];
  msiMonths: FinancingMsiMonths | null;
};

export const COMMISSION_ABSORPTION_MODALITY_META: Record<
  CommissionAbsorptionModalityKey,
  CommissionAbsorptionModalityMeta
> = {
  tarjeta_debito: {
    key: "tarjeta_debito",
    label: "Tarjeta de débito (1 exhibición)",
    shortLabel: "Débito",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica"],
    msiMonths: null,
  },
  tarjeta_credito: {
    key: "tarjeta_credito",
    label: "Tarjeta de crédito (1 exhibición)",
    shortLabel: "Crédito",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica"],
    msiMonths: null,
  },
  enlace_pago: {
    key: "enlace_pago",
    label: "Enlace de pago manual (1 exhibición)",
    shortLabel: "Enlace manual",
    defaultChannel: "enlace_manual",
    allowedChannels: ["enlace_manual"],
    msiMonths: null,
  },
  msi_3: {
    key: "msi_3",
    label: "3 MSI",
    shortLabel: "3 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 3,
  },
  msi_6: {
    key: "msi_6",
    label: "6 MSI",
    shortLabel: "6 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 6,
  },
  msi_9: {
    key: "msi_9",
    label: "9 MSI",
    shortLabel: "9 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 9,
  },
  msi_12: {
    key: "msi_12",
    label: "12 MSI",
    shortLabel: "12 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 12,
  },
  msi_18: {
    key: "msi_18",
    label: "18 MSI",
    shortLabel: "18 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 18,
  },
  msi_24: {
    key: "msi_24",
    label: "24 MSI",
    shortLabel: "24 MSI",
    defaultChannel: "terminal_fisica",
    allowedChannels: ["terminal_fisica", "enlace_manual"],
    msiMonths: 24,
  },
};

/**
 * Candado maestro de servidor para activación pública de traslado de comisiones (Modos B y C).
 * Permanece `false` mientras no exista autorización contractual formal y liberación auditada.
 * Ninguna cadena arbitraria almacenada en JSONB (como 6 caracteres) puede desbloquear cobros públicos.
 */
export const PUBLIC_COMMISSION_PASS_THROUGH_ENABLED = false as const;

/**
 * Formato documental estructurado mínimo exigible a una referencia contractual verificable
 * (`PROVEEDOR/AAAA-MM-DD/FOLIO`) si en una futura liberación auditada se habilitara el candado.
 */
export const CONTRACTUAL_COMPLIANCE_REFERENCE_REGEX =
  /^[A-Z0-9][A-Z0-9._-]{2,40}\/\d{4}-\d{2}-\d{2}\/[A-Z0-9._-]{4,40}$/;

export type ModalityAbsorptionPolicy = {
  enabled: boolean;
  channel: PaymentCommissionChannel;
  base_fee_pct: number;
  additional_msi_pct: number;
  fixed_fee_mxn: number;
  iva_pct: number;
  min_amount: number;
  absorption_mode: CommissionAbsorptionMode;
  /** Porcentaje asumido por el cliente (0..100). Modo A = 0, Modo B = 100, Modo C = configurable. */
  customer_share_pct: number;
  /**
   * Candado normativo/contractual explícito por modalidad y proveedor.
   * Por defecto SIEMPRE false. Generar un enlace de pago manual JAMÁS equivale a autorización.
   */
  compliance_authorized: boolean;
  /** Referencia documental verificable requerida cuando `compliance_authorized` sea `true`. */
  compliance_reference: string | null;
};

export type CommissionAbsorptionPoliciesMap = Record<
  CommissionAbsorptionModalityKey,
  ModalityAbsorptionPolicy
>;

/**
 * Configuración administrativa de comisiones manuales, financiamiento MSI y absorción de comisiones.
 */
export type FinancingConfig = {
  payment_fee: number;
  payment_fixed_fee?: number;
  payment_fee_iva: number;
  msi_enabled: boolean;
  msi_min_amount: number;
  msi_rates: MsiRatesMap;
  msi_enabled_months: FinancingMsiMonths[];
  enabled_payment_methods?: PublicPaymentMethodKey[] | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | undefined;
  commission_absorption_policies?: CommissionAbsorptionPoliciesMap | undefined;
  financing_tariff_reference?: string | null;
  financing_tariff_updated_at?: string | null;
};

export type CommissionRateSummary = {
  baseFeePct: number;
  additionalMsiPct: number;
  totalBeforeIvaPct: number;
  totalWithIvaPct: number;
};

export type MsiTermBreakdownRow = CommissionRateSummary & {
  months: FinancingMsiMonths;
  key: FinancingMsiMonthKey;
  enabled: boolean;
};

const msiRateValueSchema = z
  .number()
  .finite()
  .min(0, "La comisión adicional MSI no puede ser negativa.")
  .lt(100, "La comisión adicional MSI debe ser menor al 100%.");

export const msiRatesSchema = z.object({
  "3": msiRateValueSchema,
  "6": msiRateValueSchema,
  "9": msiRateValueSchema,
  "12": msiRateValueSchema,
  "18": msiRateValueSchema,
  "24": msiRateValueSchema,
});

export const paymentFixedFeeSchema = z
  .number()
  .finite("La comisión fija por transacción es inválida.")
  .min(0, "La comisión fija no puede ser negativa.")
  .max(9999.99, "La comisión fija supera el máximo permitido ($9,999.99 MXN).");

const partialMsiRatesOverrideSchema = z
  .object({
    "3": msiRateValueSchema.optional(),
    "6": msiRateValueSchema.optional(),
    "9": msiRateValueSchema.optional(),
    "12": msiRateValueSchema.optional(),
    "18": msiRateValueSchema.optional(),
    "24": msiRateValueSchema.optional(),
  })
  .strict();

export const paymentChannelTariffOverrideSchema = z
  .object({
    payment_fee: z
      .number()
      .finite()
      .min(0, "La comisión base del canal no puede ser negativa.")
      .max(50, "La comisión base del canal no puede superar el 50%.")
      .nullable()
      .optional(),
    payment_fixed_fee: paymentFixedFeeSchema.nullable().optional(),
    msi_rates: partialMsiRatesOverrideSchema.nullable().optional(),
  })
  .strict();

export const paymentChannelRatesSchema = z
  .object({
    terminal_fisica: paymentChannelTariffOverrideSchema.optional(),
    enlace_manual: paymentChannelTariffOverrideSchema.optional(),
  })
  .strict()
  .default({});

/** Normaliza de forma segura un objeto JSON de tarifas diferenciadas por canal sin exponer valores por defecto privados. */
export function normalizePaymentChannelRates(raw: unknown): PaymentChannelRatesMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const parsed = paymentChannelRatesSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

/** Resuelve las tasas efectivas para un canal de cobro dado sin inventar tarifas no configuradas. */
export function resolveEffectiveChannelRates(input: {
  payment_fee: number;
  payment_fixed_fee?: number | null | undefined;
  payment_fee_iva: number;
  msi_rates: Partial<MsiRatesMap> | null | undefined;
  payment_channel?: PaymentCommissionChannel | null | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | null | undefined;
}): {
  payment_fee: number;
  payment_fixed_fee: number;
  payment_fee_iva: number;
  msi_rates: MsiRatesMap;
  hasChannelOverride: boolean;
} {
  const baseMsi = normalizeMsiRates(input.msi_rates);
  const baseFixed =
    input.payment_fixed_fee != null && Number.isFinite(input.payment_fixed_fee)
      ? input.payment_fixed_fee
      : 0;

  if (!input.payment_channel || !input.payment_channel_rates) {
    return {
      payment_fee: input.payment_fee,
      payment_fixed_fee: baseFixed,
      payment_fee_iva: input.payment_fee_iva,
      msi_rates: baseMsi,
      hasChannelOverride: false,
    };
  }

  const override = input.payment_channel_rates[input.payment_channel];
  if (!override) {
    return {
      payment_fee: input.payment_fee,
      payment_fixed_fee: baseFixed,
      payment_fee_iva: input.payment_fee_iva,
      msi_rates: baseMsi,
      hasChannelOverride: false,
    };
  }

  const mergedMsi: MsiRatesMap = { ...baseMsi };
  let hasOverride = false;
  if (override.msi_rates && typeof override.msi_rates === "object") {
    for (const months of FINANCING_MSI_MONTHS) {
      const key = String(months) as FinancingMsiMonthKey;
      const candidate = override.msi_rates[key];
      if (candidate != null && Number.isFinite(candidate) && candidate >= 0 && candidate < 100) {
        mergedMsi[key] = candidate;
        hasOverride = true;
      }
    }
  }

  const effectiveBase =
    override.payment_fee != null && Number.isFinite(override.payment_fee)
      ? ((hasOverride = true), override.payment_fee)
      : input.payment_fee;
  const effectiveFixed =
    override.payment_fixed_fee != null && Number.isFinite(override.payment_fixed_fee)
      ? ((hasOverride = true), override.payment_fixed_fee)
      : baseFixed;

  return {
    payment_fee: effectiveBase,
    payment_fixed_fee: effectiveFixed,
    payment_fee_iva: input.payment_fee_iva,
    msi_rates: mergedMsi,
    hasChannelOverride: hasOverride,
  };
}

const ALLOWED_CHANNEL_KEYS = new Set<string>(PAYMENT_COMMISSION_CHANNELS);
const ALLOWED_CHANNEL_OVERRIDE_FIELDS = new Set<string>([
  "payment_fee",
  "payment_fixed_fee",
  "msi_rates",
]);
const ALLOWED_MSI_KEYS = new Set<string>(FINANCING_MSI_MONTHS.map(String));

/**
 * Valida que la comisión base, la comisión fija, el IVA, todas las comisiones adicionales MSI
 * y la estructura interna completa de `payment_channel_rates` no sean negativas ni inválidas,
 * nunca asuman 0% ante tasas faltantes y que la comisión total porcentual con IVA sea < 100%.
 */
export function validateCommissionTotals(input: {
  payment_fee: number;
  payment_fixed_fee?: number | null | undefined;
  payment_fee_iva: number;
  msi_rates?: Partial<MsiRatesMap> | null | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | null | undefined;
}): string[] {
  const errors: string[] = [];

  if (!Number.isFinite(input.payment_fee) || input.payment_fee < 0 || input.payment_fee > 50) {
    errors.push("La comisión base debe estar entre 0% y 50%.");
  }
  if (
    input.payment_fixed_fee != null &&
    (!Number.isFinite(input.payment_fixed_fee) ||
      input.payment_fixed_fee < 0 ||
      input.payment_fixed_fee > 9999.99)
  ) {
    errors.push("La comisión fija por transacción debe estar entre $0.00 y $9,999.99 MXN.");
  }
  if (
    !Number.isFinite(input.payment_fee_iva) ||
    input.payment_fee_iva < 0 ||
    input.payment_fee_iva > 50
  ) {
    errors.push("El IVA sobre comisiones debe estar entre 0% y 50%.");
  }

  if (errors.length > 0) return errors;

  const validateRateSet = (
    labelPrefix: string,
    baseFee: number,
    rates?: Partial<MsiRatesMap> | null,
  ) => {
    const singleTotal = commissionTotalWithIva(baseFee, 0, input.payment_fee_iva);
    if (singleTotal >= 100) {
      errors.push(
        `${labelPrefix}La comisión total con IVA para pago único (${formatExactPercent(singleTotal)}) debe ser menor al 100%.`,
      );
    }

    for (const months of FINANCING_MSI_MONTHS) {
      const key = String(months) as FinancingMsiMonthKey;
      const extra = rates?.[key];
      if (extra == null || !Number.isFinite(extra) || extra < 0 || extra >= 100) {
        errors.push(
          `${labelPrefix}La comisión adicional de ${months} MSI debe estar configurada entre 0% y menor al 100%.`,
        );
        continue;
      }
      const total = commissionTotalWithIva(baseFee, extra, input.payment_fee_iva);
      if (total >= 100) {
        errors.push(
          `${labelPrefix}La comisión total con IVA para ${months} MSI (${formatExactPercent(total)}) debe ser menor al 100%.`,
        );
      }
    }
  };

  validateRateSet("", input.payment_fee, input.msi_rates);

  if (input.payment_channel_rates != null) {
    if (
      typeof input.payment_channel_rates !== "object" ||
      Array.isArray(input.payment_channel_rates)
    ) {
      errors.push("Las tarifas diferenciadas por canal tienen un formato inválido.");
      return errors;
    }

    for (const rawKey of Object.keys(input.payment_channel_rates)) {
      if (!ALLOWED_CHANNEL_KEYS.has(rawKey)) {
        errors.push(`Canal de cobro no permitido en tarifas diferenciadas: "${rawKey}".`);
      }
    }

    for (const ch of PAYMENT_COMMISSION_CHANNELS) {
      const rawOverride = (input.payment_channel_rates as Record<string, unknown>)[ch];
      if (rawOverride === undefined) continue;
      const chLabel = `Canal ${PAYMENT_COMMISSION_CHANNEL_LABELS[ch]}: `;

      if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) {
        errors.push(`${chLabel}la configuración del canal debe ser un objeto válido.`);
        continue;
      }

      const overrideObj = rawOverride as Record<string, unknown>;
      let channelHasFieldError = false;
      for (const field of Object.keys(overrideObj)) {
        if (!ALLOWED_CHANNEL_OVERRIDE_FIELDS.has(field)) {
          errors.push(`${chLabel}campo no permitido "${field}" en tarifa diferenciada.`);
          channelHasFieldError = true;
        }
      }

      const overrideFee = overrideObj["payment_fee"];
      let effectiveBase = input.payment_fee;
      if (overrideFee !== undefined && overrideFee !== null) {
        if (
          typeof overrideFee !== "number" ||
          !Number.isFinite(overrideFee) ||
          overrideFee < 0 ||
          overrideFee > 50
        ) {
          errors.push(`${chLabel}la comisión base debe estar entre 0% y 50%.`);
          channelHasFieldError = true;
        } else {
          effectiveBase = overrideFee;
        }
      }

      const overrideFixed = overrideObj["payment_fixed_fee"];
      if (overrideFixed !== undefined && overrideFixed !== null) {
        if (
          typeof overrideFixed !== "number" ||
          !Number.isFinite(overrideFixed) ||
          overrideFixed < 0 ||
          overrideFixed > 9999.99
        ) {
          errors.push(`${chLabel}la comisión fija debe estar entre $0.00 y $9,999.99 MXN.`);
          channelHasFieldError = true;
        }
      }

      const effectiveRates: Partial<MsiRatesMap> = { ...(input.msi_rates ?? {}) };
      const overrideMsiRaw = overrideObj["msi_rates"];
      if (overrideMsiRaw !== undefined && overrideMsiRaw !== null) {
        if (typeof overrideMsiRaw !== "object" || Array.isArray(overrideMsiRaw)) {
          errors.push(`${chLabel}las sobretasas MSI deben ser un objeto válido.`);
          channelHasFieldError = true;
        } else {
          const msiObj = overrideMsiRaw as Record<string, unknown>;
          for (const [termKey, termVal] of Object.entries(msiObj)) {
            if (!ALLOWED_MSI_KEYS.has(termKey)) {
              errors.push(`${chLabel}plazo MSI no permitido "${termKey}".`);
              channelHasFieldError = true;
              continue;
            }
            if (termVal === undefined) continue;
            if (
              typeof termVal !== "number" ||
              !Number.isFinite(termVal) ||
              termVal < 0 ||
              termVal >= 100
            ) {
              errors.push(
                `${chLabel}la sobretasa de ${termKey} MSI debe ser un número entre 0% y menor al 100%.`,
              );
              channelHasFieldError = true;
              continue;
            }
            effectiveRates[termKey as FinancingMsiMonthKey] = termVal;
          }
        }
      }

      if (!channelHasFieldError) {
        validateRateSet(chLabel, effectiveBase, effectiveRates);
      }
    }
  }

  return errors;
}

export const modalityAbsorptionPolicySchema = z
  .object({
    enabled: z.boolean(),
    channel: z.enum(PAYMENT_COMMISSION_CHANNELS),
    base_fee_pct: z
      .number()
      .finite()
      .min(0, "La comisión base de la modalidad no puede ser negativa.")
      .max(50, "La comisión base de la modalidad no puede superar el 50%."),
    additional_msi_pct: z
      .number()
      .finite()
      .min(0, "La sobretasa MSI de la modalidad no puede ser negativa.")
      .lt(100, "La sobretasa MSI de la modalidad debe ser menor al 100%."),
    fixed_fee_mxn: paymentFixedFeeSchema,
    iva_pct: z
      .number()
      .finite()
      .min(0, "El IVA de la modalidad no puede ser negativo.")
      .max(50, "El IVA de la modalidad no puede superar el 50%."),
    min_amount: z
      .number()
      .finite()
      .min(0, "El monto mínimo de la modalidad no puede ser negativo.")
      .max(9_999_999.99),
    absorption_mode: z.enum(COMMISSION_ABSORPTION_MODES),
    customer_share_pct: z
      .number()
      .finite()
      .min(0, "El porcentaje a cargo del cliente debe estar entre 0% y 100%.")
      .max(100, "El porcentaje a cargo del cliente debe estar entre 0% y 100%."),
    compliance_authorized: z.boolean().default(false),
    compliance_reference: z.string().trim().max(240).nullable().default(null),
  })
  .strict();

export const commissionAbsorptionPoliciesSchema = z
  .object({
    tarjeta_debito: modalityAbsorptionPolicySchema.optional(),
    tarjeta_credito: modalityAbsorptionPolicySchema.optional(),
    enlace_pago: modalityAbsorptionPolicySchema.optional(),
    msi_3: modalityAbsorptionPolicySchema.optional(),
    msi_6: modalityAbsorptionPolicySchema.optional(),
    msi_9: modalityAbsorptionPolicySchema.optional(),
    msi_12: modalityAbsorptionPolicySchema.optional(),
    msi_18: modalityAbsorptionPolicySchema.optional(),
    msi_24: modalityAbsorptionPolicySchema.optional(),
  })
  .strict();

const ALLOWED_ABSORPTION_MODALITY_KEYS = new Set<string>(COMMISSION_ABSORPTION_MODALITIES);

export type CommissionAbsorptionDefaultsBase = {
  payment_fee?: number | null | undefined;
  payment_fixed_fee?: number | null | undefined;
  payment_fee_iva?: number | null | undefined;
  msi_enabled?: boolean | null | undefined;
  msi_min_amount?: number | null | undefined;
  msi_rates?: Partial<MsiRatesMap> | null | undefined;
  msi_enabled_months?: readonly number[] | null | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | null | undefined;
};

/**
 * Construye el mapa completo de políticas de absorción por defecto en Modo A
 * (PC Forever absorbe el 100%, `compliance_authorized: false`) a partir de la
 * configuración vigente de comisiones y plazos MSI.
 */
export function buildDefaultCommissionAbsorptionPolicies(
  base?: CommissionAbsorptionDefaultsBase | null,
): CommissionAbsorptionPoliciesMap {
  const baseFee =
    base?.payment_fee != null && Number.isFinite(base.payment_fee) ? base.payment_fee : 0;
  const baseFixed =
    base?.payment_fixed_fee != null && Number.isFinite(base.payment_fixed_fee)
      ? base.payment_fixed_fee
      : 0;
  const baseIva =
    base?.payment_fee_iva != null && Number.isFinite(base.payment_fee_iva)
      ? base.payment_fee_iva
      : 16;
  const msiEnabled = base?.msi_enabled ?? true;
  const msiMinAmount =
    base?.msi_min_amount != null && Number.isFinite(base.msi_min_amount)
      ? base.msi_min_amount
      : 500;
  const msiRates = normalizeMsiRates(base?.msi_rates);
  const enabledMonthsSet = new Set<number>(
    normalizeMsiEnabledMonths(base?.msi_enabled_months),
  );
  const channelRates = base?.payment_channel_rates ?? {};

  const out = {} as CommissionAbsorptionPoliciesMap;
  for (const key of COMMISSION_ABSORPTION_MODALITIES) {
    const meta = COMMISSION_ABSORPTION_MODALITY_META[key];
    const effectiveChannel = resolveEffectiveChannelRates({
      payment_fee: baseFee,
      payment_fixed_fee: baseFixed,
      payment_fee_iva: baseIva,
      msi_rates: msiRates,
      payment_channel: meta.defaultChannel,
      payment_channel_rates: channelRates,
    });
    const msiKey = meta.msiMonths != null ? (String(meta.msiMonths) as FinancingMsiMonthKey) : null;
    out[key] = {
      enabled:
        meta.msiMonths != null ? msiEnabled && enabledMonthsSet.has(meta.msiMonths) : true,
      channel: meta.defaultChannel,
      base_fee_pct: effectiveChannel.payment_fee,
      additional_msi_pct: msiKey ? effectiveChannel.msi_rates[msiKey] : 0,
      fixed_fee_mxn: effectiveChannel.payment_fixed_fee,
      iva_pct: effectiveChannel.payment_fee_iva,
      min_amount: meta.msiMonths != null ? msiMinAmount : 0,
      absorption_mode: "pc_forever_100",
      customer_share_pct: 0,
      compliance_authorized: false,
      compliance_reference: null,
    };
  }
  return out;
}

/**
 * Normaliza de forma segura un objeto JSONB de políticas de absorción contra las 9 modalidades
 * canónicas, rellenando cualquier modalidad ausente con su política por defecto (Modo A).
 */
export function normalizeCommissionAbsorptionPolicies(
  raw: unknown,
  base?: CommissionAbsorptionDefaultsBase | null,
): CommissionAbsorptionPoliciesMap {
  const defaults = buildDefaultCommissionAbsorptionPolicies(base);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const src = raw as Record<string, unknown>;
  const result = { ...defaults };

  for (const key of COMMISSION_ABSORPTION_MODALITIES) {
    const candidate = src[key];
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const parsed = modalityAbsorptionPolicySchema.safeParse(candidate);
    if (!parsed.success) continue;
    const meta = COMMISSION_ABSORPTION_MODALITY_META[key];
    const mode = parsed.data.absorption_mode;
    const normalizedShare =
      mode === "pc_forever_100"
        ? 0
        : mode === "customer_100"
          ? 100
          : parsed.data.customer_share_pct > 0 && parsed.data.customer_share_pct < 100
            ? Math.round(parsed.data.customer_share_pct * 100) / 100
            : 50;
    const normalizedChannel = meta.allowedChannels.includes(parsed.data.channel)
      ? parsed.data.channel
      : meta.defaultChannel;
    const refTrimmed = parsed.data.compliance_reference?.trim() || null;
    const normalizedAuthorized = Boolean(
      PUBLIC_COMMISSION_PASS_THROUGH_ENABLED &&
        parsed.data.compliance_authorized &&
        refTrimmed &&
        CONTRACTUAL_COMPLIANCE_REFERENCE_REGEX.test(refTrimmed),
    );
    result[key] = {
      ...parsed.data,
      channel: normalizedChannel,
      additional_msi_pct: meta.msiMonths === null ? 0 : parsed.data.additional_msi_pct,
      customer_share_pct: normalizedShare,
      compliance_authorized: normalizedAuthorized,
      compliance_reference: refTrimmed,
    };
  }

  return result;
}

export type EffectiveModalityCommissionRatesResult = {
  modalityKey: CommissionAbsorptionModalityKey;
  channel: PaymentCommissionChannel;
  baseFeePct: number;
  additionalMsiPct: number;
  fixedFeeMxn: number;
  ivaPct: number;
  source: "modality_policy" | "channel_override" | "general_config";
  policy: ModalityAbsorptionPolicy;
};

/**
 * Resuelve las tasas efectivas de comisión (base, adicional MSI, fija, IVA y canal) para una
 * modalidad comisionable con la MISMA precedencia exacta que `private.compute_order_internal_commission`
 * en PostgreSQL:
 *
 * 1. Si existe política válida para la modalidad en `commission_absorption_policies`, se utilizan
 *    sus tasas (`base_fee_pct`, `additional_msi_pct`, `fixed_fee_mxn`, `iva_pct`) cuando:
 *    - la modalidad es de 1 exhibición (canal único canónico), o
 *    - no se especificó canal o el canal coincide con `policy.channel`, o
 *    - `payment_channel_rates` no tiene una tarifa diferenciada explícita para el canal alterno.
 * 2. En caso contrario (sin política registrada o canal alterno con override explícito en
 *    `payment_channel_rates`), recurre a `payment_channel_rates` -> tarifas generales.
 */
export function resolveEffectiveModalityCommissionRates(input: {
  modalityKey: CommissionAbsorptionModalityKey;
  paymentChannel?: PaymentCommissionChannel | null | undefined;
  config: Pick<
    FinancingConfig,
    | "payment_fee"
    | "payment_fixed_fee"
    | "payment_fee_iva"
    | "msi_rates"
    | "payment_channel_rates"
  > & {
    commission_absorption_policies?:
      | Partial<Record<CommissionAbsorptionModalityKey, ModalityAbsorptionPolicy | undefined>>
      | null
      | undefined;
    msi_enabled?: boolean | null | undefined;
    msi_min_amount?: number | null | undefined;
    msi_enabled_months?: readonly number[] | null | undefined;
  };
}): EffectiveModalityCommissionRatesResult {
  const meta = COMMISSION_ABSORPTION_MODALITY_META[input.modalityKey];
  if (!meta) {
    throw new Error(`Modalidad de absorción desconocida: "${String(input.modalityKey)}".`);
  }

  const rawPolicies = input.config.commission_absorption_policies;
  const rawExplicit =
    rawPolicies && typeof rawPolicies === "object" ? rawPolicies[input.modalityKey] : undefined;
  const hasExplicitPolicy = Boolean(
    rawExplicit && modalityAbsorptionPolicySchema.safeParse(rawExplicit).success,
  );

  const normalizedPolicies = normalizeCommissionAbsorptionPolicies(rawPolicies, input.config);
  const normalizedPolicy = normalizedPolicies[input.modalityKey];

  const requestedChannel: PaymentCommissionChannel | null =
    input.paymentChannel === "terminal_fisica" || input.paymentChannel === "enlace_manual"
      ? input.paymentChannel
      : null;

  const channelOverride = requestedChannel
    ? input.config.payment_channel_rates?.[requestedChannel]
    : undefined;
  const hasChannelOverride = Boolean(
    channelOverride &&
      (channelOverride.payment_fee != null ||
        channelOverride.payment_fixed_fee != null ||
        (channelOverride.msi_rates &&
          Object.values(channelOverride.msi_rates).some((v) => v != null))),
  );

  const isMsi = meta.msiMonths !== null;
  const usePolicyRates =
    hasExplicitPolicy &&
    (!isMsi ||
      !requestedChannel ||
      requestedChannel === normalizedPolicy.channel ||
      !hasChannelOverride);

  if (usePolicyRates) {
    const channel: PaymentCommissionChannel = isMsi
      ? (requestedChannel ?? normalizedPolicy.channel)
      : meta.defaultChannel;
    const baseFeePct = normalizedPolicy.base_fee_pct;
    const additionalMsiPct = isMsi ? normalizedPolicy.additional_msi_pct : 0;
    const fixedFeeMxn = normalizedPolicy.fixed_fee_mxn;
    const ivaPct = normalizedPolicy.iva_pct;

    return {
      modalityKey: input.modalityKey,
      channel,
      baseFeePct,
      additionalMsiPct,
      fixedFeeMxn,
      ivaPct,
      source: "modality_policy",
      policy: {
        ...normalizedPolicy,
        channel,
        base_fee_pct: baseFeePct,
        additional_msi_pct: additionalMsiPct,
        fixed_fee_mxn: fixedFeeMxn,
        iva_pct: ivaPct,
      },
    };
  }

  const fallbackChannel: PaymentCommissionChannel = isMsi
    ? (requestedChannel ?? meta.defaultChannel)
    : meta.defaultChannel;

  const effectiveChannel = resolveEffectiveChannelRates({
    payment_fee: input.config.payment_fee,
    payment_fixed_fee: input.config.payment_fixed_fee ?? 0,
    payment_fee_iva: input.config.payment_fee_iva,
    msi_rates: input.config.msi_rates,
    payment_channel: requestedChannel,
    payment_channel_rates: input.config.payment_channel_rates ?? null,
  });

  const additionalMsiPct = isMsi
    ? resolveStrictMsiSurchargePct({
        msiMonths: meta.msiMonths!,
        msi_rates: input.config.msi_rates,
        payment_channel: requestedChannel,
        payment_channel_rates: input.config.payment_channel_rates ?? null,
      })
    : 0;

  return {
    modalityKey: input.modalityKey,
    channel: fallbackChannel,
    baseFeePct: effectiveChannel.payment_fee,
    additionalMsiPct,
    fixedFeeMxn: effectiveChannel.payment_fixed_fee,
    ivaPct: effectiveChannel.payment_fee_iva,
    source: effectiveChannel.hasChannelOverride ? "channel_override" : "general_config",
    policy: {
      ...normalizedPolicy,
      channel: fallbackChannel,
      base_fee_pct: effectiveChannel.payment_fee,
      additional_msi_pct: additionalMsiPct,
      fixed_fee_mxn: effectiveChannel.payment_fixed_fee,
      iva_pct: effectiveChannel.payment_fee_iva,
    },
  };
}

/**
 * Candado normativo/contractual en servidor: determina si una modalidad está explícitamente
 * autorizada para diferenciar su importe público (Modo B o Modo C).
 *
 * REGLAS CRÍTICAS:
 * - Mientras `PUBLIC_COMMISSION_PASS_THROUGH_ENABLED` sea `false` (estado vigente), SIEMPRE
 *   devuelve `false` en contexto público: ninguna cadena arbitraria (p. ej. 6 caracteres) en JSONB
 *   puede activar el traslado público de comisiones.
 * - En Modo A (`pc_forever_100`) siempre devuelve `false`.
 * - Incluso si una liberación futura habilitara el candado de servidor, exige
 *   `compliance_authorized === true` y una referencia contractual estructurada
 *   (`PROVEEDOR/AAAA-MM-DD/FOLIO`), nunca una cadena arbitraria.
 * - Generar un enlace de pago manual JAMÁS constituye autorización.
 */
export function isModalityPubliclyAuthorizedToPassCommission(
  policy: Pick<
    ModalityAbsorptionPolicy,
    "enabled" | "absorption_mode" | "customer_share_pct" | "compliance_authorized" | "compliance_reference"
  >,
  options?: { serverContractualReleaseEnabled?: boolean },
): boolean {
  const serverReleaseEnabled =
    options?.serverContractualReleaseEnabled ?? PUBLIC_COMMISSION_PASS_THROUGH_ENABLED;
  if (!serverReleaseEnabled) return false;
  if (!policy.enabled) return false;
  if (policy.absorption_mode === "pc_forever_100") return false;
  const effectiveShare =
    policy.absorption_mode === "customer_100" ? 100 : policy.customer_share_pct;
  if (!Number.isFinite(effectiveShare) || effectiveShare <= 0) return false;
  if (policy.compliance_authorized !== true) return false;
  const ref = typeof policy.compliance_reference === "string" ? policy.compliance_reference.trim() : "";
  return CONTRACTUAL_COMPLIANCE_REFERENCE_REGEX.test(ref);
}

/**
 * Valida todas las políticas de absorción de comisiones (9 modalidades):
 * - Sin claves desconocidas (nivel raíz ni nivel interno).
 * - Sin porcentajes negativos, NaN, Infinity o comisión total con IVA >= 100%.
 * - Correspondencia estricta entre modalidad y canal de cobro.
 * - Sin `additional_msi_pct > 0` en modalidades de 1 exhibición.
 * - Coherencia estricta modo <-> `customer_share_pct` (Modo A = 0, Modo B = 100, Modo C ∈ (0, 100)).
 * - Candado contractual en servidor: rechaza `compliance_authorized === true` mientras la
 *   activación pública permanezca bloqueada y rechaza referencias arbitrarias.
 */
export function validateCommissionAbsorptionPolicies(
  policies?: Partial<Record<string, unknown>> | null,
  options?: { serverContractualReleaseEnabled?: boolean },
): string[] {
  if (policies == null) return [];
  const errors: string[] = [];
  const serverReleaseEnabled =
    options?.serverContractualReleaseEnabled ?? PUBLIC_COMMISSION_PASS_THROUGH_ENABLED;

  if (typeof policies !== "object" || Array.isArray(policies)) {
    return ["La configuración de absorción de comisiones tiene un formato inválido."];
  }

  for (const key of Object.keys(policies)) {
    if (!ALLOWED_ABSORPTION_MODALITY_KEYS.has(key)) {
      errors.push(`Modalidad no permitida en absorción de comisiones: "${key}".`);
    }
  }

  for (const key of COMMISSION_ABSORPTION_MODALITIES) {
    const rawPolicy = policies[key];
    if (rawPolicy === undefined) continue;
    const meta = COMMISSION_ABSORPTION_MODALITY_META[key];
    const prefix = `Modalidad ${meta.label}: `;

    const parsed = modalityAbsorptionPolicySchema.safeParse(rawPolicy);
    if (!parsed.success) {
      const firstMsg = parsed.error.issues[0]?.message ?? "configuración inválida.";
      errors.push(`${prefix}${firstMsg}`);
      continue;
    }

    const p = parsed.data;
    if (!meta.allowedChannels.includes(p.channel)) {
      errors.push(
        `${prefix}el canal "${p.channel}" no corresponde a esta modalidad (permitido: ${meta.allowedChannels.join(", ")}).`,
      );
    }

    if (meta.msiMonths === null && p.additional_msi_pct > 0) {
      errors.push(`${prefix}las modalidades en 1 exhibición deben tener 0% de comisión adicional MSI.`);
    }

    const totalWithIva = commissionTotalWithIva(p.base_fee_pct, p.additional_msi_pct, p.iva_pct);
    if (!Number.isFinite(totalWithIva) || totalWithIva >= 100) {
      errors.push(
        `${prefix}la comisión total con IVA (${formatExactPercent(totalWithIva)}) debe ser menor al 100%.`,
      );
    }

    if (p.absorption_mode === "pc_forever_100" && p.customer_share_pct !== 0) {
      errors.push(`${prefix}en Modo A (PC Forever 100%) el porcentaje del cliente debe ser 0%.`);
    }
    if (p.absorption_mode === "customer_100" && p.customer_share_pct !== 100) {
      errors.push(`${prefix}en Modo B (Cliente 100%) el porcentaje del cliente debe ser 100%.`);
    }
    if (
      p.absorption_mode === "shared" &&
      (p.customer_share_pct <= 0 || p.customer_share_pct >= 100)
    ) {
      errors.push(
        `${prefix}en Modo C (Compartida) el porcentaje del cliente debe ser mayor a 0% y menor a 100%.`,
      );
    }
    if (p.compliance_authorized) {
      if (!serverReleaseEnabled) {
        errors.push(
          `${prefix}la activación pública de traslado de comisiones está bloqueada en servidor; los Modos B y C permanecen solo para simulación administrativa.`,
        );
      } else {
        const ref = p.compliance_reference?.trim() ?? "";
        if (!CONTRACTUAL_COMPLIANCE_REFERENCE_REGEX.test(ref)) {
          errors.push(
            `${prefix}se requiere una referencia contractual estructurada (PROVEEDOR/AAAA-MM-DD/FOLIO); una cadena arbitraria no constituye autorización.`,
          );
        }
      }
    }
  }

  return errors;
}

export const financingConfigSchema = z
  .object({
    payment_fee: z
      .number()
      .finite()
      .min(0, "La comisión base no puede ser negativa.")
      .max(50, "La comisión base no puede superar el 50%."),
    payment_fixed_fee: paymentFixedFeeSchema.default(0),
    payment_fee_iva: z
      .number()
      .finite()
      .min(0, "El IVA sobre comisiones no puede ser negativo.")
      .max(50, "El IVA sobre comisiones no puede superar el 50%."),
    msi_enabled: z.boolean(),
    msi_min_amount: z
      .number()
      .finite()
      .min(0, "La compra mínima para MSI no puede ser negativa.")
      .max(9_999_999.99),
    msi_rates: msiRatesSchema,
    msi_enabled_months: z
      .array(
        z
          .number()
          .int()
          .refine((v) => (FINANCING_MSI_MONTHS as readonly number[]).includes(v), {
            message: "Plazo MSI inválido (permitidos: 3, 6, 9, 12, 18 o 24)",
          }),
      )
      .default([...FINANCING_MSI_MONTHS]),
    payment_channel_rates: paymentChannelRatesSchema.optional(),
    commission_absorption_policies: commissionAbsorptionPoliciesSchema.optional(),
    financing_tariff_reference: z.string().trim().max(240).nullable().optional(),
    financing_tariff_updated_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    for (const message of validateCommissionTotals(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message,
      });
    }
    for (const message of validateCommissionAbsorptionPolicies(
      data.commission_absorption_policies,
    )) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message,
      });
    }
  });

// -----------------------------------------------------------------------------
// Aritmética decimal exacta (sin artefactos de punto flotante IEEE-754)
// -----------------------------------------------------------------------------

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

function scaledToNumber(int: bigint, scale: number): number {
  if (scale <= 0) return Number(int);
  const negative = int < 0n;
  const abs = (negative ? -int : int).toString().padStart(scale + 1, "0");
  const whole = abs.slice(0, abs.length - scale);
  const frac = abs.slice(abs.length - scale).replace(/0+$/, "");
  const formatted = frac ? `${whole}.${frac}` : whole;
  return Number(negative ? `-${formatted}` : formatted);
}

/**
 * Comisión total antes de IVA conservando la precisión decimal completa:
 *   Comisión base + Comisión adicional MSI
 */
export function commissionTotalBeforeIva(baseFeePct: number, additionalMsiPct: number): number {
  const a = toScaledDecimal(baseFeePct);
  const b = toScaledDecimal(additionalMsiPct);
  const scale = Math.max(a.scale, b.scale);
  const aInt = a.int * 10n ** BigInt(scale - a.scale);
  const bInt = b.int * 10n ** BigInt(scale - b.scale);
  return scaledToNumber(aInt + bInt, scale);
}

/**
 * Comisión total incluyendo IVA conservando la precisión decimal completa:
 *   (Comisión base + Comisión adicional MSI) × (1 + IVA / 100)
 */
export function commissionTotalWithIva(
  baseFeePct: number,
  additionalMsiPct: number,
  ivaPct: number,
): number {
  const a = toScaledDecimal(baseFeePct);
  const b = toScaledDecimal(additionalMsiPct);
  const sumScale = Math.max(a.scale, b.scale);
  const sumInt =
    a.int * 10n ** BigInt(sumScale - a.scale) + b.int * 10n ** BigInt(sumScale - b.scale);

  const iva = toScaledDecimal(ivaPct);
  const factorScale = iva.scale + 2;
  const factorInt = 100n * 10n ** BigInt(iva.scale) + iva.int;

  return scaledToNumber(sumInt * factorInt, sumScale + factorScale);
}

/** Cálculo de comisiones para pago único (comisión adicional MSI = 0). */
export function singlePaymentCommissionRates(
  baseFeePct: number,
  ivaPct: number,
): CommissionRateSummary {
  const totalBeforeIvaPct = commissionTotalBeforeIva(baseFeePct, 0);
  const totalWithIvaPct = commissionTotalWithIva(baseFeePct, 0, ivaPct);
  return {
    baseFeePct,
    additionalMsiPct: 0,
    totalBeforeIvaPct,
    totalWithIvaPct,
  };
}

/**
 * Normaliza el mapa de comisiones adicionales por plazo desde JSONB / parciales.
 * En servidor se pasan las tasas de respaldo desde `financing-defaults.server.ts`;
 * en cliente se emplea un mapa neutro (0%) sobre datos ya autenticados del servidor.
 */
export function normalizeMsiRates(
  raw?: unknown,
  fallbackRates: MsiRatesMap = ZERO_MSI_RATES,
): MsiRatesMap {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const result = { ...fallbackRates };
  for (const months of FINANCING_MSI_MONTHS) {
    const key = String(months) as FinancingMsiMonthKey;
    const candidate = src[key];
    const parsed = typeof candidate === "number" ? candidate : Number(candidate);
    if (candidate != null && Number.isFinite(parsed) && parsed >= 0 && parsed < 100) {
      result[key] = parsed;
    }
  }
  return result;
}

/** Devuelve el desglose completo calculado para cada plazo (3, 6, 9, 12, 18 y 24 MSI). */
export function buildMsiBreakdown(config: {
  payment_fee: number;
  payment_fee_iva: number;
  msi_rates?: Partial<MsiRatesMap> | null;
  msi_enabled_months?: readonly number[] | null | undefined;
}): MsiTermBreakdownRow[] {
  const active = new Set<number>(normalizeMsiEnabledMonths(config.msi_enabled_months));
  const safeRates = normalizeMsiRates(config.msi_rates);
  return FINANCING_MSI_MONTHS.map((months) => {
    const key = String(months) as FinancingMsiMonthKey;
    const additionalMsiPct = safeRates[key];
    return {
      months,
      key,
      enabled: active.has(months),
      baseFeePct: config.payment_fee,
      additionalMsiPct,
      totalBeforeIvaPct: commissionTotalBeforeIva(config.payment_fee, additionalMsiPct),
      totalWithIvaPct: commissionTotalWithIva(
        config.payment_fee,
        additionalMsiPct,
        config.payment_fee_iva,
      ),
    };
  });
}

/**
 * Formatea un porcentaje conservando todos los decimales significativos
 * (mínimo `minDecimals` decimales, sin redondear ni truncar dígitos reales).
 */
export function formatExactPercent(value: number, minDecimals = 2): string {
  if (!Number.isFinite(value)) return `${(0).toFixed(minDecimals)}%`;
  const scaled = toScaledDecimal(value);
  const raw =
    scaled.scale === 0
      ? scaled.int.toString()
      : (() => {
          const negative = scaled.int < 0n;
          const abs = (negative ? -scaled.int : scaled.int)
            .toString()
            .padStart(scaled.scale + 1, "0");
          const whole = abs.slice(0, abs.length - scaled.scale);
          const frac = abs.slice(abs.length - scaled.scale).replace(/0+$/, "");
          return `${negative ? "-" : ""}${frac ? `${whole}.${frac}` : whole}`;
        })();
  const [whole, frac = ""] = raw.split(".");
  if (frac.length >= minDecimals) {
    return `${whole}.${frac}%`;
  }
  return `${whole}.${frac.padEnd(minDecimals, "0")}%`;
}

// -----------------------------------------------------------------------------
// Aritmética monetaria precisa (redondeo mitad hacia arriba a centavos MXN)
// -----------------------------------------------------------------------------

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

// -----------------------------------------------------------------------------
// Cálculo financiero interno de comisiones manuales (contabilidad interna)
// -----------------------------------------------------------------------------

export type InternalCommissionBreakdown = {
  /** Importe de venta cobrado al cliente (MXN). */
  saleAmount: number;
  /** Plazo MSI aplicado, o null para pago único. */
  msiMonths: FinancingMsiMonths | null;
  /** Canal de cobro aplicado (opcional). */
  paymentChannel: PaymentCommissionChannel | null;
  /** Porcentaje de comisión base antes de IVA. */
  baseFeePct: number;
  /** Porcentaje de comisión adicional por financiamiento MSI (0 para pago único). */
  additionalMsiPct: number;
  /** Porcentaje de IVA sobre comisiones. */
  ivaPct: number;
  /** Comisión total porcentual antes de IVA: base + adicional MSI. */
  totalBeforeIvaPct: number;
  /** Comisión total porcentual con IVA: (base + adicional MSI) × (1 + IVA / 100). */
  totalWithIvaPct: number;
  /** Importe monetario de la comisión base antes de IVA (MXN). */
  baseFeeAmount: number;
  /** Importe monetario de la comisión adicional por financiamiento antes de IVA (MXN). */
  additionalMsiFeeAmount: number;
  /** Importe monetario de la comisión fija por transacción antes de IVA (MXN). */
  fixedFeeAmount: number;
  /** Comisión total antes de IVA: round(importe × comisión_porcentual / 100 + comisión_fija, 2). */
  commissionBeforeIvaAmount: number;
  /** Importe monetario del IVA sobre las comisiones: round(comisión_antes_de_IVA × tasa_IVA / 100, 2). */
  ivaAmount: number;
  /** Importe monetario de la comisión total con IVA incluido: comisión_antes_de_IVA + IVA_de_comisión. */
  totalFeeAmount: number;
  /** Importe neto estimado que recibirá PCForeverMX tras comisiones: importe − comisión_total. */
  estimatedNetAmount: number;
  /** Indica que la comisión total (incluida cuota fija + IVA) supera el importe de la operación (neto negativo). */
  commissionExceedsSale: boolean;
};

/**
 * Resuelve de forma estricta la sobretasa MSI para un plazo solicitado sin asumir jamás 0%
 * cuando la tasa falta, es nula o es inválida.
 */
export function resolveStrictMsiSurchargePct(input: {
  msiMonths: FinancingMsiMonths;
  msi_rates: Partial<MsiRatesMap> | null | undefined;
  payment_channel?: PaymentCommissionChannel | null | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | null | undefined;
}): number {
  const key = String(input.msiMonths) as FinancingMsiMonthKey;
  const channelOverride = input.payment_channel
    ? input.payment_channel_rates?.[input.payment_channel]
    : undefined;

  if (channelOverride?.msi_rates && Object.prototype.hasOwnProperty.call(channelOverride.msi_rates, key)) {
    const channelRate = channelOverride.msi_rates[key];
    if (channelRate !== undefined) {
      if (
        typeof channelRate !== "number" ||
        !Number.isFinite(channelRate) ||
        channelRate < 0 ||
        channelRate >= 100
      ) {
        throw new Error(
          `La sobretasa MSI configurada para ${input.msiMonths} meses en el canal seleccionado es inválida.`,
        );
      }
      return channelRate;
    }
  }

  const baseRate = input.msi_rates?.[key];
  if (
    typeof baseRate !== "number" ||
    !Number.isFinite(baseRate) ||
    baseRate < 0 ||
    baseRate >= 100
  ) {
    throw new Error(
      `No existe una sobretasa MSI válida configurada para ${input.msiMonths} meses.`,
    );
  }
  return baseRate;
}

/**
 * Calcula con aritmética decimal exacta el desglose interno de comisiones
 * para un importe de venta (sin agregar recargos al cliente ni alterar el precio).
 *
 * Fórmula aditiva centralizada (idéntica a `private.compute_order_internal_commission` en SQL):
 *   comisión_porcentual = comisión_base + sobretasa_MSI
 *   comisión_antes_de_IVA = round(importe_cobrado × comisión_porcentual / 100, 2) + comisión_fija
 *   IVA_de_comisión = round(comisión_antes_de_IVA × tasa_IVA / 100, 2)
 *   comisión_total = comisión_antes_de_IVA + IVA_de_comisión
 *   importe_neto_recibido = importe_cobrado − comisión_total
 */
export function calculateInternalCommission(input: {
  saleAmount: number;
  msiMonths?: number | null;
  payment_fee: number;
  payment_fixed_fee?: number | null | undefined;
  payment_fee_iva: number;
  msi_rates: Partial<MsiRatesMap> | null | undefined;
  payment_channel?: PaymentCommissionChannel | null | undefined;
  payment_channel_rates?: PaymentChannelRatesMap | null | undefined;
}): InternalCommissionBreakdown {
  if (!Number.isFinite(input.saleAmount) || input.saleAmount < 0) {
    throw new Error("El importe de venta para calcular la comisión es inválido.");
  }

  // Validar entradas crudas ANTES de normalizar para nunca enmascarar tasas negativas, inválidas o ausentes
  const rawValidationErrors = validateCommissionTotals({
    payment_fee: input.payment_fee,
    payment_fixed_fee: input.payment_fixed_fee ?? 0,
    payment_fee_iva: input.payment_fee_iva,
    msi_rates: input.msi_rates,
    payment_channel_rates: input.payment_channel_rates,
  });
  if (rawValidationErrors.length > 0) {
    throw new Error(rawValidationErrors[0]);
  }

  let msiMonths: FinancingMsiMonths | null = null;
  let additionalMsiPct = 0;

  if (input.msiMonths != null && input.msiMonths !== 0) {
    if (!(FINANCING_MSI_MONTHS as readonly number[]).includes(input.msiMonths)) {
      throw new Error(`Plazo MSI no soportado (${input.msiMonths} meses).`);
    }
    msiMonths = input.msiMonths as FinancingMsiMonths;
    additionalMsiPct = resolveStrictMsiSurchargePct({
      msiMonths,
      msi_rates: input.msi_rates,
      payment_channel: input.payment_channel ?? null,
      payment_channel_rates: input.payment_channel_rates ?? null,
    });
  }

  const effective = resolveEffectiveChannelRates({
    payment_fee: input.payment_fee,
    payment_fixed_fee: input.payment_fixed_fee ?? 0,
    payment_fee_iva: input.payment_fee_iva,
    msi_rates: input.msi_rates,
    payment_channel: input.payment_channel ?? null,
    payment_channel_rates: input.payment_channel_rates ?? null,
  });

  const baseFeePct = effective.payment_fee;
  const ivaPct = effective.payment_fee_iva;
  const totalBeforeIvaPct = commissionTotalBeforeIva(baseFeePct, additionalMsiPct);
  const totalWithIvaPct = commissionTotalWithIva(baseFeePct, additionalMsiPct, ivaPct);

  if (totalWithIvaPct >= 100) {
    throw new Error(
      `La comisión total con IVA (${formatExactPercent(totalWithIvaPct)}) debe ser menor al 100%.`,
    );
  }

  const saleCents = amountToExactCents(input.saleAmount);
  if (saleCents === 0n) {
    return {
      saleAmount: 0,
      msiMonths,
      paymentChannel: input.payment_channel ?? null,
      baseFeePct,
      additionalMsiPct,
      ivaPct,
      totalBeforeIvaPct,
      totalWithIvaPct,
      baseFeeAmount: 0,
      additionalMsiFeeAmount: 0,
      fixedFeeAmount: 0,
      commissionBeforeIvaAmount: 0,
      ivaAmount: 0,
      totalFeeAmount: 0,
      estimatedNetAmount: 0,
      commissionExceedsSale: false,
    };
  }

  const baseScaled = toScaledDecimal(baseFeePct);
  const addScaled = toScaledDecimal(additionalMsiPct);
  const ivaScaled = toScaledDecimal(ivaPct);
  const fixedFeeCents = amountToExactCents(effective.payment_fixed_fee);

  const sumScale = Math.max(baseScaled.scale, addScaled.scale);
  const sumPctInt =
    baseScaled.int * 10n ** BigInt(sumScale - baseScaled.scale) +
    addScaled.int * 10n ** BigInt(sumScale - addScaled.scale);

  // Paso 1: comisión porcentual total antes de IVA + comisión fija (redondeo mitad hacia arriba a centavos)
  const pctBeforeIvaCents = divideHalfUp(
    saleCents * sumPctInt,
    100n * 10n ** BigInt(sumScale),
  );
  const commissionBeforeIvaCents = pctBeforeIvaCents + fixedFeeCents;

  // Desglose interno exacto en centavos para que base + adicional + fija === commissionBeforeIvaCents
  const baseFeeCents =
    additionalMsiPct === 0
      ? pctBeforeIvaCents
      : divideHalfUp(saleCents * baseScaled.int, 100n * 10n ** BigInt(baseScaled.scale));
  const additionalMsiFeeCents =
    additionalMsiPct === 0 ? 0n : pctBeforeIvaCents - baseFeeCents;

  // Paso 2: IVA sobre la comisión antes de IVA
  const ivaCents =
    ivaScaled.int === 0n
      ? 0n
      : divideHalfUp(
          commissionBeforeIvaCents * ivaScaled.int,
          100n * 10n ** BigInt(ivaScaled.scale),
        );

  // Paso 3: comisión total = comisión antes de IVA + IVA de comisión
  const totalFeeCents = commissionBeforeIvaCents + ivaCents;
  const estimatedNetCents = saleCents - totalFeeCents;

  return {
    saleAmount: centsToMxnNumber(saleCents),
    msiMonths,
    paymentChannel: input.payment_channel ?? null,
    baseFeePct,
    additionalMsiPct,
    ivaPct,
    totalBeforeIvaPct,
    totalWithIvaPct,
    baseFeeAmount: centsToMxnNumber(baseFeeCents),
    additionalMsiFeeAmount: centsToMxnNumber(additionalMsiFeeCents),
    fixedFeeAmount: centsToMxnNumber(fixedFeeCents),
    commissionBeforeIvaAmount: centsToMxnNumber(commissionBeforeIvaCents),
    ivaAmount: centsToMxnNumber(ivaCents),
    totalFeeAmount: centsToMxnNumber(totalFeeCents),
    estimatedNetAmount: centsToMxnNumber(estimatedNetCents),
    commissionExceedsSale: totalFeeCents > saleCents,
  };
}

// -----------------------------------------------------------------------------
// Motor centralizado de cálculo de absorción de comisiones (Modos A, B y C)
// -----------------------------------------------------------------------------

export type AbsorptionEvaluationContext = "public" | "simulation";

export type ModalityPricingAndAbsorptionInput = {
  /** Precio público original de catálogo o subtotal base (MXN). */
  originalPublicPriceMxn: number;
  /** Costo comercial aplicable opcional (producto + envío absorbido, MXN) para estimar utilidad/margen. */
  totalApplicableCostMxn?: number | null | undefined;
  /** Clave de modalidad comisionable. */
  modalityKey: CommissionAbsorptionModalityKey;
  /** Política de la modalidad. */
  policy: ModalityAbsorptionPolicy;
  /**
   * Contexto de evaluación:
   * - `"public"`: aplica el candado normativo/contractual (si falta autorización, fuerza Modo A).
   * - `"simulation"`: permite simular Modos A, B y C en el panel administrativo sin activar cobros públicos.
   */
  evaluationContext: AbsorptionEvaluationContext;
  /** Exclusivo para pruebas automatizadas del candado contractual; en producción siempre es `false`. */
  serverContractualReleaseEnabled?: boolean | undefined;
};

export type ModalityPricingAndAbsorptionResult = {
  modalityKey: CommissionAbsorptionModalityKey;
  channel: PaymentCommissionChannel;
  msiMonths: FinancingMsiMonths | null;
  evaluationContext: AbsorptionEvaluationContext;
  requestedMode: CommissionAbsorptionMode;
  effectiveMode: CommissionAbsorptionMode;
  blockedByComplianceGate: boolean;
  publiclyAuthorizedToPassCommission: boolean;
  /** Regla normativa/comercial: jamás etiquetar como MSI si el cliente absorbe parte o total de la comisión. */
  canDisplayAsInterestFreeMsi: boolean;
  originalPublicPriceMxn: number;
  finalModalityPriceMxn: number;
  monthlyInstallmentMxn: number | null;
  baseFeePct: number;
  additionalMsiPct: number;
  totalBeforeIvaPct: number;
  ivaPct: number;
  totalWithIvaPct: number;
  fixedFeeMxn: number;
  commissionBeforeIvaMxn: number;
  commissionIvaMxn: number;
  totalCommissionMxn: number;
  requestedCustomerSharePct: number;
  effectiveCustomerSharePct: number;
  effectiveMerchantSharePct: number;
  customerAbsorbedCommissionMxn: number;
  merchantAbsorbedCommissionMxn: number;
  netReceivedMxn: number;
  totalApplicableCostMxn: number;
  commercialProfitMxn: number;
  realMarginPct: number;
  commissionExceedsSale: boolean;
};

/**
 * Calcula con aritmética racional exacta (`BigInt`, redondeo mitad hacia arriba a centavos MXN)
 * el precio por modalidad, la comisión total del proveedor, la porción absorbida por el cliente,
 * la porción absorbida por PC Forever, el neto recibido, la utilidad y el margen real.
 *
 * Fórmulas exactas (con `r = (base + msi) / 100 × (1 + IVA / 100)` y `F = fija × (1 + IVA / 100)`):
 * - Modo A (`p = 0`): `importe_final = importe_base`
 * - Modo B (`p = 1`, fórmula inversa + conciliación mínima de centavo ante redondeo en 2 pasos):
 *   `importe_candidato = (importe_base + F) / (1 − r)`, ajustado al mínimo importe entero en
 *   centavos cuyo neto real tras redondear comisión antes de IVA e IVA sea `>= importe_base`.
 * - Modo C (`p = %cliente / 100`): `importe_final = (importe_base + p × F) / (1 − p × r)`
 */
export function calculateModalityPricingAndAbsorption(
  input: ModalityPricingAndAbsorptionInput,
): ModalityPricingAndAbsorptionResult {
  if (!Number.isFinite(input.originalPublicPriceMxn) || input.originalPublicPriceMxn < 0) {
    throw new Error("El importe base para calcular absorción de comisión es inválido.");
  }

  const applicableCost =
    input.totalApplicableCostMxn != null && Number.isFinite(input.totalApplicableCostMxn)
      ? Math.max(0, input.totalApplicableCostMxn)
      : 0;

  const meta = COMMISSION_ABSORPTION_MODALITY_META[input.modalityKey];
  if (!meta) {
    throw new Error(`Modalidad de absorción desconocida: "${String(input.modalityKey)}".`);
  }

  const serverReleaseEnabled =
    input.serverContractualReleaseEnabled ?? PUBLIC_COMMISSION_PASS_THROUGH_ENABLED;

  const validationErrors = validateCommissionAbsorptionPolicies(
    { [input.modalityKey]: input.policy },
    { serverContractualReleaseEnabled: serverReleaseEnabled },
  );
  if (validationErrors.length > 0) {
    throw new Error(validationErrors[0]);
  }

  const p = input.policy;
  const msiMonths = meta.msiMonths;
  const additionalMsiPct = msiMonths === null ? 0 : p.additional_msi_pct;
  const totalBeforeIvaPct = commissionTotalBeforeIva(p.base_fee_pct, additionalMsiPct);
  const totalWithIvaPct = commissionTotalWithIva(p.base_fee_pct, additionalMsiPct, p.iva_pct);

  if (!Number.isFinite(totalWithIvaPct) || totalWithIvaPct < 0 || totalWithIvaPct >= 100) {
    throw new Error(
      `La comisión total con IVA (${formatExactPercent(totalWithIvaPct)}) debe estar entre 0% y menor al 100%.`,
    );
  }

  const publiclyAuthorized = isModalityPubliclyAuthorizedToPassCommission(p, {
    serverContractualReleaseEnabled: serverReleaseEnabled,
  });
  const requestedSharePct =
    p.absorption_mode === "pc_forever_100"
      ? 0
      : p.absorption_mode === "customer_100"
        ? 100
        : Math.round(p.customer_share_pct * 100) / 100;

  let effectiveMode: CommissionAbsorptionMode = p.absorption_mode;
  let effectiveCustomerSharePct = requestedSharePct;
  let blockedByComplianceGate = false;

  if (input.evaluationContext === "public" && !publiclyAuthorized) {
    blockedByComplianceGate = p.absorption_mode !== "pc_forever_100" && requestedSharePct > 0;
    effectiveMode = "pc_forever_100";
    effectiveCustomerSharePct = 0;
  }

  const effectiveMerchantSharePct =
    Math.round((100 - effectiveCustomerSharePct) * 100) / 100;

  const baseCents = amountToExactCents(input.originalPublicPriceMxn);
  const applicableCostCents = amountToExactCents(applicableCost);

  const msiRatesPayload: MsiRatesMap = {
    ...ZERO_MSI_RATES,
    ...(msiMonths != null ? { [String(msiMonths) as FinancingMsiMonthKey]: additionalMsiPct } : {}),
  };

  const evaluateCommissionForCents = (cents: bigint): InternalCommissionBreakdown =>
    calculateInternalCommission({
      saleAmount: centsToMxnNumber(cents),
      msiMonths,
      payment_fee: p.base_fee_pct,
      payment_fixed_fee: p.fixed_fee_mxn,
      payment_fee_iva: p.iva_pct,
      msi_rates: msiRatesPayload,
    });

  let finalCents = baseCents;
  if (baseCents > 0n && effectiveCustomerSharePct > 0) {
    const sumScaled = toScaledDecimal(totalBeforeIvaPct);
    const ivaScaled = toScaledDecimal(p.iva_pct);
    const shareScaled = toScaledDecimal(effectiveCustomerSharePct);
    const fixedFeeCents = amountToExactCents(p.fixed_fee_mxn);

    const sDen = 100n * 10n ** BigInt(sumScaled.scale);
    const ivaFactorDen = 100n * 10n ** BigInt(ivaScaled.scale);
    const ivaFactorNum = ivaFactorDen + ivaScaled.int;

    const rNum = sumScaled.int * ivaFactorNum;
    const rDen = sDen * ivaFactorDen;
    if (rNum >= rDen) {
      throw new Error("La tasa efectiva con IVA no puede ser igual o superior al 100%.");
    }

    const pNum = shareScaled.int;
    const pDen = 100n * 10n ** BigInt(shareScaled.scale);

    const denominator = pDen * rDen - pNum * rNum;
    if (denominator <= 0n) {
      throw new Error("El denominador de la fórmula de absorción resultó menor o igual a cero.");
    }

    const numerator =
      baseCents * pDen * rDen + pNum * fixedFeeCents * ivaFactorNum * sDen;
    const analyticalCents = divideHalfUp(numerator, denominator);
    finalCents = analyticalCents > baseCents ? analyticalCents : baseCents;

    // Conciliación mínima de centavo en Modo B (100% cliente):
    // El redondeo real en dos etapas (comisión antes de IVA -> IVA) puede producir un faltante
    // de $0.01 respecto al candidato analítico (p. ej. $10,000 a 12 MSI: $12,344.03 -> neto $9,999.99,
    // mientras que $12,344.04 -> neto exacto $10,000.00). Seleccionamos el mínimo entero en centavos
    // >= baseCents cuyo neto real tras dos etapas sea >= baseCents.
    if (effectiveCustomerSharePct === 100) {
      const startCents = finalCents > baseCents ? finalCents - 1n : baseCents;
      let reconciled: bigint | null = null;
      for (let delta = 0n; delta <= 16n; delta += 1n) {
        const probe = startCents + delta;
        const probeComm = evaluateCommissionForCents(probe);
        const probeNetCents =
          probeComm.estimatedNetAmount >= 0
            ? amountToExactCents(probeComm.estimatedNetAmount)
            : -amountToExactCents(Math.abs(probeComm.estimatedNetAmount));
        if (probeNetCents >= baseCents) {
          reconciled = probe;
          break;
        }
      }
      if (reconciled !== null) {
        finalCents = reconciled;
      }
    }
  }

  const finalModalityPriceMxn = centsToMxnNumber(finalCents);
  const comm = evaluateCommissionForCents(finalCents);

  const customerAbsorbedCents = finalCents > baseCents ? finalCents - baseCents : 0n;
  const totalFeeCents = amountToExactCents(comm.totalFeeAmount);
  const merchantAbsorbedCents =
    totalFeeCents > customerAbsorbedCents ? totalFeeCents - customerAbsorbedCents : 0n;

  const netReceivedCents =
    comm.estimatedNetAmount >= 0
      ? amountToExactCents(comm.estimatedNetAmount)
      : -amountToExactCents(Math.abs(comm.estimatedNetAmount));
  const profitCents = netReceivedCents - applicableCostCents;
  const commercialProfitMxn = centsToMxnNumber(profitCents);
  const realMarginPct =
    finalModalityPriceMxn > 0
      ? Math.round((commercialProfitMxn / finalModalityPriceMxn) * 10000) / 100
      : 0;

  const monthlyInstallmentMxn =
    msiMonths != null && finalCents > 0n
      ? centsToMxnNumber(divideHalfUp(finalCents, BigInt(msiMonths)))
      : null;

  return {
    modalityKey: input.modalityKey,
    channel: p.channel,
    msiMonths,
    evaluationContext: input.evaluationContext,
    requestedMode: p.absorption_mode,
    effectiveMode,
    blockedByComplianceGate,
    publiclyAuthorizedToPassCommission: publiclyAuthorized,
    canDisplayAsInterestFreeMsi: msiMonths !== null && customerAbsorbedCents === 0n,
    originalPublicPriceMxn: centsToMxnNumber(baseCents),
    finalModalityPriceMxn,
    monthlyInstallmentMxn,
    baseFeePct: comm.baseFeePct,
    additionalMsiPct: comm.additionalMsiPct,
    totalBeforeIvaPct: comm.totalBeforeIvaPct,
    ivaPct: comm.ivaPct,
    totalWithIvaPct: comm.totalWithIvaPct,
    fixedFeeMxn: comm.fixedFeeAmount,
    commissionBeforeIvaMxn: comm.commissionBeforeIvaAmount,
    commissionIvaMxn: comm.ivaAmount,
    totalCommissionMxn: comm.totalFeeAmount,
    requestedCustomerSharePct: requestedSharePct,
    effectiveCustomerSharePct,
    effectiveMerchantSharePct,
    customerAbsorbedCommissionMxn: centsToMxnNumber(customerAbsorbedCents),
    merchantAbsorbedCommissionMxn: centsToMxnNumber(merchantAbsorbedCents),
    netReceivedMxn: comm.estimatedNetAmount,
    totalApplicableCostMxn: applicableCost,
    commercialProfitMxn,
    realMarginPct,
    commissionExceedsSale: comm.commissionExceedsSale,
  };
}

// -----------------------------------------------------------------------------
// Motor administrativo de rentabilidad (exclusivo servidor y panel admin)
// -----------------------------------------------------------------------------

export type ProfitabilityAlertLevel =
  | "positive"
  | "low_margin"
  | "break_even"
  | "loss"
  | "invalid_config";

export type ProfitabilityModalityKey =
  | "efectivo_transferencia"
  | "tarjeta_1_exhibicion"
  | "tarjeta_debito"
  | "tarjeta_credito"
  | "enlace_pago"
  | "msi_3"
  | "msi_6"
  | "msi_9"
  | "msi_12"
  | "msi_18"
  | "msi_24";

export type AbsorptionSimulationOverride = {
  mode: "configured" | CommissionAbsorptionMode;
  customerSharePct?: number | null | undefined;
};

export type ProfitabilityScenarioInput = {
  /** Precio público de venta (MXN). */
  salePrice: number;
  /** Costo comercial aplicable del producto (MXN, IVA incluido si aplica). */
  commercialCost: number;
  /** Indica si el costo comercial capturado ya incluye IVA del producto (solo claridad contable no fiscal). */
  productCostIncludesIva?: boolean;
  /** Descuento comercial aplicado sobre el precio de venta (MXN). */
  discountAmount?: number;
  /** Envío cobrado al cliente dentro del mismo pago (MXN). */
  shippingChargedToCustomer?: number;
  /** Costo real de envío absorbido por PCForeverMX (MXN). */
  shippingAbsorbedCost?: number;
  /** Utilidad comercial objetivo opcional en MXN para simular un precio comercial general. */
  targetProfitMxn?: number | null;
  /** Margen comercial neto objetivo opcional (%) para simular un precio comercial general. */
  targetMarginPct?: number | null;
  /** Umbral de margen reducido (%) debajo del cual se emite alerta `low_margin`. */
  lowMarginThresholdPct?: number;
  /** Canal de cobro opcional (`terminal_fisica` o `enlace_manual`). */
  paymentChannel?: PaymentCommissionChannel | null;
  /** Simulación administrativa opcional de absorción (Modo A, Modo B, Modo C o política configurada). */
  absorptionSimulation?: AbsorptionSimulationOverride | null | undefined;
  /** Cuando es `true`, separa débito, crédito y enlace manual en filas independientes además de los 6 plazos MSI. */
  includeSplitModalities?: boolean | undefined;
  /** Configuración vigente de financiamiento. */
  config: FinancingConfig;
};

export type ProfitabilityRow = {
  modalityKey: ProfitabilityModalityKey;
  label: string;
  msiMonths: FinancingMsiMonths | null;
  enabledInStore: boolean;
  meetsMsiMinimum: boolean;
  /** Precio público original antes de cualquier simulación de absorción (MXN). */
  originalPublicPriceMxn: number;
  /** Precio final de la modalidad (en Modo A coincide con `originalPublicPriceMxn`). */
  chargedAmount: number;
  monthlyInstallment: number | null;
  commercialCost: number;
  shippingAbsorbedCost: number;
  totalApplicableCost: number;
  baseFeePct: number;
  additionalMsiPct: number;
  totalBeforeIvaPct: number;
  ivaPct: number;
  totalWithIvaPct: number;
  fixedFeeMxn: number;
  commissionBeforeIvaMxn: number;
  commissionIvaMxn: number;
  totalCommissionMxn: number;
  /** Modo de absorción aplicado en esta fila. */
  absorptionMode: CommissionAbsorptionMode;
  /** Porcentaje de comisión absorbido por el cliente en esta fila (0..100). */
  effectiveCustomerSharePct: number;
  /** Porcentaje de comisión absorbido por PC Forever en esta fila (0..100). */
  effectiveMerchantSharePct: number;
  /** Comisión absorbida por el cliente (MXN). En Modo A siempre $0.00. */
  customerAbsorbedCommissionMxn: number;
  /** Comisión absorbida por PC Forever (MXN). */
  merchantAbsorbedCommissionMxn: number;
  /** Indica si la modalidad tiene autorización normativa/contractual verificada para público. */
  publiclyAuthorizedToPassCommission: boolean;
  /** Nunca true cuando existe cargo al cliente. */
  canDisplayAsInterestFreeMsi: boolean;
  /** Canal configurado de la modalidad (o null para efectivo/transferencia). */
  policyChannel: PaymentCommissionChannel | null;
  netReceivedMxn: number;
  /** Estimación comercial interna (NO fiscal): importe neto recibido − costo aplicable. */
  estimatedGainMxn: number;
  /** Margen neto comercial sobre el importe cobrado (%). */
  netMarginOnSalePct: number;
  /** Precio comercial general de punto de equilibrio (ganancia estimada >= $0.00). */
  breakEvenPriceMxn: number | null;
  /**
   * Simulación interna de precio comercial general para alcanzar la utilidad o margen objetivo
   * absorbiendo la comisión dentro del precio general (NUNCA se usa como recargo por tarjeta).
   */
  suggestedGeneralPriceMxn: number | null;
  alertLevel: ProfitabilityAlertLevel;
  alertMessage: string;
};

export type ProfitabilitySimulationResult = {
  validConfig: boolean;
  configErrors: string[];
  chargedAmount: number;
  totalApplicableCost: number;
  productCostIncludesIva: boolean;
  paymentChannel: PaymentCommissionChannel | null;
  hasChannelOverride: boolean;
  absorptionSimulationMode: "configured" | CommissionAbsorptionMode;
  absorptionSimulationCustomerSharePct: number | null;
  nonFiscalNotice: string;
  rows: ProfitabilityRow[];
};

export const PROFITABILITY_NON_FISCAL_NOTICE =
  "Estimación comercial interna (no fiscal): separa costo comercial del producto, envío absorbido, comisión de aceptación e IVA sobre la comisión. No sustituye determinación fiscal de IVA o ISR.";

function ceilCentsFromFloat(mxnAmount: number): number {
  if (!Number.isFinite(mxnAmount) || mxnAmount < 0) return 0;
  return Math.ceil(Math.round(mxnAmount * 10000) / 100) / 100;
}

function classifyProfitabilityAlert(params: {
  validConfig: boolean;
  chargedAmount: number;
  estimatedGainMxn: number;
  netMarginOnSalePct: number;
  lowMarginThresholdPct: number;
  commissionExceedsSale?: boolean;
}): { level: ProfitabilityAlertLevel; message: string } {
  if (!params.validConfig) {
    return {
      level: "invalid_config",
      message: "Configuración de comisiones inválida o fuera de rango.",
    };
  }
  if (params.chargedAmount <= 0) {
    return {
      level: "invalid_config",
      message: "El importe cobrado debe ser mayor a $0.00 MXN para evaluar rentabilidad.",
    };
  }
  if (params.commissionExceedsSale) {
    return {
      level: "loss",
      message:
        "Pérdida por comisión fija/total: la comisión con IVA supera el importe de la operación (neto negativo).",
    };
  }
  const gainCents = Math.round(params.estimatedGainMxn * 100);
  if (gainCents < 0) {
    return {
      level: "loss",
      message: "Pérdida estimada: el importe neto recibido es inferior al costo comercial aplicable.",
    };
  }
  if (gainCents === 0) {
    return {
      level: "break_even",
      message: "Punto de equilibrio exacto ($0.00 de ganancia comercial estimada).",
    };
  }
  if (params.netMarginOnSalePct < params.lowMarginThresholdPct) {
    return {
      level: "low_margin",
      message: `Margen comercial reducido (< ${params.lowMarginThresholdPct.toFixed(2)}%).`,
    };
  }
  return {
    level: "positive",
    message: "Rentabilidad comercial positiva sobre el costo aplicable.",
  };
}

/**
 * Calcula una tabla comparativa completa de rentabilidad comercial para efectivo/transferencia,
 * tarjeta en 1 exhibición y los 6 plazos MSI (3, 6, 9, 12, 18 y 24 meses).
 */
export function calculateProfitabilitySimulation(
  input: ProfitabilityScenarioInput,
): ProfitabilitySimulationResult {
  // Validar la configuración cruda completa ANTES de resolver canales para nunca ocultar tasas faltantes o negativas
  const configErrors = [
    ...validateCommissionTotals({
      payment_fee: input.config.payment_fee,
      payment_fixed_fee: input.config.payment_fixed_fee ?? 0,
      payment_fee_iva: input.config.payment_fee_iva,
      msi_rates: input.config.msi_rates,
      payment_channel_rates: input.config.payment_channel_rates,
    }),
    ...validateCommissionAbsorptionPolicies(input.config.commission_absorption_policies),
  ];

  const simOverride = input.absorptionSimulation ?? null;
  const simMode: "configured" | CommissionAbsorptionMode = simOverride?.mode ?? "configured";
  let simSharePct: number | null = null;
  if (simMode === "shared") {
    const rawShare = simOverride?.customerSharePct ?? 50;
    if (!Number.isFinite(rawShare) || rawShare <= 0 || rawShare >= 100) {
      configErrors.push(
        "El porcentaje de comisión absorbida por el cliente en simulación Modo C debe ser mayor a 0% y menor a 100%.",
      );
    } else {
      simSharePct = Math.round(rawShare * 100) / 100;
    }
  } else if (simMode === "customer_100") {
    simSharePct = 100;
  } else if (simMode === "pc_forever_100") {
    simSharePct = 0;
  }

  const effective = resolveEffectiveChannelRates({
    payment_fee: input.config.payment_fee,
    payment_fixed_fee: input.config.payment_fixed_fee ?? 0,
    payment_fee_iva: input.config.payment_fee_iva,
    msi_rates: input.config.msi_rates,
    payment_channel: input.paymentChannel ?? null,
    payment_channel_rates: input.config.payment_channel_rates ?? null,
  });

  const normalizedPolicies = normalizeCommissionAbsorptionPolicies(
    input.config.commission_absorption_policies,
    input.config,
  );

  const salePrice = Number.isFinite(input.salePrice) ? Math.max(0, input.salePrice) : 0;
  const commercialCost = Number.isFinite(input.commercialCost)
    ? Math.max(0, input.commercialCost)
    : 0;
  const discountAmount = Number.isFinite(input.discountAmount ?? 0)
    ? Math.max(0, input.discountAmount ?? 0)
    : 0;
  const shippingCharged = Number.isFinite(input.shippingChargedToCustomer ?? 0)
    ? Math.max(0, input.shippingChargedToCustomer ?? 0)
    : 0;
  const shippingAbsorbed = Number.isFinite(input.shippingAbsorbedCost ?? 0)
    ? Math.max(0, input.shippingAbsorbedCost ?? 0)
    : 0;
  const lowMarginThresholdPct =
    input.lowMarginThresholdPct != null && Number.isFinite(input.lowMarginThresholdPct)
      ? Math.max(0, input.lowMarginThresholdPct)
      : 10;

  const rawChargedCents =
    amountToExactCents(salePrice) -
    amountToExactCents(discountAmount) +
    amountToExactCents(shippingCharged);
  const baseChargedCents = rawChargedCents > 0n ? rawChargedCents : 0n;
  const baseChargedAmount = centsToMxnNumber(baseChargedCents);

  const applicableCostCents =
    amountToExactCents(commercialCost) + amountToExactCents(shippingAbsorbed);
  const totalApplicableCost = centsToMxnNumber(applicableCostCents);

  const validConfig = configErrors.length === 0;
  const enabledMonthsSet = new Set<number>(
    normalizeMsiEnabledMonths(input.config.msi_enabled_months),
  );

  const buildRow = (spec: {
    modalityKey: ProfitabilityModalityKey;
    absorptionPolicyKey: CommissionAbsorptionModalityKey | null;
    label: string;
    hasCommission: boolean;
    msiMonths: FinancingMsiMonths | null;
    enabledInStore: boolean;
    useExplicitPolicyRates?: boolean;
  }): ProfitabilityRow => {
    const policyFromConfig = spec.absorptionPolicyKey
      ? normalizedPolicies[spec.absorptionPolicyKey]
      : null;
    const minAmountThreshold =
      spec.msiMonths == null
        ? 0
        : spec.useExplicitPolicyRates && policyFromConfig
          ? policyFromConfig.min_amount
          : input.config.msi_min_amount;
    const meetsMsiMinimum =
      spec.msiMonths == null ? true : baseChargedAmount + 1e-9 >= minAmountThreshold;

    if (!validConfig) {
      const alert = classifyProfitabilityAlert({
        validConfig: false,
        chargedAmount: baseChargedAmount,
        estimatedGainMxn: 0,
        netMarginOnSalePct: 0,
        lowMarginThresholdPct,
      });
      return {
        modalityKey: spec.modalityKey,
        label: spec.label,
        msiMonths: spec.msiMonths,
        enabledInStore: spec.enabledInStore,
        meetsMsiMinimum,
        originalPublicPriceMxn: baseChargedAmount,
        chargedAmount: baseChargedAmount,
        monthlyInstallment: null,
        commercialCost,
        shippingAbsorbedCost: shippingAbsorbed,
        totalApplicableCost,
        baseFeePct: 0,
        additionalMsiPct: 0,
        totalBeforeIvaPct: 0,
        ivaPct: effective.payment_fee_iva,
        totalWithIvaPct: 0,
        fixedFeeMxn: 0,
        commissionBeforeIvaMxn: 0,
        commissionIvaMxn: 0,
        totalCommissionMxn: 0,
        absorptionMode: "pc_forever_100",
        effectiveCustomerSharePct: 0,
        effectiveMerchantSharePct: 100,
        customerAbsorbedCommissionMxn: 0,
        merchantAbsorbedCommissionMxn: 0,
        publiclyAuthorizedToPassCommission: false,
        canDisplayAsInterestFreeMsi: spec.msiMonths !== null,
        policyChannel: policyFromConfig?.channel ?? null,
        netReceivedMxn: baseChargedAmount,
        estimatedGainMxn: centsToMxnNumber(baseChargedCents - applicableCostCents),
        netMarginOnSalePct: 0,
        breakEvenPriceMxn: null,
        suggestedGeneralPriceMxn: null,
        alertLevel: alert.level,
        alertMessage: alert.message,
      };
    }

    if (!spec.hasCommission || !spec.absorptionPolicyKey || !policyFromConfig) {
      const netReceivedMxn = baseChargedAmount;
      const estimatedGainCents = baseChargedCents - applicableCostCents;
      const estimatedGainMxn = centsToMxnNumber(estimatedGainCents);
      const netMarginOnSalePct =
        baseChargedAmount > 0
          ? Math.round((estimatedGainMxn / baseChargedAmount) * 10000) / 100
          : 0;
      const breakEvenPriceMxn = totalApplicableCost === 0 ? 0 : ceilCentsFromFloat(totalApplicableCost);
      let suggestedGeneralPriceMxn: number | null = null;
      if (
        input.targetProfitMxn != null &&
        Number.isFinite(input.targetProfitMxn) &&
        input.targetProfitMxn >= 0
      ) {
        suggestedGeneralPriceMxn = ceilCentsFromFloat(
          totalApplicableCost + input.targetProfitMxn,
        );
      } else if (
        input.targetMarginPct != null &&
        Number.isFinite(input.targetMarginPct) &&
        input.targetMarginPct >= 0 &&
        1 - input.targetMarginPct / 100 > 0
      ) {
        suggestedGeneralPriceMxn = ceilCentsFromFloat(
          totalApplicableCost / (1 - input.targetMarginPct / 100),
        );
      }
      const alert = classifyProfitabilityAlert({
        validConfig: true,
        chargedAmount: baseChargedAmount,
        estimatedGainMxn,
        netMarginOnSalePct,
        lowMarginThresholdPct,
      });
      return {
        modalityKey: spec.modalityKey,
        label: spec.label,
        msiMonths: null,
        enabledInStore: spec.enabledInStore,
        meetsMsiMinimum: true,
        originalPublicPriceMxn: baseChargedAmount,
        chargedAmount: baseChargedAmount,
        monthlyInstallment: null,
        commercialCost,
        shippingAbsorbedCost: shippingAbsorbed,
        totalApplicableCost,
        baseFeePct: 0,
        additionalMsiPct: 0,
        totalBeforeIvaPct: 0,
        ivaPct: 0,
        totalWithIvaPct: 0,
        fixedFeeMxn: 0,
        commissionBeforeIvaMxn: 0,
        commissionIvaMxn: 0,
        totalCommissionMxn: 0,
        absorptionMode: "pc_forever_100",
        effectiveCustomerSharePct: 0,
        effectiveMerchantSharePct: 100,
        customerAbsorbedCommissionMxn: 0,
        merchantAbsorbedCommissionMxn: 0,
        publiclyAuthorizedToPassCommission: false,
        canDisplayAsInterestFreeMsi: false,
        policyChannel: null,
        netReceivedMxn,
        estimatedGainMxn,
        netMarginOnSalePct,
        breakEvenPriceMxn,
        suggestedGeneralPriceMxn,
        alertLevel: alert.level,
        alertMessage: alert.message,
      };
    }

    const resolvedRates = spec.useExplicitPolicyRates
      ? resolveEffectiveModalityCommissionRates({
          modalityKey: spec.absorptionPolicyKey,
          paymentChannel: input.paymentChannel ?? null,
          config: input.config,
        })
      : null;
    const msiKey =
      spec.msiMonths != null ? (String(spec.msiMonths) as FinancingMsiMonthKey) : null;

    const effectivePolicy: ModalityAbsorptionPolicy = {
      ...(resolvedRates ? resolvedRates.policy : policyFromConfig),
      base_fee_pct: resolvedRates ? resolvedRates.baseFeePct : effective.payment_fee,
      additional_msi_pct:
        spec.msiMonths === null
          ? 0
          : resolvedRates
            ? resolvedRates.additionalMsiPct
            : effective.msi_rates[msiKey!],
      fixed_fee_mxn: resolvedRates ? resolvedRates.fixedFeeMxn : effective.payment_fixed_fee,
      iva_pct: resolvedRates ? resolvedRates.ivaPct : effective.payment_fee_iva,
      absorption_mode:
        simMode === "configured" ? policyFromConfig.absorption_mode : simMode,
      customer_share_pct:
        simMode === "configured"
          ? policyFromConfig.customer_share_pct
          : simMode === "pc_forever_100"
            ? 0
            : simMode === "customer_100"
              ? 100
              : (simSharePct ?? 50),
    };

    const absResult = calculateModalityPricingAndAbsorption({
      originalPublicPriceMxn: baseChargedAmount,
      totalApplicableCostMxn: totalApplicableCost,
      modalityKey: spec.absorptionPolicyKey,
      policy: effectivePolicy,
      evaluationContext: "simulation",
    });

    // Precio de equilibrio general (absorbiendo comisión dentro del precio general)
    const rateFraction = absResult.totalWithIvaPct / 100;
    const fixedWithIva = absResult.fixedFeeMxn * (1 + absResult.ivaPct / 100);
    const denom = 1 - rateFraction;
    const breakEvenPriceMxn =
      denom > 0 && totalApplicableCost > 0
        ? ceilCentsFromFloat((totalApplicableCost + fixedWithIva) / denom)
        : totalApplicableCost === 0
          ? 0
          : null;

    let suggestedGeneralPriceMxn: number | null = null;
    if (
      input.targetProfitMxn != null &&
      Number.isFinite(input.targetProfitMxn) &&
      input.targetProfitMxn >= 0 &&
      denom > 0
    ) {
      suggestedGeneralPriceMxn = ceilCentsFromFloat(
        (totalApplicableCost + input.targetProfitMxn + fixedWithIva) / denom,
      );
    } else if (
      input.targetMarginPct != null &&
      Number.isFinite(input.targetMarginPct) &&
      input.targetMarginPct >= 0
    ) {
      const targetDenom = 1 - rateFraction - input.targetMarginPct / 100;
      if (targetDenom > 0) {
        suggestedGeneralPriceMxn = ceilCentsFromFloat(
          (totalApplicableCost + fixedWithIva) / targetDenom,
        );
      }
    }

    const alert = classifyProfitabilityAlert({
      validConfig: true,
      chargedAmount: absResult.finalModalityPriceMxn,
      estimatedGainMxn: absResult.commercialProfitMxn,
      netMarginOnSalePct: absResult.realMarginPct,
      lowMarginThresholdPct,
      commissionExceedsSale: absResult.commissionExceedsSale,
    });

    const rowLabel =
      spec.msiMonths != null && !absResult.canDisplayAsInterestFreeMsi
        ? `${spec.msiMonths} mensualidades (con costo)`
        : spec.label;

    return {
      modalityKey: spec.modalityKey,
      label: rowLabel,
      msiMonths: spec.msiMonths,
      enabledInStore: spec.enabledInStore,
      meetsMsiMinimum,
      originalPublicPriceMxn: baseChargedAmount,
      chargedAmount: absResult.finalModalityPriceMxn,
      monthlyInstallment: absResult.monthlyInstallmentMxn,
      commercialCost,
      shippingAbsorbedCost: shippingAbsorbed,
      totalApplicableCost,
      baseFeePct: absResult.baseFeePct,
      additionalMsiPct: absResult.additionalMsiPct,
      totalBeforeIvaPct: absResult.totalBeforeIvaPct,
      ivaPct: absResult.ivaPct,
      totalWithIvaPct: absResult.totalWithIvaPct,
      fixedFeeMxn: absResult.fixedFeeMxn,
      commissionBeforeIvaMxn: absResult.commissionBeforeIvaMxn,
      commissionIvaMxn: absResult.commissionIvaMxn,
      totalCommissionMxn: absResult.totalCommissionMxn,
      absorptionMode: absResult.effectiveMode,
      effectiveCustomerSharePct: absResult.effectiveCustomerSharePct,
      effectiveMerchantSharePct: absResult.effectiveMerchantSharePct,
      customerAbsorbedCommissionMxn: absResult.customerAbsorbedCommissionMxn,
      merchantAbsorbedCommissionMxn: absResult.merchantAbsorbedCommissionMxn,
      publiclyAuthorizedToPassCommission: absResult.publiclyAuthorizedToPassCommission,
      canDisplayAsInterestFreeMsi: absResult.canDisplayAsInterestFreeMsi,
      policyChannel: absResult.channel,
      netReceivedMxn: absResult.netReceivedMxn,
      estimatedGainMxn: absResult.commercialProfitMxn,
      netMarginOnSalePct: absResult.realMarginPct,
      breakEvenPriceMxn,
      suggestedGeneralPriceMxn,
      alertLevel: alert.level,
      alertMessage: alert.message,
    };
  };

  const oneShotRows: ProfitabilityRow[] = input.includeSplitModalities
    ? [
        buildRow({
          modalityKey: "tarjeta_debito",
          absorptionPolicyKey: "tarjeta_debito",
          label: COMMISSION_ABSORPTION_MODALITY_META.tarjeta_debito.label,
          hasCommission: true,
          msiMonths: null,
          enabledInStore: normalizedPolicies.tarjeta_debito.enabled,
          useExplicitPolicyRates: true,
        }),
        buildRow({
          modalityKey: "tarjeta_credito",
          absorptionPolicyKey: "tarjeta_credito",
          label: COMMISSION_ABSORPTION_MODALITY_META.tarjeta_credito.label,
          hasCommission: true,
          msiMonths: null,
          enabledInStore: normalizedPolicies.tarjeta_credito.enabled,
          useExplicitPolicyRates: true,
        }),
        buildRow({
          modalityKey: "enlace_pago",
          absorptionPolicyKey: "enlace_pago",
          label: COMMISSION_ABSORPTION_MODALITY_META.enlace_pago.label,
          hasCommission: true,
          msiMonths: null,
          enabledInStore: normalizedPolicies.enlace_pago.enabled,
          useExplicitPolicyRates: true,
        }),
      ]
    : [
        buildRow({
          modalityKey: "tarjeta_1_exhibicion",
          absorptionPolicyKey:
            input.paymentChannel === "enlace_manual" ? "enlace_pago" : "tarjeta_credito",
          label: "Tarjeta / Enlace (1 exhibición)",
          hasCommission: true,
          msiMonths: null,
          enabledInStore: true,
        }),
      ];

  const rows: ProfitabilityRow[] = [
    buildRow({
      modalityKey: "efectivo_transferencia",
      absorptionPolicyKey: null,
      label: "Efectivo / Transferencia",
      hasCommission: false,
      msiMonths: null,
      enabledInStore: true,
    }),
    ...oneShotRows,
    ...FINANCING_MSI_MONTHS.map((months) => {
      const mKey = `msi_${months}` as CommissionAbsorptionModalityKey;
      return buildRow({
        modalityKey: mKey,
        absorptionPolicyKey: mKey,
        label: `${months} MSI`,
        hasCommission: true,
        msiMonths: months,
        enabledInStore:
          input.config.msi_enabled &&
          enabledMonthsSet.has(months) &&
          normalizedPolicies[mKey].enabled,
        useExplicitPolicyRates: Boolean(input.includeSplitModalities),
      });
    }),
  ];

  return {
    validConfig,
    configErrors,
    chargedAmount: baseChargedAmount,
    totalApplicableCost,
    productCostIncludesIva: input.productCostIncludesIva ?? true,
    paymentChannel: input.paymentChannel ?? null,
    hasChannelOverride: effective.hasChannelOverride,
    absorptionSimulationMode: simMode,
    absorptionSimulationCustomerSharePct: simSharePct,
    nonFiscalNotice: PROFITABILITY_NON_FISCAL_NOTICE,
    rows,
  };
}

export type CatalogFinancingRiskItem = {
  productId: string;
  productName: string;
  salePrice: number;
  commercialCost: number;
  lossMonths: FinancingMsiMonths[];
  lowMarginMonths: FinancingMsiMonths[];
  worstMonths: FinancingMsiMonths | null;
  worstEstimatedGainMxn: number;
  worstNetMarginPct: number;
};

/**
 * Evaluador informativo (estrictamente de solo lectura) de productos del catálogo cuyo
 * margen comercial vigente resultaría en pérdida o margen reducido al venderse en los
 * plazos MSI habilitados. NUNCA modifica precios ni desactiva MSI automáticamente.
 */
export function evaluateCatalogFinancingRisks(params: {
  products: readonly { id: string; name: string; price: number }[];
  costsByProductId: Record<string, { cost_price: number | null } | undefined>;
  config: FinancingConfig;
  lowMarginThresholdPct?: number;
  paymentChannel?: PaymentCommissionChannel | null;
}): CatalogFinancingRiskItem[] {
  if (!params.config.msi_enabled) return [];
  const enabledMonths = normalizeMsiEnabledMonths(params.config.msi_enabled_months);
  if (enabledMonths.length === 0) return [];

  const risks: CatalogFinancingRiskItem[] = [];
  for (const prod of params.products) {
    const cost = params.costsByProductId[prod.id]?.cost_price;
    if (
      !Number.isFinite(prod.price) ||
      prod.price <= 0 ||
      prod.price + 1e-9 < params.config.msi_min_amount ||
      cost == null ||
      !Number.isFinite(cost) ||
      cost <= 0
    ) {
      continue;
    }

    const sim = calculateProfitabilitySimulation({
      salePrice: prod.price,
      commercialCost: cost,
      lowMarginThresholdPct: params.lowMarginThresholdPct ?? 10,
      paymentChannel: params.paymentChannel ?? null,
      config: params.config,
    });
    if (!sim.validConfig) continue;

    const msiRows = sim.rows.filter(
      (r) => r.msiMonths != null && r.enabledInStore && r.meetsMsiMinimum,
    );
    const lossMonths = msiRows
      .filter((r) => r.alertLevel === "loss" || r.alertLevel === "break_even")
      .map((r) => r.msiMonths as FinancingMsiMonths);
    const lowMarginMonths = msiRows
      .filter((r) => r.alertLevel === "low_margin")
      .map((r) => r.msiMonths as FinancingMsiMonths);

    if (lossMonths.length === 0 && lowMarginMonths.length === 0) continue;

    const worst = msiRows.reduce((acc, row) =>
      row.estimatedGainMxn < acc.estimatedGainMxn ? row : acc,
    );

    risks.push({
      productId: prod.id,
      productName: prod.name,
      salePrice: prod.price,
      commercialCost: cost,
      lossMonths,
      lowMarginMonths,
      worstMonths: worst.msiMonths,
      worstEstimatedGainMxn: worst.estimatedGainMxn,
      worstNetMarginPct: worst.netMarginOnSalePct,
    });
  }

  return risks.sort((a, b) => a.worstEstimatedGainMxn - b.worstEstimatedGainMxn);
}
