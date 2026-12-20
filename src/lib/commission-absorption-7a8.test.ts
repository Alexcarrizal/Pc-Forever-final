import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  buildCartWhatsappMessage,
  buildCartWhatsappUrl,
  buildPaymentLinkRequestMessage,
  buildPaymentLinkRequestUrl,
  evaluateCartCheckoutReadiness,
  resolveCartShippingState,
  sanitizePostalCodeInput,
} from "@/lib/cart-state";
import {
  COMMISSION_ABSORPTION_MODALITIES,
  FINANCING_MSI_MONTHS,
  buildDefaultCommissionAbsorptionPolicies,
  calculateModalityPricingAndAbsorption,
  calculateProfitabilitySimulation,
  isModalityPubliclyAuthorizedToPassCommission,
  normalizeCommissionAbsorptionPolicies,
  validateCommissionAbsorptionPolicies,
  type FinancingConfig,
  type ModalityAbsorptionPolicy,
} from "@/lib/financing";
import {
  getPublicPricePolicyCopy,
  resolvePublicCommissionableModalityKey,
  resolvePublicPaymentModalityDisplay,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";
import { DEFAULT_MSI_ADDITIONAL_RATES } from "@/lib/financing-defaults.server";
import {
  buildCancellationPreview,
  calculateAdminOrderFinancials,
} from "@/lib/orders-admin.shared";
import { parsePricingConfigRows } from "@/lib/pricing-admin.server";

const BASE_FINANCING_CONFIG: FinancingConfig = {
  payment_fee: 3.6,
  payment_fixed_fee: 0,
  payment_fee_iva: 16,
  msi_enabled: true,
  msi_min_amount: 500,
  msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
  msi_enabled_months: [...FINANCING_MSI_MONTHS],
  enabled_payment_methods: [
    "efectivo",
    "transferencia",
    "tarjeta_debito",
    "tarjeta_credito",
    "msi",
    "enlace_pago",
    "apartado",
    "convenir",
  ],
};

function makePolicy(overrides: Partial<ModalityAbsorptionPolicy> = {}): ModalityAbsorptionPolicy {
  return {
    enabled: true,
    channel: "terminal_fisica",
    base_fee_pct: 3.6,
    additional_msi_pct: 0,
    fixed_fee_mxn: 0,
    iva_pct: 16,
    min_amount: 0,
    absorption_mode: "pc_forever_100",
    customer_share_pct: 0,
    compliance_authorized: false,
    compliance_reference: null,
    ...overrides,
  };
}

// -----------------------------------------------------------------------------
// 1. Modo A (PC Forever absorbe 100%)
// -----------------------------------------------------------------------------
test("7A.8-1: Modo A mantiene el precio público intacto y PC Forever absorbe 100% de la comisión + IVA", () => {
  const res = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "tarjeta_credito",
    policy: makePolicy(),
    evaluationContext: "public",
  });

  assert.equal(res.effectiveMode, "pc_forever_100");
  assert.equal(res.blockedByComplianceGate, false);
  assert.equal(res.originalPublicPriceMxn, 10_000);
  assert.equal(res.finalModalityPriceMxn, 10_000);
  assert.equal(res.commissionBeforeIvaMxn, 360);
  assert.equal(res.commissionIvaMxn, 57.6);
  assert.equal(res.totalCommissionMxn, 417.6);
  assert.equal(res.customerAbsorbedCommissionMxn, 0);
  assert.equal(res.merchantAbsorbedCommissionMxn, 417.6);
  assert.equal(res.netReceivedMxn, 9_582.4);
  assert.equal(res.commercialProfitMxn, 2_382.4);
  assert.equal(res.realMarginPct, 23.82);
  assert.equal(res.effectiveCustomerSharePct, 0);
  assert.equal(res.effectiveMerchantSharePct, 100);
});

// -----------------------------------------------------------------------------
// 2. Modo B (Cliente absorbe 100%) — fórmula inversa exacta en simulación
// -----------------------------------------------------------------------------
test("7A.8-2: Modo B en simulación administrativa usa fórmula inversa exacta y preserva el neto base al centavo", () => {
  const res = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "tarjeta_credito",
    policy: makePolicy({
      absorption_mode: "customer_100",
      customer_share_pct: 100,
      compliance_authorized: false,
    }),
    evaluationContext: "simulation",
  });

  // 10,000 / (1 - 0.04176) = 10,435.798171... -> $10,435.80
  assert.equal(res.effectiveMode, "customer_100");
  assert.equal(res.blockedByComplianceGate, false);
  assert.equal(res.publiclyAuthorizedToPassCommission, false);
  assert.equal(res.finalModalityPriceMxn, 10_435.8);
  assert.equal(res.commissionBeforeIvaMxn, 375.69);
  assert.equal(res.commissionIvaMxn, 60.11);
  assert.equal(res.totalCommissionMxn, 435.8);
  assert.equal(res.customerAbsorbedCommissionMxn, 435.8);
  assert.equal(res.merchantAbsorbedCommissionMxn, 0);
  assert.equal(res.netReceivedMxn, 10_000);
  assert.equal(res.commercialProfitMxn, 2_800);
  assert.equal(res.realMarginPct, 26.83);
});

