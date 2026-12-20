import {
  COMMISSION_ABSORPTION_MODALITIES,
  COMMISSION_ABSORPTION_MODALITY_META,
  PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
  commissionAbsorptionPoliciesSchema,
  commissionTotalWithIva,
  isModalityPubliclyAuthorizedToPassCommission,
  paymentChannelRatesSchema,
  validateCommissionAbsorptionPolicies,
  type CommissionAbsorptionModalityKey,
  type MsiRatesMap,
} from "@/lib/financing";
import {
  DEFAULT_MSI_MIN_AMOUNT,
  EMPTY_PUBLIC_FINANCING,
  normalizeStrictMsiEnabledMonths,
  type FinancingMsiMonths,
  type PublicDifferentiatedModalityDisplay,
  type PublicFinancingOptions,
} from "@/lib/financing-public";

export type RawPublicFinancingRows = {
  pricingRow: {
    msi_enabled?: boolean | null;
    msi_min_amount?: number | string | null;
    msi_rates?: unknown;
    payment_fee?: number | string | null;
    payment_fixed_fee?: number | string | null;
    payment_fee_iva?: number | string | null;
    payment_channel_rates?: unknown;
    commission_absorption_policies?: unknown;
  } | null;
  siteRow: {
    msi_enabled_months?: unknown;
    enabled_payment_methods?: unknown;
  } | null;
};

/**
 * Resuelve exclusivamente en el servidor los plazos públicos válidos de MSI a partir de
 * `pricing_settings` y `site_settings`, validando `msi_rates`, `payment_fee`,
 * `payment_fixed_fee`, `payment_fee_iva`, `payment_channel_rates` y
 * `commission_absorption_policies` sin devolver nunca tasas ni comisiones privadas al navegador.
 *
 * Reglas estrictas:
 * - Si falta la fila de `pricing_settings` o `site_settings`, no inventa plazos.
 * - Si `msi_enabled` no es `true`, si `enabled_payment_methods` está corrupto o excluye `"msi"`,
 *   devuelve `msiEnabled: false` y `enabledMonths: []`.
 * - Si `payment_channel_rates` o `commission_absorption_policies` están corruptos, falla cerrado.
 * - Bajo Modo A (o cuando B/C carezca de `compliance_authorized === true` + referencia verificable),
 *   devuelve exactamente las 4 claves públicas `{ msiEnabled, minAmount, enabledMonths, status }`.
 * - Jamás etiqueta como MSI una modalidad autorizada con cargo al cliente (`canLabelAsMsi: false`).
 */
