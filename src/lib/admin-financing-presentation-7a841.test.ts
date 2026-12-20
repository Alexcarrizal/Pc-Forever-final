import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  APPROXIMATE_INSTALLMENTS_COLUMN_LABEL,
  APPROXIMATE_INSTALLMENTS_NOTICE,
  formatProfitabilityMarginDisplay,
  formatTariffReferenceForInput,
  normalizeTariffReferenceForStorage,
  resolveModalityRowStatusPresentation,
  sanitizeTariffReferenceOnChange,
  TARIFF_REFERENCE_PLACEHOLDER,
} from "./admin-financing-presentation";
import {
  buildDefaultCommissionAbsorptionPolicies,
  calculateProfitabilitySimulation,
  type FinancingConfig,
} from "./financing";
import { resolvePublicFinancingFromRows } from "./financing.server";
import { getEligiblePublicMsiOptions, type PublicFinancingOptions } from "./financing-public";
import { parsePricingConfigRows } from "./pricing-admin.server";

const BASE_FINANCING_CONFIG: FinancingConfig = {
  payment_fee: 3.6,
  payment_fixed_fee: 0,
  payment_fee_iva: 16,
  msi_enabled: true,
  msi_min_amount: 500,
  msi_rates: {
    "3": 4.5,
    "6": 7.5,
    "9": 10.5,
    "12": 12.5,
    "18": 17.5,
    "24": 22.5,
  },
  msi_enabled_months: [3, 6, 9, 12, 18, 24],
  payment_channel_rates: {},
  financing_tariff_reference: null,
  financing_tariff_updated_at: null,
};

// -----------------------------------------------------------------------------
// 1. Referencia tarifaria: nulas, vacías, literales "null"/"undefined" y válidas
// -----------------------------------------------------------------------------

test("7A.8.4.1-1: Referencia tarifaria vacía para null, undefined, espacios y literales 'null'/'undefined'", () => {
  const emptyInputs: unknown[] = [
    null,
    undefined,
    "",
    "   ",
    "null",
    "NULL",
    "  null  ",
    "undefined",
    "Undefined",
    "  UNDEFINED ",
  ];

  for (const raw of emptyInputs) {
    assert.equal(
      formatTariffReferenceForInput(raw),
      "",
      `formatTariffReferenceForInput(${JSON.stringify(raw)}) debe mostrar cadena vacía`,
    );
    assert.equal(
      normalizeTariffReferenceForStorage(raw),
      null,
      `normalizeTariffReferenceForStorage(${JSON.stringify(raw)}) debe guardar null`,
    );
  }

  assert.equal(sanitizeTariffReferenceOnChange(""), null);
  assert.equal(sanitizeTariffReferenceOnChange("null"), null);
  assert.equal(sanitizeTariffReferenceOnChange("undefined"), null);
});

test("7A.8.4.1-2: Capturar, editar, guardar y eliminar referencia tarifaria válida sin exponerla al público", () => {
  // Captura inicial conservando espacios mientras el admin escribe
  const typing = sanitizeTariffReferenceOnChange("Tarifa vigente 2026 ");
  assert.equal(typing, "Tarifa vigente 2026 ");
  assert.equal(formatTariffReferenceForInput(typing), "Tarifa vigente 2026 ");

  // Guardado normalizado
  const saved = normalizeTariffReferenceForStorage(typing);
  assert.equal(saved, "Tarifa vigente 2026");

  // Edición válida (incluso si contiene "null" como parte de una frase real)
  const edited = normalizeTariffReferenceForStorage("Contrato null-modem verificado");
  assert.equal(edited, "Contrato null-modem verificado");
  assert.equal(formatTariffReferenceForInput(edited), "Contrato null-modem verificado");

  // Eliminación (vaciar campo)
  const cleared = sanitizeTariffReferenceOnChange("");
  assert.equal(cleared, null);
  assert.equal(formatTariffReferenceForInput(cleared), "");
  assert.equal(normalizeTariffReferenceForStorage(cleared), null);

  // Lectura desde servidor: literal "null" en BD se normaliza a null sin tocar la BD
  const parsedNullLiteral = parsePricingConfigRows(
    { financing_tariff_reference: "null" },
    null,
  );
  assert.equal(parsedNullLiteral.config.financing_tariff_reference, null);

  const parsedUndefinedLiteral = parsePricingConfigRows(
    { financing_tariff_reference: "undefined" },
    null,
  );
  assert.equal(parsedUndefinedLiteral.config.financing_tariff_reference, null);

  const parsedValid = parsePricingConfigRows(
    { financing_tariff_reference: "  Tarifa contrato Q4  " },
    null,
  );
  assert.equal(parsedValid.config.financing_tariff_reference, "Tarifa contrato Q4");

  // La referencia tarifaria permanece estrictamente administrativa (nunca en payload público)
  const publicPayload = resolvePublicFinancingFromRows({
    pricingRow: {
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: BASE_FINANCING_CONFIG.msi_rates,
      payment_channel_rates: {},
    },
    siteRow: { msi_enabled_months: [3, 6, 9, 12, 18, 24] },
  });
  assert.equal("financing_tariff_reference" in publicPayload, false);
});

