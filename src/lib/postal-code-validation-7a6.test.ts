import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import {
  CART_PREFS_STORAGE_KEY,
  assertValidCartShippingForCheckout,
  buildCartWhatsappMessage,
  buildCartWhatsappUrl,
  buildPaymentLinkRequestMessage,
  buildPaymentLinkRequestUrl,
  evaluateCartCheckoutReadiness,
  isValidMexicanPostalCode,
  parseStoredCartPreferences,
  resolveCartShippingState,
  sanitizePostalCodeInput,
  serializeCartPreferences,
  validateMexicanPostalCode,
} from "@/lib/cart-state";
import { PAYMENT_OPTIONS, SHIPPING_OPTIONS } from "@/lib/checkout-options";
import { FINANCING_DISCLAIMER, FINANCING_MSI_MONTHS } from "@/lib/financing-public";
import { WHATSAPP_URL } from "@/lib/store-data";

const SAMPLE_LINES = [{ name: "Mouse USB de prueba", qty: 1, lineTotal: 179 }];
const MSI_LINES = [{ name: "PC Gamer Prueba", qty: 1, lineTotal: 12000 }];
const VALID_CUSTOMER = {
  name: "Carlos Ramírez",
  email: "carlos@ejemplo.mx",
  phone: "5512345678",
  address: "Calle Reforma 123",
};

