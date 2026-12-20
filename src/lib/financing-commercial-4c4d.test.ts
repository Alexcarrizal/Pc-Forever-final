import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  buildCartWhatsappMessage,
  buildPaymentLinkRequestMessage,
  resolveCartShippingState,
} from "@/lib/cart-state";
import { PAYMENT_OPTIONS } from "@/lib/checkout-options";
import {
  calculateInternalCommission,
  calculateProfitabilitySimulation,
  DEFAULT_MSI_ENABLED,
  DEFAULT_MSI_MIN_AMOUNT,
  evaluateCatalogFinancingRisks,
  FINANCING_MSI_MONTHS,
  financingConfigSchema,
  type FinancingConfig,
} from "@/lib/financing";
import {
  DEFAULT_MSI_ADDITIONAL_RATES,
  DEFAULT_PAYMENT_BASE_FEE,
  DEFAULT_PAYMENT_CHANNEL_RATES,
  DEFAULT_PAYMENT_FEE_IVA,
  DEFAULT_PAYMENT_FIXED_FEE,
} from "@/lib/financing-defaults.server";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  DEFAULT_LAYAWAY_ENABLED,
  DEFAULT_LAYAWAY_INFO_TEXT,
  normalizeEnabledPaymentMethods,
  PUBLIC_PAYMENT_METHODS,
} from "@/lib/financing-public";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";
import {
  ACTIVE_ORDER_PAYMENT_METHODS,
  defaultPaymentChannelForMethod,
  ORDER_PAYMENT_CHANNELS,
} from "@/lib/order-state";
import {
  buildCancellationPreview,
  calculateAdminOrderFinancials,
  validateMsiSelectionForOrder,
} from "@/lib/orders-admin.shared";
import {
  manualOrderInputSchema,
  updateOrderOperationalFieldsSchema,
  updatePendingManualOrderSchema,
} from "@/lib/orders.shared";

const ROOT = process.cwd();

const BASE_CONFIG: FinancingConfig = {
  payment_fee: DEFAULT_PAYMENT_BASE_FEE,
  payment_fixed_fee: DEFAULT_PAYMENT_FIXED_FEE,
  payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
  payment_channel_rates: { ...DEFAULT_PAYMENT_CHANNEL_RATES },
  financing_tariff_reference: "Tarifario base vigente PCForeverMX",
  financing_tariff_updated_at: null,
  msi_enabled: DEFAULT_MSI_ENABLED,
  msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
  msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
  msi_enabled_months: [...FINANCING_MSI_MONTHS],
};