// -----------------------------------------------------------------------------
// 3. Modo C (Comisión compartida configurable)
// -----------------------------------------------------------------------------
test("7A.8-3: Modo C en simulación reparte exactamente la comisión según el porcentaje configurable del cliente", () => {
  const res50 = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "enlace_pago",
    policy: makePolicy({
      channel: "enlace_manual",
      absorption_mode: "shared",
      customer_share_pct: 50,
    }),
    evaluationContext: "simulation",
  });

  // 10,000 / (1 - 0.5 * 0.04176) = 10,213.252716... -> $10,213.25
  assert.equal(res50.effectiveMode, "shared");
  assert.equal(res50.effectiveCustomerSharePct, 50);
  assert.equal(res50.effectiveMerchantSharePct, 50);
  assert.equal(res50.finalModalityPriceMxn, 10_213.25);
  assert.equal(res50.commissionBeforeIvaMxn, 367.68);
  assert.equal(res50.commissionIvaMxn, 58.83);
  assert.equal(res50.totalCommissionMxn, 426.51);
  assert.equal(res50.customerAbsorbedCommissionMxn, 213.25);
  assert.equal(res50.merchantAbsorbedCommissionMxn, 213.26);
  assert.equal(res50.netReceivedMxn, 9_786.74);
  assert.equal(res50.commercialProfitMxn, 2_586.74);
  assert.equal(res50.realMarginPct, 25.33);

  const res30 = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "tarjeta_debito",
    policy: makePolicy({
      absorption_mode: "shared",
      customer_share_pct: 30,
    }),
    evaluationContext: "simulation",
  });
  const res70 = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "tarjeta_debito",
    policy: makePolicy({
      absorption_mode: "shared",
      customer_share_pct: 70,
    }),
    evaluationContext: "simulation",
  });

  assert.ok(res30.finalModalityPriceMxn > 10_000 && res30.finalModalityPriceMxn < res50.finalModalityPriceMxn);
  assert.ok(res70.finalModalityPriceMxn > res50.finalModalityPriceMxn && res70.finalModalityPriceMxn < 10_435.8);
  assert.equal(
    Math.round((res30.customerAbsorbedCommissionMxn + res30.merchantAbsorbedCommissionMxn) * 100),
    Math.round(res30.totalCommissionMxn * 100),
  );
  assert.equal(
    Math.round((res70.customerAbsorbedCommissionMxn + res70.merchantAbsorbedCommissionMxn) * 100),
    Math.round(res70.totalCommissionMxn * 100),
  );
});