// -----------------------------------------------------------------------------
// 2. Mensualidades aproximadas y conservación exacta del importe total ($10,000.00)
// -----------------------------------------------------------------------------

test("7A.8.4.1-3: Mensualidades aproximadas para $10,000.00 y conservación exacta del importe total", () => {
  const sim = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    lowMarginThresholdPct: 10,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
    config: BASE_FINANCING_CONFIG,
  });

  const expectedByMonths: Record<number, number> = {
    3: 3333.33,
    6: 1666.67,
    9: 1111.11,
    12: 833.33,
    18: 555.56,
    24: 416.67,
  };

  for (const [monthsStr, expectedMonthly] of Object.entries(expectedByMonths)) {
    const months = Number(monthsStr);
    const row = sim.rows.find((r) => r.msiMonths === months);
    assert.ok(row, `Debe existir fila para ${months} MSI`);
    assert.equal(
      row.monthlyInstallment,
      expectedMonthly,
      `Mensualidad aprox. esperada para ${months} MSI en $10,000.00`,
    );
    // Jamás recalcular el total como monthlyInstallment * months
    assert.equal(
      row.chargedAmount,
      10_000,
      `El importe total en ${months} MSI debe conservarse exacto en $10,000.00`,
    );
    assert.equal(row.originalPublicPriceMxn, 10_000);
  }

  assert.equal(APPROXIMATE_INSTALLMENTS_COLUMN_LABEL, "Mensualidad aprox.");
  assert.equal(
    APPROXIMATE_INSTALLMENTS_NOTICE,
    "Las mensualidades mostradas son aproximadas. Debido al redondeo a dos decimales, pueden existir diferencias de centavos. La distribución definitiva de los pagos dependerá del proveedor de pago. El importe total de la operación no se modifica.",
  );
});

// -----------------------------------------------------------------------------
// 3. Elegibilidad por importe mínimo ($500.00): $499.99, $500.00 y $500.01
// -----------------------------------------------------------------------------

