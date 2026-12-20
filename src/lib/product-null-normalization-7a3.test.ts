import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildAdminProductFormState,
  buildAdminProductSavePayload,
  buildClonedProductFormState,
  EMPTY_ADMIN_PRODUCT_FORM,
  normalizeAdminProductRow,
  normalizeProductCostForForm,
  productSchema,
  type AdminProduct,
} from "@/lib/admin.shared";
import { normalizeProductCostRow } from "@/lib/pricing-admin.server";
import {
  formatGalleryForInput,
  formatNumberWithFallbackForInput,
  formatOptionalNumberForInput,
  isNullishLiteralString,
  mapCatalogProductRow,
  normalizeBoolean,
  normalizeOptionalExternalUrl,
  normalizeOptionalImageRef,
  normalizeOptionalNumber,
  normalizeOptionalText,
  normalizeOptionalVideoUrl,
  normalizeProductGallery,
  normalizeProductSpecsForInput,
  normalizeProductSpecsForPublic,
  normalizeTextForInput,
} from "@/lib/product-normalization";

const PROD_ID = "11111111-1111-4111-8111-111111111111";
const CAT_ID = "22222222-2222-4222-8222-222222222222";
const BRAND_ID = "33333333-3333-4333-8333-333333333333";

function makeBaseAdminProduct(overrides: Partial<Record<string, unknown>> = {}): AdminProduct {
  return normalizeAdminProductRow({
    id: PROD_ID,
    slug: "mouse-usb-de-prueba",
    name: "Mouse USB de Prueba",
    sku: null,
    category_id: CAT_ID,
    brand_id: null,
    price: 299,
    old_price: null,
    stock: 5,
    inventory_mode: "tracked",
    badge: null,
    description: "",
    processor: null,
    ram: null,
    storage: null,
    motherboard: null,
    pc_case: null,
    power_supply: null,
    graphics_card: null,
    operating_system: null,
    warranty: null,
    extras: null,
    image_url: null,
    gallery: [],
    video_url: null,
    weight_kg: 1,
    length_cm: 30,
    width_cm: 30,
    height_cm: 30,
    is_active: true,
    is_featured: false,
    free_shipping: false,
    specs: "",
    ...overrides,
  });
}