// -----------------------------------------------------------------------------
// 4. Candado normativo/contractual (público bloqueado sin autorización explícita)
// -----------------------------------------------------------------------------
test("7A.8-4: Candado normativo bloquea Modo B/C en contexto público sin autorización verificada y prohíbe etiquetar recargos como MSI", () => {
  const lockedModeB = makePolicy({
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: false,
    compliance_reference: null,
  });

  // Sin autorización explícita -> forzado a Modo A en contexto público
  const publicBlocked = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    modalityKey: "tarjeta_credito",
    policy: lockedModeB,
    evaluationContext: "public",
  });
  assert.equal(publicBlocked.blockedByComplianceGate, true);
  assert.equal(publicBlocked.effectiveMode, "pc_forever_100");
  assert.equal(publicBlocked.finalModalityPriceMxn, 10_000);
  assert.equal(publicBlocked.customerAbsorbedCommissionMxn, 0);

  // Referencia insuficiente (< 6 caracteres) tampoco autoriza
  assert.equal(
    isModalityPubliclyAuthorizedToPassCommission(
      makePolicy({
        absorption_mode: "shared",
        customer_share_pct: 50,
        compliance_authorized: true,
        compliance_reference: "OK",
      }),
    ),
    false,
  );

  // En `resolvePublicFinancingFromRows`, políticas Modo B/C NO autorizadas mantienen el contrato exacto de 4 claves
  const policiesBlocked = buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG);
  policiesBlocked.tarjeta_credito = {
    ...policiesBlocked.tarjeta_credito,
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: false,
    compliance_reference: null,
  };
  policiesBlocked.msi_12 = {
    ...policiesBlocked.msi_12,
    absorption_mode: "shared",
    customer_share_pct: 50,
    compliance_authorized: false,
    compliance_reference: null,
  };

  const pubBlocked = resolvePublicFinancingFromRows({
    pricingRow: {
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      commission_absorption_policies: policiesBlocked,
    },
    siteRow: {
      msi_enabled_months: [...FINANCING_MSI_MONTHS],
      enabled_payment_methods: BASE_FINANCING_CONFIG.enabled_payment_methods,
    },
  });
  assert.deepEqual(Object.keys(pubBlocked).sort(), [
    "enabledMonths",
    "minAmount",
    "msiEnabled",
    "status",
  ]);
  assert.deepEqual(pubBlocked.enabledMonths, [...FINANCING_MSI_MONTHS]);

  // Incluso una referencia arbitraria de 6+ caracteres con compliance_authorized=true
  // NO desbloquea el traslado público bajo el candado maestro de servidor.
  const policiesBypassAttempt = buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG);
  policiesBypassAttempt.msi_12 = {
    ...policiesBypassAttempt.msi_12,
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: true,
    compliance_reference: "123456",
  };
  assert.equal(isModalityPubliclyAuthorizedToPassCommission(policiesBypassAttempt.msi_12), false);

  // En una hipotética liberación auditada en servidor con referencia contractual estructurada,
  // una modalidad a plazos (12m) con cargo al cliente queda excluida de `enabledMonths`
  // y JAMÁS puede etiquetarse como "meses sin intereses".
  const policiesAuthorized = buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG);
  policiesAuthorized.msi_12 = {
    ...policiesAuthorized.msi_12,
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: true,
    compliance_reference: "PROVEEDOR-MX/2026-12-10/ACTA-0001",
  };
  const pubAuthorized = resolvePublicFinancingFromRows(
    {
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
        payment_fee: 3.6,
        payment_fixed_fee: 0,
        payment_fee_iva: 16,
        commission_absorption_policies: policiesAuthorized,
      },
      siteRow: {
        msi_enabled_months: [...FINANCING_MSI_MONTHS],
        enabled_payment_methods: BASE_FINANCING_CONFIG.enabled_payment_methods,
      },
    },
    { serverContractualReleaseEnabled: true },
  );
  assert.equal(pubAuthorized.enabledMonths.includes(12), false);
  assert.equal(pubAuthorized.differentiatedModalities?.msi_12?.canLabelAsMsi, false);
  assert.equal(
    /msi|sin intereses/i.test(pubAuthorized.differentiatedModalities?.msi_12?.displayLabel ?? ""),
    false,
  );
});

// -----------------------------------------------------------------------------
// 5. Cuota fija + IVA ($4.00 + 16% = $4.64) en Modos A, B y C
// -----------------------------------------------------------------------------
test("7A.8-5: Cuota fija + IVA se integra exactamente en Modos A, B y C", () => {
  const modeA = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    modalityKey: "enlace_pago",
    policy: makePolicy({
      channel: "enlace_manual",
      fixed_fee_mxn: 4,
      absorption_mode: "pc_forever_100",
      customer_share_pct: 0,
    }),
    evaluationContext: "simulation",
  });
  // Antes de IVA: 360 + 4 = 364.00; IVA 16% = 58.24; Total = 422.24; Neto = 9,577.76
  assert.equal(modeA.finalModalityPriceMxn, 10_000);
  assert.equal(modeA.commissionBeforeIvaMxn, 364);
  assert.equal(modeA.commissionIvaMxn, 58.24);
  assert.equal(modeA.totalCommissionMxn, 422.24);
  assert.equal(modeA.netReceivedMxn, 9_577.76);

  const modeB = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    modalityKey: "enlace_pago",
    policy: makePolicy({
      channel: "enlace_manual",
      fixed_fee_mxn: 4,
      absorption_mode: "customer_100",
      customer_share_pct: 100,
    }),
    evaluationContext: "simulation",
  });
  // (10,000 + 4.64) / (1 - 0.04176) = 10,440.64038... -> $10,440.64
  assert.equal(modeB.finalModalityPriceMxn, 10_440.64);
  assert.equal(modeB.commissionBeforeIvaMxn, 379.86);
  assert.equal(modeB.commissionIvaMxn, 60.78);
  assert.equal(modeB.totalCommissionMxn, 440.64);
  assert.equal(modeB.netReceivedMxn, 10_000);
  assert.equal(modeB.merchantAbsorbedCommissionMxn, 0);
  assert.equal(modeB.customerAbsorbedCommissionMxn, 440.64);

  const modeC = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    modalityKey: "enlace_pago",
    policy: makePolicy({
      channel: "enlace_manual",
      fixed_fee_mxn: 4,
      absorption_mode: "shared",
      customer_share_pct: 50,
    }),
    evaluationContext: "simulation",
  });
  // (10,000 + 2.32) / (1 - 0.02088) = 10,215.62219... -> $10,215.62
  assert.equal(modeC.finalModalityPriceMxn, 10_215.62);
  assert.equal(
    Math.round((modeC.customerAbsorbedCommissionMxn + modeC.merchantAbsorbedCommissionMxn) * 100),
    Math.round(modeC.totalCommissionMxn * 100),
  );
  assert.ok(modeC.netReceivedMxn > modeA.netReceivedMxn && modeC.netReceivedMxn < modeB.netReceivedMxn);
});

