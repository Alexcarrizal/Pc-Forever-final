import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  COMMISSION_ABSORPTION_MODALITIES,
  COMMISSION_ABSORPTION_MODALITY_META,
  FINANCING_MSI_MONTHS,
  buildDefaultCommissionAbsorptionPolicies,
  calculateInternalCommission,
  calculateProfitabilitySimulation,
  resolveEffectiveModalityCommissionRates,
  type CommissionAbsorptionModalityKey,
  type FinancingConfig,
  type FinancingMsiMonths,
  type ModalityAbsorptionPolicy,
} from "@/lib/financing";
import { DEFAULT_MSI_ADDITIONAL_RATES } from "@/lib/financing-defaults.server";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";
import type { OrderPaymentMethod } from "@/lib/order-state";
import {
  calculateAdminOrderFinancials,
  validateMsiSelectionForOrder,
} from "@/lib/orders-admin.shared";

const ROOT = process.cwd();
const MIGRATION_07_PATH = path.join(
  ROOT,
  "supabase",
  "migrations",
  "20261210000700_commission_absorption_and_snapshots.sql",
);
const PRE_VERIFY_07_PATH = path.join(
  ROOT,
  "docs",
  "etapa-7a81",
  "01-verificacion-previa-migracion-07.sql",
);
const POST_VERIFY_07_PATH = path.join(
  ROOT,
  "docs",
  "etapa-7a81",
  "02-verificacion-posterior-migracion-07.sql",
);

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

