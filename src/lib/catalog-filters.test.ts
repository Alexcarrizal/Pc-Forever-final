import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert";

import {
  filterAndPaginateCatalogProducts,
  parseMsiSearchParam,
  sanitizeSelectedMsiMonths,
  serializeMsiSearchParam,
  validateCatalogSearch,
  type FilterableCatalogProduct,
} from "@/lib/catalog-filters";
import {
  DEFAULT_MSI_ADDITIONAL_RATES,
  DEFAULT_PAYMENT_BASE_FEE,
  DEFAULT_PAYMENT_FEE_IVA,
} from "@/lib/financing-defaults.server";
import {
  UNAVAILABLE_PUBLIC_FINANCING,
  evaluateProductMsiEligibility,
  matchesSelectedMsiTerms,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { resolvePublicFinancingFromRows } from "@/lib/financing.server";

describe("Bloque 1 y 12 — Configuración pública dinámica de MSI (servidor)", () => {
  test("resuelve dinámicamente sólo plazos habilitados con tasas válidas", () => {
    const res = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: DEFAULT_PAYMENT_BASE_FEE,
        payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: {
        msi_enabled_months: [3, 6, 12, 18],
      },
    });

    strictEqual(res.status, "ready");
    strictEqual(res.msiEnabled, true);
    strictEqual(res.minAmount, 500);
    deepStrictEqual(res.enabledMonths, [3, 6, 12, 18]);

    // Al desactivar 12 MSI en administración, desaparece inmediatamente.
    const without12 = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: DEFAULT_PAYMENT_BASE_FEE,
        payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: {
        msi_enabled_months: [3, 6, 18],
      },
    });
    deepStrictEqual(without12.enabledMonths, [3, 6, 18]);
  });

  test("deshabilita MSI cuando msi_enabled = false o configuración está incompleta (nunca inventa plazos)", () => {
    const disabled = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: false,
        msi_min_amount: 500,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: { msi_enabled_months: [3, 6, 12] },
    });
    strictEqual(disabled.msiEnabled, false);
    deepStrictEqual(disabled.enabledMonths, []);

    const missingPricing = resolvePublicFinancingFromRows({
      pricingRow: null,
      siteRow: { msi_enabled_months: [3, 6] },
    });
    strictEqual(missingPricing.msiEnabled, false);
    deepStrictEqual(missingPricing.enabledMonths, []);

    const missingSite = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: null,
    });
    strictEqual(missingSite.msiEnabled, false);
    deepStrictEqual(missingSite.enabledMonths, []);

    const nullMonths = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: { msi_enabled_months: null },
    });
    strictEqual(nullMonths.msiEnabled, false);
    deepStrictEqual(nullMonths.enabledMonths, []);
  });

  test("excluye plazos con tasas faltantes, negativas o comisión total con IVA >= 100%", () => {
    const res = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 1000,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: {
          "3": 4.57,
          "6": -1, // inválida negativa
          "9": null, // faltante
          "12": 12.77,
          "18": 85, // (3.6 + 85) * 1.16 = 102.776% >= 100% -> inválida
          "24": "invalid", // no numérica
        },
      },
      siteRow: {
        msi_enabled_months: [3, 6, 9, 12, 18, 24],
      },
    });

    strictEqual(res.msiEnabled, true);
    strictEqual(res.minAmount, 1000);
    deepStrictEqual(res.enabledMonths, [3, 12]);
  });

  test("rechaza importe mínimo inválido o negativo y nunca expone tasas en la respuesta pública", () => {
    const negativeMin = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: -50,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: { msi_enabled_months: [3, 6] },
    });
    strictEqual(negativeMin.msiEnabled, false);
    deepStrictEqual(negativeMin.enabledMonths, []);

    const valid = resolvePublicFinancingFromRows({
      pricingRow: {
        msi_enabled: true,
        msi_min_amount: 500,
        payment_fee: 3.6,
        payment_fee_iva: 16,
        msi_rates: DEFAULT_MSI_ADDITIONAL_RATES,
      },
      siteRow: { msi_enabled_months: [3, 6, 12] },
    });
    const keys = Object.keys(valid).sort();
    deepStrictEqual(keys, ["enabledMonths", "minAmount", "msiEnabled", "status"]);
  });
});