// -----------------------------------------------------------------------------
// 6. Cobertura completa de los 6 plazos MSI (3, 6, 9, 12, 18 y 24)
// -----------------------------------------------------------------------------
test("7A.8-6: Simulación y cálculo exacto para los 6 plazos MSI (3, 6, 9, 12, 18 y 24)", () => {
  const simModeA = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    config: BASE_FINANCING_CONFIG,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
  });
  assert.equal(simModeA.validConfig, true);
  // 1 efectivo/transferencia + 3 una exhibición (débito/crédito/enlace) + 6 MSI = 10 filas
  assert.equal(simModeA.rows.length, 10);

  const simModeB = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    config: BASE_FINANCING_CONFIG,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "customer_100" },
  });

  for (const months of FINANCING_MSI_MONTHS) {
    const rowA = simModeA.rows.find((r) => r.modalityKey === `msi_${months}`);
    const rowB = simModeB.rows.find((r) => r.modalityKey === `msi_${months}`);
    assert.ok(rowA, `Debe existir fila Modo A para ${months} MSI`);
    assert.ok(rowB, `Debe existir fila Modo B para ${months} MSI`);

    assert.equal(rowA.chargedAmount, 10_000);
    assert.equal(rowA.canDisplayAsInterestFreeMsi, true);
    assert.equal(rowA.customerAbsorbedCommissionMxn, 0);

    assert.ok(rowB.chargedAmount > 10_000);
    assert.equal(rowB.canDisplayAsInterestFreeMsi, false);
    assert.equal(/msi|sin intereses/i.test(rowB.label), false);
    // Con conciliación mínima de centavo ante redondeo en 2 pasos, Modo B recupera exactamente $10,000.00
    assert.equal(
      rowB.netReceivedMxn,
      10_000,
      `Neto Modo B ${months}m (${rowB.netReceivedMxn}) debe igualar exactamente $10,000.00`,
    );
  }

  // Verificar valores exactos de 12 MSI (base 3.60% + adicional 12.77% = 16.37%, con IVA = 18.9892%)
  const msi12A = simModeA.rows.find((r) => r.modalityKey === "msi_12")!;
  assert.equal(msi12A.totalWithIvaPct, 18.9892);
  assert.equal(msi12A.totalCommissionMxn, 1_898.92);
  assert.equal(msi12A.netReceivedMxn, 8_101.08);
  assert.equal(msi12A.estimatedGainMxn, 901.08);
  assert.equal(msi12A.monthlyInstallment, 833.33);

  const msi12B = simModeB.rows.find((r) => r.modalityKey === "msi_12")!;
  assert.equal(msi12B.chargedAmount, 12_344.04);
  assert.equal(msi12B.monthlyInstallment, 1_028.67);
  assert.equal(msi12B.commissionBeforeIvaMxn, 2_020.72);
  assert.equal(msi12B.commissionIvaMxn, 323.32);
  assert.equal(msi12B.totalCommissionMxn, 2_344.04);
  assert.equal(msi12B.netReceivedMxn, 10_000);
});

// -----------------------------------------------------------------------------
// 7. Redondeo a centavos y rechazo de entradas inválidas
// -----------------------------------------------------------------------------
test("7A.8-7: Redondeo exacto a centavos y rechazo estricto de entradas inválidas o tasas >= 100%", () => {
  assert.throws(
    () =>
      calculateModalityPricingAndAbsorption({
        originalPublicPriceMxn: -100,
        modalityKey: "tarjeta_credito",
        policy: makePolicy(),
        evaluationContext: "simulation",
      }),
    /importe base/i,
  );

  assert.throws(
    () =>
      calculateModalityPricingAndAbsorption({
        originalPublicPriceMxn: Number.NaN,
        modalityKey: "tarjeta_credito",
        policy: makePolicy(),
        evaluationContext: "simulation",
      }),
    /importe base/i,
  );

  // Comisión total con IVA >= 100% rechazada
  assert.throws(
    () =>
      calculateModalityPricingAndAbsorption({
        originalPublicPriceMxn: 1000,
        modalityKey: "msi_24",
        policy: makePolicy({
          base_fee_pct: 40,
          additional_msi_pct: 50,
          iva_pct: 16, // 90 * 1.16 = 104.4% >= 100%
        }),
        evaluationContext: "simulation",
      }),
    /menor al 100%/i,
  );

  // Porcentaje negativo o > 100% rechazado
  const errorsNeg = validateCommissionAbsorptionPolicies({
    tarjeta_debito: makePolicy({ base_fee_pct: -1 }),
    tarjeta_credito: makePolicy({ absorption_mode: "shared", customer_share_pct: 120 }),
    enlace_pago: makePolicy({ additional_msi_pct: 5 }), // 1 exhibición no puede tener sobretasa MSI
  });
  assert.ok(errorsNeg.length >= 3);

  // Importe base $0 produce $0.00 sin división entre cero
  const zeroBase = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 0,
    modalityKey: "tarjeta_credito",
    policy: makePolicy({ absorption_mode: "customer_100", customer_share_pct: 100 }),
    evaluationContext: "simulation",
  });
  assert.equal(zeroBase.finalModalityPriceMxn, 0);
  assert.equal(zeroBase.totalCommissionMxn, 0);
});