describe("Etapa 4C.4.D — Fórmula aditiva exacta de comisiones, cuota fija y canales", () => {
  it("calcula exactamente % base + % MSI + cuota fija + IVA en 2 pasos con centavos enteros", () => {
    // 1) 1 exhibición sin cuota fija: $10,000 * 3.60% = $360.00; IVA 16% = $57.60; total = $417.60; neto = $9,582.40
    const oneShot = calculateInternalCommission({
      saleAmount: 10000,
      msiMonths: null,
      payment_fee: 3.6,
      payment_fixed_fee: 0,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    });
    assert.equal(oneShot.commissionBeforeIvaAmount, 360);
    assert.equal(oneShot.ivaAmount, 57.6);
    assert.equal(oneShot.totalFeeAmount, 417.6);
    assert.equal(oneShot.estimatedNetAmount, 9582.4);

    // 2) 12 MSI con cuota fija $4.00 MXN:
    //    tasa = 3.60% + 12.77% = 16.37% -> $1,637.00 + $4.00 = $1,641.00
    //    IVA 16% de $1,641.00 = $262.56 -> comisión total = $1,903.56; neto = $8,096.44
    const msi12WithFixed = calculateInternalCommission({
      saleAmount: 10000,
      msiMonths: 12,
      payment_fee: 3.6,
      payment_fixed_fee: 4,
      payment_fee_iva: 16,
      msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
    });
    assert.equal(msi12WithFixed.fixedFeeAmount, 4);
    assert.equal(msi12WithFixed.commissionBeforeIvaAmount, 1641);
    assert.equal(msi12WithFixed.ivaAmount, 262.56);
    assert.equal(msi12WithFixed.totalFeeAmount, 1903.56);
    assert.equal(msi12WithFixed.estimatedNetAmount, 8096.44);
  });

  it("respeta los 6 plazos MSI y tarifas diferenciadas por canal sin duplicar comisiones", () => {
    const channelConfig: FinancingConfig = {
      ...BASE_CONFIG,
      payment_channel_rates: {
        terminal_fisica: {
          payment_fee: 3.5,
          payment_fixed_fee: 0,
        },
        enlace_manual: {
          payment_fee: 3.9,
          payment_fixed_fee: 4.5,
        },
      },
    };

    const viaTerminal = calculateInternalCommission({
      saleAmount: 5000,
      msiMonths: 6,
      payment_fee: channelConfig.payment_fee,
      payment_fixed_fee: channelConfig.payment_fixed_fee,
      payment_fee_iva: channelConfig.payment_fee_iva,
      msi_rates: channelConfig.msi_rates,
      payment_channel: "terminal_fisica",
      payment_channel_rates: channelConfig.payment_channel_rates,
    });
    const viaEnlace = calculateInternalCommission({
      saleAmount: 5000,
      msiMonths: 6,
      payment_fee: channelConfig.payment_fee,
      payment_fixed_fee: channelConfig.payment_fixed_fee,
      payment_fee_iva: channelConfig.payment_fee_iva,
      msi_rates: channelConfig.msi_rates,
      payment_channel: "enlace_manual",
      payment_channel_rates: channelConfig.payment_channel_rates,
    });

    assert.equal(viaTerminal.baseFeePct, 3.5);
    assert.equal(viaTerminal.fixedFeeAmount, 0);
    assert.equal(viaEnlace.baseFeePct, 3.9);
    assert.equal(viaEnlace.fixedFeeAmount, 4.5);
    assert.ok(viaEnlace.totalFeeAmount > viaTerminal.totalFeeAmount);

    // Confirmar cero doble comisión en pedidos manuales
    const orderViaEnlace = calculateAdminOrderFinancials({
      items: [{ qty: 1, unit_price: 5000 }],
      shipping_method: "recoger_tienda",
      payment_method: "msi",
      payment_channel: "enlace_manual",
      msi_months: 6,
      financingConfig: channelConfig,
    });
    assert.equal(orderViaEnlace.internalCommissionAmount, viaEnlace.totalFeeAmount);
    assert.equal(orderViaEnlace.fee, 0);
  });

  it("rechaza configuraciones de financiamiento inválidas (>= 100%, negativos o mínimo < 0)", () => {
    const tooHigh = financingConfigSchema.safeParse({
      ...BASE_CONFIG,
      payment_fee: 80,
      msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES, "24": 25 },
    });
    assert.equal(tooHigh.success, false);

    const negativeFixed = financingConfigSchema.safeParse({
      ...BASE_CONFIG,
      payment_fixed_fee: -1,
    });
    assert.equal(negativeFixed.success, false);
  });
});

