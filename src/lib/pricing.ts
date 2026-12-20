import {
  calculateProfitabilitySimulation,
  normalizeMsiEnabledMonths,
  type CommissionAbsorptionPoliciesMap,
  type MsiRatesMap,
  type PaymentChannelRatesMap,
} from "@/lib/financing";
import type { PublicPaymentMethodKey } from "@/lib/financing-public";

import { discounted, fromCents, toCents } from "@/lib/money";

export { discounted, fromCents, toCents };

/**
 * Cálculos de precios. Todo se opera en centavos enteros para evitar errores de redondeo.
 * Los porcentajes llegan como número (30 = 30 %).
 */

export type RoundingMode = "none" | "peso" | "five" | "ten" | "99" | "00";

export const ROUNDING_OPTIONS: { value: RoundingMode; label: string }[] = [
  { value: "none", label: "Sin redondeo" },
  { value: "peso", label: "Redondear a $1 (siguiente peso)" },
  { value: "five", label: "Redondear a $5" },
  { value: "ten", label: "Redondear a $10" },
  { value: "99", label: "Terminar en .99" },
  { value: "00", label: "Terminar en .00" },
];

export type PricingConfig = {
  rounding: RoundingMode;
  min_margin: number;
  card_fee: number;
  payment_fee: number;
  payment_fixed_fee?: number;
  payment_fee_iva: number;
  msi_enabled: boolean;
  msi_min_amount: number;
  msi_rates: MsiRatesMap;
  payment_channel_rates?: PaymentChannelRatesMap;
  commission_absorption_policies?: CommissionAbsorptionPoliciesMap | undefined;
  financing_tariff_reference?: string | null;
  financing_tariff_updated_at?: string | null;
  other_fee: number;
  green_threshold: number;
  yellow_threshold: number;
  wholesale_mode: "discount" | "margin";
  transfer_enabled: boolean;
  transfer_discount: number;
  wholesale_enabled: boolean;
  wholesale_discount: number;
  wholesale_min_qty: number;
  msi_enabled_months?: number[];
  enabled_payment_methods?: PublicPaymentMethodKey[];
  layaway_enabled?: boolean;
  layaway_info_text?: string;
};

export const DEFAULT_ROUNDING: RoundingMode = "peso";

export const IVA_RATE = 16;

/** Convierte el costo del proveedor a MXN; redondea a centavos antes y después del IVA. */
export function costInMxn(amount: number, currency: "MXN" | "USD", rate: number, addIva: boolean): number {
  const cents = Math.round(amount * (currency === "USD" ? rate : 1) * 100);
  return fromCents(addIva ? Math.round(cents * (100 + IVA_RATE) / 100) : cents);
}

/** Precio = Costo / (1 − Margen). Devuelve pesos con 2 decimales. */
export function priceFromMargin(cost: number, marginPct: number): number {
  const m = marginPct / 100;
  if (!(cost > 0) || m >= 1) return 0;
  return fromCents(Math.round(toCents(cost) / (1 - m)));
}

export function applyRounding(price: number, mode: RoundingMode): number {
  if (!(price > 0)) return 0;
  const c = toCents(price);
  switch (mode) {
    case "peso":
      return fromCents(Math.ceil(c / 100) * 100);
    case "five":
      return fromCents(Math.ceil(c / 500) * 500);
    case "ten":
      return fromCents(Math.ceil(c / 1000) * 1000);
    case "99": {
      let v = Math.floor(c / 100) * 100 + 99;
      if (v < c) v += 100;
      return fromCents(v);
    }
    case "00":
      return fromCents(Math.round(c / 100) * 100);
    default:
      return fromCents(c);
  }
}

export const suggestedPrice = (cost: number, marginPct: number, mode: RoundingMode) =>
  applyRounding(priceFromMargin(cost, marginPct), mode);

/** Margen real = (Precio − Costo) / Precio × 100 */
export function realMargin(cost: number, price: number): number {
  if (!(price > 0)) return 0;
  return Math.round(((toCents(price) - toCents(cost)) / toCents(price)) * 10000) / 100;
}

