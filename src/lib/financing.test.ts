import { describe, test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert";

import {
  DEFAULT_MSI_ENABLED,
  DEFAULT_MSI_MIN_AMOUNT,
  FINANCING_MSI_MONTHS,
  buildMsiBreakdown,
  calculateInternalCommission,
  commissionTotalBeforeIva,
  commissionTotalWithIva,
  computeMonthlyInstallment,
  financingConfigSchema,
  formatCurrencyMXN,
  formatExactPercent,
  getEligiblePublicMsiOptions,
  getMaxEnabledMsiMonths,
  getMaxPublicMsiOption,
  normalizeMsiEnabledMonths,
  normalizeMsiRates,
  singlePaymentCommissionRates,
  type PublicFinancingOptions,
} from "@/lib/financing";
import {
  DEFAULT_MSI_ADDITIONAL_RATES,
  DEFAULT_PAYMENT_BASE_FEE,
  DEFAULT_PAYMENT_FEE_IVA,
  normalizeMsiRatesWithDefaults,
} from "@/lib/financing-defaults.server";

describe("Comisiones manuales y meses sin intereses", () => {
  test("mantiene los valores iniciales requeridos", () => {
    strictEqual(DEFAULT_PAYMENT_BASE_FEE, 3.6);
    strictEqual(DEFAULT_PAYMENT_FEE_IVA, 16);
    strictEqual(DEFAULT_MSI_ENABLED, true);
    strictEqual(DEFAULT_MSI_MIN_AMOUNT, 500);
    deepStrictEqual([...FINANCING_MSI_MONTHS], [3, 6, 9, 12, 18, 24]);
    deepStrictEqual(DEFAULT_MSI_ADDITIONAL_RATES, {
      "3": 4.57,
      "6": 7.57,
      "9": 11.07,
      "12": 12.77,
      "18": 19.27,
      "24": 27.17,
    });
  });

  test("calcula pago único con comisión adicional MSI = 0 y precisión decimal completa", () => {
    const single = singlePaymentCommissionRates(3.6, 16);
    strictEqual(single.baseFeePct, 3.6);
    strictEqual(single.additionalMsiPct, 0);
    strictEqual(single.totalBeforeIvaPct, 3.6);
    strictEqual(single.totalWithIvaPct, 4.176);
    strictEqual(formatExactPercent(single.totalBeforeIvaPct), "3.60%");
    strictEqual(formatExactPercent(single.totalWithIvaPct), "4.176%");
  });

  test("calcula con precisión exacta los 6 plazos MSI iniciales con IVA del 16%", () => {
    const rows = buildMsiBreakdown({
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 6, 9, 12, 18, 24],
    });

    deepStrictEqual(
      rows.map((r) => ({
        months: r.months,
        enabled: r.enabled,
        beforeIva: r.totalBeforeIvaPct,
        withIva: r.totalWithIvaPct,
      })),
      [
        { months: 3, enabled: true, beforeIva: 8.17, withIva: 9.4772 },
        { months: 6, enabled: true, beforeIva: 11.17, withIva: 12.9572 },
        { months: 9, enabled: true, beforeIva: 14.67, withIva: 17.0172 },
        { months: 12, enabled: true, beforeIva: 16.37, withIva: 18.9892 },
        { months: 18, enabled: true, beforeIva: 22.87, withIva: 26.5292 },
        { months: 24, enabled: true, beforeIva: 30.77, withIva: 35.6932 },
      ],
    );
  });

  test("conserva precisión decimal arbitraria sin ruido de punto flotante", () => {
    strictEqual(commissionTotalBeforeIva(3.625, 4.575), 8.2);
    strictEqual(commissionTotalWithIva(3.625, 4.575, 16.5), 9.553);
    strictEqual(commissionTotalWithIva(3.6, 0.1234, 16), 4.319144);
    strictEqual(formatExactPercent(4.319144), "4.319144%");
  });

  test("normaliza plazos habilitados (incluyendo 24 MSI) y comisiones desde JSONB", () => {
    deepStrictEqual(normalizeMsiEnabledMonths([24, 3, 99, 12, 3]), [3, 12, 24]);
    deepStrictEqual(normalizeMsiEnabledMonths([]), []);
    deepStrictEqual(normalizeMsiEnabledMonths(null), [3, 6, 9, 12, 18, 24]);

    const normalized = normalizeMsiRatesWithDefaults({
      "3": 4.25,
      "12": "13.125",
      "24": -5,
    });
    strictEqual(normalized["3"], 4.25);
    strictEqual(normalized["12"], 13.125);
    strictEqual(normalized["24"], 27.17);

    const clientSafeNormalized = normalizeMsiRates({
      "3": 4.25,
      "24": -5,
    });
    strictEqual(clientSafeNormalized["3"], 4.25);
    strictEqual(clientSafeNormalized["24"], 0);
  });

  test("valida parámetros de financiamiento y rechaza valores fuera de rango", () => {
    const valid = financingConfigSchema.safeParse({
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 6, 9, 12, 18, 24],
    });
    strictEqual(valid.success, true);

    const invalidTerm = financingConfigSchema.safeParse({
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 36],
    });
    strictEqual(invalidTerm.success, false);

    const negativeMin = financingConfigSchema.safeParse({
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: -10,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 6],
    });
    strictEqual(negativeMin.success, false);

    const negativeBase = financingConfigSchema.safeParse({
      payment_fee: -0.5,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 6],
    });
    strictEqual(negativeBase.success, false);

    const negativeIva = financingConfigSchema.safeParse({
      payment_fee: 3.6,
      payment_fee_iva: -1,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      msi_enabled_months: [3, 6],
    });
    strictEqual(negativeIva.success, false);

    const negativeMsiRate = financingConfigSchema.safeParse({
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": -0.01 },
      msi_enabled_months: [24],
    });
    strictEqual(negativeMsiRate.success, false);

    const totalOver100 = financingConfigSchema.safeParse({
      payment_fee: 20,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": 66.21 },
      msi_enabled_months: [3, 6, 9, 12, 18, 24],
    });
    strictEqual(totalOver100.success, false);

    const totalExact100 = financingConfigSchema.safeParse({
      payment_fee: 20,
      payment_fee_iva: 25,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": 60 },
      msi_enabled_months: [24],
    });
    strictEqual(totalExact100.success, false);

    const totalBelow100 = financingConfigSchema.safeParse({
      payment_fee: 20,
      payment_fee_iva: 25,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": 59.99 },
      msi_enabled_months: [24],
    });
    strictEqual(totalBelow100.success, true);
  });
});