describe("Bloque 2 y 12 — Elegibilidad MSI centralizada por producto", () => {
  const financing: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6, 12, 18],
    status: "ready",
  };

  test("evalúa umbral de importe mínimo (debajo, exacto y por encima)", () => {
    const below = evaluateProductMsiEligibility(
      { is_active: true, price: 499.99, stock: 5, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(below.eligible, false);
    strictEqual(below.ineligibleReason, "below_min_amount");
    deepStrictEqual(below.options, []);

    const exact = evaluateProductMsiEligibility(
      { is_active: true, price: 500, stock: 5, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(exact.eligible, true);
    strictEqual(exact.options.length, 4);
    strictEqual(exact.maxOption?.months, 18);

    const above = evaluateProductMsiEligibility(
      { is_active: true, price: 18000, stock: 2, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(above.eligible, true);
    strictEqual(above.maxOption?.months, 18);
    strictEqual(above.maxOption?.monthlyPayment, 1000);
  });

  test("evalúa producto en promoción usando el precio vigente y respeta estados de disponibilidad", () => {
    const promoEligible = evaluateProductMsiEligibility(
      { is_active: true, price: 11999, old_price: 14999, stock: 3, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(promoEligible.eligible, true);
    strictEqual(promoEligible.isPromotional, true);
    strictEqual(promoEligible.maxOption?.months, 18);

    // Promoción cuyo precio vigente cae por debajo del mínimo de $500 no aplica MSI
    const promoBelowMin = evaluateProductMsiEligibility(
      { is_active: true, price: 450, old_price: 650, stock: 3, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(promoBelowMin.eligible, false);
    strictEqual(promoBelowMin.ineligibleReason, "below_min_amount");

    // Tracked agotado jamás es elegible
    const soldOut = evaluateProductMsiEligibility(
      { is_active: true, price: 12000, stock: 0, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(soldOut.eligible, false);
    strictEqual(soldOut.ineligibleReason, "not_purchasable");
    strictEqual(soldOut.availability.status, "sold_out");

    // Backorder elegible e identificado explícitamente como sobre pedido
    const backorder = evaluateProductMsiEligibility(
      { is_active: true, price: 12000, stock: 0, inventory_mode: "backorder" },
      financing,
    );
    strictEqual(backorder.eligible, true);
    strictEqual(backorder.isBackorder, true);
    strictEqual(backorder.availability.status, "backorder");

    // Untracked elegible sin inventar stock físico
    const untracked = evaluateProductMsiEligibility(
      { is_active: true, price: 1800, stock: 0, inventory_mode: "untracked" },
      financing,
    );
    strictEqual(untracked.eligible, true);
    strictEqual(untracked.availability.status, "untracked");
    strictEqual(untracked.availability.availableStock, null);

    // Costo cero, precio inválido e inactivo jamás son elegibles
    const zeroCost = evaluateProductMsiEligibility(
      { is_active: true, price: 9000, stock: 4, inventory_mode: "tracked", supplier_cost: 0 },
      financing,
    );
    strictEqual(zeroCost.eligible, false);
    strictEqual(zeroCost.availability.status, "unavailable");

    const invalidPrice = evaluateProductMsiEligibility(
      { is_active: true, price: -100, stock: 4, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(invalidPrice.eligible, false);
    strictEqual(invalidPrice.availability.status, "unavailable");

    const inactive = evaluateProductMsiEligibility(
      { is_active: false, price: 12000, stock: 4, inventory_mode: "tracked" },
      financing,
    );
    strictEqual(inactive.eligible, false);
    strictEqual(inactive.availability.unavailableReason, "inactive");
  });

  test("oculta MSI cuando hay error de lectura o financiamiento deshabilitado", () => {
    const onError = evaluateProductMsiEligibility(
      { is_active: true, price: 12000, stock: 4, inventory_mode: "tracked" },
      UNAVAILABLE_PUBLIC_FINANCING,
    );
    strictEqual(onError.eligible, false);
    strictEqual(onError.ineligibleReason, "financing_unverified");

    const disabled = evaluateProductMsiEligibility(
      { is_active: true, price: 12000, stock: 4, inventory_mode: "tracked" },
      { ...financing, msiEnabled: false },
    );
    strictEqual(disabled.eligible, false);
    strictEqual(disabled.ineligibleReason, "financing_disabled");
  });
});

describe("Bloques 3, 5, 6 y 12 — Filtros combinados (OR en MSI, AND entre grupos) y paginación", () => {
  const financing: PublicFinancingOptions = {
    msiEnabled: true,
    minAmount: 500,
    enabledMonths: [3, 6, 12],
    status: "ready",
  };

  const sampleProducts: FilterableCatalogProduct[] = [
    {
      slug: "hp-laptop-stock",
      name: "Laptop HP ProBook 14",
      brand: "HP",
      category: "laptops",
      sku: "HP-14",
      price: 12500,
      oldPrice: 14000,
      stock: 4,
      inventoryMode: "tracked",
    },
    {
      slug: "hp-laptop-caro",
      name: "Laptop HP ZBook 16",
      brand: "HP",
      category: "laptops",
      sku: "HP-16",
      price: 22000,
      stock: 2,
      inventoryMode: "tracked",
    },
    {
      slug: "hp-laptop-agotado",
      name: "Laptop HP Pavilion Agotada",
      brand: "HP",
      category: "laptops",
      sku: "HP-OUT",
      price: 11000,
      stock: 0,
      inventoryMode: "tracked",
    },
    {
      slug: "hp-laptop-pedido",
      name: "Laptop HP EliteBook Pedido",
      brand: "HP",
      category: "laptops",
      sku: "HP-BO",
      price: 13500,
      stock: 0,
      inventoryMode: "backorder",
    },
    {
      slug: "dell-laptop-stock",
      name: "Laptop Dell Latitude",
      brand: "Dell",
      category: "laptops",
      sku: "DL-14",
      price: 13000,
      stock: 3,
      inventoryMode: "tracked",
    },
    {
      slug: "mouse-barato",
      name: "Mouse HP Básico",
      brand: "HP",
      category: "accesorios",
      sku: "HP-M1",
      price: 350,
      stock: 10,
      inventoryMode: "tracked",
    },
    {
      slug: "licencia-untracked",
      name: "Licencia Windows 11 Pro",
      brand: "Microsoft",
      category: "software",
      sku: "WIN-11",
      price: 1800,
      stock: 0,
      inventoryMode: "untracked",
    },
    {
      slug: "producto-inactivo",
      name: "Laptop HP Oculta",
      brand: "HP",
      category: "laptops",
      sku: "HP-HIDE",
      price: 10000,
      stock: 5,
      inventoryMode: "tracked",
      isActive: false,
    },
  ];

  test("aplica lógica OR dentro de MSI y lógica AND entre categoría, marca, precio, disponibilidad y MSI", () => {
    const combo = filterAndPaginateCatalogProducts(
      sampleProducts,
      {
        categorySlugs: ["laptops"],
        brands: ["HP"],
        maxPrice: 15000,
        availability: "in_stock",
        msiMonths: [3, 12],
      },
      financing,
    );

    strictEqual(combo.totalCount, 1);
    deepStrictEqual(
      combo.items.map((p) => p.slug),
      ["hp-laptop-stock"],
    );

    // Lógica OR explícita con elegibilidad parcial simulada
    const partialEligibility = {
      eligible: true,
      options: [{ months: 3 as const, monthlyPayment: 333.33 }],
    };
    strictEqual(matchesSelectedMsiTerms(partialEligibility, [3, 12]), true);
    strictEqual(matchesSelectedMsiTerms(partialEligibility, [12]), false);
    strictEqual(matchesSelectedMsiTerms(partialEligibility, []), true);
  });

  test("combina búsqueda por texto, promociones, disponibilidad y resultados vacíos", () => {
    const backorderOnly = filterAndPaginateCatalogProducts(
      sampleProducts,
      { availability: "backorder", msiMonths: [12] },
      financing,
    );
    deepStrictEqual(
      backorderOnly.items.map((p) => p.slug),
      ["hp-laptop-pedido"],
    );

    const soldOutOnly = filterAndPaginateCatalogProducts(
      sampleProducts,
      { availability: "sold_out" },
      financing,
    );
    deepStrictEqual(
      soldOutOnly.items.map((p) => p.slug),
      ["hp-laptop-agotado"],
    );

    // Sold out + MSI = vacío (agotados jamás califican a MSI)
    const soldOutWithMsi = filterAndPaginateCatalogProducts(
      sampleProducts,
      { availability: "sold_out", msiMonths: [3] },
      financing,
    );
    strictEqual(soldOutWithMsi.totalCount, 0);
    deepStrictEqual(soldOutWithMsi.items, []);

    const searchAndPromo = filterAndPaginateCatalogProducts(
      sampleProducts,
      { q: "probook", onlyOffers: true },
      financing,
    );
    deepStrictEqual(
      searchAndPromo.items.map((p) => p.slug),
      ["hp-laptop-stock"],
    );

    // Sin filtros: excluye el producto inactivo, incluye untracked y demás visibles (7 de 8)
    const cleared = filterAndPaginateCatalogProducts(sampleProducts, {}, financing);
    strictEqual(cleared.totalCount, 7);
    strictEqual(
      cleared.items.some((p) => p.slug === "producto-inactivo"),
      false,
    );
  });

  test("filtra el conjunto completo ANTES de paginar y mantiene contadores coherentes", () => {
    // 25 productos: 14 elegibles a MSI (precio >= 500, en existencia) y 11 no elegibles ($300)
    const many: FilterableCatalogProduct[] = Array.from({ length: 25 }, (_, i) => ({
      slug: `prod-${i + 1}`,
      name: `Equipo ${i + 1}`,
      brand: "ASUS",
      category: "componentes",
      price: i % 2 === 0 ? 1000 + i * 100 : 300, // índices pares: 0,2,4,...,24 => 13 productos >= 500
      stock: 5,
      inventoryMode: "tracked",
    }));

    const page1 = filterAndPaginateCatalogProducts(
      many,
      { msiMonths: [12], page: 1, pageSize: 5, sort: "menor" },
      financing,
    );
    strictEqual(page1.totalCount, 13);
    strictEqual(page1.totalPages, 3);
    strictEqual(page1.page, 1);
    strictEqual(page1.items.length, 5);

    const page3 = filterAndPaginateCatalogProducts(
      many,
      { msiMonths: [12], page: 3, pageSize: 5, sort: "menor" },
      financing,
    );
    strictEqual(page3.totalCount, 13);
    strictEqual(page3.page, 3);
    strictEqual(page3.items.length, 3);

    // Página fuera de rango se ajusta a la última página real
    const overflow = filterAndPaginateCatalogProducts(
      many,
      { msiMonths: [12], page: 99, pageSize: 5, sort: "menor" },
      financing,
    );
    strictEqual(overflow.page, 3);
    strictEqual(overflow.items.length, 3);
  });
});

describe("Bloque 7 y 12 — Parámetros URL, validación y persistencia", () => {
  test("valida parámetros válidos, ignora inválidos/duplicados/PII y soporta recarga idempotente", () => {
    const parsed = validateCatalogSearch({
      categoria: "laptops",
      marca: "HP",
      q: "ryzen",
      precioMax: "15000",
      ofertas: "1",
      disponibilidad: "in_stock",
      msi: "12,3,12,99,abc",
      orden: "mayor",
      pagina: "2",
      email: "cliente@privado.com",
      phone: "5512345678",
    });

    deepStrictEqual(parsed, {
      categoria: "laptops",
      marca: "HP",
      q: "ryzen",
      precioMax: 15000,
      ofertas: true,
      disponibilidad: "in_stock",
      msi: "3,12",
      orden: "mayor",
      pagina: 2,
    });

    // Idempotente en recarga / regreso desde ficha de producto
    deepStrictEqual(validateCatalogSearch(parsed as Record<string, unknown>), parsed);
    strictEqual("email" in parsed, false);
    strictEqual("phone" in parsed, false);

    // Parámetros corruptos o fuera de rango se ignoran sin lanzar error
    const invalid = validateCatalogSearch({
      precioMax: -100,
      disponibilidad: "hacked",
      msi: "abc,999",
      orden: "sql_injection",
      pagina: 0,
    });
    deepStrictEqual(invalid, {
      categoria: undefined,
      marca: undefined,
      q: undefined,
      precioMax: undefined,
      ofertas: undefined,
      disponibilidad: undefined,
      msi: undefined,
      orden: undefined,
      pagina: undefined,
    });
  });

  test("ignora plazos MSI deshabilitados en URL al comparar contra la configuración activa", () => {
    const financing: PublicFinancingOptions = {
      msiEnabled: true,
      minAmount: 500,
      enabledMonths: [3, 6],
      status: "ready",
    };

    const raw = parseMsiSearchParam("3,12,24,3");
    deepStrictEqual(raw, [3, 12, 24]);

    const sanitized = sanitizeSelectedMsiMonths(raw, financing);
    deepStrictEqual(sanitized, [3]);
    strictEqual(serializeMsiSearchParam(sanitized), "3");

    // Con financiamiento no verificado, se ignoran todos los plazos
    deepStrictEqual(sanitizeSelectedMsiMonths(raw, UNAVAILABLE_PUBLIC_FINANCING), []);
  });
});

describe("Bloques 10, 11 y 12 — Seguridad de información comercial y conservación de 4C.4.A", () => {
  test("módulos públicos de catálogo y financiamiento nunca importan tasas privadas de @/lib/financing", () => {
    const publicFiles = [
      "src/lib/financing-public.ts",
      "src/lib/financing.functions.ts",
      "src/lib/catalog-filters.ts",
      "src/lib/catalog.functions.ts",
      "src/hooks/usePublicFinancing.ts",
      "src/routes/catalogo.tsx",
      "src/components/site/ProductCard.tsx",
      "src/routes/producto.$slug.tsx",
      "src/routes/carrito.tsx",
      "src/routes/index.tsx",
    ];

    for (const rel of publicFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      strictEqual(
        src.includes('from "@/lib/financing"'),
        false,
        `${rel} no debe importar @/lib/financing`,
      );
      strictEqual(
        src.includes("DEFAULT_PAYMENT_BASE_FEE"),
        false,
        `${rel} no debe referenciar DEFAULT_PAYMENT_BASE_FEE`,
      );
      strictEqual(
        src.includes("DEFAULT_MSI_ADDITIONAL_RATES"),
        false,
        `${rel} no debe referenciar DEFAULT_MSI_ADDITIONAL_RATES`,
      );
    }
  });

  test("consultas públicas de catálogo nunca seleccionan costos de proveedor, márgenes ni comisiones", () => {
    const catalogFnSrc = readFileSync(
      resolve(process.cwd(), "src/lib/catalog.functions.ts"),
      "utf8",
    );
    const colsMatch = catalogFnSrc.match(/const PRODUCT_COLUMNS\s*=\s*"([^"]+)"/);
    strictEqual(Boolean(colsMatch), true);
    const cols = colsMatch?.[1] ?? "";

    strictEqual(cols.includes("product_pricing"), false);
    strictEqual(cols.includes("supplier_cost"), false);
    strictEqual(cols.includes("supplier_url"), false);
    strictEqual(cols.includes("margin"), false);
    strictEqual(cols.includes("payment_fee"), false);
    strictEqual(cols.includes("msi_rates"), false);
  });
});
