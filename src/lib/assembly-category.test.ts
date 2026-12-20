import { test } from "node:test";
import assert from "node:assert/strict";
import { assemblyCategoryForSlot } from "./assembly-category";

const categories = [
  { id: "cpu", name: "Procesadores" },
  { id: "board", name: "Tarjeta Madre" },
  { id: "ram", name: "Memoria ram" },
  { id: "storage", name: "Almacenamiento" },
  { id: "gpu", name: "Tarjetas de Video" },
  { id: "power", name: "Fuente de poder" },
  { id: "case", name: "Gabinetes" },
  { id: "cooling", name: "Enfriamiento" },
];

for (const [slot, id] of [
  ["Procesador (CPU)", "cpu"], ["Tarjeta madre", "board"],
  ["Memoria RAM", "ram"], ["Almacenamiento", "storage"],
  ["Tarjeta de video (GPU)", "gpu"], ["Fuente de poder", "power"],
  ["Gabinete", "case"], ["Enfriamiento", "cooling"],
] as const) {
  test(`${slot} abre en su categoría correspondiente`, () => {
    assert.equal(assemblyCategoryForSlot(slot, categories), id);
  });
}

test("adicionales permiten todas las categorías", () => {
  assert.equal(assemblyCategoryForSlot("Adicional / Servicio", categories), "all");
});
test("una categoría ausente permite elegir otra sin bloquear el catálogo", () => {
  assert.equal(assemblyCategoryForSlot("Procesador (CPU)", []), "all");
});
test("tolera mayúsculas, espacios y acentos", () => {
  assert.equal(assemblyCategoryForSlot("Memoria RAM", [{ id: "ram", name: "  MEMÓRIA   RAM " }]), "ram");
});