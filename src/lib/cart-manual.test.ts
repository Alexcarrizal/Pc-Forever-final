import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { deepStrictEqual, match, strictEqual } from "node:assert";

import {
  CART_ITEMS_STORAGE_KEY,
  CART_PREFS_STORAGE_KEY,
  DEFAULT_CART_PREFERENCES,
  buildCartWhatsappMessage,
  buildPaymentLinkRequestMessage,
  parseStoredCartItems,
  parseStoredCartPreferences,
  reconcileCartMsiSelection,
  resolveCartShippingState,
  serializeCartPreferences,
  type CartItem,
} from "@/lib/cart-state";
import { PAYMENT_OPTIONS } from "@/lib/checkout-options";
import {
  FINANCING_DISCLAIMER,
  computeMonthlyInstallment,
  getEligiblePublicMsiOptions,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { discounted, fromCents, toCents } from "@/lib/money";

const financing6Terms: PublicFinancingOptions = {
  msiEnabled: true,
  minAmount: 500,
  enabledMonths: [3, 6, 9, 12, 18, 24],
};

const pcGamerPrueba: CartItem = {
  slug: "computadora-gamer-prueba",
  name: "Computadora Gamer Prueba",
  price: 12000,
  qty: 1,
  freeShipping: false,
};

describe("Carrito de compras, WhatsApp y formas de pago manuales", () => {
  test("1. Recalcula subtotales, descuentos y mensualidades informativas al cambiar cantidades", () => {
    const onePcTotal = fromCents(toCents(pcGamerPrueba.price) * 1);
    strictEqual(onePcTotal, 12000);
    strictEqual(computeMonthlyInstallment(onePcTotal, 12), 1000);

    const twoPcsTotal = fromCents(toCents(pcGamerPrueba.price) * 2);
    strictEqual(twoPcsTotal, 24000);

    const eligiblePlans = getEligiblePublicMsiOptions(twoPcsTotal, financing6Terms);
    strictEqual(eligiblePlans.length, 6);
    const plan12 = eligiblePlans.find((p) => p.months === 12);
    strictEqual(plan12?.months, 12);
    strictEqual(plan12?.monthlyPayment, 2000);

    // Descuento transferencia/efectivo sobre importe base
    strictEqual(discounted(24000, 5), 22800);
  });

  test("2. Persiste productos y preferencias de pago/envío en localStorage sin datos personales", () => {
    const storage = new Map<string, string>();
    const savedItems: CartItem[] = [{ ...pcGamerPrueba, qty: 2 }];
    storage.set(CART_ITEMS_STORAGE_KEY, JSON.stringify(savedItems));
    storage.set(
      CART_PREFS_STORAGE_KEY,
      serializeCartPreferences({
        shipping: "uber",
        payment: "transferencia",
        msiMonths: null,
      }),
    );

    const rawPrefs = storage.get(CART_PREFS_STORAGE_KEY) ?? "";
    deepStrictEqual(Object.keys(JSON.parse(rawPrefs)).sort(), ["msiMonths", "payment", "shipping"]);

    const reloadedItems = parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY));
    const reloadedPrefs = parseStoredCartPreferences(storage.get(CART_PREFS_STORAGE_KEY));

    strictEqual(reloadedItems.length, 1);
    strictEqual(reloadedItems[0]?.qty, 2);
    strictEqual(reloadedPrefs.shipping, "uber");
    strictEqual(reloadedPrefs.payment, "transferencia");
    strictEqual(reloadedPrefs.msiMonths, null);
  });

  test("3. Conserva exclusivamente las 3 formas de pago activas (convenir, efectivo, transferencia) y reconcilia MSI hacia convenir", () => {
    deepStrictEqual(
      PAYMENT_OPTIONS.map((o) => o.id),
      ["convenir", "efectivo", "transferencia"],
    );

    const eligible24k = getEligiblePublicMsiOptions(24000, financing6Terms);
    for (const method of ["convenir", "efectivo", "transferencia"] as const) {
      const check = reconcileCartMsiSelection({
        payment: method,
        msiMonths: 12,
        eligibleMsiPlans: eligible24k,
        financing: financing6Terms,
        subtotal: 24000,
      });
      strictEqual(check.nextPayment, method);
      strictEqual(check.nextMsiMonths, 12);
      strictEqual(check.invalidated, false);
    }

    const reducedFinancing: PublicFinancingOptions = {
      msiEnabled: true,
      minAmount: 500,
      enabledMonths: [3, 6, 9],
    };
    const invalidatedByTerm = reconcileCartMsiSelection({
      payment: "msi",
      msiMonths: 12,
      eligibleMsiPlans: getEligiblePublicMsiOptions(24000, reducedFinancing),
      financing: reducedFinancing,
      subtotal: 24000,
    });
    strictEqual(invalidatedByTerm.nextPayment, "msi");
    strictEqual(invalidatedByTerm.nextMsiMonths, null);
    strictEqual(invalidatedByTerm.invalidated, true);
    match(invalidatedByTerm.notice ?? "", /12 MSI ya no es válido/);

    const invalidatedByMin = reconcileCartMsiSelection({
      payment: "msi",
      msiMonths: 12,
      eligibleMsiPlans: getEligiblePublicMsiOptions(350, financing6Terms),
      financing: financing6Terms,
      subtotal: 350,
    });
    strictEqual(invalidatedByMin.nextPayment, "convenir");
    strictEqual(invalidatedByMin.nextMsiMonths, null);
    strictEqual(invalidatedByMin.invalidated, true);
    match(invalidatedByMin.notice ?? "", /menor al mínimo/);
  });

  test("4. Limpieza manual y deserialización segura descartan datos corruptos, personales o métodos retirados", () => {
    deepStrictEqual(parseStoredCartItems("[]"), []);
    deepStrictEqual(parseStoredCartItems("{json-corrupto"), []);
    deepStrictEqual(parseStoredCartPreferences(null), DEFAULT_CART_PREFERENCES);
    deepStrictEqual(parseStoredCartPreferences("{json-corrupto"), DEFAULT_CART_PREFERENCES);

    for (const removed of [
      "clip",
      "tarjeta_debito",
      "tarjeta_credito",
      "enlace_pago",
      "msi",
      "apartado",
    ]) {
      const parsed = parseStoredCartPreferences(
        JSON.stringify({ shipping: "paqueteria", payment: removed, msiMonths: null }),
      );
      strictEqual(parsed.payment, DEFAULT_CART_PREFERENCES.payment);
    }

    const serialized = serializeCartPreferences({
      shipping: "paqueteria",
      payment: "transferencia",
      msiMonths: null,
      ...({ customerEmail: "secreto@ejemplo.mx", customerName: "Prueba" } as Record<string, unknown>),
    });
    strictEqual(serialized.includes("customerEmail"), false);
    strictEqual(serialized.includes("customerName"), false);
  });

  test("5. Mensajes de WhatsApp y solicitud manual de enlace de pago incluyen todos los campos y respetan envío gratis/pendiente", () => {
    const pendingShipping = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "01234",
    });

    const whatsappPending = buildCartWhatsappMessage({
      lines: [{ name: "Computadora Gamer Prueba", qty: 2, lineTotal: 24000 }],
      rawSubtotal: 24000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 24000,
      shippingState: pendingShipping,
      paymentDetail: "Meses sin intereses · 12 MSI",
      selectedMsi: { months: 12, monthlyPayment: 2000 },
    });

    match(whatsappPending, /Computadora Gamer Prueba/);
    match(whatsappPending, /Paquetería · CP 01234/);
    match(whatsappPending, /Pendiente de confirmación/);
    match(whatsappPending, /Total \(solo productos\): \$24,000\.00/);
    match(whatsappPending, /12 MSI/);

    const freePickup = resolveCartShippingState({
      shipping: "recoger_tienda",
      allItemsFreeShipping: false,
    });

    const paymentLinkMsg = buildPaymentLinkRequestMessage({
      lines: [{ name: "Laptop Envío Gratis", qty: 1, lineTotal: 15000 }],
      rawSubtotal: 15000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 15000,
      shippingState: freePickup,
      paymentDetail: "Enlace de pago manual · 12 MSI",
      selectedMsi: { months: 12, monthlyPayment: 1250 },
      msiDisclaimer: FINANCING_DISCLAIMER,
      customer: {
        name: "Ana López",
        email: "ana@ejemplo.mx",
        phone: "5512345678",
        address: "Recoge en tienda",
      },
    });

    match(paymentLinkMsg, /ENLACE DE PAGO MANUAL/);
    match(paymentLinkMsg, /Recoger en tienda/);
    match(paymentLinkMsg, /Gratis \(\$0\.00 MXN\)/);
    match(paymentLinkMsg, /Total a pagar con el enlace: \$15,000\.00/);
    match(paymentLinkMsg, /Nombre: Ana López/);
    match(paymentLinkMsg, /Correo: ana@ejemplo\.mx/);
    strictEqual(paymentLinkMsg.includes("Pendiente de confirmación"), false);
  });

  test("6. La interfaz del carrito no incluye botón de pago directo, ni llamadas a createClipOrder, ni vaciado automático al abrir WhatsApp", () => {
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");
    const useCartSrc = readFileSync(resolve(process.cwd(), "src/hooks/useCart.tsx"), "utf8");

    strictEqual(cartSrc.includes("createClipOrder"), false);
    strictEqual(cartSrc.includes("handleDirectClipCheckout"), false);
    strictEqual(cartSrc.includes("isDirectClipUiEnabled"), false);
    strictEqual(cartSrc.includes("VITE_CLIP_DIRECT_CHECKOUT_ENABLED"), false);
    strictEqual(cartSrc.includes("clip-checkout-client"), false);
    strictEqual(cartSrc.includes("registerCheckoutSnapshot"), false);
    strictEqual(cartSrc.includes("Pagar ahora con CLIP"), false);

    strictEqual(useCartSrc.includes("CART_CHECKOUT_RECONCILIATION_KEY"), false);
    strictEqual(useCartSrc.includes("registerCheckoutSnapshot"), false);
    strictEqual(useCartSrc.includes("reconcilePaidOrderCart"), false);

    // Confirmar enlace WhatsApp sin onClick que vacíe el carrito ni rastros de enlaces manuales o CLIP
    match(cartSrc, /href=\{whatsappLink\}/);
    strictEqual(cartSrc.includes("Solicitar enlace de pago manual"), false);
    strictEqual(/clip/i.test(cartSrc), false);
    match(cartSrc, /h-auto min-h-11 w-full whitespace-normal px-4 py-2\.5 text-center leading-snug/);
  });
});
