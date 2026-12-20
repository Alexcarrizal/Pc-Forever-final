import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  ADMIN_INVENTORY_MODE_OPTIONS,
  normalizeAdminProductRow,
  parseAdminStockInput,
  productSchema,
  productUpdateSchema,
  resolveAdminProductInventoryPayload,
} from "@/lib/admin.shared";
import { resolveCartShippingState } from "@/lib/cart-state";
import { calculateInternalCommission } from "@/lib/financing";
import { DEFAULT_PRICING } from "@/lib/financing-defaults.server";
import { computeBreakdown, costInMxn, suggestedPrice, type PricingConfig } from "@/lib/pricing";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  resolveProductAvailability,
} from "@/lib/product-availability";

const ROOT = process.cwd();

const BASE_PRODUCT_INPUT = {
  slug: "ssd-nvme-1tb",
  name: "SSD NVMe 1TB",
  sku: "SSD-1TB",
  category_id: "11111111-1111-4111-8111-111111111111",
  brand_id: "22222222-2222-4222-8222-222222222222",
  price: 179,
  old_price: null,
  badge: null,
  description: "Unidad de estado sólido NVMe.",
  processor: null,
  ram: null,
  storage: null,
  motherboard: null,
  pc_case: null,
  power_supply: null,
  graphics_card: null,
  operating_system: null,
  warranty: null,
  extras: null,
  image_url: null,
  gallery: [],
  video_url: null,
  weight_kg: 1,
  length_cm: 30,
  width_cm: 30,
  height_cm: 30,
  specs: "",
  is_featured: false,
  is_active: true,
  free_shipping: false,
};

