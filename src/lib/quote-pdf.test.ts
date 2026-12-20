import { test } from "node:test";
import assert from "node:assert";
import { whatsappNumber } from "./quote-pdf";
test("10 dígitos se envían con lada 52", () => assert.equal(whatsappNumber("55 1234 5678"), "525512345678"));
test("número con +52 1 se normaliza", () => assert.equal(whatsappNumber("+52 1 55 1234 5678"), "525512345678"));
test("contacto sin teléfono no da número", () => assert.equal(whatsappNumber("correo@x.com"), null));
