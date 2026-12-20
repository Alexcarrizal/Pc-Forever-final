import { describe, test } from "node:test";
import { strictEqual } from "node:assert";

import {
  isValidMexicanPostalCode,
  normalizePostalCode,
  resolveCartShippingState,
} from "@/lib/cart-state";
import { isValidPostalCodeText, MEXICAN_POSTAL_CODE_REGEX } from "@/lib/orders.shared";

describe("Validación de código postal mexicano (5 dígitos)", () => {
  test("1. Acepta códigos postales válidos de 5 dígitos incluyendo ceros iniciales", () => {
    for (const valid of ["56366", "01234", "00001", "06600", "99999"]) {
      strictEqual(isValidMexicanPostalCode(valid), true);
      strictEqual(isValidPostalCodeText(valid), true);
      strictEqual(MEXICAN_POSTAL_CODE_REGEX.test(valid), true);
    }
  });

  test("2. Conserva íntegramente el cero inicial al normalizar texto de entrada", () => {
    strictEqual(normalizePostalCode("01234"), "01234");
    strictEqual(normalizePostalCode(" 01-234 "), "01234");
    strictEqual(normalizePostalCode("012345678"), "01234");
    strictEqual(normalizePostalCode("0a6b6c0d0"), "06600");
    strictEqual(normalizePostalCode(""), "");
    strictEqual(normalizePostalCode(null), "");
    strictEqual(normalizePostalCode(undefined), "");
  });

  test("3. Rechaza formatos inválidos (vacío, omitido, 4 dígitos, 6 dígitos, letras y caracteres especiales)", () => {
    const invalidCases: unknown[] = [
      "",
      "   ",
      undefined,
      null,
      "1234",
      "0123",
      "123456",
      "5636a",
      "abcde",
      "56-366",
      "56 366",
      "56366\n",
      12345,
    ];

    for (const invalid of invalidCases) {
      strictEqual(
        isValidMexicanPostalCode(typeof invalid === "string" ? invalid : undefined),
        false,
      );
      strictEqual(isValidPostalCodeText(invalid), false);
    }
  });

  test("4. Paquetería exige CP válido (incluso con envío gratis) y muestra el CP exacto en el resumen", () => {
    const missingCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: true,
      postalCode: "",
    });
    strictEqual(missingCp.requiresPostalCode, true);
    strictEqual(missingCp.postalCodeValid, false);

    const shortCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: false,
      postalCode: "0123",
    });
    strictEqual(shortCp.postalCodeValid, false);

    const leadingZeroCp = resolveCartShippingState({
      shipping: "paqueteria",
      allItemsFreeShipping: true,
      postalCode: "01234",
    });
    strictEqual(leadingZeroCp.postalCodeValid, true);
    strictEqual(leadingZeroCp.methodSummary, "Paquetería · CP 01234");
  });

  test("5. Recoger en tienda, Uber/DiDi y A convenir no exigen código postal", () => {
    for (const shipping of ["recoger_tienda", "uber", "convenir"] as const) {
      const state = resolveCartShippingState({
        shipping,
        allItemsFreeShipping: false,
        postalCode: "",
      });
      strictEqual(state.requiresPostalCode, false);
      strictEqual(state.postalCodeValid, true);
    }
  });
});