const BASE_CONFIG: FinancingConfig = {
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

function orderParamsForModality(modality: CommissionAbsorptionModalityKey): {
  payment_method: OrderPaymentMethod;
  msi_months: FinancingMsiMonths | null;
  payment_channel: "terminal_fisica" | "enlace_manual";
} {
  const meta = COMMISSION_ABSORPTION_MODALITY_META[modality];
  if (meta.msiMonths !== null) {
    return {
      payment_method: "msi",
      msi_months: meta.msiMonths,
      payment_channel: meta.defaultChannel,
    };
  }
  return {
    payment_method: modality as OrderPaymentMethod,
    msi_months: null,
    payment_channel: meta.defaultChannel,
  };
}

// -----------------------------------------------------------------------------
// 1. Integración real de tasas por modalidad en las 9 modalidades y 6 plazos MSI
// -----------------------------------------------------------------------------
test("7A.8.1.1-1: Modificar una tasa en commission_absorption_policies actualiza exactamente pedidos y simulador en las 9 modalidades sin alterar tarifas generales", () => {
  const customRatesByModality: Record<
    CommissionAbsorptionModalityKey,
    { base: number; msi: number; fixed: number; iva: number }
  > = {
    tarjeta_debito: { base: 2.45, msi: 0, fixed: 1.5, iva: 16 },
    tarjeta_credito: { base: 3.15, msi: 0, fixed: 2.25, iva: 16 },
    enlace_pago: { base: 4.1, msi: 0, fixed: 4.0, iva: 16 },
    msi_3: { base: 3.85, msi: 5.1, fixed: 2.0, iva: 16 },
    msi_6: { base: 3.9, msi: 8.2, fixed: 2.5, iva: 16 },
    msi_9: { base: 3.95, msi: 10.75, fixed: 3.0, iva: 16 },
    msi_12: { base: 4.05, msi: 13.4, fixed: 3.5, iva: 16 },
    msi_18: { base: 4.15, msi: 18.8, fixed: 4.0, iva: 16 },
    msi_24: { base: 4.25, msi: 25.1, fixed: 5.0, iva: 16 },
  };

  for (const modality of COMMISSION_ABSORPTION_MODALITIES) {
    const custom = customRatesByModality[modality];
    const policies = buildDefaultCommissionAbsorptionPolicies(BASE_CONFIG);
    policies[modality] = {
      ...policies[modality],
      base_fee_pct: custom.base,
      additional_msi_pct: custom.msi,
      fixed_fee_mxn: custom.fixed,
      iva_pct: custom.iva,
    };

    const configWithPolicy: FinancingConfig = {
      ...BASE_CONFIG,
      // Tarifas generales permanecen intactas (3.6%, $0, 16%, DEFAULT_MSI_ADDITIONAL_RATES)
      commission_absorption_policies: policies,
    };

    const { payment_method, msi_months, payment_channel } = orderParamsForModality(modality);

    // 1) Pedido manual antes vs después del cambio de política de modalidad
    const orderBefore = calculateAdminOrderFinancials({
      items: [{ qty: 1, unit_price: 10_000 }],
      shipping_method: "recoger_tienda",
      payment_method,
      payment_channel,
      msi_months,
      financingConfig: BASE_CONFIG,
    });

    const orderAfter = calculateAdminOrderFinancials({
      items: [{ qty: 1, unit_price: 10_000 }],
      shipping_method: "recoger_tienda",
      payment_method,
      payment_channel,
      msi_months,
      financingConfig: configWithPolicy,
    });

    // 2) Simulador administrativo (modo desglosado en Modo A)
    const simAfter = calculateProfitabilitySimulation({
      salePrice: 10_000,
      commercialCost: 7_000,
      config: configWithPolicy,
      includeSplitModalities: true,
      absorptionSimulation: { mode: "pc_forever_100" },
    });
    const simRow = simAfter.rows.find((r) => r.modalityKey === modality);
    assert.ok(simRow, `Debe existir fila de simulador para ${modality}`);

    // 3) Referencia exacta de la fórmula aditiva en 2 pasos (idéntica a SQL)
    const expectedComm = calculateInternalCommission({
      saleAmount: 10_000,
      msiMonths: msi_months,
      payment_fee: custom.base,
      payment_fixed_fee: custom.fixed,
      payment_fee_iva: custom.iva,
      msi_rates: {
        "3": 0,
        "6": 0,
        "9": 0,
        "12": 0,
        "18": 0,
        "24": 0,
        ...(msi_months != null ? { [String(msi_months)]: custom.msi } : {}),
      },
    });

    // Confirmar que el cambio en commission_absorption_policies SÍ modificó la comisión del pedido
    assert.notEqual(
      orderAfter.internalCommissionAmount,
      orderBefore.internalCommissionAmount,
      `Cambiar la política de ${modality} debe cambiar la comisión calculada del pedido`,
    );

    // Coherencia exacta centavo a centavo: pedido === simulador === fórmula SQL
    assert.equal(orderAfter.modalityKeySnapshot, modality);
    assert.equal(orderAfter.internalCommission?.baseFeePct, custom.base);
    assert.equal(orderAfter.internalCommission?.additionalMsiPct, custom.msi);
    assert.equal(orderAfter.internalCommission?.fixedFeeAmount, custom.fixed);
    assert.equal(orderAfter.internalCommission?.ivaPct, custom.iva);
    assert.equal(orderAfter.internalCommissionAmount, expectedComm.totalFeeAmount);
    assert.equal(orderAfter.estimatedNetAmount, expectedComm.estimatedNetAmount);

    assert.equal(simRow.baseFeePct, custom.base);
    assert.equal(simRow.additionalMsiPct, custom.msi);
    assert.equal(simRow.fixedFeeMxn, custom.fixed);
    assert.equal(simRow.ivaPct, custom.iva);
    assert.equal(simRow.totalCommissionMxn, orderAfter.internalCommissionAmount);
    assert.equal(simRow.netReceivedMxn, orderAfter.estimatedNetAmount);

    // Candado contractual Modo A vigente: cliente paga exactamente $10,000.00 sin recargos
    assert.equal(orderAfter.originalAmount, 10_000);
    assert.equal(orderAfter.agreedFinalAmount, 10_000);
    assert.equal(orderAfter.commissionAbsorptionMode, "pc_forever_100");
    assert.equal(orderAfter.customerAbsorbedCommissionAmount, 0);
    assert.equal(orderAfter.merchantAbsorbedCommissionAmount, expectedComm.totalFeeAmount);
  }
});

// -----------------------------------------------------------------------------
// 2. Compatibilidad retroactiva (sin política registrada y con overrides de canal)
// -----------------------------------------------------------------------------
test("7A.8.1.1-2: Compatibilidad retroactiva con {} / políticas ausentes y overrides explícitos de payment_channel_rates", () => {
  // Caso A: sin `commission_absorption_policies` -> recurre a tarifas generales
  const resolvedGeneral = resolveEffectiveModalityCommissionRates({
    modalityKey: "msi_12",
    paymentChannel: "terminal_fisica",
    config: BASE_CONFIG,
  });
  assert.equal(resolvedGeneral.source, "general_config");
  assert.equal(resolvedGeneral.baseFeePct, 3.6);
  assert.equal(resolvedGeneral.additionalMsiPct, DEFAULT_MSI_ADDITIONAL_RATES["12"]);
  assert.equal(resolvedGeneral.fixedFeeMxn, 0);
  assert.equal(resolvedGeneral.ivaPct, 16);

  // Caso B: `commission_absorption_policies` vacío + override en `payment_channel_rates.enlace_manual`
  const configChannelOverride: FinancingConfig = {
    ...BASE_CONFIG,
    payment_channel_rates: {
      enlace_manual: {
        payment_fee: 4.0,
        payment_fixed_fee: 4.5,
        msi_rates: { "12": 13.25 },
      },
    },
  };
  const resolvedChannel = resolveEffectiveModalityCommissionRates({
    modalityKey: "msi_12",
    paymentChannel: "enlace_manual",
    config: configChannelOverride,
  });
  assert.equal(resolvedChannel.source, "channel_override");
  assert.equal(resolvedChannel.baseFeePct, 4.0);
  assert.equal(resolvedChannel.additionalMsiPct, 13.25);
  assert.equal(resolvedChannel.fixedFeeMxn, 4.5);

  // Caso C: política explícita en `msi_12` con canal `terminal_fisica` + pedido en `enlace_manual`
  // sin override de canal -> aplica la política de `msi_12`
  const msi12Policy: ModalityAbsorptionPolicy = {
    enabled: true,
    channel: "terminal_fisica",
    base_fee_pct: 4.3,
    additional_msi_pct: 14.1,
    fixed_fee_mxn: 3.0,
    iva_pct: 16,
    min_amount: 500,
    absorption_mode: "shared",
    customer_share_pct: 50,
    compliance_authorized: false,
    compliance_reference: null,
  };
  const configPartialPolicy: FinancingConfig = {
    ...BASE_CONFIG,
    commission_absorption_policies: {
      ...buildDefaultCommissionAbsorptionPolicies(BASE_CONFIG),
      msi_12: msi12Policy,
    },
  };

  const orderMsi12Link = calculateAdminOrderFinancials({
    items: [{ qty: 1, unit_price: 10_000 }],
    shipping_method: "recoger_tienda",
    payment_method: "msi",
    payment_channel: "enlace_manual",
    msi_months: 12,
    financingConfig: configPartialPolicy,
  });

  // Usa las tasas de `msi_12` (4.3% + 14.1% + $3.00 + 16% IVA) y mantiene candado Modo A
  assert.equal(orderMsi12Link.internalCommission?.baseFeePct, 4.3);
  assert.equal(orderMsi12Link.internalCommission?.additionalMsiPct, 14.1);
  assert.equal(orderMsi12Link.internalCommission?.fixedFeeAmount, 3.0);
  assert.equal(orderMsi12Link.commissionAbsorptionMode, "pc_forever_100");
  assert.equal(orderMsi12Link.agreedFinalAmount, 10_000);
  assert.equal(orderMsi12Link.customerAbsorbedCommissionAmount, 0);

  // Validar que `validateMsiSelectionForOrder` acepta la política válida y rechaza tasas ausentes sin política
  const msiValidationOk = validateMsiSelectionForOrder({
    paymentMethod: "msi",
    msiMonths: 12,
    orderTotal: 10_000,
    paymentChannel: "enlace_manual",
    financingConfig: configPartialPolicy,
  });
  assert.equal(msiValidationOk.valid, true);

  const missingRateConfig: FinancingConfig = {
    ...BASE_CONFIG,
    msi_rates: {
      ...DEFAULT_MSI_ADDITIONAL_RATES,
      "12": Number.NaN,
    },
  };
  const msiValidationFail = validateMsiSelectionForOrder({
    paymentMethod: "msi",
    msiMonths: 12,
    orderTotal: 10_000,
    financingConfig: missingRateConfig,
  });
  assert.equal(msiValidationFail.valid, false);
});

// -----------------------------------------------------------------------------
// 3. Auditoría estática de Migración 07: tasas por modalidad, NOT NULL, CHECKs,
//    trigger de coherencia cruzada y guardas IF NOT FOUND en RPCs
// -----------------------------------------------------------------------------
test("7A.8.1.1-3: Migración 07 integra commission_absorption_policies en private.compute_order_internal_commission con privilegios mínimos", () => {
  const sql = stripSqlComments(fs.readFileSync(MIGRATION_07_PATH, "utf8"));

  const commFnMatch = sql.match(
    /CREATE OR REPLACE FUNCTION private\.compute_order_internal_commission\([\s\S]*?\n\$\$;/,
  );
  assert.ok(
    commFnMatch,
    "Migración 07 debe redefinir private.compute_order_internal_commission sin tocar migración 03",
  );

  const fnBody = commFnMatch[0];
  assert.match(fnBody, /ps\.commission_absorption_policies/);
  assert.match(fnBody, /private\.resolve_order_modality_key\(p_payment_method, p_msi_months\)/);
  assert.match(fnBody, /v_policy ->> 'base_fee_pct'/);
  assert.match(fnBody, /v_policy ->> 'additional_msi_pct'/);
  assert.match(fnBody, /v_policy ->> 'fixed_fee_mxn'/);
  assert.match(fnBody, /v_policy ->> 'iva_pct'/);
  assert.match(fnBody, /v_policy ->> 'channel'/);
  // Conserva compatibilidad con `payment_channel_rates` y tarifas generales
  assert.match(fnBody, /v_ps\.payment_channel_rates/);
  assert.match(fnBody, /v_ps\.msi_rates/);
  assert.match(fnBody, /SECURITY DEFINER/);
  assert.match(fnBody, /SET search_path = public, private, pg_temp/);

  // Permisos mínimos preservados (`service_role` únicamente)
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION private\.compute_order_internal_commission\(numeric, text, integer, text\) FROM PUBLIC, anon, authenticated;/,
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION private\.compute_order_internal_commission\(numeric, text, integer, text\) TO service_role;/,
  );
});

test("7A.8.1.1-4: Migración 07 endurece NOT NULL tras backfill, CHECKs estrictos por modo (A/B/C), trigger cruzado con orders.total y guardas IF NOT FOUND en RPCs", () => {
  const sql = stripSqlComments(fs.readFileSync(MIGRATION_07_PATH, "utf8"));

  // 1) NOT NULL en original_amount y agreed_final_amount estrictamente DESPUÉS del backfill
  const backfillPos = sql.indexOf("UPDATE public.order_admin_accounting a");
  const setNotNullPos = sql.indexOf("ALTER COLUMN original_amount SET NOT NULL");
  const triggerPos = sql.indexOf("CREATE TRIGGER trg_order_accounting_validate_integrity");
  assert.ok(backfillPos > 0);
  assert.ok(setNotNullPos > backfillPos, "SET NOT NULL debe ejecutarse después del backfill");
  assert.ok(triggerPos > setNotNullPos, "Trigger de integridad debe crearse después del backfill y NOT NULL");
  assert.match(sql, /ALTER COLUMN agreed_final_amount SET NOT NULL/);
  assert.match(sql, /USING ERRCODE = '23502'/);

  // 2) CHECK estricto por modo A, B y C
  assert.match(
    sql,
    /commission_absorption_mode = 'pc_forever_100'\s+AND customer_absorbed_commission_amount = 0\s+AND agreed_final_amount = original_amount/,
  );
  assert.match(
    sql,
    /commission_absorption_mode = 'customer_100'\s+AND merchant_absorbed_commission_amount = 0/,
  );
  assert.match(
    sql,
    /commission_absorption_mode = 'shared'[\s\S]*round\(GREATEST\(0, COALESCE\(internal_commission_amount, 0\)\) \* customer_absorption_pct \/ 100\.0, 2\)[\s\S]*<= 0\.02/,
  );

  // 3) Trigger de coherencia cruzada con `public.orders.total` e inmutabilidad post-pending
  const trgFnMatch = sql.match(
    /CREATE OR REPLACE FUNCTION private\.validate_order_accounting_integrity\(\)[\s\S]*?\n\$\$;/,
  );
  assert.ok(trgFnMatch, "Debe existir función trigger private.validate_order_accounting_integrity");
  assert.match(trgFnMatch[0], /abs\(NEW\.agreed_final_amount - v_order\.total\) > 0\.01/);
  assert.match(trgFnMatch[0], /TG_OP = 'UPDATE' AND v_order\.status <> 'pending'/);
  assert.match(
    sql,
    /CREATE TRIGGER trg_order_accounting_validate_integrity\s+BEFORE INSERT OR UPDATE ON public\.order_admin_accounting/,
  );

  // 4) Guardas IF NOT FOUND en update_pending, confirm y cancel + preservación de inventario y sin reembolsos automáticos
  for (const rpcName of [
    "update_pending_manual_order_atomic",
    "confirm_manual_order_payment_atomic",
    "cancel_manual_order_atomic",
  ]) {
    const rpcMatch = sql.match(
      new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpcName}\\([\\s\\S]*?\\n\\$\\$;`),
    );
    assert.ok(rpcMatch, `Migración 07 debe definir ${rpcName} con guarda de fila contable`);
    assert.match(
      rpcMatch[0],
      /UPDATE public\.order_admin_accounting[\s\S]*?WHERE order_id = p_order_id;\s*IF NOT FOUND THEN\s*RAISE EXCEPTION 'Falta el registro contable en order_admin_accounting/,
      `${rpcName} debe fallar de forma segura (P0002) si falta la fila en order_admin_accounting`,
    );
    assert.match(
      sql,
      new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpcName}\\([^)]*\\) TO authenticated, service_role;`),
      `${rpcName} debe preservar privilegios mínimos (authenticated, service_role)`,
    );
  }

  // Confirmar preservación de lógica crítica en confirmación y cancelación
  const confirmBody = sql.match(
    /CREATE OR REPLACE FUNCTION public\.confirm_manual_order_payment_atomic\([\s\S]*?\n\$\$;/,
  )![0];
  assert.match(confirmBody, /'sale_deduction'/);
  assert.match(confirmBody, /FOR UPDATE/);

  const cancelBody = sql.match(
    /CREATE OR REPLACE FUNCTION public\.cancel_manual_order_atomic\([\s\S]*?\n\$\$;/,
  )![0];
  assert.match(cancelBody, /'cancellation_restoration'/);
  assert.match(cancelBody, /sin reembolso automático/i);
});

// -----------------------------------------------------------------------------
// 4. Scripts de verificación previa y posterior: PUBLIC vía aclexplode/acldefault
// -----------------------------------------------------------------------------
test("7A.8.1.1-5: Scripts de verificación previa y posterior eliminan has_function_privilege('public', ...) y usan aclexplode/acldefault (grantee = 0)", () => {
  for (const filePath of [PRE_VERIFY_07_PATH, POST_VERIFY_07_PATH]) {
    const raw = fs.readFileSync(filePath, "utf8");
    const code = stripSqlComments(raw);

    // Prohibido usar `has_function_privilege('public', ...)` en SQL ejecutable
    assert.equal(
      /has_function_privilege\(\s*'public'/i.test(code),
      false,
      `${path.basename(filePath)} no debe usar has_function_privilege('public', ...)`,
    );

    // Debe inspeccionar PUBLIC mediante aclexplode + acldefault + grantee = 0
    assert.match(
      code,
      /aclexplode\(COALESCE\(p\.proacl, acldefault\('f', p\.proowner\)\)\)/,
      `${path.basename(filePath)} debe usar aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner)))`,
    );
    assert.match(code, /a\.grantee = 0/);
    assert.match(code, /a\.privilege_type = 'EXECUTE'/);

    // Debe mantener las comprobaciones para anon, authenticated y service_role
    assert.match(code, /has_function_privilege\('anon', p\.oid, 'EXECUTE'\)/);
    assert.match(code, /has_function_privilege\('authenticated', p\.oid, 'EXECUTE'\)/);
    assert.match(code, /has_function_privilege\('service_role', p\.oid, 'EXECUTE'\)/);
  }

  // El script posterior debe verificar también `compute_order_internal_commission`,
  // `trg_order_accounting_validate_integrity` y coherencia cruzada con `orders.total`
  const postCode = stripSqlComments(fs.readFileSync(POST_VERIFY_07_PATH, "utf8"));
  assert.match(postCode, /'compute_order_internal_commission'/);
  assert.match(postCode, /'validate_order_accounting_integrity'/);
  assert.match(postCode, /'trg_order_accounting_validate_integrity'/);
  assert.match(postCode, /mismatch_agreed_vs_order_total/);
  assert.match(postCode, /enforces_missing_accounting_guard/);
});

// -----------------------------------------------------------------------------
// 5. Privacidad: tasas personalizadas por modalidad jamás se filtran a payloads públicos
// -----------------------------------------------------------------------------
test("7A.8.1.1-6: Tasas modificadas en commission_absorption_policies jamás se exponen en payloads públicos", () => {
  const customPolicies = buildDefaultCommissionAbsorptionPolicies(BASE_CONFIG);
  customPolicies.tarjeta_credito = {
    ...customPolicies.tarjeta_credito,
    base_fee_pct: 4.77,
    fixed_fee_mxn: 6.5,
    iva_pct: 16,
  };
  customPolicies.msi_12 = {
    ...customPolicies.msi_12,
    base_fee_pct: 4.88,
    additional_msi_pct: 15.99,
    fixed_fee_mxn: 7.25,
    iva_pct: 16,
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: false,
    compliance_reference: null,
  };

  const pub = resolvePublicFinancingFromRows({
    pricingRow: {
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      commission_absorption_policies: customPolicies,
    },
    siteRow: {
      msi_enabled_months: [...FINANCING_MSI_MONTHS],
      enabled_payment_methods: BASE_CONFIG.enabled_payment_methods,
    },
  });

  const serialized = JSON.stringify(pub);
  for (const privateToken of ["4.77", "4.88", "15.99", "6.5", "7.25", "base_fee_pct", "additional_msi_pct", "fixed_fee_mxn", "commission_absorption"]) {
    assert.equal(
      serialized.includes(privateToken),
      false,
      `El payload público jamás debe filtrar información privada (${privateToken})`,
    );
  }
  assert.equal(pub.differentiatedModalities, undefined);
});