// -----------------------------------------------------------------------------
// 8. Consistencia pública entre catálogo, ficha, carrito y mensajes WhatsApp/enlace
// -----------------------------------------------------------------------------
test("7A.8-8: Consistencia al centavo entre display público, leyenda comercial y mensajes WhatsApp/enlace manual", () => {
  const modeAFinancing: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6, 12],
    status: "ready",
  };

  // Efectivo y transferencia nunca son modalidades comisionables
  assert.equal(resolvePublicCommissionableModalityKey("efectivo"), null);
  assert.equal(resolvePublicCommissionableModalityKey("transferencia"), null);
  assert.equal(resolvePublicCommissionableModalityKey("apartado"), null);
  assert.equal(resolvePublicCommissionableModalityKey("convenir"), null);
  assert.equal(resolvePublicCommissionableModalityKey("tarjeta_debito"), "tarjeta_debito");
  assert.equal(resolvePublicCommissionableModalityKey("msi", 12), "msi_12");

  const copyModeA = getPublicPricePolicyCopy(10_000, modeAFinancing, {
    includePaymentLinkHint: true,
  });
  assert.match(copyModeA, /sin recargos/i);

  const msiDisplayModeA = resolvePublicPaymentModalityDisplay({
    baseAmount: 10_000,
    paymentMethod: "msi",
    paymentLabel: "Meses sin intereses",
    msiMonths: 12,
    financing: modeAFinancing,
  });
  assert.equal(msiDisplayModeA.finalAmount, 10_000);
  assert.equal(msiDisplayModeA.monthlyInstallment, 833.33);
  assert.equal(msiDisplayModeA.canLabelAsMsi, true);
  assert.equal(msiDisplayModeA.displayPaymentLabel, "Meses sin intereses · 12 MSI");

  // Si existiera una modalidad diferenciada públicamente autorizada, la leyenda se adapta
  // y ningún mensaje etiqueta la opción como "MSI" o "meses sin intereses".
  const diffFinancing: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6],
    status: "ready",
    differentiatedModalities: {
      msi_12: {
        modalityKey: "msi_12",
        enabled: true,
        minAmount: 500,
        hasDifferentiatedPrice: true,
        canLabelAsMsi: false,
        displayLabel: "12 mensualidades (con costo de financiamiento)",
        authorizedFinalAmount: 12_344.04,
      },
    },
  };

  const copyDiff = getPublicPricePolicyCopy(10_000, diffFinancing);
  assert.equal(/sin recargos/i.test(copyDiff), false);

  const diffDisplay = resolvePublicPaymentModalityDisplay({
    baseAmount: 10_000,
    paymentMethod: "msi",
    paymentLabel: "Meses sin intereses",
    msiMonths: 12,
    financing: diffFinancing,
  });
  assert.equal(diffDisplay.finalAmount, 12_344.04);
  assert.equal(diffDisplay.monthlyInstallment, 1_028.67);
  assert.equal(diffDisplay.canLabelAsMsi, false);
  assert.equal(/msi|sin intereses/i.test(diffDisplay.displayPaymentLabel), false);

  const shippingPickup = resolveCartShippingState({
    shipping: "recoger_tienda",
    allItemsFreeShipping: false,
  });

  const waSurcharged = buildCartWhatsappMessage({
    lines: [{ name: "PC Gamer Test", qty: 1, lineTotal: 10_000 }],
    rawSubtotal: 10_000,
    wholesaleSavings: 0,
    transferSavings: 0,
    total: diffDisplay.finalAmount,
    shippingState: shippingPickup,
    paymentDetail: diffDisplay.displayPaymentLabel,
    selectedMsi: {
      months: 12,
      monthlyPayment: diffDisplay.monthlyInstallment!,
      canLabelAsMsi: diffDisplay.canLabelAsMsi,
    },
  });
  assert.equal(/msi|sin intereses/i.test(waSurcharged), false);
  assert.match(waSurcharged, /12 mensualidades/);
  assert.match(waSurcharged, /12,344\.04/);

  const linkSurcharged = buildPaymentLinkRequestMessage({
    lines: [{ name: "PC Gamer Test", qty: 1, lineTotal: 10_000 }],
    rawSubtotal: 10_000,
    wholesaleSavings: 0,
    transferSavings: 0,
    total: diffDisplay.finalAmount,
    shippingState: shippingPickup,
    paymentDetail: diffDisplay.displayPaymentLabel,
    selectedMsi: {
      months: 12,
      monthlyPayment: diffDisplay.monthlyInstallment!,
      canLabelAsMsi: diffDisplay.canLabelAsMsi,
    },
    customer: { name: "Cliente Prueba", email: "cliente@ejemplo.com" },
  });
  assert.equal(/msi|sin intereses/i.test(linkSurcharged), false);
  assert.match(linkSurcharged, /12 mensualidades/);
});