describe("Etapa 7A.1 — Gestión de inventario en productos (stock e inventory_mode)", () => {
  it("expone exactamente los tres modos de inventario existentes con sus etiquetas comerciales", () => {
    assert.deepEqual(
      ADMIN_INVENTORY_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
      [
        { value: "tracked", label: "Controlar existencias" },
        { value: "backorder", label: "Disponible bajo pedido" },
        { value: "untracked", label: "Sin control de inventario" },
      ],
    );
  });

  it("valida estrictamente cantidades enteras no negativas para el modo tracked", () => {
    for (const valid of ["0", "1", "25", "999999", " 42 "]) {
      const parsed = parseAdminStockInput(valid);
      assert.equal(parsed.valid, true, `debió aceptar "${valid}"`);
    }

    for (const invalid of ["", "   ", "-1", "-10", "1.5", "0.25", "abc", "1e3", "1000000", "+5"]) {
      const parsed = parseAdminStockInput(invalid);
      assert.equal(parsed.valid, false, `debió rechazar "${invalid}"`);

      const payload = resolveAdminProductInventoryPayload({
        inventory_mode: "tracked",
        stock: invalid,
      });
      assert.equal(payload.ok, false, `tracked debió bloquear "${invalid}"`);
    }
  });

  it("resuelve payload seguro para tracked, backorder y untracked sin alterar el esquema SQL", () => {
    assert.deepEqual(
      resolveAdminProductInventoryPayload({ inventory_mode: "tracked", stock: "12" }),
      { ok: true, inventory_mode: "tracked", stock: 12 },
    );
    assert.deepEqual(
      resolveAdminProductInventoryPayload({ inventory_mode: "tracked", stock: "0" }),
      { ok: true, inventory_mode: "tracked", stock: 0 },
    );
    assert.deepEqual(
      resolveAdminProductInventoryPayload({ inventory_mode: "backorder", stock: "" }),
      { ok: true, inventory_mode: "backorder", stock: 0 },
    );
    assert.deepEqual(
      resolveAdminProductInventoryPayload({ inventory_mode: "untracked", stock: "" }),
      { ok: true, inventory_mode: "untracked", stock: 0 },
    );
  });

  it("persiste y recupera ambos campos (stock e inventory_mode) en productSchema y normalizeAdminProductRow", () => {
    for (const scenario of [
      { inventory_mode: "tracked" as const, stock: 7 },
      { inventory_mode: "tracked" as const, stock: 0 },
      { inventory_mode: "backorder" as const, stock: 0 },
      { inventory_mode: "untracked" as const, stock: 0 },
    ]) {
      const parsed = productSchema.parse({
        ...BASE_PRODUCT_INPUT,
        inventory_mode: scenario.inventory_mode,
        stock: scenario.stock,
      });
      assert.equal(parsed.inventory_mode, scenario.inventory_mode);
      assert.equal(parsed.stock, scenario.stock);

      const recovered = normalizeAdminProductRow({
        id: "33333333-3333-4333-8333-333333333333",
        ...parsed,
        price: String(parsed.price),
        old_price: null,
      });
      assert.equal(recovered.inventory_mode, scenario.inventory_mode);
      assert.equal(recovered.stock, scenario.stock);
    }

    // Rechaza valores inválidos en servidor
    assert.equal(
      productSchema.safeParse({ ...BASE_PRODUCT_INPUT, inventory_mode: "invalido" }).success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...BASE_PRODUCT_INPUT, inventory_mode: "tracked", stock: -3 })
        .success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...BASE_PRODUCT_INPUT, inventory_mode: "tracked", stock: 2.5 })
        .success,
      false,
    );

    // La edición rápida de precio en tabla no debe sobrescribir stock a 0 cuando se omite stock
    const inlinePatch = productUpdateSchema.parse({
      id: "33333333-3333-4333-8333-333333333333",
      price: 250,
      old_price: null,
      is_active: true,
    });
    assert.equal(inlinePatch.stock, undefined);
    assert.equal(inlinePatch.inventory_mode, undefined);
  });

  it("previsualiza correctamente el estado de disponibilidad para los tres modos y mantiene reglas de envío gratis", () => {
    const trackedInStock = resolveProductAvailability({
      is_active: true,
      price: 179,
      stock: 5,
      inventory_mode: "tracked",
    });
    assert.equal(getProductAvailabilityLabel(trackedInStock), "En existencia");
    assert.equal(getProductAvailabilityTone(trackedInStock), "success");
    assert.equal(trackedInStock.availableStock, 5);

    const trackedSoldOut = resolveProductAvailability({
      is_active: true,
      price: 179,
      stock: 0,
      inventory_mode: "tracked",
    });
    assert.equal(getProductAvailabilityLabel(trackedSoldOut), "Agotado");
    assert.equal(getProductAvailabilityTone(trackedSoldOut), "destructive");
    assert.equal(trackedSoldOut.purchasable, false);

    const backorder = resolveProductAvailability({
      is_active: true,
      price: 179,
      stock: 0,
      inventory_mode: "backorder",
    });
    assert.equal(getProductAvailabilityLabel(backorder), "Sobre pedido");
    assert.equal(getProductAvailabilityTone(backorder), "warning");
    assert.equal(backorder.purchasable, true);

    const untracked = resolveProductAvailability({
      is_active: true,
      price: 179,
      stock: 0,
      inventory_mode: "untracked",
    });
    assert.equal(getProductAvailabilityLabel(untracked), "Disponible");
    assert.equal(getProductAvailabilityTone(untracked), "info");
    assert.equal(untracked.purchasable, true);

    // Restricción existente de envío gratis: 'convenir' permanece pendiente de cotización incluso con envío gratis
    const convenirFree = resolveCartShippingState({
      shipping: "convenir",
      allItemsFreeShipping: true,
    });
    assert.equal(convenirFree.isPendingQuote, true);
    assert.equal(convenirFree.isFreeShipping, false);
  });
});

