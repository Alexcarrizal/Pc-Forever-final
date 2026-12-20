import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  COMMISSION_ABSORPTION_MODALITIES,
  FINANCING_MSI_MONTHS,
  PUBLIC_COMMISSION_PASS_THROUGH_ENABLED,
  buildDefaultCommissionAbsorptionPolicies,
  calculateModalityPricingAndAbsorption,
  calculateProfitabilitySimulation,
  isModalityPubliclyAuthorizedToPassCommission,
  normalizeCommissionAbsorptionPolicies,
  validateCommissionAbsorptionPolicies,
  type FinancingConfig,
  type ModalityAbsorptionPolicy,
} from "@/lib/financing";
import { DEFAULT_MSI_ADDITIONAL_RATES } from "@/lib/financing-defaults.server";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";
import { parsePricingConfigRows } from "@/lib/pricing-admin.server";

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

function readMigration07Code(): string {
  const raw = fs.readFileSync(MIGRATION_07_PATH, "utf8");
  return raw.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function makeValidPolicy(
  overrides: Partial<ModalityAbsorptionPolicy> = {},
): ModalityAbsorptionPolicy {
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

// -----------------------------------------------------------------------------
// 1. Campos obligatorios faltantes (p. ej. {"msi_12": {}})
// -----------------------------------------------------------------------------
test("7A.8.1-1: Rechazo de políticas incompletas como {\"msi_12\": {}} en TS y verificación estática en SQL", () => {
  const errEmpty = validateCommissionAbsorptionPolicies({ msi_12: {} });
  assert.ok(errEmpty.length > 0, "Debe rechazar {\"msi_12\": {}}");

  const errPartial = validateCommissionAbsorptionPolicies({
    tarjeta_credito: { enabled: true, channel: "terminal_fisica" },
  });
  assert.ok(errPartial.length > 0, "Debe rechazar objetos con campos obligatorios ausentes");

  // Verificación estática en migración 07: existencia explícita (?) y IS DISTINCT FROM para los 10 campos obligatorios
  const sql = readMigration07Code();
  for (const field of [
    "enabled",
    "channel",
    "absorption_mode",
    "base_fee_pct",
    "additional_msi_pct",
    "fixed_fee_mxn",
    "iva_pct",
    "min_amount",
    "customer_share_pct",
    "compliance_authorized",
  ]) {
    assert.match(
      sql,
      new RegExp(`NOT \\(v_val \\? '${field}'\\) OR jsonb_typeof\\(v_val -> '${field}'\\) IS DISTINCT FROM`),
      `El validador SQL debe comprobar existencia (?) y tipo con IS DISTINCT FROM para '${field}'`,
    );
  }
});

// -----------------------------------------------------------------------------
// 2. Valores explícitos null / JSON null en campos obligatorios
// -----------------------------------------------------------------------------
test("7A.8.1-2: Rechazo de valores null explícitos en campos obligatorios", () => {
  const nullCases = [
    { enabled: null },
    { channel: null },
    { base_fee_pct: null },
    { additional_msi_pct: null },
    { fixed_fee_mxn: null },
    { iva_pct: null },
    { min_amount: null },
    { absorption_mode: null },
    { customer_share_pct: null },
    { compliance_authorized: null },
  ];

  for (const patch of nullCases) {
    const errors = validateCommissionAbsorptionPolicies({
      tarjeta_credito: { ...makeValidPolicy(), ...patch } as unknown,
    });
    assert.ok(
      errors.length > 0,
      `Debe rechazar null explícito en ${Object.keys(patch).join(",")}`,
    );
  }

  // `compliance_reference: null` SÍ es permitido cuando `compliance_authorized: false`
  const okNullRef = validateCommissionAbsorptionPolicies({
    tarjeta_credito: makeValidPolicy({ compliance_reference: null }),
  });
  assert.deepEqual(okNullRef, []);
});

// -----------------------------------------------------------------------------
// 3. Claves desconocidas (nivel raíz e interno)
// -----------------------------------------------------------------------------
test("7A.8.1-3: Rechazo de claves desconocidas en nivel raíz y dentro del objeto de modalidad", () => {
  const errRoot = validateCommissionAbsorptionPolicies({
    tarjeta_virtual_desconocida: makeValidPolicy(),
  });
  assert.ok(errRoot.length > 0, "Debe rechazar clave de modalidad desconocida");

  const errInner = validateCommissionAbsorptionPolicies({
    tarjeta_credito: {
      ...makeValidPolicy(),
      campo_inyectado: "malicioso",
    } as unknown,
  });
  assert.ok(errInner.length > 0, "Debe rechazar clave interna desconocida dentro de la política");

  // Verificación estática en migración 07: bucle sobre `jsonb_object_keys(v_val)`
  const sql = readMigration07Code();
  assert.match(
    sql,
    /FOR v_inner_key IN SELECT jsonb_object_keys\(v_val\) LOOP/,
    "El validador SQL debe iterar y validar todas las claves internas con jsonb_object_keys(v_val)",
  );
});

// -----------------------------------------------------------------------------
// 4. Combinaciones inválidas modalidad <-> canal
// -----------------------------------------------------------------------------
test("7A.8.1-4: Rechazo de combinaciones inválidas entre modalidad y canal de cobro", () => {
  const errLinkOnTerminal = validateCommissionAbsorptionPolicies({
    enlace_pago: makeValidPolicy({ channel: "terminal_fisica" }),
  });
  assert.ok(
    errLinkOnTerminal.some((e) => /canal/i.test(e)),
    "enlace_pago no puede usar terminal_fisica",
  );

  const errDebitOnLink = validateCommissionAbsorptionPolicies({
    tarjeta_debito: makeValidPolicy({ channel: "enlace_manual" }),
  });
  assert.ok(
    errDebitOnLink.some((e) => /canal/i.test(e)),
    "tarjeta_debito no puede usar enlace_manual",
  );

  const errCreditOnLink = validateCommissionAbsorptionPolicies({
    tarjeta_credito: makeValidPolicy({ channel: "enlace_manual" }),
  });
  assert.ok(
    errCreditOnLink.some((e) => /canal/i.test(e)),
    "tarjeta_credito no puede usar enlace_manual",
  );

  // MSI sí admite ambos canales: terminal_fisica y enlace_manual
  const okMsiBothChannels = validateCommissionAbsorptionPolicies({
    msi_3: makeValidPolicy({ channel: "terminal_fisica", additional_msi_pct: 4.5 }),
    msi_12: makeValidPolicy({ channel: "enlace_manual", additional_msi_pct: 12.77 }),
    enlace_pago: makeValidPolicy({ channel: "enlace_manual" }),
  });
  assert.deepEqual(okMsiBothChannels, []);

  // Verificación estática de la correspondencia modalidad-canal en SQL
  const sql = readMigration07Code();
  assert.match(sql, /v_key IN \('tarjeta_debito', 'tarjeta_credito'\)/);
  assert.match(sql, /v_channel IS DISTINCT FROM 'terminal_fisica'/);
  assert.match(sql, /v_key = 'enlace_pago'/);
  assert.match(sql, /v_channel IS DISTINCT FROM 'enlace_manual'/);
});

// -----------------------------------------------------------------------------
// 5. Incoherencias entre modo de absorción y porcentajes
// -----------------------------------------------------------------------------
test("7A.8.1-5: Rechazo de incoherencias modo <-> porcentaje en TS y verificación de constraints en SQL", () => {
  const errModeA = validateCommissionAbsorptionPolicies({
    tarjeta_credito: makeValidPolicy({
      absorption_mode: "pc_forever_100",
      customer_share_pct: 10,
    }),
  });
  assert.ok(errModeA.length > 0);

  const errModeB = validateCommissionAbsorptionPolicies({
    msi_12: makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "customer_100",
      customer_share_pct: 90,
    }),
  });
  assert.ok(errModeB.length > 0);

  const errModeCZero = validateCommissionAbsorptionPolicies({
    msi_12: makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "shared",
      customer_share_pct: 0,
    }),
  });
  assert.ok(errModeCZero.length > 0);

  const errModeCFull = validateCommissionAbsorptionPolicies({
    msi_12: makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "shared",
      customer_share_pct: 100,
    }),
  });
  assert.ok(errModeCFull.length > 0);

  const okModeC = validateCommissionAbsorptionPolicies({
    msi_12: makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "shared",
      customer_share_pct: 50,
    }),
  });
  assert.deepEqual(okModeC, []);

  // Verificación estática de constraints de `order_admin_accounting` en migración 07
  const sql = readMigration07Code();
  assert.match(sql, /order_admin_accounting_modality_key_valid/);
  assert.match(sql, /order_admin_accounting_absorption_mode_valid/);
  assert.match(sql, /order_admin_accounting_absorption_pcts_valid/);
  assert.match(sql, /order_admin_accounting_absorption_amounts_valid/);
  assert.match(sql, /commission_absorption_mode = 'pc_forever_100' AND merchant_absorption_pct = 100 AND customer_absorption_pct = 0/);
  assert.match(sql, /commission_absorption_mode = 'customer_100' AND merchant_absorption_pct = 0 AND customer_absorption_pct = 100/);
  assert.match(sql, /commission_absorption_mode = 'shared'[\s\S]*merchant_absorption_pct > 0 AND merchant_absorption_pct < 100/);
  assert.match(sql, /agreed_final_amount >= original_amount/);
  assert.match(sql, /abs\(\(agreed_final_amount - original_amount\) - customer_absorbed_commission_amount\) <= 0\.01/);
  assert.match(sql, /abs\(\s*\(customer_absorbed_commission_amount \+ merchant_absorbed_commission_amount\)\s*- COALESCE\(internal_commission_amount, 0\)\s*\) <= 0\.02/);
});