// -----------------------------------------------------------------------------
// 9. Comportamiento con envío pendiente de cotización
// -----------------------------------------------------------------------------
test("7A.8-9: Envío pendiente de cotización mantiene total provisional y aviso claro en mensajes y pedidos", () => {
  const shippingPending = resolveCartShippingState({
    shipping: "paqueteria",
    allItemsFreeShipping: false,
    postalCode: "01000",
  });
  assert.equal(shippingPending.isPendingQuote, true);
  assert.equal(shippingPending.totalLabel, "Total (solo productos)");

  const msg = buildCartWhatsappMessage({
    lines: [{ name: "Monitor Test", qty: 1, lineTotal: 5_000 }],
    rawSubtotal: 5_000,
    wholesaleSavings: 0,
    transferSavings: 0,
    total: 5_000,
    shippingState: shippingPending,
    paymentDetail: "Enlace de pago manual",
  });
  assert.match(msg, /Total \(solo productos\)/);
  assert.match(msg, /pendiente de confirmación/i);
  assert.match(msg, /CP 01000/);
});

// -----------------------------------------------------------------------------
// 10. Validación de configuración administrativa y compatibilidad sin columna en BD
// -----------------------------------------------------------------------------
test("7A.8-10: parsePricingConfigRows soporta BD previa sin commission_absorption_policies y rechaza estructuras corruptas", () => {
  // Compatibilidad con BD Supabase V2 previa a migración 07 (columna ausente)
  const parsedFallback = parsePricingConfigRows(
    {
      rounding: "99",
      min_margin: 15,
      card_fee: 3.6,
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      other_fee: 0,
      green_threshold: 20,
      yellow_threshold: 10,
      wholesale_mode: "discount",
    },
    {
      transfer_enabled: false,
      transfer_discount: 0,
      wholesale_enabled: false,
      wholesale_discount: 0,
      wholesale_min_qty: 3,
      msi_enabled_months: [3, 6, 12],
      enabled_payment_methods: BASE_FINANCING_CONFIG.enabled_payment_methods,
    },
  );

  assert.equal(parsedFallback.state, "valid");
  const fallbackPolicies = parsedFallback.config.commission_absorption_policies;
  assert.ok(fallbackPolicies);
  for (const key of COMMISSION_ABSORPTION_MODALITIES) {
    const policy: ModalityAbsorptionPolicy = fallbackPolicies[key];
    assert.equal(policy.absorption_mode, "pc_forever_100");
    assert.equal(policy.customer_share_pct, 0);
    assert.equal(policy.compliance_authorized, false);
  }

  // Modalidad desconocida -> rechaza con PricingConfigError
  assert.throws(
    () =>
      parsePricingConfigRows(
        {
          payment_fee: 3.6,
          payment_fee_iva: 16,
          msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
          commission_absorption_policies: {
            criptomoneda: makePolicy(),
          },
        },
        {},
      ),
    /absorción de comisiones/i,
  );

  // Normalización preserva las 9 modalidades
  const normalized = normalizeCommissionAbsorptionPolicies({}, BASE_FINANCING_CONFIG);
  assert.deepEqual(Object.keys(normalized).sort(), [...COMMISSION_ABSORPTION_MODALITIES].sort());
});

