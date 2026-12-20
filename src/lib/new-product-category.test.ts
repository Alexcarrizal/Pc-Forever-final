import { describe, test } from "node:test";
import { strictEqual } from "node:assert";
import { defaultNewProductCategory } from "./admin.shared";

const CATEGORIES = [{ id: "cpu-id" }, { id: "cool-id" }, { id: "ram-id" }];

describe("defaultNewProductCategory", () => {
  test("usa la categoría filtrada en el catálogo", () => {
    strictEqual(defaultNewProductCategory("cool-id", CATEGORIES), "cool-id");
  });

  test("sin filtro usa la primera categoría", () => {
    strictEqual(defaultNewProductCategory(undefined, CATEGORIES), "cpu-id");
  });

  test("si el filtro ya no existe usa la primera categoría", () => {
    strictEqual(defaultNewProductCategory("borrada-id", CATEGORIES), "cpu-id");
  });

  test("sin categorías devuelve vacío", () => {
    strictEqual(defaultNewProductCategory("cool-id", []), "");
  });
});