describe("Etapa 7A.6 — Validación obligatoria y auditoría de código postal en carrito", () => {
  it("1. Código postal vacío bajo Paquetería bloquea WhatsApp, enlace manual y MSI", () => {
    const shippingState = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });

    assert.equal(shippingState.requiresPostalCode, true);
    assert.equal(shippingState.postalCodeValid, false);
    assert.equal(shippingState.postalCode, null);
    assert.ok(shippingState.postalCodeError);
    assert.equal(shippingState.methodSummary, "Paquetería");

    const readinessWhatsapp = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState,
      payment: "efectivo",
      hasSelectedMsiPlan: false,
      customerName: "",
      customerEmail: "",
    });
    assert.equal(readinessWhatsapp.canCheckoutWhatsapp, false);
    assert.ok(readinessWhatsapp.postalCodeBlockingMessage);

    const readinessLink = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState,
      payment: "enlace_pago",
      hasSelectedMsiPlan: false,
      customerName: VALID_CUSTOMER.name,
      customerEmail: VALID_CUSTOMER.email,
    });
    assert.equal(readinessLink.canCheckoutWhatsapp, false);
    assert.equal(readinessLink.canRequestManualPaymentLink, false);
  });

  it("2. Solo placeholder 56366 visible nunca se considera valor capturado y bloquea continuar", () => {
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");

    // Estado inicial estrictamente vacío, nunca inicializado con "56366" ni "null"
    assert.match(cartSrc, /const \[postalCode, setPostalCode\] = useState\(""\);/);
    assert.equal(cartSrc.includes('useState("56366")'), false);
    assert.match(cartSrc, /placeholder="Ej\. 56366"/);
    assert.equal(cartSrc.includes('placeholder="56366"'), false);

    // Con estado vacío (aunque placeholder sea "Ej. 56366"), el envío queda bloqueado
    const initialShipping = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });
    assert.equal(initialShipping.postalCodeValid, false);
    assert.equal(initialShipping.postalCode, null);
    assert.equal(initialShipping.methodSummary.includes("56366"), false);

    const urlRes = buildCartWhatsappUrl(WHATSAPP_URL, {
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: initialShipping,
      paymentDetail: "Efectivo",
    });
    assert.equal(urlRes.ok, false);
    assert.equal(urlRes.url, null);
  });

  it("3. Código postal de 4 dígitos se bloquea y no genera CP parcial en el resumen", () => {
    for (const shortCp of ["5636", "0100", "1234"]) {
      const validation = validateMexicanPostalCode(shortCp);
      assert.equal(validation.valid, false);
      assert.equal(validation.reason, "invalid_length");
      assert.match(validation.message ?? "", /exactamente 5 dígitos/i);

      const shippingState = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: false,
        postalCode: shortCp,
      });
      assert.equal(shippingState.postalCodeValid, false);
      assert.equal(shippingState.postalCode, null);
      assert.equal(shippingState.methodSummary, "Paquetería");
    }
  });

  it("4. Código postal de 6 dígitos es rechazado sin truncarlo silenciosamente a 5 dígitos", () => {
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");
    // El input no debe truncar silenciosamente con normalizePostalCode al escribir/pegar 6 dígitos
    assert.equal(cartSrc.includes("setPostalCode(normalizePostalCode("), false);
    assert.match(
      cartSrc,
      /onChange=\{\(e\) => setPostalCode\(sanitizePostalCodeInput\(e\.target\.value\)\)\}/,
    );

    for (const sixDigits of ["563661", "010000", "123456"]) {
      const validation = validateMexicanPostalCode(sixDigits);
      assert.equal(validation.valid, false);
      assert.equal(validation.reason, "invalid_length");
      assert.equal(isValidMexicanPostalCode(sixDigits), false);

      const shippingState = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: false,
        postalCode: sixDigits,
      });
      assert.equal(shippingState.postalCodeValid, false);
      assert.equal(shippingState.postalCode, null);
      assert.equal(shippingState.methodSummary, "Paquetería");
    }
  });

  it("5. Código postal con letras, espacios o símbolos es rechazado", () => {
    for (const invalidCp of ["5636a", "abcde", "01 00", "56-36", "   ", " 56366", "56366 "]) {
      const validation = validateMexicanPostalCode(invalidCp);
      assert.equal(validation.valid, false);
      assert.equal(validation.reason, "non_digits");
      assert.match(validation.message ?? "", /5 dígitos numéricos/i);

      const shippingState = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: false,
        postalCode: invalidCp,
      });
      assert.equal(shippingState.postalCodeValid, false);
      assert.equal(shippingState.postalCode, null);
      assert.equal(shippingState.methodSummary, "Paquetería");
    }
  });

  it("6. Código postal 56366 capturado explícitamente es aceptado y habilita continuar", () => {
    const validation = validateMexicanPostalCode("56366");
    assert.equal(validation.valid, true);
    assert.equal(validation.normalized, "56366");
    assert.equal(validation.message, null);

    const shippingState = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "56366",
    });
    assert.equal(shippingState.postalCodeValid, true);
    assert.equal(shippingState.postalCode, "56366");
    assert.equal(shippingState.postalCodeError, null);
    assert.equal(shippingState.methodSummary, "Paquetería · CP 56366");

    const readiness = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState,
      payment: "transferencia",
      hasSelectedMsiPlan: false,
      customerName: "",
      customerEmail: "",
    });
    assert.equal(readiness.canCheckoutWhatsapp, true);
    assert.equal(readiness.postalCodeBlockingMessage, null);
  });

  it("7. Código postal 01000 es aceptado como texto y conserva íntegramente el cero inicial", () => {
    const validation = validateMexicanPostalCode("01000");
    assert.equal(validation.valid, true);
    assert.equal(typeof validation.normalized, "string");
    assert.equal(validation.normalized, "01000");

    // Un número (1000) nunca debe aceptarse como CP válido
    assert.equal(validateMexicanPostalCode(1000).valid, false);

    const shippingState = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "01000",
    });
    assert.equal(shippingState.postalCodeValid, true);
    assert.equal(shippingState.postalCode, "01000");
    assert.equal(shippingState.methodSummary, "Paquetería · CP 01000");
  });

  it("8. Borrar un código postal previamente válido bloquea inmediatamente de nuevo", () => {
    const validState = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "01000",
    });
    assert.equal(validState.postalCodeValid, true);
    assert.equal(
      evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: validState,
        payment: "efectivo",
        hasSelectedMsiPlan: false,
        customerName: "",
        customerEmail: "",
      }).canCheckoutWhatsapp,
      true,
    );

    // Cliente borra el campo dejándolo vacío
    const clearedState = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });
    assert.equal(clearedState.postalCodeValid, false);
    assert.equal(clearedState.postalCode, null);
    assert.equal(
      evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: clearedState,
        payment: "efectivo",
        hasSelectedMsiPlan: false,
        customerName: "",
        customerEmail: "",
      }).canCheckoutWhatsapp,
      false,
    );

    const blockedUrl = buildCartWhatsappUrl(WHATSAPP_URL, {
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: clearedState,
      paymentDetail: "Efectivo",
    });
    assert.equal(blockedUrl.ok, false);
    assert.equal(blockedUrl.url, null);
  });

  it("9. Cambiar de Paquetería a Recoger en tienda, Entrega por acordar o Uber/DiDi permite continuar sin código postal", () => {
    const parcelBlocked = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });
    assert.equal(parcelBlocked.postalCodeValid, false);

    for (const method of ["recoger_tienda", "convenir", "uber"] as const) {
      const switched = resolveCartShippingState({
        shipping: method,
        allItemsFreeShipping: false,
        postalCode: "",
      });
      assert.equal(switched.requiresPostalCode, false);
      assert.equal(switched.postalCodeValid, true);
      assert.equal(switched.postalCodeError, null);

      const readiness = evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: switched,
        payment: "efectivo",
        hasSelectedMsiPlan: false,
        customerName: "",
        customerEmail: "",
      });
      assert.equal(readiness.canCheckoutWhatsapp, true);

      const urlRes = buildCartWhatsappUrl(WHATSAPP_URL, {
        lines: SAMPLE_LINES,
        rawSubtotal: 179,
        wholesaleSavings: 0,
        transferSavings: 0,
        total: 179,
        shippingState: switched,
        paymentDetail: "Efectivo",
      });
      assert.equal(urlRes.ok, true);
      assert.ok(urlRes.url?.startsWith(WHATSAPP_URL));
    }
  });

  it("10. Envío gratuito por paquetería sin código postal permanece bloqueado hasta capturar 5 dígitos válidos", () => {
    const freeParcelNoCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: true,
      postalCode: "",
    });
    assert.equal(freeParcelNoCp.isFreeShipping, true);
    assert.equal(freeParcelNoCp.isPendingQuote, false);
    assert.equal(freeParcelNoCp.requiresPostalCode, true);
    assert.equal(freeParcelNoCp.postalCodeValid, false);
    assert.ok(freeParcelNoCp.postalCodeError);

    const blockedReadiness = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState: freeParcelNoCp,
      payment: "transferencia",
      hasSelectedMsiPlan: false,
      customerName: "",
      customerEmail: "",
    });
    assert.equal(blockedReadiness.canCheckoutWhatsapp, false);

    const blockedUrl = buildCartWhatsappUrl(WHATSAPP_URL, {
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: freeParcelNoCp,
      paymentDetail: "Transferencia bancaria / SPEI",
    });
    assert.equal(blockedUrl.ok, false);

    // Al capturar un CP válido con cero inicial, se habilita conservando envío Gratis
    const freeParcelWithCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: true,
      postalCode: "01000",
    });
    assert.equal(freeParcelWithCp.isFreeShipping, true);
    assert.equal(freeParcelWithCp.postalCodeValid, true);
    assert.equal(freeParcelWithCp.methodSummary, "Paquetería · CP 01000");

    const allowedUrl = buildCartWhatsappUrl(WHATSAPP_URL, {
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: freeParcelWithCp,
      paymentDetail: "Transferencia bancaria / SPEI",
    });
    assert.equal(allowedUrl.ok, true);
    assert.match(decodeURIComponent(allowedUrl.url ?? ""), /Paquetería · CP 01000/);
    assert.match(decodeURIComponent(allowedUrl.url ?? ""), /Gratis \(\$0\.00 MXN\)/);
  });

  it("11. Solicitud de enlace de pago manual sin código postal se bloquea (incluso con nombre y correo válidos)", () => {
    const missingCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });

    const readiness = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState: missingCp,
      payment: "enlace_pago",
      hasSelectedMsiPlan: false,
      customerName: VALID_CUSTOMER.name,
      customerEmail: VALID_CUSTOMER.email,
    });
    assert.equal(readiness.canRequestManualPaymentLink, false);
    assert.equal(readiness.canCheckoutWhatsapp, false);

    const urlRes = buildPaymentLinkRequestUrl(WHATSAPP_URL, {
      payment: "enlace_pago",
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: missingCp,
      paymentDetail: "Enlace de pago manual (1 exhibición)",
      selectedMsi: null,
      customer: VALID_CUSTOMER,
    });
    assert.equal(urlRes.ok, false);
    assert.equal(urlRes.url, null);
    assert.match(urlRes.error ?? "", /código postal/i);
  });

  it("12. Solicitud de enlace a meses sin intereses (MSI) sin código postal se bloquea", () => {
    const missingCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "",
    });

    const readiness = evaluateCartCheckoutReadiness({
      hasBlockingCartIssues: false,
      shippingState: missingCp,
      payment: "msi",
      hasSelectedMsiPlan: true,
      customerName: VALID_CUSTOMER.name,
      customerEmail: VALID_CUSTOMER.email,
    });
    assert.equal(readiness.canRequestManualPaymentLink, false);
    assert.equal(readiness.canCheckoutWhatsapp, false);

    const urlRes = buildPaymentLinkRequestUrl(WHATSAPP_URL, {
      payment: "msi",
      lines: MSI_LINES,
      rawSubtotal: 12000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 12000,
      shippingState: missingCp,
      paymentDetail: "Meses sin intereses (MSI) · 12 MSI",
      selectedMsi: { months: 12, monthlyPayment: 1000 },
      msiDisclaimer: FINANCING_DISCLAIMER,
      customer: VALID_CUSTOMER,
    });
    assert.equal(urlRes.ok, false);
    assert.equal(urlRes.url, null);
    assert.match(urlRes.error ?? "", /código postal/i);
  });

  it("13. Los mensajes de WhatsApp y enlace manual incluyen exactamente el código postal capturado (con cero inicial)", () => {
    const leadingZeroShipping = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "01000",
    });

    const whatsappMsg = buildCartWhatsappMessage({
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: leadingZeroShipping,
      paymentDetail: "Efectivo",
    });
    assert.match(whatsappMsg, /Método de entrega: Paquetería · CP 01000/);

    const paymentLinkMsg = buildPaymentLinkRequestMessage({
      lines: MSI_LINES,
      rawSubtotal: 12000,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 12000,
      shippingState: leadingZeroShipping,
      paymentDetail: "Meses sin intereses (MSI) · 12 MSI",
      selectedMsi: { months: 12, monthlyPayment: 1000 },
      msiDisclaimer: FINANCING_DISCLAIMER,
      customer: VALID_CUSTOMER,
    });
    assert.match(paymentLinkMsg, /Método de entrega: Paquetería · CP 01000/);

    const whatsappUrl = buildCartWhatsappUrl(WHATSAPP_URL, {
      lines: SAMPLE_LINES,
      rawSubtotal: 179,
      wholesaleSavings: 0,
      transferSavings: 0,
      total: 179,
      shippingState: leadingZeroShipping,
      paymentDetail: "Efectivo",
    });
    assert.equal(whatsappUrl.ok, true);
    assert.match(decodeURIComponent(whatsappUrl.url ?? ""), /CP 01000/);
  });

  it("14. La invocación directa de funciones de generación o acción con CP inválido bajo Paquetería se bloquea", () => {
    const invalidInputs = ["", "1234", "123456", "5636a", "   "];
    for (const badCp of invalidInputs) {
      const badShipping = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: false,
        postalCode: badCp,
      });

      assert.throws(() => assertValidCartShippingForCheckout(badShipping), /código postal/i);
      assert.throws(
        () =>
          buildCartWhatsappMessage({
            lines: SAMPLE_LINES,
            rawSubtotal: 179,
            wholesaleSavings: 0,
            transferSavings: 0,
            total: 179,
            shippingState: badShipping,
            paymentDetail: "Efectivo",
          }),
        /código postal/i,
      );
      assert.throws(
        () =>
          buildPaymentLinkRequestMessage({
            lines: SAMPLE_LINES,
            rawSubtotal: 179,
            wholesaleSavings: 0,
            transferSavings: 0,
            total: 179,
            shippingState: badShipping,
            paymentDetail: "Enlace de pago manual (1 exhibición)",
            customer: VALID_CUSTOMER,
          }),
        /código postal/i,
      );

      const urlWhatsapp = buildCartWhatsappUrl(WHATSAPP_URL, {
        lines: SAMPLE_LINES,
        rawSubtotal: 179,
        wholesaleSavings: 0,
        transferSavings: 0,
        total: 179,
        shippingState: badShipping,
        paymentDetail: "Efectivo",
      });
      assert.equal(urlWhatsapp.ok, false);
      assert.equal(urlWhatsapp.url, null);

      const urlLink = buildPaymentLinkRequestUrl(WHATSAPP_URL, {
        payment: "enlace_pago",
        lines: SAMPLE_LINES,
        rawSubtotal: 179,
        wholesaleSavings: 0,
        transferSavings: 0,
        total: 179,
        shippingState: badShipping,
        paymentDetail: "Enlace de pago manual (1 exhibición)",
        customer: VALID_CUSTOMER,
      });
      assert.equal(urlLink.ok, false);
      assert.equal(urlLink.url, null);
    }

    // También bloquea si un invocador pasa un objeto parcial de paquetería sin CP en methodSummary
    assert.throws(
      () =>
        buildCartWhatsappMessage({
          lines: SAMPLE_LINES,
          rawSubtotal: 179,
          wholesaleSavings: 0,
          transferSavings: 0,
          total: 179,
          shippingState: {
            method: "paqueteria",
            isPendingQuote: true,
            isFreeShipping: false,
            methodSummary: "Paquetería",
          },
          paymentDetail: "Efectivo",
        }),
      /código postal/i,
    );

    // Verificación estructural en carrito.tsx: los botones de WhatsApp respetan canContinueWhatsapp y tienen guardia en onClick
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");
    assert.match(cartSrc, /!canContinueWhatsapp \|\| !whatsappLink/);
    assert.match(cartSrc, /if \(!canContinueWhatsapp \|\| !shippingState\.postalCodeValid\)/);
    assert.match(cartSrc, /e\.preventDefault\(\)/);
  });

  it("15. Después de recargar la página, Paquetería nunca inyecta el placeholder ni datos corruptos de localStorage y preserva 8 pagos, 6 MSI y 4 envíos", () => {
    const storage = new Map<string, string>();
    // Simular guardado normal de preferencias con Paquetería
    storage.set(
      CART_PREFS_STORAGE_KEY,
      serializeCartPreferences({
        shipping: "paqueteria",
        payment: "efectivo",
        msiMonths: null,
      }),
    );

    // Incluso si alguien manipula localStorage intentando inyectar un CP falso o el placeholder
    const tamperedRaw = JSON.stringify({
      shipping: "paqueteria",
      payment: "efectivo",
      msiMonths: null,
      postalCode: "56366",
    });
    const reloadedPrefs = parseStoredCartPreferences(tamperedRaw);
    assert.equal(reloadedPrefs.shipping, "paqueteria");
    assert.equal(reloadedPrefs.payment, "efectivo");
    assert.equal("postalCode" in reloadedPrefs, false);

    // Tras recargar, el estado del carrito mantiene Paquetería y postalCode arranca vacío ("") -> bloqueado hasta captura explícita
    const shippingAfterReload = resolveCartShippingState({
      shipping: reloadedPrefs.shipping,
      allItemsFreeShipping: false,
      postalCode: "",
    });
    assert.equal(shippingAfterReload.requiresPostalCode, true);
    assert.equal(shippingAfterReload.postalCodeValid, false);
    assert.equal(shippingAfterReload.postalCode, null);

    // Confirmar que las 3 formas de pago activas en tienda, 6 plazos MSI y 4 métodos de envío permanecen intactos
    assert.equal(PAYMENT_OPTIONS.length, 3);
    assert.equal(FINANCING_MSI_MONTHS.length, 6);
    assert.equal(SHIPPING_OPTIONS.length, 4);
  });
});

