import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CATALOG_BATCH_SIZE, fetchAllCatalogRows } from "@/lib/catalog-batch";
import {
  filterAndPaginateCatalogProducts,
  type FilterableCatalogProduct,
} from "@/lib/catalog-filters";
import type { PublicFinancingOptions } from "@/lib/financing-public";

/**
 * PRUEBAS SINTÉTICAS EN MEMORIA (NO corresponden a latencias reales de Supabase/PostgreSQL).
 * Evalúan el comportamiento del paginador por lotes `.range()` y del motor de filtrado/paginación
 * sobre 100, 500, 1,000 y 5,000 productos sintéticos.
 */
function buildSyntheticCatalog(count: number): FilterableCatalogProduct[] {
  const categories = ["computadoras", "laptops", "monitores", "componentes", "accesorios"];
  const brands = ["ASUS", "MSI", "HP", "Dell", "Kingston", "Corsair"];
  const modes = ["tracked", "backorder", "untracked"] as const;

  return Array.from({ length: count }, (_, idx) => {
    const mode = modes[idx % 3]!;
    const stock = mode === "tracked" ? (idx % 5 === 0 ? 0 : (idx % 7) + 1) : 0;
    const price = 250 + (idx % 120) * 350;
    const isOffer = idx % 4 === 0;
    return {
      slug: `producto-sintetico-${idx + 1}`,
      name: `Producto Sintético ${idx + 1}`,
      brand: brands[idx % brands.length]!,
      category: categories[idx % categories.length]!,
      sku: `SYN-${String(idx + 1).padStart(5, "0")}`,
      price,
      oldPrice: isOffer ? price + 400 : undefined,
      stock,
      inventoryMode: mode,
      isActive: true,
    };
  });
}

const SYNTHETIC_FINANCING: PublicFinancingOptions = {
  msiEnabled: true,
  minAmount: 1000,
  enabledMonths: [3, 6, 12],
  status: "ready",
};

describe("Escalabilidad sintética del catálogo y carga por lotes PostgREST (Bloque 9)", () => {
  it("recupera correctamente 100, 500, 1,000 y 5,000 filas simulando límite PostgREST de 1,000 filas por lote", async () => {
    for (const size of [100, 500, 1000, 5000]) {
      const dataset = buildSyntheticCatalog(size);
      const calls: [number, number][] = [];

      const res = await fetchAllCatalogRows(async (from, to) => {
        calls.push([from, to]);
        // Simula techo duro de PostgREST = 1,000 filas por respuesta
        const cappedTo = Math.min(to, from + CATALOG_BATCH_SIZE - 1);
        return { data: dataset.slice(from, cappedTo + 1), error: null };
      });

      assert.equal(res.rows.length, size);
      assert.equal(res.truncatedAtCeiling, false);
      assert.equal(res.batchesFetched, calls.length);
      if (size === 5000) {
        // 5 lotes llenos + 1 lote vacío final = 6 llamadas (o 5 si maxRows=5000)
        assert.equal(res.batchesFetched, 6);
      }
    }
  });

  it("respeta el techo de seguridad maxRows para evitar consumo ilimitado de memoria", async () => {
    const dataset = buildSyntheticCatalog(2500);
    const res = await fetchAllCatalogRows(
      async (from, to) => ({ data: dataset.slice(from, to + 1), error: null }),
      { batchSize: 1000, maxRows: 2000 },
    );
    assert.equal(res.rows.length, 2000);
    assert.equal(res.truncatedAtCeiling, true);
    assert.equal(res.batchesFetched, 2);
  });

  it("filtra por disponibilidad + MSI y pagina exactamente sobre 5,000 productos sintéticos sin pérdida de conteo", () => {
    const dataset = buildSyntheticCatalog(5000);

    const page1 = filterAndPaginateCatalogProducts(
      dataset,
      {
        availability: "in_stock",
        msiMonths: [6, 12],
        page: 1,
        pageSize: 24,
      },
      SYNTHETIC_FINANCING,
    );

    const lastPage = filterAndPaginateCatalogProducts(
      dataset,
      {
        availability: "in_stock",
        msiMonths: [6, 12],
        page: page1.totalPages,
        pageSize: 24,
      },
      SYNTHETIC_FINANCING,
    );

    assert.ok(page1.totalCount > 1000, "El subconjunto filtrado debe superar 1,000 filas");
    assert.equal(page1.items.length, 24);
    assert.equal(page1.totalPages, Math.ceil(page1.totalCount / 24));
    assert.equal(lastPage.page, page1.totalPages);
    assert.ok(lastPage.items.length >= 1 && lastPage.items.length <= 24);
    assert.equal(
      page1.items.every((p) => p.price >= 1000 && p.inventoryMode === "tracked" && p.stock > 0),
      true,
    );
  });
});