export const profit = (cost: number, price: number) => fromCents(toCents(price) - toCents(cost));

/** Precio cobrado con comisión = Precio / (1 − comisión) */
export function priceWithFee(price: number, feePct: number): number {
  const f = feePct / 100;
  if (!(price > 0) || f >= 1) return 0;
  return fromCents(Math.round(toCents(price) / (1 - f)));
}

export function discountPct(oldPrice: number | null | undefined, price: number) {
  if (!oldPrice || oldPrice <= price) return 0;
  return Math.round(((oldPrice - price) / oldPrice) * 100);
}

export type MarginLevel = "green" | "yellow" | "red" | "loss";

export function marginLevel(margin: number, cfg: Pick<PricingConfig, "green_threshold" | "yellow_threshold">): MarginLevel {
  if (margin <= 0) return "loss";
  if (margin >= cfg.green_threshold) return "green";
  if (margin >= cfg.yellow_threshold) return "yellow";
  return "red";
}

export type PriceBreakdown = {
  suggested: number;
  profit: number;
  realMargin: number;
  minimumPrice: number;
  maxDiscountPct: number;
  transfer: number | null;
  /** Referencia administrativa independiente para absorber comisión y conservar la utilidad comercial. */
  card: number;
  recoveryReferencePrice: number | null;
  commissionConfigValid: boolean;
  commissionBaseFeePct: number;
  commissionFixedFeeMxn: number;
  commissionIvaPct: number;
  commissionTotalWithIvaPct: number;
  commissionBeforeIvaAmount: number;
  commissionIvaAmount: number;
  /** Comisión total (base + fija + IVA) calculada directamente sobre `publicPrice`. */
  cardFeeAmount: number;
  /** Neto recibido estimado sobre `publicPrice`: `publicPrice − cardFeeAmount`. */
  netReceivedAfterFee: number;
  /** Utilidad comercial estimada después de comisión: `netReceivedAfterFee − cost`. */
  netProfitAfterFee: number;
  /** Margen comercial neto sobre `publicPrice` después de comisión (%). */
  netMarginAfterFee: number;
  wholesale: number | null;
  level: MarginLevel;
  belowMinimum: boolean;
};