describe("Etapa 4C.4.D — Calculadora administrativa de rentabilidad y alertas de catálogo", () => {
  it("evalúa utilidad, margen neto, punto de equilibrio y alertas (positive, low_margin, break_even, loss)", () => {
    // Producto de $10,000 con costo $8,200 -> 1 exhibición deja ganancia positiva, 24 MSI produce pérdida
    const sim = calculateProfitabilitySimulation({
      salePrice: 10000,
      commercialCost: 8200,
      discountAmount: 0,
      shippingChargedToCustomer: 0,
      shippingAbsorbedCost: 0,
      lowMarginThresholdPct: 12,
      targetMarginPct: 15,
      paymentChannel: "terminal_fisica",
      config: BASE_CONFIG,
    });

    const cashRow = sim.rows.find((s) => s.modalityKey === "efectivo_transferencia")!;
    const oneShotRow = sim.rows.find((s) => s.modalityKey === "tarjeta_1_exhibicion")!;
    const msi24Row = sim.rows.find((s) => s.modalityKey === "msi_24")!;

    assert.equal(cashRow.estimatedGainMxn, 1800);
    assert.equal(cashRow.alertLevel, "positive");
    assert.equal(oneShotRow.totalCommissionMxn, 417.6);
    assert.equal(oneShotRow.estimatedGainMxn, 1382.4);
    assert.ok(msi24Row.estimatedGainMxn < 0);
    assert.equal(msi24Row.alertLevel, "loss");
    assert.ok(msi24Row.breakEvenPriceMxn != null && msi24Row.breakEvenPriceMxn > 10000);
    assert.ok(
      msi24Row.suggestedGeneralPriceMxn != null &&
        msi24Row.suggestedGeneralPriceMxn > msi24Row.breakEvenPriceMxn!,
    );
  });

  it("maneja descuentos, envío cobrado y envío absorbido con aviso no fiscal y sin modificar precios del catálogo", () => {
    const sim = calculateProfitabilitySimulation({
      salePrice: 5000,
      commercialCost: 3600,
      discountAmount: 200,
      shippingChargedToCustomer: 150,
      shippingAbsorbedCost: 250,
      lowMarginThresholdPct: 10,
      targetProfitMxn: 500,
      paymentChannel: "enlace_manual",
      config: BASE_CONFIG,
    });

    assert.equal(sim.chargedAmount, 4950);
    assert.equal(sim.totalApplicableCost, 3850);
    assert.ok(sim.nonFiscalNotice.toLowerCase().includes("no fiscal"));

    const catalogProducts = [
      { id: "p1", name: "GPU Alta", price: 10000 },
      { id: "p2", name: "Mouse Económico", price: 300 },
    ];
    const costsByProductId = {
      p1: { cost_price: 8600 },
      p2: { cost_price: 150 },
    };
    const snapshotBefore = JSON.stringify(catalogProducts);
    const risks = evaluateCatalogFinancingRisks({
      products: catalogProducts,
      costsByProductId,
      config: BASE_CONFIG,
      lowMarginThresholdPct: 10,
    });
    assert.equal(JSON.stringify(catalogProducts), snapshotBefore);
    assert.equal(risks.length, 1);
    assert.equal(risks[0]!.productId, "p1");
    assert.ok(risks[0]!.lossMonths.includes(24));
  });
});

describe("Etapa 4C.4.D — Formas de pago públicas, apartado informativo y WhatsApp sin fugas", () => {
  it("expone las 8 formas de pago públicas y normaliza selecciones evitando dejar cero métodos activos", () => {
    assert.equal(PUBLIC_PAYMENT_METHODS.length, 8);
    assert.equal(PAYMENT_OPTIONS.length, 3);
    assert.deepEqual(normalizeEnabledPaymentMethods([]), [...DEFAULT_ENABLED_PAYMENT_METHODS]);
    assert.deepEqual(
      normalizeEnabledPaymentMethods(["efectivo", "invalido", "transferencia"]),
      ["efectivo", "transferencia"],
    );
    assert.equal(DEFAULT_LAYAWAY_ENABLED, true);
    assert.ok(DEFAULT_LAYAWAY_INFO_TEXT.toLowerCase().includes("whatsapp"));
    assert.ok(DEFAULT_LAYAWAY_INFO_TEXT.toLowerCase().includes("no reserva inventario"));
  });

  it("conserva el contrato público de exactamente 4 claves en resolvePublicFinancingFromRows", () => {
    const pub = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: 3.6,
        payment_fixed_fee: 0,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: {
        msi_enabled_months: [3, 6, 12],
        enabled_payment_methods: ["efectivo", "transferencia", "msi"],
      },
    });
    assert.deepEqual(Object.keys(pub).sort(), ["enabledMonths", "minAmount", "msiEnabled", "status"]);
    assert.equal(pub.status, "ready");
    assert.deepEqual(pub.enabledMonths, [3, 6, 12]);
  });

  it("genera mensajes de WhatsApp sin costos internos, comisiones, márgenes ni datos de tarjeta", () => {
    const pendingShipping = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "06600",
    });
    const layawayMsg = buildCartWhatsappMessage({
      lines: [{ name: "PC Workstation", qty: 1, lineTotal: 25000 }],
      rawSubtotal: 25000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 25000,
      shippingState: pendingShipping,
      paymentDetail: "Apartado manual (sujeto a acuerdo)",
      selectedMsi: null,
      layawayNotice: DEFAULT_LAYAWAY_INFO_TEXT,
    });

    assert.ok(layawayMsg.includes("Apartado manual"));
    assert.ok(layawayMsg.includes("Pendiente de confirmación"));
    assert.equal(layawayMsg.includes("3.6"), false);
    assert.equal(layawayMsg.includes("comisión"), false);
    assert.equal(layawayMsg.includes("margen"), false);

    const linkMsg = buildPaymentLinkRequestMessage({
      lines: [{ name: "PC Workstation", qty: 1, lineTotal: 25000 }],
      rawSubtotal: 25000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 25000,
      shippingState: pendingShipping,
      paymentDetail: "Enlace de pago manual",
      selectedMsi: null,
      msiDisclaimer: "",
      customer: { name: "Juan Pérez", phone: "5511223344", address: "CDMX" },
    });
    assert.ok(linkMsg.includes("ENLACE DE PAGO MANUAL"));
    assert.equal(linkMsg.includes("CLIP"), false);
    assert.equal(linkMsg.includes("3.6"), false);
  });
});

