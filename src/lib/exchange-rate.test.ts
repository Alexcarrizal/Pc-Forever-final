import { describe, test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert";
import { costInMxn, suggestedPrice } from "./pricing";
import { dailyExchangeRateSchema } from "./exchange-rate.shared";

describe("Tipo de cambio compartido", () => {
  test("el nuevo tipo de cambio aplica el precio de venta con margen y redondeo", () => {
    strictEqual(suggestedPrice(costInMxn(100, "USD", 18.72, true), 20, "ten"), 2720);
    strictEqual(suggestedPrice(costInMxn(100, "USD", 19, true), 20, "ten"), 2760);
    strictEqual(suggestedPrice(costInMxn(0, "USD", 19, true), 20, "ten"), 0);
  });
  test("el mismo tipo de cambio actualiza todos los montos en USD", () => {
    deepStrictEqual([100, 250, 499.99].map((amount) => costInMxn(amount, "USD", 18.72, false)), [1872, 4680, 9359.81]);
    deepStrictEqual([100, 250].map((amount) => costInMxn(amount, "USD", 19, false)), [1900, 4750]);
  });
  test("respeta el IVA de cada producto en dólares", () => {
    strictEqual(costInMxn(100, "USD", 18.72, true), 2171.52);
    strictEqual(costInMxn(100, "USD", 18.72, false), 1872);
  });
  test("los costos en pesos no dependen del tipo de cambio", () => {
    strictEqual(costInMxn(6950, "MXN", 18.72, true), 8062);
    strictEqual(costInMxn(6950, "MXN", 19, true), 8062);
  });
  test("permite corregir el valor el mismo día y rechaza valores inválidos", () => {
    strictEqual(dailyExchangeRateSchema.parse({ rate: 18.72 }).rate, 18.72);
    strictEqual(dailyExchangeRateSchema.parse({ rate: 18.75 }).rate, 18.75);
    for (const rate of [0, -1, 1001, 18.12345, Infinity, NaN]) {
      strictEqual(dailyExchangeRateSchema.safeParse({ rate }).success, false);
    }
  });
});