// -----------------------------------------------------------------------------
// 6. Permisos de ejecución del validador CHECK y search_path en SQL
// -----------------------------------------------------------------------------
test("7A.8.1-6: Migración 07 otorga EXECUTE mínimo (authenticated, service_role), revoca PUBLIC/anon y fija search_path", () => {
  const sql = readMigration07Code();

  // `SET search_path` explícito en el validador y en el helper
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION private\.is_valid_commission_absorption_policies\(p_policies jsonb\)[\s\S]*?SET search_path = public, private, pg_temp/,
  );
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION private\.resolve_order_modality_key\([\s\S]*?SET search_path = public, private, pg_temp/,
  );

  // Permisos mínimos exactos para el CHECK constraint
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION private\.is_valid_commission_absorption_policies\(jsonb\) FROM PUBLIC, anon, authenticated;/,
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION private\.is_valid_commission_absorption_policies\(jsonb\) TO authenticated, service_role;/,
  );

  // Nunca otorga EXECUTE a anon ni PUBLIC (evaluar lista de roles tras `TO`)
  assert.equal(/GRANT EXECUTE[^\n;]*\bTO\b[^\n;]*\b(anon|PUBLIC)\b/i.test(sql), false);

  // Permisos mínimos preservados en las RPCs actualizadas
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.create_manual_order_atomic\(jsonb, text\) TO authenticated, service_role;/,
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.update_pending_manual_order_atomic\(uuid, jsonb\) TO authenticated, service_role;/,
  );
});