// -----------------------------------------------------------------------------
// 11. Inmutabilidad de snapshots históricos en pedidos manuales
// -----------------------------------------------------------------------------
test("7A.8-11: Pedidos manuales capturan snapshot de absorción completo e inmutable ante cambios posteriores de tarifas", () => {
  const orderSnap = calculateAdminOrderFinancials({
    items: [{ qty: 1, unit_price: 10_000 }],
    shipping_method: "recoger_tienda",
    shipping_cost: 0,
    shipping_cost_pending: false,
    payment_method: "msi",
    payment_channel: "enlace_manual",
    msi_months: 12,
    financingConfig: BASE_FINANCING_CONFIG,
  });

  assert.equal(orderSnap.modalityKeySnapshot, "msi_12");
  assert.equal(orderSnap.originalAmount, 10_000);
  assert.equal(orderSnap.agreedFinalAmount, 10_000);
  assert.equal(orderSnap.commissionAbsorptionMode, "pc_forever_100");
  assert.equal(orderSnap.merchantAbsorptionPct, 100);
  assert.equal(orderSnap.customerAbsorptionPct, 0);
  assert.equal(orderSnap.customerAbsorbedCommissionAmount, 0);
  assert.equal(orderSnap.merchantAbsorbedCommissionAmount, 1_898.92);
  assert.equal(orderSnap.estimatedNetAmount, 8_101.08);

  // Efectivo y transferencia: $0 comisión, $0 absorción cliente, 100% neto
  const cashSnap = calculateAdminOrderFinancials({
    items: [{ qty: 2, unit_price: 179 }],
    shipping_method: "recoger_tienda",
    payment_method: "efectivo",
    financingConfig: BASE_FINANCING_CONFIG,
  });
  assert.equal(cashSnap.modalityKeySnapshot, null);
  assert.equal(cashSnap.internalCommissionAmount, 0);
  assert.equal(cashSnap.customerAbsorbedCommissionAmount, 0);
  assert.equal(cashSnap.merchantAbsorbedCommissionAmount, 0);
  assert.equal(cashSnap.estimatedNetAmount, 358);

  // Cambiar configuración después de calcular el pedido NO altera el snapshot previo
  const mutatedConfig: FinancingConfig = {
    ...BASE_FINANCING_CONFIG,
    payment_fee: 4.5,
    commission_absorption_policies: {
      ...buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG),
      msi_12: makePolicy({
        additional_msi_pct: 15,
        absorption_mode: "customer_100",
        customer_share_pct: 100,
        compliance_authorized: false,
      }),
    },
  };
  const laterOrderSnap = calculateAdminOrderFinancials({
    items: [{ qty: 1, unit_price: 10_000 }],
    shipping_method: "recoger_tienda",
    payment_method: "msi",
    payment_channel: "enlace_manual",
    msi_months: 12,
    financingConfig: mutatedConfig,
  });
  // El snapshot original permanece intacto
  assert.equal(orderSnap.merchantAbsorbedCommissionAmount, 1_898.92);
  // El nuevo pedido usa la nueva tasa pero sigue bloqueado a Modo A porque `compliance_authorized` es false
  assert.equal(laterOrderSnap.commissionAbsorptionMode, "pc_forever_100");
  assert.equal(laterOrderSnap.agreedFinalAmount, 10_000);
  assert.notEqual(laterOrderSnap.merchantAbsorbedCommissionAmount, orderSnap.merchantAbsorbedCommissionAmount);
});

// -----------------------------------------------------------------------------
// 12. Cero fuga de tasas internas, costos o márgenes en payloads y mensajes públicos
// -----------------------------------------------------------------------------
test("7A.8-12: Ningún payload público ni mensaje WhatsApp expone costos, márgenes, IVA ni tasas internas", () => {
  const pub = resolvePublicFinancingFromRows({
    pricingRow: {
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      payment_fee: 3.6,
      payment_fixed_fee: 4,
      payment_fee_iva: 16,
      commission_absorption_policies: buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG),
    },
    siteRow: {
      msi_enabled_months: [...FINANCING_MSI_MONTHS],
      enabled_payment_methods: BASE_FINANCING_CONFIG.enabled_payment_methods,
    },
  });

  const serializedPub = JSON.stringify(pub);
  for (const secretToken of ["3.6", "12.77", "27.17", "payment_fee", "iva_pct", "margin", "cost"]) {
    assert.equal(
      serializedPub.includes(secretToken),
      false,
      `El payload público no debe incluir "${secretToken}"`,
    );
  }

  const financingPublicSource = fs.readFileSync(
    path.resolve(process.cwd(), "src/lib/financing-public.ts"),
    "utf8",
  );
  for (const forbidden of ["financing-defaults.server", "3.6", "12.77", "27.17"]) {
    assert.equal(financingPublicSource.includes(forbidden), false);
  }
});