test("7A.8.4.1-4: Modalidades MSI no elegibles priorizan 'No elegible' e identifican cálculos hipotéticos ($499.99 vs $500.00 vs $500.01)", () => {
  const policies = buildDefaultCommissionAbsorptionPolicies(BASE_FINANCING_CONFIG);
  const cfgWithPolicies: FinancingConfig = {
    ...BASE_FINANCING_CONFIG,
    commission_absorption_policies: policies,
  };

  // Caso A: $499.99 -> NO elegible en todos los plazos MSI, aunque sea rentable hipotéticamente
  const simBelow = calculateProfitabilitySimulation({
    salePrice: 499.99,
    commercialCost: 100, // Muy rentable hipotéticamente
    lowMarginThresholdPct: 10,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
    config: cfgWithPolicies,
  });

  const msiBelowRows = simBelow.rows.filter((r) => r.msiMonths != null);
  assert.equal(msiBelowRows.length, 6);
  for (const row of msiBelowRows) {
    assert.equal(row.meetsMsiMinimum, false, `${row.label} con $499.99 debe ser no elegible`);
    // Cálculos hipotéticos siguen disponibles para análisis administrativo
    assert.ok(row.estimatedGainMxn > 0);
    assert.equal(row.alertLevel, "positive");

    const status = resolveModalityRowStatusPresentation({
      row,
      globalMsiMinAmount: 500,
      absorptionPolicies: policies,
    });
    assert.equal(status.isEligibleByMinimum, false);
    assert.equal(status.primaryKind, "not_eligible");
    assert.equal(status.primaryLabel, "No elegible");
    assert.equal(status.requiredMinAmountMxn, 500);
    assert.equal(status.hypotheticalEstimateLabel, "Estimación: Saludable");
  }

  // Modalidades sin mínimo MSI (Efectivo, Débito, Crédito, Enlace) permanecen elegibles
  const nonMsiBelow = simBelow.rows.filter((r) => r.msiMonths == null);
  for (const row of nonMsiBelow) {
    const status = resolveModalityRowStatusPresentation({
      row,
      globalMsiMinAmount: 500,
      absorptionPolicies: policies,
    });
    assert.equal(status.isEligibleByMinimum, true);
    assert.notEqual(status.primaryKind, "not_eligible");
  }

  // Caso B: $500.00 exactos -> ELEGIBLE
  const simExact = calculateProfitabilitySimulation({
    salePrice: 500.0,
    commercialCost: 100,
    lowMarginThresholdPct: 10,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
    config: cfgWithPolicies,
  });
  for (const row of simExact.rows.filter((r) => r.msiMonths != null)) {
    assert.equal(row.meetsMsiMinimum, true, `${row.label} con $500.00 debe ser elegible`);
    const status = resolveModalityRowStatusPresentation({
      row,
      globalMsiMinAmount: 500,
      absorptionPolicies: policies,
    });
    assert.equal(status.isEligibleByMinimum, true);
    assert.equal(status.primaryKind, "positive");
    assert.equal(status.primaryLabel, "Saludable");
    assert.equal(status.hypotheticalEstimateLabel, null);
  }

  // Caso C: $500.01 -> ELEGIBLE
  const simAbove = calculateProfitabilitySimulation({
    salePrice: 500.01,
    commercialCost: 100,
    lowMarginThresholdPct: 10,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
    config: cfgWithPolicies,
  });
  for (const row of simAbove.rows.filter((r) => r.msiMonths != null)) {
    assert.equal(row.meetsMsiMinimum, true, `${row.label} con $500.01 debe ser elegible`);
    const status = resolveModalityRowStatusPresentation({
      row,
      globalMsiMinAmount: 500,
      absorptionPolicies: policies,
    });
    assert.equal(status.isEligibleByMinimum, true);
    assert.notEqual(status.primaryKind, "not_eligible");
  }

  // Reglas públicas de elegibilidad intactas para $499.99, $500.00 y $500.01
  const publicOpt: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6, 9, 12, 18, 24],
    status: "ready",
  };
  assert.equal(getEligiblePublicMsiOptions(499.99, publicOpt).length, 0);
  assert.equal(getEligiblePublicMsiOptions(500.0, publicOpt).length, 6);
  assert.equal(getEligiblePublicMsiOptions(500.01, publicOpt).length, 6);
});

// -----------------------------------------------------------------------------
// 4. Precisión visual de márgenes cercanos a cero ($7,200 costo, 4.176% comisión)
// -----------------------------------------------------------------------------