// -----------------------------------------------------------------------------
// 7. Persistencia atómica de snapshots contables en RPCs de pedidos
// -----------------------------------------------------------------------------
test("7A.8.1-7: create_manual_order_atomic y update_pending_manual_order_atomic persisten las 8 columnas de snapshot atómicamente", () => {
  const sql = readMigration07Code();

  const createMatch = sql.match(
    /CREATE OR REPLACE FUNCTION public\.create_manual_order_atomic\([\s\S]*?\n\$\$;/,
  );
  const updateMatch = sql.match(
    /CREATE OR REPLACE FUNCTION public\.update_pending_manual_order_atomic\([\s\S]*?\n\$\$;/,
  );
  assert.ok(createMatch, "Migración 07 debe actualizar create_manual_order_atomic");
  assert.ok(updateMatch, "Migración 07 debe actualizar update_pending_manual_order_atomic");

  const snapshotCols = [
    "modality_key_snapshot",
    "original_amount",
    "agreed_final_amount",
    "commission_absorption_mode",
    "merchant_absorption_pct",
    "customer_absorption_pct",
    "customer_absorbed_commission_amount",
    "merchant_absorbed_commission_amount",
  ];

  for (const col of snapshotCols) {
    assert.ok(
      createMatch[0].includes(col),
      `create_manual_order_atomic debe escribir atómicamente ${col}`,
    );
    assert.ok(
      updateMatch[0].includes(col),
      `update_pending_manual_order_atomic debe actualizar atómicamente ${col}`,
    );
  }

  // Preservar idempotencia, advisory lock, concurrencia optimista y auditoría
  assert.match(createMatch[0], /pg_advisory_xact_lock/);
  assert.match(createMatch[0], /creation_operation_key = v_op_key/);
  assert.match(createMatch[0], /INSERT INTO public\.order_events/);
  assert.match(updateMatch[0], /expected_updated_at/);
  assert.match(updateMatch[0], /v_order\.status <> 'pending'/);
  assert.match(updateMatch[0], /INSERT INTO public\.order_events/);
});

// -----------------------------------------------------------------------------
// 8. Backfill seguro ante comisiones NULL, todos los estados y métodos legados
// -----------------------------------------------------------------------------
test("7A.8.1-8: Backfill histórico en migración 07 protege NULL con COALESCE, soporta clip/clip_msi y corre antes de los CHECKs", () => {
  const sql = readMigration07Code();

  const backfillPos = sql.indexOf("UPDATE public.order_admin_accounting a");
  const constraintPos = sql.indexOf("ADD CONSTRAINT order_admin_accounting_absorption_amounts_valid");
  assert.ok(backfillPos > 0, "Debe existir bloque UPDATE de backfill");
  assert.ok(constraintPos > 0, "Debe existir CHECK de montos de absorción");
  assert.ok(
    backfillPos < constraintPos,
    "El backfill histórico debe ejecutarse ANTES de añadir las restricciones CHECK estrictas",
  );

  // Protección contra internal_commission_amount IS NULL
  assert.match(sql, /GREATEST\(0, COALESCE\(a\.internal_commission_amount, 0\)\)/);
  // Soporte de métodos legados clip y clip_msi en resolve_order_modality_key
  assert.match(sql, /'clip_msi'/);
  assert.match(sql, /'enlace_pago', 'clip'/);
  // Nunca modifica public.orders.total ni estimated_net_amount en el backfill
  const backfillBlock = sql.slice(backfillPos, constraintPos);
  assert.equal(/UPDATE public\.orders\b/i.test(backfillBlock), false);
  assert.equal(/\bestimated_net_amount\s*=/i.test(backfillBlock), false);
});

// -----------------------------------------------------------------------------
// 9. Precisión monetaria en centavos: $10,000 en pago único y los 6 plazos MSI
// -----------------------------------------------------------------------------
test("7A.8.1-9: Modo B concilia el redondeo en dos pasos y entrega neto exacto $10,000.00 en 1 exhibición y todos los plazos MSI", () => {
  // Caso auditado: $10,000 a 12 MSI (base 3.60% + adicional 12.77% = 16.37%, IVA 16% -> 18.9892%)
  const msi12 = calculateModalityPricingAndAbsorption({
    originalPublicPriceMxn: 10_000,
    totalApplicableCostMxn: 7_200,
    modalityKey: "msi_12",
    policy: makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "customer_100",
      customer_share_pct: 100,
    }),
    evaluationContext: "simulation",
  });

  // Antes de la corrección: $12,344.03 -> neto $9,999.99 (faltante de $0.01).
  // Tras conciliación mínima de +1 centavo: $12,344.04 -> comisión $2,020.72 + IVA $323.32 = $2,344.04 -> neto $10,000.00 exacto.
  assert.equal(msi12.finalModalityPriceMxn, 12_344.04);
  assert.equal(msi12.commissionBeforeIvaMxn, 2_020.72);
  assert.equal(msi12.commissionIvaMxn, 323.32);
  assert.equal(msi12.totalCommissionMxn, 2_344.04);
  assert.equal(msi12.netReceivedMxn, 10_000);
  assert.equal(msi12.customerAbsorbedCommissionMxn, 2_344.04);
  assert.equal(msi12.merchantAbsorbedCommissionMxn, 0);
  assert.equal(msi12.monthlyInstallmentMxn, 1_028.67);

  // Verificar todos los 6 plazos MSI + pago único + cuota fija ($4 + IVA) en $10,000 y varios importes
  const sim = calculateProfitabilitySimulation({
    salePrice: 10_000,
    commercialCost: 7_200,
    config: BASE_CONFIG,
    includeSplitModalities: true,
    absorptionSimulation: { mode: "customer_100" },
  });
  for (const row of sim.rows) {
    if (row.modalityKey === "efectivo_transferencia") {
      assert.equal(row.chargedAmount, 10_000);
      assert.equal(row.netReceivedMxn, 10_000);
      continue;
    }
    assert.equal(
      row.netReceivedMxn,
      10_000,
      `Modalidad ${row.modalityKey} en Modo B debe entregar neto exacto $10,000.00 (obtenido: ${row.netReceivedMxn})`,
    );
    assert.equal(row.merchantAbsorbedCommissionMxn, 0);
  }

  // Verificar en barrido de montos reales que Modo B jamás pierde centavos respecto al precio base
  for (const amount of [179, 500, 1_499.99, 3_250.5, 10_000, 24_999.99, 50_000]) {
    for (const months of FINANCING_MSI_MONTHS) {
      const mKey = `msi_${months}` as const;
      const r = calculateModalityPricingAndAbsorption({
        originalPublicPriceMxn: amount,
        modalityKey: mKey,
        policy: makeValidPolicy({
          channel: "terminal_fisica",
          additional_msi_pct: DEFAULT_MSI_ADDITIONAL_RATES[String(months) as keyof typeof DEFAULT_MSI_ADDITIONAL_RATES],
          fixed_fee_mxn: 4,
          absorption_mode: "customer_100",
          customer_share_pct: 100,
        }),
        evaluationContext: "simulation",
      });
      assert.ok(
        r.netReceivedMxn >= amount - 1e-9,
        `Modo B (${mKey}, $${amount}) no debe producir faltante de neto (obtenido: $${r.netReceivedMxn})`,
      );
      assert.ok(
        r.netReceivedMxn <= amount + 0.01 + 1e-9,
        `Modo B (${mKey}, $${amount}) no debe exceder el neto base por más de $0.01 (obtenido: $${r.netReceivedMxn})`,
      );
    }
  }
});