describe("Etapa 7A.3 — Normalización integral de valores null y literales residuales en productos", () => {
  it("1. Productos con todos los campos opcionales en null renderizan vacíos en el formulario y guardan sin error", () => {
    const product = makeBaseAdminProduct();
    const form = buildAdminProductFormState(product, {
      cost_price: null,
      cost_currency: "MXN",
      cost_amount: null,
      exchange_rate: null,
      add_iva: false,
      margin_manual: false,
      price_manual: false,
      target_margin: null,
      supplier_url: null,
    });

    const optionalFormFields: (keyof typeof form)[] = [
      "sku",
      "brand_id",
      "old_price",
      "badge",
      "description",
      "processor",
      "ram",
      "storage",
      "motherboard",
      "pc_case",
      "power_supply",
      "graphics_card",
      "operating_system",
      "warranty",
      "extras",
      "image_url",
      "gallery",
      "video_url",
      "specs",
      "supplier_url",
      "cost_price",
      "cost_amount",
      "exchange_rate",
      "target_margin",
    ];

    for (const field of optionalFormFields) {
      assert.equal(form[field], "", `El campo opcional ${field} debe iniciar vacío y no como "null"`);
    }

    const built = buildAdminProductSavePayload(form);
    assert.equal(built.ok, true);
    if (!built.ok) return;

    const parsed = productSchema.parse(built.payload);
    assert.equal(parsed.sku, null);
    assert.equal(parsed.brand_id, null);
    assert.equal(parsed.old_price, null);
    assert.equal(parsed.badge, null);
    assert.equal(parsed.description, "");
    assert.equal(parsed.graphics_card, null);
    assert.equal(parsed.warranty, null);
    assert.equal(parsed.extras, null);
    assert.equal(parsed.image_url, null);
    assert.deepEqual(parsed.gallery, []);
    assert.equal(parsed.video_url, null);
    assert.equal(parsed.specs, "");
  });

  it("2. Productos con valores undefined en campos opcionales se normalizan limpiamente sin NaN ni textos residuales", () => {
    const normalized = normalizeAdminProductRow({
      id: PROD_ID,
      slug: "teclado-mecanico",
      name: "Teclado Mecánico",
      category_id: CAT_ID,
      price: 1299,
      old_price: undefined,
      stock: undefined,
      inventory_mode: undefined,
      sku: undefined,
      brand_id: undefined,
      badge: undefined,
      description: undefined,
      processor: undefined,
      ram: undefined,
      storage: undefined,
      motherboard: undefined,
      pc_case: undefined,
      power_supply: undefined,
      graphics_card: undefined,
      operating_system: undefined,
      warranty: undefined,
      extras: undefined,
      image_url: undefined,
      gallery: undefined,
      video_url: undefined,
      weight_kg: undefined,
      length_cm: undefined,
      width_cm: undefined,
      height_cm: undefined,
      specs: undefined,
      is_active: undefined,
      is_featured: undefined,
      free_shipping: undefined,
    });

    const form = buildAdminProductFormState(normalized, undefined);
    assert.equal(form.image_url, "");
    assert.equal(form.gallery, "");
    assert.equal(form.video_url, "");
    assert.equal(form.graphics_card, "");
    assert.equal(form.warranty, "");
    assert.equal(form.extras, "");
    assert.equal(form.specs, "");
    assert.equal(form.supplier_url, "");
    assert.equal(form.old_price, "");
    assert.equal(form.weight_kg, "1");
    assert.equal(form.length_cm, "30");
    assert.equal(form.width_cm, "30");
    assert.equal(form.height_cm, "30");
    assert.equal(form.stock, "0");
    assert.equal(form.inventory_mode, "backorder");
  });

  it("3. Literales residuales 'null', ' NULL ' y 'undefined' se limpian sin afectar texto legítimo que contenga 'null'", () => {
    assert.equal(isNullishLiteralString("null"), true);
    assert.equal(isNullishLiteralString(" NULL "), true);
    assert.equal(isNullishLiteralString("undefined"), true);
    assert.equal(isNullishLiteralString("  Undefined  "), true);
    assert.equal(isNullishLiteralString("Cable null-modem RS232"), false);
    assert.equal(isNullishLiteralString("Sin valor null en prueba"), false);

    const dirtyRow = normalizeAdminProductRow({
      id: PROD_ID,
      slug: "pc-oficina",
      name: "PC Oficina",
      category_id: CAT_ID,
      brand_id: "null",
      sku: " NULL ",
      price: 8499,
      old_price: "null",
      stock: 3,
      inventory_mode: "tracked",
      badge: "undefined",
      description: "null",
      processor: "Intel Core i5-12400",
      ram: "null",
      storage: "undefined",
      motherboard: " null ",
      pc_case: "NULL",
      power_supply: "undefined",
      graphics_card: "null",
      operating_system: "null",
      warranty: "null",
      extras: "null",
      image_url: "null",
      gallery: ["null", "undefined", ""],
      video_url: "null",
      specs: "null",
      weight_kg: "null",
      length_cm: "undefined",
      width_cm: "NaN",
      height_cm: "null",
      is_active: true,
      is_featured: false,
      free_shipping: false,
    });

    const dirtyCost = normalizeProductCostRow({
      product_id: PROD_ID,
      cost_price: 5500,
      target_margin: "null",
      cost_currency: "MXN",
      cost_amount: "null",
      exchange_rate: "undefined",
      add_iva: true,
      margin_manual: false,
      price_manual: false,
      supplier_url: "null",
    });

    assert.equal(dirtyCost.supplier_url, null);
    assert.equal(dirtyCost.target_margin, null);
    assert.equal(dirtyCost.exchange_rate, null);
    assert.equal(dirtyCost.cost_amount, null);

    const form = buildAdminProductFormState(dirtyRow, dirtyCost);
    assert.equal(form.supplier_url, "");
    assert.equal(form.image_url, "");
    assert.equal(form.gallery, "");
    assert.equal(form.video_url, "");
    assert.equal(form.graphics_card, "");
    assert.equal(form.warranty, "");
    assert.equal(form.extras, "");
    assert.equal(form.specs, "");
    assert.equal(form.brand_id, "");
    assert.equal(form.sku, "");
    assert.equal(form.badge, "");
    assert.equal(form.description, "");
    assert.equal(form.old_price, "");
    assert.equal(form.cost_amount, "5500"); // fallback limpio a cost_price cuando cost_amount era "null"
    assert.equal(form.processor, "Intel Core i5-12400");

    // Texto legítimo que contiene "null" en una frase se conserva intacto
    assert.equal(normalizeOptionalText("Cable null-modem RS232"), "Cable null-modem RS232");
    assert.equal(normalizeTextForInput("Adaptador null modem 2m"), "Adaptador null modem 2m");
    assert.equal(
      normalizeProductSpecsForInput("Interfaz: Cable null-modem\nLongitud: 2m"),
      "Interfaz: Cable null-modem\nLongitud: 2m",
    );
  });

  it("4. Galerías vacías, con elementos null/undefined/'null' o cadenas JSON nunca generan enlaces inválidos", () => {
    assert.deepEqual(normalizeProductGallery(null), []);
    assert.deepEqual(normalizeProductGallery(undefined), []);
    assert.deepEqual(normalizeProductGallery(""), []);
    assert.deepEqual(normalizeProductGallery("null"), []);
    assert.deepEqual(normalizeProductGallery("[]"), []);
    assert.deepEqual(normalizeProductGallery("[null, \"null\", \"undefined\", \"\"]"), []);
    assert.deepEqual(
      normalizeProductGallery([
        null,
        undefined,
        "",
        "null",
        " NULL ",
        "undefined",
        "/api/public/img/foto-1.jpg",
        "/api/public/img/foto-1.jpg",
        "https://cdn.example.com/foto-2.webp",
      ]),
      ["/api/public/img/foto-1.jpg", "https://cdn.example.com/foto-2.webp"],
    );
    assert.equal(formatGalleryForInput([null, "null", "undefined"]), "");
    assert.deepEqual(
      normalizeProductGallery(
        ["https://cdn.example.com/ok.jpg", "not-a-url", "javascript:alert(1)", "//evil.com/x.jpg"],
        { strict: true },
      ),
      ["https://cdn.example.com/ok.jpg"],
    );
  });

  it("5. Campos numéricos opcionales nunca muestran NaN y preservan 0 y false legítimos", () => {
    assert.equal(normalizeOptionalNumber(null), null);
    assert.equal(normalizeOptionalNumber(undefined), null);
    assert.equal(normalizeOptionalNumber(""), null);
    assert.equal(normalizeOptionalNumber("null"), null);
    assert.equal(normalizeOptionalNumber("undefined"), null);
    assert.equal(normalizeOptionalNumber("NaN"), null);
    assert.equal(normalizeOptionalNumber(Number.NaN), null);
    assert.equal(normalizeOptionalNumber(Number.POSITIVE_INFINITY), null);
    assert.equal(normalizeOptionalNumber(false), null);

    // 0 es un valor legítimo y nunca debe confundirse con null
    assert.equal(normalizeOptionalNumber(0), 0);
    assert.equal(normalizeOptionalNumber("0"), 0);
    assert.equal(formatOptionalNumberForInput(0), "0");
    assert.equal(formatOptionalNumberForInput("0"), "0");
    assert.equal(formatOptionalNumberForInput(null), "");
    assert.equal(formatOptionalNumberForInput(Number.NaN), "");
    assert.equal(formatOptionalNumberForInput("null"), "");
    assert.equal(formatNumberWithFallbackForInput(0, 10), "0");
    assert.equal(formatNumberWithFallbackForInput(Number.NaN, 10), "10");

    // false nunca se confunde con null
    assert.equal(normalizeBoolean(false, true), false);
    assert.equal(normalizeBoolean(undefined, true), true);

    const zeroCost = normalizeProductCostForForm({
      cost_price: 0,
      cost_amount: 0,
      exchange_rate: null,
      target_margin: 0,
      margin_manual: true,
      add_iva: false,
      price_manual: false,
      supplier_url: null,
    });
    assert.equal(zeroCost.cost_price, "0");
    assert.equal(zeroCost.cost_amount, "0");
    assert.equal(zeroCost.target_margin, "0");
    assert.equal(zeroCost.exchange_rate, "");
    assert.equal(zeroCost.add_iva, false);
    assert.equal(zeroCost.price_manual, false);
  });

  it("6. Creación, edición y duplicación de productos mantienen campos limpios sin valores 'null'", () => {
    // Creación
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.supplier_url, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.image_url, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.gallery, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.video_url, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.graphics_card, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.warranty, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.extras, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.specs, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.old_price, "");
    assert.equal(EMPTY_ADMIN_PRODUCT_FORM.inventory_mode, "backorder");

    // Duplicación desde un producto con nulos y valores válidos
    const source = makeBaseAdminProduct({
      slug: "workstation-rtx",
      name: "Workstation RTX",
      sku: "WS-001",
      price: 28999,
      stock: 2,
      inventory_mode: "tracked",
      processor: "Ryzen 9 7900X",
      graphics_card: "null",
      warranty: "12 meses en tienda",
      extras: null,
      video_url: "undefined",
      image_url: "/api/public/img/ws.jpg",
      gallery: [null, "/api/public/img/ws-2.jpg", "null"],
      specs: [
        { label: "Enfriamiento", value: "Líquido 240mm" },
        { label: "RGB", value: null },
        { label: "Nota", value: "null" },
      ],
    });

    const cloned = buildClonedProductFormState(
      source,
      ["workstation-rtx", "workstation-rtx-copia"],
      { supplier_url: "null", cost_price: 20000, cost_currency: "MXN" },
    );

    assert.equal(cloned.id, undefined);
    assert.equal(cloned.sku, "");
    assert.equal(cloned.slug, "workstation-rtx-copia-2");
    assert.equal(cloned.name, "Workstation RTX (copia)");
    assert.equal(cloned.processor, "Ryzen 9 7900X");
    assert.equal(cloned.warranty, "12 meses en tienda");
    assert.equal(cloned.graphics_card, "");
    assert.equal(cloned.extras, "");
    assert.equal(cloned.video_url, "");
    assert.equal(cloned.supplier_url, "");
    assert.equal(cloned.image_url, "/api/public/img/ws.jpg");
    assert.equal(cloned.gallery, "/api/public/img/ws-2.jpg");
    assert.equal(cloned.specs, "Enfriamiento: Líquido 240mm");
    assert.equal(cloned.cost_price, "20000");
  });

  it("7. Ciclo completo guardar -> validar -> recargar conserva datos válidos y no altera precio, stock ni inventory_mode", () => {
    const initial = makeBaseAdminProduct({
      id: PROD_ID,
      slug: "pc-gamer-ryzen-5",
      name: "PC Gamer Ryzen 5",
      sku: "PCG-R5",
      brand_id: BRAND_ID,
      price: 15999,
      old_price: 17499,
      stock: 0,
      inventory_mode: "tracked",
      badge: "Destacado",
      description: "Equipo listo para 1080p.",
      processor: "AMD Ryzen 5 5600",
      ram: "16GB DDR4 3200MHz",
      storage: "1TB NVMe",
      graphics_card: "RTX 4060 8GB",
      warranty: "12 meses",
      extras: "Cable de corriente incluido",
      image_url: "/api/public/img/pc-gamer.webp",
      gallery: ["/api/public/img/pc-gamer-side.webp"],
      video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      specs: "Wi-Fi 6 integrado\nBluetooth 5.2",
      is_active: true,
      is_featured: true,
      free_shipping: true,
    });

    const editForm = buildAdminProductFormState(initial);
    // Simular edición solo de garantía y limpieza de extras
    const updatedForm = {
      ...editForm,
      warranty: "24 meses directo en tienda",
      extras: "   ",
    };

    const built = buildAdminProductSavePayload(updatedForm);
    assert.equal(built.ok, true);
    if (!built.ok) return;

    const validated = productSchema.parse(built.payload);
    assert.equal(validated.price, 15999);
    assert.equal(validated.old_price, 17499);
    assert.equal(validated.stock, 0);
    assert.equal(validated.inventory_mode, "tracked");
    assert.equal(validated.warranty, "24 meses directo en tienda");
    assert.equal(validated.extras, null);
    assert.equal(validated.graphics_card, "RTX 4060 8GB");
    assert.equal(validated.video_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.equal(validated.free_shipping, true);

    // Recarga desde respuesta de Supabase simulada
    const reloaded = normalizeAdminProductRow(validated);
    const reloadedForm = buildAdminProductFormState(reloaded);
    assert.equal(reloadedForm.price, "15999");
    assert.equal(reloadedForm.stock, "0");
    assert.equal(reloadedForm.inventory_mode, "tracked");
    assert.equal(reloadedForm.warranty, "24 meses directo en tienda");
    assert.equal(reloadedForm.extras, "");
    assert.equal(reloadedForm.video_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  it("8. Catálogo público sanitiza nulos y residuales sin imágenes rotas, enlaces inválidos ni 'null' en specs", () => {
    const publicProduct = mapCatalogProductRow({
      slug: "monitor-24",
      name: "Monitor 24 pulgadas",
      sku: "null",
      image_url: "null",
      gallery: [null, "null", "undefined", "javascript:alert(1)", "/api/public/img/mon-1.jpg"],
      video_url: "null",
      price: 2499,
      old_price: "null",
      stock: 0,
      inventory_mode: "untracked",
      rating: 4.5,
      badge: "undefined",
      description: "null",
      processor: "null",
      ram: null,
      storage: "undefined",
      motherboard: null,
      pc_case: null,
      power_supply: null,
      graphics_card: "null",
      operating_system: null,
      warranty: "12 meses",
      extras: "null",
      specs: [
        { label: "Panel", value: "IPS 75Hz" },
        { label: "Resolución", value: "null" },
        { label: "null", value: "FHD" },
      ],
      free_shipping: false,
      categories: { slug: "monitores", name: "Monitores" },
      brands: { name: "null" },
    });

    assert.equal(publicProduct.sku, undefined);
    assert.equal(publicProduct.imageUrl, undefined);
    assert.deepEqual(publicProduct.gallery, ["/api/public/img/mon-1.jpg"]);
    assert.equal(publicProduct.videoUrl, undefined);
    assert.equal(publicProduct.oldPrice, undefined);
    assert.equal(publicProduct.badge, undefined);
    assert.equal(publicProduct.description, "");
    assert.equal(publicProduct.brand, "Genérico");
    assert.equal(publicProduct.stock, 0);
    assert.equal(publicProduct.freeShipping, false);
    assert.equal(publicProduct.inventoryMode, "untracked");
    assert.deepEqual(publicProduct.specs, [
      { label: "Garantía", value: "12 meses" },
      { label: "Panel", value: "IPS 75Hz" },
    ]);

    // Cuando todos los componentes y specs son null/"null", el arreglo queda vacío sin basura
    const emptySpecs = normalizeProductSpecsForPublic("null", [
      ["Tarjeta de video", "null"],
      ["Garantía", null],
      ["Otros", "undefined"],
    ]);
    assert.deepEqual(emptySpecs, []);
  });

  it("9. Seguridad de URLs: vacíos/'null' pasan como null, pero URLs maliciosas o correos siguen rechazándose", () => {
    const validBase = {
      slug: "ssd-1tb",
      name: "SSD 1TB NVMe",
      category_id: CAT_ID,
      price: 1199,
      is_featured: false,
      is_active: true,
    };

    // Vacíos y "null" en URLs opcionales no disparan error de validación
    const cleanOk = productSchema.safeParse({
      ...validBase,
      image_url: "null",
      gallery: ["null", "", "undefined"],
      video_url: "null",
    });
    assert.equal(cleanOk.success, true);
    if (cleanOk.success) {
      assert.equal(cleanOk.data.image_url, null);
      assert.deepEqual(cleanOk.data.gallery, []);
      assert.equal(cleanOk.data.video_url, null);
    }

    // URLs maliciosas o no permitidas se siguen rechazando
    assert.equal(
      productSchema.safeParse({ ...validBase, image_url: "javascript:alert(1)" }).success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...validBase, image_url: "//evil.example/img.jpg" }).success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...validBase, video_url: "admin@pcforever.mx" }).success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...validBase, video_url: "https://example.com/video" }).success,
      false,
    );
    assert.equal(
      normalizeOptionalExternalUrl("javascript:alert(1)", { strict: true }),
      null,
    );
    assert.equal(
      normalizeOptionalImageRef("//evil.example/a.png", { strict: true }),
      null,
    );
    assert.equal(
      normalizeOptionalVideoUrl("https://evil.example/watch", { strict: true }),
      null,
    );
  });

  it("10. Verificación estructural de vista pública y admin: sin literales 'null' ni bloques vacíos en detalle de producto", () => {
    const detailSrc = readFileSync(
      resolve(process.cwd(), "src/routes/producto.$slug.tsx"),
      "utf8",
    );
    assert.match(detailSrc, /product\.specs\.length > 0/);
    assert.match(detailSrc, /relacionados\.length > 0/);
    assert.match(detailSrc, /\{product\.description \?/);

    const cardSrc = readFileSync(
      resolve(process.cwd(), "src/components/site/ProductCard.tsx"),
      "utf8",
    );
    assert.match(cardSrc, /normalizeOptionalImageRef/);
    assert.match(cardSrc, /normalizeOptionalText/);

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/ProductsPanel.tsx"),
      "utf8",
    );
    assert.match(panelSrc, /buildAdminProductFormState/);
    assert.match(panelSrc, /buildClonedProductFormState/);
    assert.match(panelSrc, /buildAdminProductSavePayload/);
    // Preserva protección anti-autocompletado de Etapa 7A.2
    assert.match(panelSrc, /NO_CREDENTIAL_AUTOFILL_PROPS/);
    assert.match(panelSrc, /type="url"/);
  });
});