describe("Cálculo informativo público de mensualidades y comisiones internas", () => {
  const publicCfg: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6, 9, 12, 18, 24],
  };

  test("calcula mensualidades sin recargos y respeta activación y monto mínimo", () => {
    strictEqual(computeMonthlyInstallment(12000, 24), 500);
    strictEqual(computeMonthlyInstallment(1000, 3), 333.33);
    strictEqual(formatCurrencyMXN(333.33), "$333.33");
    strictEqual(formatCurrencyMXN(500), "$500.00");

    deepStrictEqual(getEligiblePublicMsiOptions(499.99, publicCfg), []);
    strictEqual(getMaxPublicMsiOption(499.99, publicCfg), null);

    const atMin = getEligiblePublicMsiOptions(500, publicCfg);
    strictEqual(atMin.length, 6);
    strictEqual(getMaxPublicMsiOption(12000, publicCfg)?.months, 24);
    strictEqual(getMaxPublicMsiOption(12000, publicCfg)?.monthlyPayment, 500);

    const disabledCfg: PublicFinancingOptions = { ...publicCfg, msiEnabled: false };
    deepStrictEqual(getEligiblePublicMsiOptions(15000, disabledCfg), []);
    strictEqual(getMaxPublicMsiOption(15000, disabledCfg), null);
    strictEqual(getMaxEnabledMsiMonths(disabledCfg), null);

    const partialCfg: PublicFinancingOptions = {
      msiEnabled: true,
      minAmount: 1000,
      enabledMonths: [3, 6],
    };
    strictEqual(getMaxEnabledMsiMonths(partialCfg), 6);
    strictEqual(getMaxPublicMsiOption(6000, partialCfg)?.months, 6);
    strictEqual(getMaxPublicMsiOption(6000, partialCfg)?.monthlyPayment, 1000);
  });

  test("calcula el desglose interno exacto de comisiones e importe neto estimado", () => {
    const single = calculateInternalCommission({
      saleAmount: 10000,
      msiMonths: null,
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    });
    strictEqual(single.saleAmount, 10000);
    strictEqual(single.baseFeeAmount, 360);
    strictEqual(single.additionalMsiFeeAmount, 0);
    strictEqual(single.ivaAmount, 57.6);
    strictEqual(single.totalFeeAmount, 417.6);
    strictEqual(single.estimatedNetAmount, 9582.4);

    const msi24 = calculateInternalCommission({
      saleAmount: 10000,
      msiMonths: 24,
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    });
    strictEqual(msi24.saleAmount, 10000);
    strictEqual(msi24.totalBeforeIvaPct, 30.77);
    strictEqual(msi24.totalWithIvaPct, 35.6932);
    strictEqual(msi24.baseFeeAmount, 360);
    strictEqual(msi24.additionalMsiFeeAmount, 2717);
    strictEqual(msi24.ivaAmount, 492.32);
    strictEqual(msi24.totalFeeAmount, 3569.32);
    strictEqual(msi24.estimatedNetAmount, 6430.68);

    const odd = calculateInternalCommission({
      saleAmount: 1234.56,
      msiMonths: 3,
      payment_fee: 3.6,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    });
    strictEqual(
      Math.round((odd.baseFeeAmount + odd.additionalMsiFeeAmount + odd.ivaAmount) * 100),
      Math.round(odd.totalFeeAmount * 100),
    );
    strictEqual(
      Math.round((odd.saleAmount - odd.totalFeeAmount) * 100),
      Math.round(odd.estimatedNetAmount * 100),
    );
  });
});