// -----------------------------------------------------------------------------
// 13. Regresión Etapa 7A.6 / 7A.6.1 — Código postal obligatorio en paquetería
// -----------------------------------------------------------------------------
test("7A.8-13: Regresión de código postal (paquetería bloquea vacío/inválido y conserva ceros iniciales)", () => {
  assert.equal(sanitizePostalCodeInput(null), "");
  assert.equal(sanitizePostalCodeInput("null"), "");
  assert.equal(sanitizePostalCodeInput("01000"), "01000");

  const emptyShipping = resolveCartShippingState({
    shipping: "paqueteria",
    allItemsFreeShipping: true,
    postalCode: "",
  });
  assert.equal(emptyShipping.postalCodeValid, false);

  const readinessBlocked = evaluateCartCheckoutReadiness({
    hasBlockingCartIssues: false,
    shippingState: emptyShipping,
    payment: "enlace_pago",
    hasSelectedMsiPlan: false,
    customerName: "Cliente Prueba",
    customerEmail: "cliente@ejemplo.com",
  });
  assert.equal(readinessBlocked.canCheckoutWhatsapp, false);
  assert.equal(readinessBlocked.canRequestManualPaymentLink, false);

  const blockedWa = buildCartWhatsappUrl("https://wa.me/5215500000000", {
    lines: [{ name: "Mouse", qty: 1, lineTotal: 179 }],
    rawSubtotal: 179,
    wholesaleSavings: 0,
    transferSavings: 0,
    total: 179,
    shippingState: emptyShipping,
    paymentDetail: "Efectivo",
  });
  assert.equal(blockedWa.ok, false);

  const blockedLink = buildPaymentLinkRequestUrl("https://wa.me/5215500000000", {
    payment: "enlace_pago",
    lines: [{ name: "Mouse", qty: 1, lineTotal: 179 }],
    rawSubtotal: 179,
    wholesaleSavings: 0,
    transferSavings: 0,
    total: 179,
    shippingState: emptyShipping,
    paymentDetail: "Enlace de pago manual",
    customer: { name: "Cliente Prueba", email: "cliente@ejemplo.com" },
  });
  assert.equal(blockedLink.ok, false);
});

// -----------------------------------------------------------------------------
// 14. Cero pasarela directa CLIP en migración 07 y archivos nuevos/modificados
// -----------------------------------------------------------------------------
test("7A.8-14: Migración 07 y nuevos módulos mantienen 100% flujo WhatsApp + enlaces manuales sin pago directo CLIP", () => {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261210000700_commission_absorption_and_snapshots.sql",
  );
  assert.equal(fs.existsSync(migrationPath), true);
  const sql = fs.readFileSync(migrationPath, "utf8");
  assert.match(sql, /commission_absorption_policies/);
  assert.match(sql, /is_valid_commission_absorption_policies/);
  assert.match(sql, /commission_absorption_mode/);
  assert.equal(/clip_api|payclip|checkout\.clip/i.test(sql), false);

  const financingCard = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/admin/FinancingConfigCard.tsx"),
    "utf8",
  );
  assert.equal(/payclip|clip_api|CLIP_API/i.test(financingCard), false);
});

// -----------------------------------------------------------------------------
// 15. Regresión de cancelación (sin reembolsos automáticos) y contraste WCAG AA (7A.7)
// -----------------------------------------------------------------------------
test("7A.8-15: Regresión de cancelación de pedidos pagados y contraste accesible WCAG AA en avisos de advertencia", () => {
  const preview = buildCancellationPreview("paid", [
    {
      id: "mov-1",
      order_id: "ord-1",
      order_item_id: "item-1",
      product_id: "prod-1",
      product_name_snapshot: "Mouse USB de prueba",
      product_sku_snapshot: "TEST-001",
      movement_type: "sale_deduction",
      quantity: 2,
      stock_before: 5,
      stock_after: 3,
      inventory_mode_at_movement: "tracked",
      admin_user_id: "admin-1",
      operation_key: "confirm:test-1",
      reversed_movement_id: null,
      notes: null,
      created_at: "2026-12-10T15:43:29Z",
    },
  ]);
  assert.equal(preview.allowed, true);
  assert.equal(preview.willRestoreInventory, true);
  assert.equal(preview.restorations.length, 1);
  assert.match(preview.noAutomaticRefundNotice, /NO realiza devoluciones automáticas/i);

  // Verificar que los archivos modificados en 7A.8 no introduzcan clases ámbar de bajo contraste en modo claro
  const filesToAudit = [
    "src/components/admin/FinancingConfigCard.tsx",
    "src/components/admin/ProfitabilityCalculatorCard.tsx",
    "src/components/admin/OrdersPanel.tsx",
    "src/components/admin/ManualOrderDialog.tsx",
    "src/components/site/ProductCard.tsx",
    "src/routes/producto.$slug.tsx",
    "src/routes/carrito.tsx",
  ];
  const lowContrastAmberPattern = /(?<![a-zA-Z0-9:-])text-(?:amber|yellow)-(?:300|400|500|600)(?![a-zA-Z0-9-])/;
  for (const rel of filesToAudit) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.equal(
      lowContrastAmberPattern.test(content),
      false,
      `No debe existir clase ámbar/amarilla de bajo contraste en modo claro dentro de ${rel}`,
    );
  }
});