// -----------------------------------------------------------------------------
// 10. Compatibilidad previa/posterior a migración y scripts de solo lectura
// -----------------------------------------------------------------------------
test("7A.8.1-10: Compatibilidad con BD sin migrar y existencia de scripts de verificación previa y posterior de solo lectura", () => {
  // BD previa sin `commission_absorption_policies` ni columnas nuevas
  const preMigrationParsed = parsePricingConfigRows(
    {
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    },
    {
      msi_enabled_months: [...FINANCING_MSI_MONTHS],
      enabled_payment_methods: BASE_CONFIG.enabled_payment_methods,
    },
  );
  assert.equal(preMigrationParsed.state, "valid");
  assert.equal(
    Object.keys(preMigrationParsed.config.commission_absorption_policies ?? {}).length,
    COMMISSION_ABSORPTION_MODALITIES.length,
  );

  // Normalización sobre {} devuelve las 9 modalidades completas en Modo A con canal válido
  const postEmptyNormalized = normalizeCommissionAbsorptionPolicies({}, BASE_CONFIG);
  assert.deepEqual(validateCommissionAbsorptionPolicies(postEmptyNormalized), []);
  assert.equal(postEmptyNormalized.enlace_pago.channel, "enlace_manual");
  assert.equal(postEmptyNormalized.tarjeta_debito.channel, "terminal_fisica");

  // Verificar existencia de los scripts de verificación previa y posterior
  assert.equal(fs.existsSync(PRE_VERIFY_07_PATH), true);
  assert.equal(fs.existsSync(POST_VERIFY_07_PATH), true);
  const postSql = fs.readFileSync(POST_VERIFY_07_PATH, "utf8");
  assert.match(postSql, /is_valid_commission_absorption_policies/);
  assert.match(postSql, /has_function_privilege/);
  assert.match(postSql, /objeto_incompleto_msi_12_vacio/);
});

