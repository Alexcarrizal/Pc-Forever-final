import { describe, test } from "node:test";
import { strictEqual } from "node:assert";
import { costInMxn, suggestedPrice } from "./pricing";

// Regla: al cambiar el costo de un producto, el precio público se recalcula
// solo con el margen del producto/categoría y el redondeo configurado
// (mismo cálculo que aplica el disparador auto_price_on_cost_change en la base de datos).
describe("Precio automático al cambiar el costo", () => {
  test("el precio se recalcula con el margen y el redondeo configurados", () => {
    strictEqual(suggestedPrice(3774.79, 20, "ten"), 4720);
    strictEqual(suggestedPrice(1050, 30, "peso"), 1500);
    strictEqual(suggestedPrice(2000, 20, "ten"), 2500);
  });
  test("respeta el IVA y el tipo de cambio del costo en dólares", () => {
    strictEqual(suggestedPrice(costInMxn(100, "USD", 18.72, true), 20, "peso"), 2715);
    strictEqual(suggestedPrice(costInMxn(100, "USD", 18.72, false), 20, "peso"), 2340);
  });
  test("costo cero publica precio cero (agotado)", () => {
    strictEqual(suggestedPrice(0, 20, "peso"), 0);
  });
});
