import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { match, strictEqual } from "node:assert";
import { costInMxn } from "./pricing";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  getProductSchemaAvailabilityUrl,
  isSoldOut,
  matchesCatalogAvailabilityFilter,
  publicPriceForCost,
  resolveProductAvailability,
} from "./product-availability";

describe("Proveedor sin disponibilidad", () => {
  for (const currency of ["USD", "MXN"] as const) {
    test(`costo 0 ${currency} deja precio público en 0 incluso con IVA`, () => {
      strictEqual(publicPriceForCost(9375, 0, costInMxn(0, currency, 18.72, true)), 0);
    });
  }
  test("precio cero representa agotado", () => {
    strictEqual(isSoldOut(0), true);
    strictEqual(isSoldOut(9375), false);
  });
  test("costo vacío o positivo conserva el precio", () => {
    strictEqual(publicPriceForCost(9375, null, null), 9375);
    strictEqual(publicPriceForCost(9375, 6950, 8062), 9375);
  });
});

describe("Estados unificados de disponibilidad e inventario (resolución M4)", () => {
  test("distingue los 5 estados reales: in_stock, backorder, untracked, sold_out y unavailable", () => {
    const trackedInStock = resolveProductAvailability({
      is_active: true,
      price: 12000,
      stock: 3,
      inventory_mode: "tracked",
    });
    strictEqual(trackedInStock.status, "in_stock");
    strictEqual(trackedInStock.purchasable, true);
    strictEqual(trackedInStock.availableStock, 3);
    strictEqual(getProductAvailabilityLabel(trackedInStock), "En existencia");
    strictEqual(getProductAvailabilityTone(trackedInStock), "success");
    strictEqual(getProductSchemaAvailabilityUrl(trackedInStock), "https://schema.org/InStock");

    const trackedOut = resolveProductAvailability({
      is_active: true,
      price: 12000,
      stock: 0,
      inventory_mode: "tracked",
    });
    strictEqual(trackedOut.status, "sold_out");
    strictEqual(trackedOut.unavailableReason, "out_of_stock");
    strictEqual(trackedOut.purchasable, false);
    strictEqual(getProductAvailabilityLabel(trackedOut), "Agotado");
    strictEqual(getProductAvailabilityTone(trackedOut), "destructive");
    strictEqual(getProductSchemaAvailabilityUrl(trackedOut), "https://schema.org/OutOfStock");

    const backorder = resolveProductAvailability({
      is_active: true,
      price: 12000,
      stock: 0,
      inventory_mode: "backorder",
    });
    strictEqual(backorder.status, "backorder");
    strictEqual(backorder.purchasable, true);
    strictEqual(backorder.availableStock, null);
    strictEqual(getProductAvailabilityLabel(backorder), "Sobre pedido");
    strictEqual(getProductAvailabilityTone(backorder), "warning");
    strictEqual(getProductSchemaAvailabilityUrl(backorder), "https://schema.org/BackOrder");

    const untracked = resolveProductAvailability({
      is_active: true,
      price: 1500,
      stock: 0,
      inventory_mode: "untracked",
    });
    strictEqual(untracked.status, "untracked");
    strictEqual(untracked.purchasable, true);
    strictEqual(untracked.availableStock, null);
    strictEqual(getProductAvailabilityLabel(untracked), "Disponible");
    strictEqual(getProductAvailabilityTone(untracked), "info");
    strictEqual(getProductSchemaAvailabilityUrl(untracked), "https://schema.org/InStock");

    const zeroBackorder = resolveProductAvailability({
      is_active: true,
      price: 0,
      stock: 5,
      inventory_mode: "backorder",
    });
    strictEqual(zeroBackorder.status, "unavailable");
    strictEqual(zeroBackorder.unavailableReason, "zero_or_invalid_price");
    strictEqual(zeroBackorder.purchasable, false);
    strictEqual(getProductAvailabilityLabel(zeroBackorder), "No disponible");

    const zeroCost = resolveProductAvailability({
      is_active: true,
      price: 12000,
      stock: 5,
      inventory_mode: "tracked",
      supplier_cost: 0,
    });
    strictEqual(zeroCost.status, "unavailable");
    strictEqual(zeroCost.unavailableReason, "zero_or_invalid_price");
    strictEqual(zeroCost.purchasable, false);

    const inactive = resolveProductAvailability({
      is_active: false,
      price: 12000,
      stock: 5,
      inventory_mode: "tracked",
    });
    strictEqual(inactive.status, "unavailable");
    strictEqual(inactive.unavailableReason, "inactive");
    strictEqual(inactive.purchasable, false);
    strictEqual(getProductAvailabilityLabel(inactive), "No disponible");
  });

  test("filtros de disponibilidad clasifican tracked, backorder, untracked, agotados e inactivos correctamente", () => {
    const inStock = resolveProductAvailability({
      is_active: true,
      price: 5000,
      stock: 2,
      inventory_mode: "tracked",
    });
    const backorder = resolveProductAvailability({
      is_active: true,
      price: 5000,
      stock: 0,
      inventory_mode: "backorder",
    });
    const untracked = resolveProductAvailability({
      is_active: true,
      price: 5000,
      stock: 0,
      inventory_mode: "untracked",
    });
    const soldOut = resolveProductAvailability({
      is_active: true,
      price: 5000,
      stock: 0,
      inventory_mode: "tracked",
    });
    const inactive = resolveProductAvailability({
      is_active: false,
      price: 5000,
      stock: 10,
      inventory_mode: "tracked",
    });

    strictEqual(matchesCatalogAvailabilityFilter(inStock, "in_stock"), true);
    strictEqual(matchesCatalogAvailabilityFilter(backorder, "in_stock"), false);
    strictEqual(matchesCatalogAvailabilityFilter(untracked, "in_stock"), false);
    strictEqual(matchesCatalogAvailabilityFilter(soldOut, "in_stock"), false);

    strictEqual(matchesCatalogAvailabilityFilter(backorder, "backorder"), true);
    strictEqual(matchesCatalogAvailabilityFilter(inStock, "backorder"), false);
    strictEqual(matchesCatalogAvailabilityFilter(soldOut, "sold_out"), true);
    strictEqual(matchesCatalogAvailabilityFilter(untracked, "all"), true);

    // Productos inactivos jamás coinciden con ningún filtro público.
    strictEqual(matchesCatalogAvailabilityFilter(inactive, "all"), false);
    strictEqual(matchesCatalogAvailabilityFilter(inactive, "in_stock"), false);
    strictEqual(matchesCatalogAvailabilityFilter(inactive, "sold_out"), false);
  });

  test("tarjetas, detalle de producto y carrito usan getProductAvailabilityLabel de forma unificada", () => {
    const productCardSrc = readFileSync(
      resolve(process.cwd(), "src/components/site/ProductCard.tsx"),
      "utf8",
    );
    const productDetailSrc = readFileSync(
      resolve(process.cwd(), "src/routes/producto.$slug.tsx"),
      "utf8",
    );
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");

    match(productCardSrc, /getProductAvailabilityLabel\(availability\)/);
    match(productDetailSrc, /getProductAvailabilityLabel\(availability\)/);
    match(cartSrc, /getProductAvailabilityLabel\(availability\)/);
    strictEqual(productDetailSrc.includes('soldOut ? "Agotado" : "Disponible bajo pedido"'), false);
    strictEqual(productCardSrc.includes('soldOut ? "Agotado" : "Disponible"'), false);
  });
});