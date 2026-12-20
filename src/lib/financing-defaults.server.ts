import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  DEFAULT_LAYAWAY_ENABLED,
  DEFAULT_LAYAWAY_INFO_TEXT,
  DEFAULT_MSI_ENABLED,
  DEFAULT_MSI_MIN_AMOUNT,
  FINANCING_MSI_MONTHS,
} from "@/lib/financing-public";
import {
  buildDefaultCommissionAbsorptionPolicies,
  normalizeMsiRates,
  type MsiRatesMap,
  type PaymentChannelRatesMap,
} from "@/lib/financing";
import { DEFAULT_ROUNDING, type PricingConfig } from "@/lib/pricing";

/**
 * Constantes privadas de respaldo para configuración de comisiones y precios.
 * Módulo exclusivo de servidor (`*.server.ts`): nunca se empaqueta en chunks
 * del navegador (ni públicos ni administrativos).
 */
export const DEFAULT_PAYMENT_BASE_FEE = 3.6;
export const DEFAULT_PAYMENT_FIXED_FEE = 0;
export const DEFAULT_PAYMENT_FEE_IVA = 16;
export const DEFAULT_PAYMENT_CHANNEL_RATES: PaymentChannelRatesMap = {};

export const DEFAULT_MSI_ADDITIONAL_RATES: MsiRatesMap = {
  "3": 4.57,
  "6": 7.57,
  "9": 11.07,
  "12": 12.77,
  "18": 19.27,
  "24": 27.17,
};

export const DEFAULT_COMMISSION_ABSORPTION_POLICIES = buildDefaultCommissionAbsorptionPolicies({
  payment_fee: DEFAULT_PAYMENT_BASE_FEE,
  payment_fixed_fee: DEFAULT_PAYMENT_FIXED_FEE,
  payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
  msi_enabled: DEFAULT_MSI_ENABLED,
  msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
  msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
  msi_enabled_months: [...FINANCING_MSI_MONTHS],
  payment_channel_rates: DEFAULT_PAYMENT_CHANNEL_RATES,
});

export const DEFAULT_PRICING: PricingConfig = {
  rounding: DEFAULT_ROUNDING,
  min_margin: 10,
  card_fee: DEFAULT_PAYMENT_BASE_FEE,
  payment_fee: DEFAULT_PAYMENT_BASE_FEE,
  payment_fixed_fee: DEFAULT_PAYMENT_FIXED_FEE,
  payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
  msi_enabled: DEFAULT_MSI_ENABLED,
  msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
  msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
  payment_channel_rates: {},
  commission_absorption_policies: DEFAULT_COMMISSION_ABSORPTION_POLICIES,
  financing_tariff_reference: null,
  financing_tariff_updated_at: null,
  other_fee: 0,
  green_threshold: 25,
  yellow_threshold: 15,
  wholesale_mode: "discount",
  transfer_enabled: false,
  transfer_discount: 3,
  wholesale_enabled: false,
  wholesale_discount: 5,
  wholesale_min_qty: 3,
  msi_enabled_months: [...FINANCING_MSI_MONTHS],
  enabled_payment_methods: [...DEFAULT_ENABLED_PAYMENT_METHODS],
  layaway_enabled: DEFAULT_LAYAWAY_ENABLED,
  layaway_info_text: DEFAULT_LAYAWAY_INFO_TEXT,
};

/**
 * Normaliza un mapa parcial o JSONB de tasas MSI usando las tasas iniciales de respaldo
 * exclusivamente en el servidor.
 */
export function normalizeMsiRatesWithDefaults(raw?: unknown): MsiRatesMap {
  return normalizeMsiRates(raw, DEFAULT_MSI_ADDITIONAL_RATES);
}