describe("Etapa 7A.1 — Simulación interna de comisiones sobre precio público vigente", () => {
  const cfg: PricingConfig = {
    ...DEFAULT_PRICING,
    rounding: "peso",
    payment_fee: 3.6,
    payment_fixed_fee: 0,
    payment_fee_iva: 16,
  };

  it("calcula el caso de prueba ($100 + 16% IVA = $116, margen 35% -> $179) sobre el precio público sin recargo", () => {
    const realCost = costInMxn(100, "MXN", 1, true);
    assert.equal(realCost, 116);

    const autoPrice = suggestedPrice(realCost, 35, "peso");
    assert.equal(autoPrice, 179);

    const breakdown = computeBreakdown({
      cost: realCost,
      targetMargin: 35,
      publicPrice: autoPrice,
      cfg,
    });

    // Conserva intactos los cálculos comerciales base
    assert.equal(breakdown.suggested, 179);
    assert.equal(breakdown.profit, 63);

    // Paridad exacta centavo a centavo con la función centralizada calculateInternalCommission
    // (idéntica a private.compute_order_internal_commission en PostgreSQL: 2 pasos en centavos)
    const central = calculateInternalCommission({
      saleAmount: 179,
      msiMonths: null,
      payment_fee: cfg.payment_fee,
      payment_fixed_fee: cfg.payment_fixed_fee ?? 0,
      payment_fee_iva: cfg.payment_fee_iva,
      msi_rates: cfg.msi_rates,
    });

    assert.equal(breakdown.commissionConfigValid, true);
    assert.equal(breakdown.commissionBeforeIvaAmount, central.commissionBeforeIvaAmount); // $6.44
    assert.equal(breakdown.commissionIvaAmount, central.ivaAmount); // $1.03
    assert.equal(breakdown.cardFeeAmount, central.totalFeeAmount); // $7.47 (no $6.68 heredado)
    assert.equal(breakdown.netReceivedAfterFee, central.estimatedNetAmount); // $171.53
    assert.equal(breakdown.netProfitAfterFee, 55.53); // $171.53 - $116.00 (no $63.00 heredado)
    assert.notEqual(breakdown.netProfitAfterFee, breakdown.profit);

    // La referencia administrativa para recuperar comisión es independiente y nunca altera el precio público
    assert.equal(breakdown.recoveryReferencePrice, 186.81);
    assert.equal(breakdown.suggested, 179);
  });

  it("usa dinámicamente la configuración financiera vigente (tasa base, cuota fija e IVA) sin tarifas fijas en código", () => {
    const customCfg: PricingConfig = {
      ...cfg,
      payment_fee: 4.0,
      payment_fixed_fee: 5.0,
      payment_fee_iva: 16,
    };
    const breakdown = computeBreakdown({
      cost: 116,
      targetMargin: 35,
      publicPrice: 179,
      cfg: customCfg,
    });

    // 179 * 4% = 7.16 + 5.00 fija = 12.16; IVA 16% = 1.95; total = 14.11; neto = 164.89; utilidad = 48.89
    assert.equal(breakdown.commissionBeforeIvaAmount, 12.16);
    assert.equal(breakdown.commissionIvaAmount, 1.95);
    assert.equal(breakdown.cardFeeAmount, 14.11);
    assert.equal(breakdown.netReceivedAfterFee, 164.89);
    assert.equal(breakdown.netProfitAfterFee, 48.89);
  });

  it("verificación estructural de archivos de administración modificados", () => {
    const productsPanelSrc = fs.readFileSync(
      path.join(ROOT, "src/components/admin/ProductsPanel.tsx"),
      "utf8",
    );
    const adminFnSrc = fs.readFileSync(
      path.join(ROOT, "src/lib/admin.functions.ts"),
      "utf8",
    );
    const pricingSectionSrc = fs.readFileSync(
      path.join(ROOT, "src/components/admin/PricingSection.tsx"),
      "utf8",
    );

    assert.match(productsPanelSrc, /Configuración de inventario/);
    assert.match(productsPanelSrc, /inventory_mode/);
    assert.match(productsPanelSrc, /Previsualización de disponibilidad/);
    assert.match(adminFnSrc, /stock,inventory_mode/);
    assert.match(pricingSectionSrc, /Simulación interna de comisiones \(sobre precio público\)/);
    assert.match(pricingSectionSrc, /Neto recibido estimado/);
    assert.match(pricingSectionSrc, /Utilidad comercial tras comisión/);
    assert.doesNotMatch(pricingSectionSrc, /Precio ÷ \(1 − comisión\)/);
  });
});