test("7A.8.4.1-5: Márgenes cercanos a cero con costo $7,200.00 y comisión efectiva 4.176% ($7,513.77 / .78 / .79)", () => {
  const runCase = (salePrice: number) => {
    const sim = calculateProfitabilitySimulation({
      salePrice,
      commercialCost: 7_200,
      lowMarginThresholdPct: 10,
      includeSplitModalities: true,
      absorptionSimulation: { mode: "pc_forever_100" },
      config: BASE_FINANCING_CONFIG,
    });
    const row = sim.rows.find((r) => r.modalityKey === "tarjeta_credito");
    assert.ok(row, "Debe existir fila de tarjeta de crédito");
    assert.equal(row.totalWithIvaPct, 4.176);
    return row;
  };

  // Precio $7,513.77 -> pérdida exacta de -$0.01 (NO debe mostrarse como 0.00%)
  const lossRow = runCase(7513.77);
  assert.equal(lossRow.estimatedGainMxn, -0.01);
  assert.equal(lossRow.alertLevel, "loss");
  const lossMargin = formatProfitabilityMarginDisplay({
    estimatedGainMxn: lossRow.estimatedGainMxn,
    chargedAmount: lossRow.chargedAmount,
    netMarginOnSalePct: lossRow.netMarginOnSalePct,
  });
  assert.equal(lossMargin.label, "Negativo, inferior a 0.01%");
  assert.equal(lossMargin.sign, "negative");
  assert.equal(lossMargin.isSubCentPercent, true);

  // Precio $7,513.78 -> equilibrio exacto de $0.00 (mantiene 0.00%)
  const breakEvenRow = runCase(7513.78);
  assert.equal(breakEvenRow.estimatedGainMxn, 0);
  assert.equal(breakEvenRow.alertLevel, "break_even");
  const breakEvenMargin = formatProfitabilityMarginDisplay({
    estimatedGainMxn: breakEvenRow.estimatedGainMxn,
    chargedAmount: breakEvenRow.chargedAmount,
    netMarginOnSalePct: breakEvenRow.netMarginOnSalePct,
  });
  assert.equal(breakEvenMargin.label, "0.00%");
  assert.equal(breakEvenMargin.sign, "zero");
  assert.equal(breakEvenMargin.isSubCentPercent, false);

  // Precio $7,513.79 -> ganancia exacta de +$0.01 y margen bajo (NO debe mostrarse como 0.00%)
  const lowMarginRow = runCase(7513.79);
  assert.equal(lowMarginRow.estimatedGainMxn, 0.01);
  assert.equal(lowMarginRow.alertLevel, "low_margin");
  const lowMarginDisplay = formatProfitabilityMarginDisplay({
    estimatedGainMxn: lowMarginRow.estimatedGainMxn,
    chargedAmount: lowMarginRow.chargedAmount,
    netMarginOnSalePct: lowMarginRow.netMarginOnSalePct,
  });
  assert.equal(lowMarginDisplay.label, "Positivo, inferior a 0.01%");
  assert.equal(lowMarginDisplay.sign, "positive");
  assert.equal(lowMarginDisplay.isSubCentPercent, true);

  // Frontera exacta de ±0.01% ($0.01 sobre $100.00) se muestra como porcentaje normal
  const exactNegBoundary = formatProfitabilityMarginDisplay({
    estimatedGainMxn: -0.01,
    chargedAmount: 100,
    netMarginOnSalePct: -0.01,
  });
  assert.equal(exactNegBoundary.label, "-0.01%");
  assert.equal(exactNegBoundary.isSubCentPercent, false);

  const exactPosBoundary = formatProfitabilityMarginDisplay({
    estimatedGainMxn: 0.01,
    chargedAmount: 100,
    netMarginOnSalePct: 0.01,
  });
  assert.equal(exactPosBoundary.label, "0.01%");
  assert.equal(exactPosBoundary.isSubCentPercent, false);
});

// -----------------------------------------------------------------------------
// 5. Compatibilidad con Modos A, B y C sin alterar fórmulas existentes
// -----------------------------------------------------------------------------