describe("Etapa 4C.4.D — Pedidos manuales, canal de cobro y concurrencia obligatoria", () => {
  const VALID_ORDER = {
    customer_name: "María López",
    customer_phone: "5598765432",
    sales_channel: "local" as const,
    shipping_method: "recoger_tienda" as const,
    payment_method: "msi" as const,
    payment_channel: "terminal_fisica" as const,
    msi_months: 6,
    items: [{ item_type: "manual" as const, name: "Ensamble", qty: 1, unit_price: 8000 }],
  };

  it("acepta las 8 formas de pago activas, 7 canales de cobro y valida MSI para 'msi'", () => {
    assert.equal(ACTIVE_ORDER_PAYMENT_METHODS.length, 8);
    assert.equal(ORDER_PAYMENT_CHANNELS.length, 7);
    assert.equal(defaultPaymentChannelForMethod("enlace_pago"), "enlace_manual");
    assert.equal(defaultPaymentChannelForMethod("tarjeta_credito"), "terminal_fisica");
    assert.equal(defaultPaymentChannelForMethod("efectivo"), "mostrador");

    const parsed = manualOrderInputSchema.parse(VALID_ORDER);
    assert.equal(parsed.payment_method, "msi");
    assert.equal(parsed.payment_channel, "terminal_fisica");

    const belowMin = validateMsiSelectionForOrder({
      paymentMethod: "msi",
      msiMonths: 6,
      orderTotal: 450,
      financingConfig: BASE_CONFIG,
    });
    assert.equal(belowMin.valid, false);
  });

  it("exige expectedUpdatedAt obligatorio en edición pendiente y en actualización operativa/conciliación", () => {
    const missingPendingTs = updatePendingManualOrderSchema.safeParse({
      orderId: "11111111-1111-4111-8111-111111111111",
      order: VALID_ORDER,
    });
    assert.equal(missingPendingTs.success, false);

    const validPendingTs = updatePendingManualOrderSchema.safeParse({
      orderId: "11111111-1111-4111-8111-111111111111",
      order: VALID_ORDER,
      expectedUpdatedAt: "2026-12-09T12:00:00.000Z",
    });
    assert.equal(validPendingTs.success, true);

    const missingOpTs = updateOrderOperationalFieldsSchema.safeParse({
      orderId: "11111111-1111-4111-8111-111111111111",
      notes: "Nota actualizada",
    });
    assert.equal(missingOpTs.success, false);

    const validOpReconcile = updateOrderOperationalFieldsSchema.safeParse({
      orderId: "11111111-1111-4111-8111-111111111111",
      expectedUpdatedAt: "2026-12-09T12:00:00.000Z",
      actualCommissionAmount: 417.6,
      actualNetAmount: 9582.4,
    });
    assert.equal(validOpReconcile.success, true);
  });

  it("advierte explícitamente que cancelar no devuelve comisiones y mantiene aislamiento de módulos públicos", () => {
    const cancelPreview = buildCancellationPreview("paid", []);
    assert.ok(cancelPreview.noAutomaticRefundNotice.includes("devolución automática de comisiones"));

    const publicModuleSrc = fs.readFileSync(
      path.join(ROOT, "src", "lib", "financing-public.ts"),
      "utf8",
    );
    assert.equal(publicModuleSrc.includes("financing-defaults.server"), false);
    assert.equal(publicModuleSrc.includes("3.6"), false);
    assert.equal(publicModuleSrc.includes("12.77"), false);
    assert.equal(publicModuleSrc.includes("27.17"), false);

    const mig03 = fs.readFileSync(
      path.join(ROOT, "supabase", "migrations", "20261208000300_manual_orders.sql"),
      "utf8",
    );
    assert.ok(mig03.includes("Se requiere expected_updated_at para guardar cambios"));
    assert.ok(mig03.includes("Se requiere expected_updated_at para guardar datos operativos"));
    assert.ok(mig03.includes("ERRCODE = '40001'"));
  });
});