describe("Etapa 7A.6.1 — Corrección visual final del campo de código postal", () => {
  it("1. sanitizePostalCodeInput convierte vacío, null, undefined y literales 'null'/'undefined' siempre en ''", () => {
    assert.equal(sanitizePostalCodeInput(""), "");
    assert.equal(sanitizePostalCodeInput(null), "");
    assert.equal(sanitizePostalCodeInput(undefined), "");
    assert.equal(sanitizePostalCodeInput("null"), "");
    assert.equal(sanitizePostalCodeInput("NULL"), "");
    assert.equal(sanitizePostalCodeInput("  null  "), "");
    assert.equal(sanitizePostalCodeInput("undefined"), "");
    assert.equal(sanitizePostalCodeInput("UNDEFINED"), "");
    assert.equal(sanitizePostalCodeInput(12345), "");
    assert.equal(sanitizePostalCodeInput(0), "");
  });

  it("2. sanitizePostalCodeInput conserva ceros iniciales y entradas inválidas sin truncar para validación estricta", () => {
    assert.equal(sanitizePostalCodeInput("01000"), "01000");
    assert.equal(sanitizePostalCodeInput("56366"), "56366");
    assert.equal(sanitizePostalCodeInput("5636"), "5636");
    assert.equal(sanitizePostalCodeInput("123456"), "123456");
    assert.equal(sanitizePostalCodeInput("5636a"), "5636a");

    assert.equal(validateMexicanPostalCode(sanitizePostalCodeInput("01000")).valid, true);
    assert.equal(validateMexicanPostalCode(sanitizePostalCodeInput("5636")).valid, false);
    assert.equal(validateMexicanPostalCode(sanitizePostalCodeInput("123456")).valid, false);
    assert.equal(validateMexicanPostalCode(sanitizePostalCodeInput("5636a")).valid, false);
  });

  it("3. Al borrar el código postal o recibir 'null'/null, el valor queda en '' y mantiene bloqueados WhatsApp, enlace manual y MSI (incluso con envío gratis)", () => {
    for (const clearedInput of ["", null, undefined, "null", "NULL"]) {
      const safeValue = sanitizePostalCodeInput(clearedInput);
      assert.equal(safeValue, "");

      const shippingPaid = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: false,
        postalCode: safeValue,
      });
      assert.equal(shippingPaid.postalCodeValid, false);
      assert.equal(shippingPaid.postalCode, null);

      const shippingFree = resolveCartShippingState({
        shipping: "paqueteria",
        allItemsFreeShipping: true,
        postalCode: safeValue,
      });
      assert.equal(shippingFree.isFreeShipping, true);
      assert.equal(shippingFree.requiresPostalCode, true);
      assert.equal(shippingFree.postalCodeValid, false);

      const readinessWhatsapp = evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: shippingFree,
        payment: "efectivo",
        hasSelectedMsiPlan: false,
        customerName: "",
        customerEmail: "",
      });
      assert.equal(readinessWhatsapp.canCheckoutWhatsapp, false);

      const readinessLink = evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: shippingPaid,
        payment: "enlace_pago",
        hasSelectedMsiPlan: false,
        customerName: VALID_CUSTOMER.name,
        customerEmail: VALID_CUSTOMER.email,
      });
      assert.equal(readinessLink.canRequestManualPaymentLink, false);

      const readinessMsi = evaluateCartCheckoutReadiness({
        hasBlockingCartIssues: false,
        shippingState: shippingPaid,
        payment: "msi",
        hasSelectedMsiPlan: true,
        customerName: VALID_CUSTOMER.name,
        customerEmail: VALID_CUSTOMER.email,
      });
      assert.equal(readinessMsi.canRequestManualPaymentLink, false);
    }
  });

  it("4. El campo #envio-cp usa placeholder 'Ej. 56366', valor controlado saneado y protección contra autocompletado", () => {
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");

    assert.match(cartSrc, /const safePostalCode = sanitizePostalCodeInput\(postalCode\);/);
    assert.match(cartSrc, /value=\{safePostalCode\}/);
    assert.match(cartSrc, /placeholder="Ej\. 56366"/);
    assert.equal(cartSrc.includes('placeholder="56366"'), false);
    assert.match(cartSrc, /id="envio-cp"[\s\S]*?autoComplete="off"/);
    assert.match(cartSrc, /id="envio-cp"[\s\S]*?data-lpignore="true"/);
    assert.match(cartSrc, /id="envio-cp"[\s\S]*?data-1p-ignore="true"/);
    assert.match(cartSrc, /id="envio-cp"[\s\S]*?data-bwignore="true"/);
    assert.equal(cartSrc.includes('autoComplete="postal-code"'), false);
  });
});