export function computeBreakdown(opts: {
  cost: number;
  targetMargin: number;
  wholesaleMargin?: number | null;
  publicPrice: number;
  cfg: PricingConfig;
}): PriceBreakdown {
  const { cost, targetMargin, publicPrice, cfg } = opts;
  const suggested = suggestedPrice(cost, targetMargin, cfg.rounding);
  const commercialProfit = profit(cost, publicPrice);
  const rm = realMargin(cost, publicPrice);
  const minimumPrice = priceFromMargin(cost, cfg.min_margin);

  const profitability = calculateProfitabilitySimulation({
    salePrice: publicPrice,
    commercialCost: cost,
    targetProfitMxn: commercialProfit > 0 ? commercialProfit : null,
    lowMarginThresholdPct: cfg.yellow_threshold,
    config: {
      payment_fee: cfg.payment_fee,
      payment_fixed_fee: cfg.payment_fixed_fee ?? 0,
      payment_fee_iva: cfg.payment_fee_iva,
      msi_enabled: cfg.msi_enabled,
      msi_min_amount: cfg.msi_min_amount,
      msi_rates: cfg.msi_rates,
      msi_enabled_months: normalizeMsiEnabledMonths(cfg.msi_enabled_months),
      payment_channel_rates: cfg.payment_channel_rates,
      commission_absorption_policies: cfg.commission_absorption_policies,
    },
  });

  const singleCardRow = profitability.rows.find(
    (row) => row.modalityKey === "tarjeta_1_exhibicion",
  );
  const commissionConfigValid = profitability.validConfig && Boolean(singleCardRow);
  const cardFeeAmount =
    commissionConfigValid && singleCardRow ? singleCardRow.totalCommissionMxn : 0;
  const netReceivedAfterFee =
    commissionConfigValid && singleCardRow ? singleCardRow.netReceivedMxn : publicPrice;
  const netProfitAfterFee =
    commissionConfigValid && singleCardRow ? singleCardRow.estimatedGainMxn : commercialProfit;
  const netMarginAfterFee =
    commissionConfigValid && singleCardRow ? singleCardRow.netMarginOnSalePct : rm;
  const recoveryReferencePrice =
    commissionConfigValid && singleCardRow ? singleCardRow.suggestedGeneralPriceMxn : null;

  let wholesale: number | null = null;
  if (cfg.wholesale_enabled) {
    wholesale =
      cfg.wholesale_mode === "margin" && opts.wholesaleMargin != null && cost > 0
        ? priceFromMargin(cost, opts.wholesaleMargin)
        : discounted(publicPrice, cfg.wholesale_discount);
  }
  return {
    suggested,
    profit: commercialProfit,
    realMargin: rm,
    minimumPrice,
    maxDiscountPct:
      publicPrice > 0 && minimumPrice < publicPrice
        ? Math.round(((publicPrice - minimumPrice) / publicPrice) * 10000) / 100
        : 0,
    transfer: cfg.transfer_enabled ? discounted(publicPrice, cfg.transfer_discount) : null,
    card: recoveryReferencePrice ?? publicPrice,
    recoveryReferencePrice,
    commissionConfigValid,
    commissionBaseFeePct:
      commissionConfigValid && singleCardRow ? singleCardRow.baseFeePct : cfg.payment_fee,
    commissionFixedFeeMxn:
      commissionConfigValid && singleCardRow
        ? singleCardRow.fixedFeeMxn
        : (cfg.payment_fixed_fee ?? 0),
    commissionIvaPct:
      commissionConfigValid && singleCardRow ? singleCardRow.ivaPct : cfg.payment_fee_iva,
    commissionTotalWithIvaPct:
      commissionConfigValid && singleCardRow ? singleCardRow.totalWithIvaPct : 0,
    commissionBeforeIvaAmount:
      commissionConfigValid && singleCardRow ? singleCardRow.commissionBeforeIvaMxn : 0,
    commissionIvaAmount:
      commissionConfigValid && singleCardRow ? singleCardRow.commissionIvaMxn : 0,
    cardFeeAmount,
    netReceivedAfterFee,
    netProfitAfterFee,
    netMarginAfterFee,
    wholesale,
    level: marginLevel(rm, cfg),
    belowMinimum: cost > 0 && rm < cfg.min_margin,
  };
}

/** Assembly costs always include IVA; a stored tax-inclusive cost is never taxed twice. */
export function assemblyComponentCost(cost: {
  cost_price: number | null;
  cost_amount: number | null;
  cost_currency: "MXN" | "USD";
  exchange_rate: number | null;
  add_iva: boolean;
}, dailyRate: number | null): number | null {
  if (cost.cost_amount != null) {
    const rate = dailyRate ?? cost.exchange_rate;
    if (cost.cost_currency === "USD" && cost.cost_amount > 0 && !(rate && rate > 0)) return null;
    return costInMxn(cost.cost_amount, cost.cost_currency, rate ?? 1, cost.add_iva);
  }
  if (cost.cost_price == null) return null;
  return costInMxn(cost.cost_price, "MXN", 1, !cost.add_iva);
}

/** Uses the same sale margin and rounding as catalog products; component costs already include applicable IVA. */
export function assemblyTotals(items: readonly { unit_cost: number; quantity: number }[], marginPercent: number, rounding: RoundingMode = DEFAULT_ROUNDING) {
  const cents = items.reduce((sum, item) => sum + toCents(item.unit_cost) * item.quantity, 0);
  const total = suggestedPrice(fromCents(cents), marginPercent, rounding);
  return { cost: fromCents(cents), gain: fromCents(toCents(total) - cents), total };
}