export function resolvePublicFinancingFromRows(
  rows: RawPublicFinancingRows,
  options?: { serverContractualReleaseEnabled?: boolean },
): PublicFinancingOptions {
  const { pricingRow, siteRow } = rows;
  const serverReleaseEnabled =
    options?.serverContractualReleaseEnabled ?? PUBLIC_COMMISSION_PASS_THROUGH_ENABLED;

  if (!pricingRow || !siteRow) {
    return { ...EMPTY_PUBLIC_FINANCING, status: "ready" };
  }

  const parsedMin =
    pricingRow.msi_min_amount == null ? Number.NaN : Number(pricingRow.msi_min_amount);
  const validMinAmount = Number.isFinite(parsedMin) && parsedMin >= 0;
  const minAmount = validMinAmount ? parsedMin : DEFAULT_MSI_MIN_AMOUNT;

  if (
    siteRow.enabled_payment_methods != null &&
    !Array.isArray(siteRow.enabled_payment_methods)
  ) {
    return {
      msiEnabled: false,
      minAmount,
      enabledMonths: [],
      status: "ready",
    };
  }

  if (
    Array.isArray(siteRow.enabled_payment_methods) &&
    !siteRow.enabled_payment_methods.includes("msi")
  ) {
    return {
      msiEnabled: false,
      minAmount,
      enabledMonths: [],
      status: "ready",
    };
  }

  if (pricingRow.msi_enabled !== true || !validMinAmount) {
    return {
      msiEnabled: false,
      minAmount,
      enabledMonths: [],
      status: "ready",
    };
  }

  const baseFee = pricingRow.payment_fee == null ? Number.NaN : Number(pricingRow.payment_fee);
  const fixedFee =
    pricingRow.payment_fixed_fee == null ? 0 : Number(pricingRow.payment_fixed_fee);
  const feeIva =
    pricingRow.payment_fee_iva == null ? Number.NaN : Number(pricingRow.payment_fee_iva);
  if (
    !Number.isFinite(baseFee) ||
    baseFee < 0 ||
    baseFee > 50 ||
    !Number.isFinite(fixedFee) ||
    fixedFee < 0 ||
    fixedFee > 9999.99 ||
    !Number.isFinite(feeIva) ||
    feeIva < 0 ||
    feeIva > 50
  ) {
    return {
      msiEnabled: false,
      minAmount,
      enabledMonths: [],
      status: "ready",
    };
  }

  const rawRates =
    pricingRow.msi_rates &&
    typeof pricingRow.msi_rates === "object" &&
    !Array.isArray(pricingRow.msi_rates)
      ? (pricingRow.msi_rates as Record<string, unknown>)
      : null;

  if (!rawRates) {
    return {
      msiEnabled: false,
      minAmount,
      enabledMonths: [],
      status: "ready",
    };
  }

  // Validar `payment_channel_rates` cuando está presente en la fila de `pricing_settings`
  let parsedChannelRates: ReturnType<typeof paymentChannelRatesSchema.parse> | undefined;
  if (pricingRow.payment_channel_rates !== undefined && pricingRow.payment_channel_rates !== null) {
    const channelCheck = paymentChannelRatesSchema.safeParse(pricingRow.payment_channel_rates);
    if (!channelCheck.success) {
      return {
        msiEnabled: false,
        minAmount,
        enabledMonths: [],
        status: "ready",
      };
    }
    parsedChannelRates = channelCheck.data;
  }

  // Validar `commission_absorption_policies` cuando está presente; jamás exponer tasas internas
  let parsedAbsorptionPolicies:
    | ReturnType<typeof commissionAbsorptionPoliciesSchema.parse>
    | undefined;
  if (
    pricingRow.commission_absorption_policies !== undefined &&
    pricingRow.commission_absorption_policies !== null
  ) {
    const absCheck = commissionAbsorptionPoliciesSchema.safeParse(
      pricingRow.commission_absorption_policies,
    );
    if (
      !absCheck.success ||
      validateCommissionAbsorptionPolicies(absCheck.data, {
        serverContractualReleaseEnabled: serverReleaseEnabled,
      }).length > 0
    ) {
      return {
        msiEnabled: false,
        minAmount,
        enabledMonths: [],
        status: "ready",
      };
    }
    parsedAbsorptionPolicies = absCheck.data;
  }

  const configuredMonths = normalizeStrictMsiEnabledMonths(siteRow.msi_enabled_months);
  const validMonths: FinancingMsiMonths[] = [];

  for (const months of configuredMonths) {
    const rawRate = rawRates[String(months)];
    if (rawRate == null || rawRate === "") continue;
    const rate = typeof rawRate === "number" ? rawRate : Number(rawRate);
    if (!Number.isFinite(rate) || rate < 0 || rate >= 100) continue;

    const totalWithIva = commissionTotalWithIva(baseFee, rate, feeIva);
    if (!Number.isFinite(totalWithIva) || totalWithIva >= 100) continue;

    if (parsedChannelRates) {
      let channelRateInvalid = false;
      for (const ch of ["terminal_fisica", "enlace_manual"] as const) {
        const chCfg = parsedChannelRates[ch];
        if (!chCfg) continue;
        const chBase = chCfg.payment_fee != null ? chCfg.payment_fee : baseFee;
        const chMsi = chCfg.msi_rates?.[String(months) as keyof MsiRatesMap] ?? rate;
        const chTotal = commissionTotalWithIva(chBase, chMsi, feeIva);
        if (!Number.isFinite(chTotal) || chTotal >= 100) {
          channelRateInvalid = true;
          break;
        }
      }
      if (channelRateInvalid) continue;
    }

    const msiPolicyKey = `msi_${months}` as CommissionAbsorptionModalityKey;
    const msiPolicy = parsedAbsorptionPolicies?.[msiPolicyKey];
    if (msiPolicy && msiPolicy.enabled === false) {
      continue;
    }
    // Si una modalidad a plazos estuviera públicamente autorizada con cargo al cliente,
    // jamás puede ofrecerse como "meses sin intereses" en `enabledMonths`.
    if (
      msiPolicy &&
      isModalityPubliclyAuthorizedToPassCommission(msiPolicy, {
        serverContractualReleaseEnabled: serverReleaseEnabled,
      })
    ) {
      continue;
    }

    validMonths.push(months);
  }

  // Si además las tasas por canal contienen errores estructurales en pago único, fallar cerrado
  if (parsedChannelRates) {
    const singleChannelInvalid = (["terminal_fisica", "enlace_manual"] as const).some((ch) => {
      const chCfg = parsedChannelRates[ch];
      if (!chCfg) return false;
      const chBase = chCfg.payment_fee != null ? chCfg.payment_fee : baseFee;
      return commissionTotalWithIva(chBase, 0, feeIva) >= 100;
    });
    if (singleChannelInvalid) {
      return {
        msiEnabled: false,
        minAmount,
        enabledMonths: [],
        status: "ready",
      };
    }
  }

  // Construir `differentiatedModalities` ÚNICAMENTE si el candado maestro de servidor
  // estuviera habilitado en una liberación auditada Y la modalidad tuviera autorización
  // contractual estructurada. En el estado vigente permanece vacío (política Modo A).
  const differentiated: Partial<
    Record<CommissionAbsorptionModalityKey, PublicDifferentiatedModalityDisplay>
  > = {};
  if (parsedAbsorptionPolicies && serverReleaseEnabled) {
    for (const key of COMMISSION_ABSORPTION_MODALITIES) {
      const policy = parsedAbsorptionPolicies[key];
      if (
        !policy ||
        !isModalityPubliclyAuthorizedToPassCommission(policy, {
          serverContractualReleaseEnabled: serverReleaseEnabled,
        })
      ) {
        continue;
      }
      const meta = COMMISSION_ABSORPTION_MODALITY_META[key];
      differentiated[key] = {
        modalityKey: key,
        enabled: true,
        minAmount: policy.min_amount,
        hasDifferentiatedPrice: true,
        canLabelAsMsi: false,
        displayLabel:
          meta.msiMonths != null
            ? `${meta.msiMonths} mensualidades (con costo de financiamiento)`
            : meta.label,
      };
    }
  }

  const baseResult: PublicFinancingOptions = {
    msiEnabled: validMonths.length > 0,
    minAmount,
    enabledMonths: validMonths,
    status: "ready",
  };

  if (Object.keys(differentiated).length > 0) {
    return {
      ...baseResult,
      differentiatedModalities: differentiated,
    };
  }

  return baseResult;
}