// -----------------------------------------------------------------------------
// 11. Protección de información privada y candado contractual en servidor
// -----------------------------------------------------------------------------
test("7A.8.1-11: El candado contractual en servidor rechaza referencias arbitrarias de 6 caracteres y mantiene Modos B/C solo en simulación", () => {
  assert.equal(PUBLIC_COMMISSION_PASS_THROUGH_ENABLED, false);

  const arbitraryRefs = ["123456", "ABCDEF", "OK-2026", "DICTAMEN-LEGAL-2026-01", "PROVEEDOR-MX/2026-12-10/ACTA-0001"];

  for (const ref of arbitraryRefs) {
    const policy = makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "customer_100",
      customer_share_pct: 100,
      compliance_authorized: true,
      compliance_reference: ref,
    });

    // En producción (candado cerrado): ninguna referencia desbloquea cobro público
    assert.equal(
      isModalityPubliclyAuthorizedToPassCommission(policy),
      false,
      `Referencia "${ref}" no debe activar traslado público con el candado de servidor activo`,
    );

    // El validador rechaza guardar `compliance_authorized: true` mientras el candado esté activo
    const valErrors = validateCommissionAbsorptionPolicies({ msi_12: policy });
    assert.ok(
      valErrors.some((e) => /bloqueada en servidor/i.test(e)),
      `Debe rechazar persistir compliance_authorized=true para "${ref}"`,
    );

    // En evaluación pública directa, `resolvePublicFinancingFromRows` falla cerrado ante políticas con `compliance_authorized: true`
    const pub = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
        payment_fee: 3.6,
        payment_fixed_fee: 0,
        payment_fee_iva: 16,
        commission_absorption_policies: {
          ...buildDefaultCommissionAbsorptionPolicies(BASE_CONFIG),
          msi_12: policy,
        },
      },
      siteRow: {
        msi_enabled_months: [...FINANCING_MSI_MONTHS],
        enabled_payment_methods: BASE_CONFIG.enabled_payment_methods,
      },
    });
    assert.equal(pub.differentiatedModalities, undefined);
    assert.equal(JSON.stringify(pub).includes(ref), false);
  }

  // Incluso si en el futuro se habilitara `serverContractualReleaseEnabled`, una referencia arbitraria
  // de 6 caracteres ("123456" / "ABCDEF") SIGUE siendo rechazada.
  for (const shortArbitrary of ["123456", "ABCDEF", "autorizado"]) {
    const policy = makeValidPolicy({
      channel: "enlace_manual",
      additional_msi_pct: 12.77,
      absorption_mode: "customer_100",
      customer_share_pct: 100,
      compliance_authorized: true,
      compliance_reference: shortArbitrary,
    });
    assert.equal(
      isModalityPubliclyAuthorizedToPassCommission(policy, {
        serverContractualReleaseEnabled: true,
      }),
      false,
      `Referencia arbitraria "${shortArbitrary}" nunca debe considerarse autorización contractual`,
    );
  }

  // Modos B y C SÍ pueden guardarse con `compliance_authorized: false` para simulación administrativa
  const simOnlyPolicies = buildDefaultCommissionAbsorptionPolicies(BASE_CONFIG);
  simOnlyPolicies.enlace_pago = makeValidPolicy({
    channel: "enlace_manual",
    absorption_mode: "customer_100",
    customer_share_pct: 100,
    compliance_authorized: false,
    compliance_reference: null,
  });
  simOnlyPolicies.msi_12 = makeValidPolicy({
    channel: "enlace_manual",
    additional_msi_pct: 12.77,
    absorption_mode: "shared",
    customer_share_pct: 50,
    compliance_authorized: false,
    compliance_reference: null,
  });
  assert.deepEqual(validateCommissionAbsorptionPolicies(simOnlyPolicies), []);

  // Y en contexto público se mantienen estrictamente en Modo A sin exponer tasas ni recargos
  const publicRes = resolvePublicFinancingFromRows({
    pricingRow: {
      msi_enabled: true,
      msi_min_amount: 500,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      commission_absorption_policies: simOnlyPolicies,
    },
    siteRow: {
      msi_enabled_months: [...FINANCING_MSI_MONTHS],
      enabled_payment_methods: BASE_CONFIG.enabled_payment_methods,
    },
  });
  assert.deepEqual(publicRes.enabledMonths, [...FINANCING_MSI_MONTHS]);
  assert.equal(publicRes.differentiatedModalities, undefined);

  // Confirmar en SQL que `compliance_authorized` distinto de false es rechazado en BD
  const sql = readMigration07Code();
  assert.match(sql, /IF v_auth IS DISTINCT FROM false THEN\s*RETURN false;\s*END IF;/);
});