test("7A.8.4.1-6: Modos A, B y C conservan fórmulas exactas y coherencia con presentación", () => {
  const simA = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "pc_forever_100" },
    config: BASE_FINANCING_CONFIG,
  });
  const simB = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "customer_100" },
    config: BASE_FINANCING_CONFIG,
  });
  const simC = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "shared", customerSharePct: 50 },
    config: BASE_FINANCING_CONFIG,
  });

  const msi12A = simA.rows.find((r) => r.modalityKey === "msi_12");
  const msi12B = simB.rows.find((r) => r.modalityKey === "msi_12");
  const msi12C = simC.rows.find((r) => r.modalityKey === "msi_12");
  assert.ok(msi12A && msi12B && msi12C);

  // Modo A: cliente paga $10,000 exactos, 0 comisión cliente, se puede etiquetar como MSI
  assert.equal(msi12A.chargedAmount, 10_000);
  assert.equal(msi12A.customerAbsorbedCommissionMxn, 0);
  assert.equal(msi12A.canDisplayAsInterestFreeMsi, true);

  // Modo B: neto recibido >= $10,000, no se etiqueta como MSI
  assert.ok(msi12B.chargedAmount > 10_000);
  assert.ok(msi12B.netReceivedMxn >= 10_000);
  assert.equal(msi12B.canDisplayAsInterestFreeMsi, false);

  // Modo C (50/50): precio intermedio entre A y B, ambos absorben parte de la comisión
  assert.ok(msi12C.chargedAmount > msi12A.chargedAmount);
  assert.ok(msi12C.chargedAmount < msi12B.chargedAmount);
  assert.ok(msi12C.customerAbsorbedCommissionMxn > 0);
  assert.ok(msi12C.merchantAbsorbedCommissionMxn > 0);
  assert.equal(msi12C.canDisplayAsInterestFreeMsi, false);
});

// -----------------------------------------------------------------------------
// 6. Auditoría estática de UI y accesibilidad en los componentes administrativos
// -----------------------------------------------------------------------------

test("7A.8.4.1-7: Componentes administrativos integran placeholder, nota, etiquetas accesibles y contraste claro/oscuro", () => {
  const financingCard = readFileSync("src/components/admin/FinancingConfigCard.tsx", "utf8");
  const calcCard = readFileSync("src/components/admin/ProfitabilityCalculatorCard.tsx", "utf8");

  // 1. Campo de referencia tarifaria
  assert.equal(TARIFF_REFERENCE_PLACEHOLDER, "Ej. Tarifa vigente del proveedor de pagos");
  assert.match(financingCard, /placeholder=\{TARIFF_REFERENCE_PLACEHOLDER\}/);
  assert.match(financingCard, /value=\{formatTariffReferenceForInput\(cfg\.financing_tariff_reference\)\}/);
  assert.match(financingCard, /sanitizeTariffReferenceOnChange/);
  assert.match(financingCard, /normalizeTariffReferenceForStorage/);

  // 2. Mensualidad aproximada y nota visible
  assert.match(calcCard, /APPROXIMATE_INSTALLMENTS_COLUMN_LABEL/);
  assert.match(calcCard, /APPROXIMATE_INSTALLMENTS_NOTICE/);

  // 3. Prioridad visual «No elegible» e importe mínimo
  assert.match(calcCard, /resolveModalityRowStatusPresentation/);
  assert.match(calcCard, /status\.primaryKind === "not_eligible"/);
  assert.match(calcCard, /Mínimo \{mxn\.format\(status\.requiredMinAmountMxn\)\}/);

  // 4. Precisión de márgenes cercanos a cero
  assert.match(calcCard, /formatProfitabilityMarginDisplay/);
  assert.match(calcCard, /aria-label=\{marginDisplay\.ariaLabel\}/);

  // 5. Accesibilidad: iconos + texto (no solo color), modo oscuro y scroll horizontal con foco
  assert.match(calcCard, /<Ban\b/);
  assert.match(calcCard, /<CheckCircle2\b/);
  assert.match(calcCard, /<AlertTriangle\b/);
  assert.match(calcCard, /<Scale\b/);
  assert.match(calcCard, /<XCircle\b/);
  assert.match(calcCard, /dark:bg-slate-800/);
  assert.match(calcCard, /dark:text-emerald-200/);
  assert.match(calcCard, /overflow-x-auto/);
  assert.match(calcCard, /tabIndex=\{0\}/);
});
