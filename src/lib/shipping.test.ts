import { describe, test } from "node:test";
import { deepStrictEqual, match, strictEqual } from "node:assert";

import {
  DEFAULT_CART_PREFERENCES,
  isValidShippingMethod,
  parseStoredCartPreferences,
  resolveCartShippingState,
  serializeCartPreferences,
} from "@/lib/cart-state";
import { SHIPPING_OPTIONS, type ShippingMethod } from "@/lib/checkout-options";

describe("Métodos de envío y envío gratuito", () => {
  test("1. Recoger en tienda: siempre gratis ($0.00 MXN) y sin cotización pendiente", () => {
    const state = resolveCartShippingState({
      shipping: "recoger_tienda",
      allItemsFreeShipping: false,
    });

    strictEqual(state.method, "recoger_tienda");
    strictEqual(state.isStorePickup, true);
    strictEqual(state.isAgreementMethod, false);
    strictEqual(state.isVariableMethod, false);
    strictEqual(state.isFreeShipping, true);
    strictEqual(state.isPendingQuote, false);
    strictEqual(state.requiresPostalCode, false);
    strictEqual(state.postalCodeValid, true);
    strictEqual(state.shippingCostLabel, "Gratis");
    strictEqual(state.summaryValue, "Gratis");
    strictEqual(state.totalLabel, "Total");
    strictEqual(state.pendingProductsOnlyNotice, null);
    strictEqual(state.pendingWhatsappNotice, null);
  });

  test("2. Entrega o envío por acordar (convenir): siempre pendiente de cotización incluso con envío gratuito", () => {
    const withoutFree = resolveCartShippingState({
      shipping: "convenir",
      allItemsFreeShipping: false,
    });
    const withFree = resolveCartShippingState({
      shipping: "convenir",
      allItemsFreeShipping: true,
    });

    for (const state of [withoutFree, withFree]) {
      strictEqual(state.method, "convenir");
      strictEqual(state.isAgreementMethod, true);
      strictEqual(state.isFreeShipping, false);
      strictEqual(state.isPendingQuote, true);
      strictEqual(state.requiresPostalCode, false);
      strictEqual(state.postalCodeValid, true);
      strictEqual(state.shippingCostLabel, "Pendiente de cotización");
      strictEqual(state.totalLabel, "Total (solo productos)");
      match(state.pendingProductsOnlyNotice ?? "", /únicamente a los productos/);
      match(state.pendingWhatsappNotice ?? "", /WhatsApp/);
    }
  });

  test("3. Uber o DiDi: pendiente de cotización sin envío gratis y gratis cuando todos los productos tienen envío gratis", () => {
    const pending = resolveCartShippingState({
      shipping: "uber",
      allItemsFreeShipping: false,
    });
    strictEqual(pending.isVariableMethod, true);
    strictEqual(pending.isFreeShipping, false);
    strictEqual(pending.isPendingQuote, true);
    strictEqual(pending.requiresPostalCode, false);
    strictEqual(pending.summaryValue, "Pendiente de cotización");
    strictEqual(pending.totalLabel, "Total (solo productos)");

    const free = resolveCartShippingState({
      shipping: "uber",
      allItemsFreeShipping: true,
    });
    strictEqual(free.isVariableMethod, true);
    strictEqual(free.isFreeShipping, true);
    strictEqual(free.isPendingQuote, false);
    strictEqual(free.summaryValue, "Gratis");
    strictEqual(free.totalLabel, "Total");
    strictEqual(free.pendingProductsOnlyNotice, null);
    strictEqual(free.pendingWhatsappNotice, null);
  });

  test("4. Paquetería: exige código postal y respeta envío gratuito cuando todos los artículos califican", () => {
    const pending = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "56366",
    });
    strictEqual(pending.isVariableMethod, true);
    strictEqual(pending.requiresPostalCode, true);
    strictEqual(pending.postalCodeValid, true);
    strictEqual(pending.isFreeShipping, false);
    strictEqual(pending.isPendingQuote, true);
    strictEqual(pending.methodSummary, "Paquetería · CP 56366");
    strictEqual(pending.totalLabel, "Total (solo productos)");

    const free = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: true,
      postalCode: "01234",
    });
    strictEqual(free.isFreeShipping, true);
    strictEqual(free.isPendingQuote, false);
    strictEqual(free.postalCodeValid, true);
    strictEqual(free.methodSummary, "Paquetería · CP 01234");
    strictEqual(free.shippingCostLabel, "Gratis");
    strictEqual(free.totalLabel, "Total");
    strictEqual(free.pendingProductsOnlyNotice, null);
    strictEqual(free.pendingWhatsappNotice, null);
  });

  test("5. Carritos mixtos (gratis + no gratis): mantienen pendiente en Uber/Paquetería y gratis en Recoger en tienda", () => {
    const allItemsFreeShipping = [true, false].every(Boolean);

    const uberMixed = resolveCartShippingState({ shipping: "uber", allItemsFreeShipping });
    const parcelMixed = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping,
      postalCode: "56366",
    });
    const pickupMixed = resolveCartShippingState({
      shipping: "recoger_tienda",
      allItemsFreeShipping,
    });

    strictEqual(uberMixed.isPendingQuote, true);
    strictEqual(parcelMixed.isPendingQuote, true);
    strictEqual(pickupMixed.isPendingQuote, false);
    strictEqual(pickupMixed.isFreeShipping, true);
  });

  test("6. Persistencia de los cuatro métodos de envío y compatibilidad de 'convenir' sin datos personales", () => {
    deepStrictEqual(
      SHIPPING_OPTIONS.map((o) => o.id),
      ["recoger_tienda", "convenir", "uber", "paqueteria"],
    );

    const convenirOption = SHIPPING_OPTIONS.find((o) => o.id === "convenir");
    strictEqual(convenirOption?.label, "Entrega o envío por acordar");

    for (const method of ["recoger_tienda", "convenir", "uber", "paqueteria"] as ShippingMethod[]) {
      strictEqual(isValidShippingMethod(method), true);
      const raw = serializeCartPreferences({
        shipping: method,
        payment: "convenir",
        msiMonths: null,
      });
      const parsed = parseStoredCartPreferences(raw);
      strictEqual(parsed.shipping, method);
      deepStrictEqual(Object.keys(JSON.parse(raw)).sort(), ["msiMonths", "payment", "shipping"]);
    }

    strictEqual(isValidShippingMethod("express_falso"), false);
    const fallback = parseStoredCartPreferences(JSON.stringify({ shipping: "express_falso" }));
    strictEqual(fallback.shipping, DEFAULT_CART_PREFERENCES.shipping);
  });
});
