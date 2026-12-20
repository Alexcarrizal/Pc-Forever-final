import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import {
  buildAdminProductFormState,
  buildAdminProductSavePayload,
  buildClonedProductFormState,
  normalizeAdminProductRow,
  type AdminProduct,
} from "@/lib/admin.shared";
import { costInMxn, suggestedPrice } from "@/lib/pricing";
import {
  executeSaveProductPricing,
  saveProductPricingInputSchema,
} from "@/lib/pricing-admin.server";
import type { ProductCostRecord } from "@/lib/pricing-admin.shared";
import {
  invalidateOrderInventoryCaches,
  mergeLatePricingIntoForm,
  ORDER_INVENTORY_INVALIDATION_KEYS,
  parseInlineCostCommit,
  planProductPricingSave,
  resolveProductCostDisplayState,
} from "@/lib/product-pricing-guard";

const PROD_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_PERIFERICOS_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAT_GAMING_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INITIAL_UPDATED_AT = "2026-12-10T14:30:00.000000+00:00";

function makeReferenceProduct(overrides: Partial<Record<string, unknown>> = {}): AdminProduct {
  return normalizeAdminProductRow({
    id: PROD_ID,
    slug: "mouse-usb-de-prueba",
    name: "Mouse USB de prueba",
    sku: "TEST-001",
    category_id: CAT_PERIFERICOS_ID,
    brand_id: null,
    price: 179,
    old_price: null,
    stock: 5,
    inventory_mode: "tracked",
    badge: null,
    description: "Mouse óptico USB para pruebas funcionales.",
    processor: null,
    ram: null,
    storage: null,
    motherboard: null,
    pc_case: null,
    power_supply: null,
    graphics_card: null,
    operating_system: null,
    warranty: "12 meses",
    extras: null,
    image_url: "/api/public/img/mouse-test.jpg",
    gallery: [],
    video_url: null,
    weight_kg: 0.2,
    length_cm: 12,
    width_cm: 8,
    height_cm: 5,
    is_active: true,
    is_featured: false,
    free_shipping: false,
    specs: "DPI: 1200",
    ...overrides,
  });
}

function makeReferenceCost(overrides: Partial<ProductCostRecord> = {}): ProductCostRecord {
  return {
    product_id: PROD_ID,
    cost_amount: 100,
    cost_price: 116,
    cost_currency: "MXN",
    exchange_rate: null,
    add_iva: true,
    target_margin: 35,
    margin_manual: false,
    price_manual: false,
    supplier_url: "https://proveedor.pcforever.mx/mouse-test-001",
    updated_at: INITIAL_UPDATED_AT,
    ...overrides,
  };
}

type MockServerDbState = {
  productPrice: number;
  existingPricing: Record<string, unknown> | null;
  usdExchangeRate?: number | null;
  simulateConcurrentChangeOnUpdate?: boolean;
  upsertedRows: Record<string, unknown>[];
  updatedPricingRows: Record<string, unknown>[];
  updatedProducts: Record<string, unknown>[];
};

function createPricingServerMock(state: MockServerDbState) {
  return {
    from(table: string) {
      let selectedCols = "*";
      let mode: "select" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | null = null;
      const filters: Record<string, unknown> = {};

      const execute = async () => {
        if (table === "pricing_settings" && selectedCols.includes("usd_exchange_rate")) {
          return {
            data: { usd_exchange_rate: state.usdExchangeRate ?? null },
            error: null,
          };
        }
        if (table === "pricing_settings") {
          return {
            data: {
              rounding: "peso",
              min_margin: 10,
              card_fee: 3.6,
              payment_fee: 3.6,
              payment_fixed_fee: 0,
              payment_fee_iva: 16,
              msi_enabled: true,
              msi_min_amount: 500,
              msi_rates: { 3: 4.57, 6: 7.57, 9: 11.07, 12: 12.77, 18: 19.27, 24: 27.17 },
              payment_channel_rates: {},
              other_fee: 0,
              green_threshold: 25,
              yellow_threshold: 15,
              wholesale_mode: "discount",
            },
            error: null,
          };
        }
        if (table === "site_settings") {
          return {
            data: {
              transfer_enabled: false,
              transfer_discount: 3,
              wholesale_enabled: false,
              wholesale_discount: 5,
              wholesale_min_qty: 3,
              msi_enabled_months: [3, 6, 9, 12, 18, 24],
            },
            error: null,
          };
        }
        if (table === "products") {
          if (mode === "select") {
            return { data: { price: state.productPrice }, error: null };
          }
          if (mode === "update" && payload) {
            state.updatedProducts.push(payload);
            if (typeof payload["price"] === "number") {
              state.productPrice = payload["price"];
            }
            return { data: [payload], error: null };
          }
        }
        if (table === "product_pricing") {
          if (mode === "select") {
            return { data: state.existingPricing, error: null };
          }
          if (mode === "update" && payload) {
            if (state.simulateConcurrentChangeOnUpdate) {
              return { data: [], error: null };
            }
            if (
              filters["updated_at"] != null &&
              state.existingPricing?.["updated_at"] !== filters["updated_at"]
            ) {
              return { data: [], error: null };
            }
            const nextRow = {
              ...payload,
              updated_at: "2026-12-10T16:00:00.000000+00:00",
            };
            state.existingPricing = nextRow;
            state.updatedPricingRows.push(payload);
            return {
              data: [{ product_id: payload["product_id"], updated_at: nextRow.updated_at }],
              error: null,
            };
          }
          if (mode === "upsert" && payload) {
            state.existingPricing = {
              ...payload,
              updated_at: "2026-12-10T16:00:00.000000+00:00",
            };
            state.upsertedRows.push(payload);
            return { data: [payload], error: null };
          }
        }
        return { data: null, error: null };
      };

      const chain = {
        select(cols = "*") {
          selectedCols = cols;
          return chain;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return chain;
        },
        upsert(data: Record<string, unknown>) {
          mode = "upsert";
          payload = data;
          return execute();
        },
        eq(col: string, val: unknown) {
          filters[col] = val;
          return chain;
        },
        single() {
          return execute();
        },
        maybeSingle() {
          return execute();
        },
        then(
          onFulfilled: (value: { data: unknown; error: unknown }) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) {
          return execute().then(onFulfilled, onRejected);
        },
      };
      return chain;
    },
  };
}

describe("Etapa 7A.5 — Protección integral de información financiera de productos", () => {
  it("1. Edición de producto mientras los costos están cargando nunca borra costos y respeta hidratación tardía", () => {
    const loadingCell = resolveProductCostDisplayState({
      isLoading: true,
      isError: false,
      hasData: false,
      cost: undefined,
    });
    assert.deepEqual(loadingCell, { kind: "loading", label: "Cargando costos…" });

    const product = makeReferenceProduct({ inventory_mode: "untracked", stock: 0 });
    // Simular formulario abierto sin hidratar antes de recibir pricingQuery
    const unhydratedForm = {
      ...buildAdminProductFormState(product, undefined),
      inventory_mode: "tracked" as const,
      stock: "5",
    };

    // Aunque no esté hidratado, editar solo inventario jamás dispara saveProductPricing
    const planNonFinancial = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: false,
      pricingDirty: false,
      pricingQueryReady: false,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: null,
      form: unhydratedForm,
      publicPrice: 179,
      resolvedCategoryMargin: null,
    });
    assert.deepEqual(planNonFinancial, { action: "skip" });

    // Si alguien intentara guardar un cambio financiero antes de hidratar, se bloquea
    const planDirtyUnhydrated = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: false,
      pricingDirty: true,
      pricingQueryReady: false,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: null,
      form: unhydratedForm,
      publicPrice: 179,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.equal(planDirtyUnhydrated.action, "block");

    // Cuando llega la respuesta tardía, hidrata únicamente costos sin perder stock=5 ni inventory_mode='tracked'
    const lateHydrated = mergeLatePricingIntoForm(unhydratedForm, makeReferenceCost(), {
      pricingHydrated: false,
      pricingDirty: false,
    });
    assert.equal(lateHydrated.hydrated, true);
    assert.equal(lateHydrated.form.inventory_mode, "tracked");
    assert.equal(lateHydrated.form.stock, "5");
    assert.equal(lateHydrated.form.cost_amount, "100");
    assert.equal(lateHydrated.form.cost_price, "116");
    assert.equal(lateHydrated.form.add_iva, true);
    assert.equal(lateHydrated.form.supplier_url, "https://proveedor.pcforever.mx/mouse-test-001");

    // Una respuesta tardía NUNCA sobrescribe modificaciones legítimas del administrador (`pricingDirty: true`)
    const editedByAdmin = { ...lateHydrated.form, cost_amount: "125", cost_price: "145" };
    const lateOverwriteAttempt = mergeLatePricingIntoForm(editedByAdmin, makeReferenceCost(), {
      pricingHydrated: true,
      pricingDirty: true,
    });
    assert.equal(lateOverwriteAttempt.hydrated, false);
    assert.equal(lateOverwriteAttempt.form.cost_amount, "125");
    assert.equal(lateOverwriteAttempt.form.cost_price, "145");
  });

  it("2. Error de consulta financiera muestra estado de error (nunca 'Sin costo') y bloquea escrituras riesgosas", () => {
    const errorCell = resolveProductCostDisplayState({
      isLoading: false,
      isError: true,
      hasData: false,
      cost: undefined,
    });
    assert.deepEqual(errorCell, { kind: "error", label: "Error al cargar costos" });

    // Solo muestra "Sin costo" cuando realmente cargó sin error y no hay costo registrado
    const trulyEmptyCell = resolveProductCostDisplayState({
      isLoading: false,
      isError: false,
      hasData: true,
      cost: undefined,
    });
    assert.deepEqual(trulyEmptyCell, { kind: "empty", label: "Sin costo" });

    const product = makeReferenceProduct();
    const form = buildAdminProductFormState(product, undefined);
    const blockedCategoryChange = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: false,
      pricingDirty: false,
      pricingQueryReady: false,
      pricingQueryError: true,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_GAMING_ID,
      initialSnapshot: null,
      form,
      publicPrice: 179,
      resolvedCategoryMargin: null,
    });
    assert.equal(blockedCategoryChange.action, "block");
    if (blockedCategoryChange.action === "block") {
      assert.equal(blockedCategoryChange.reason, "pricing_error");
    }

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/ProductsPanel.tsx"),
      "utf8",
    );
    assert.match(panelSrc, /pricingQuery\.isError/);
    assert.match(panelSrc, /Reintentar/);
    assert.match(panelSrc, /Cargando costos…/);
  });

  it("3. Edición exclusiva de inventario conserva intacta la información financiera sin invocar saveProductPricing", () => {
    const product = makeReferenceProduct({ stock: 5, inventory_mode: "tracked" });
    const cost = makeReferenceCost();
    const form = {
      ...buildAdminProductFormState(product, cost),
      stock: "12",
    };

    const built = buildAdminProductSavePayload(form);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.payload.stock, 12);
    assert.equal(built.payload.price, 179);

    const plan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: cost,
      form,
      publicPrice: built.payload.price,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.deepEqual(plan, { action: "skip" });
  });

  it("4. Cambio de modo de inventario (untracked -> tracked con stock 5) preserva costo $100 + IVA = $116 y precio $179", () => {
    const product = makeReferenceProduct({ inventory_mode: "untracked", stock: 0 });
    const cost = makeReferenceCost();
    const form = {
      ...buildAdminProductFormState(product, cost),
      inventory_mode: "tracked" as const,
      stock: "5",
    };

    const built = buildAdminProductSavePayload(form);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.payload.inventory_mode, "tracked");
    assert.equal(built.payload.stock, 5);
    assert.equal(built.payload.price, 179);

    const plan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: cost,
      form,
      publicPrice: built.payload.price,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.deepEqual(plan, { action: "skip" });
  });

  it("5. Edición de nombre, descripción, imágenes, video, garantía y dimensiones no invoca saveProductPricing", () => {
    const product = makeReferenceProduct();
    const cost = makeReferenceCost();
    const form = {
      ...buildAdminProductFormState(product, cost),
      name: "Mouse USB de prueba Pro",
      description: "Descripción actualizada sin cambios financieros.",
      image_url: "https://cdn.pcforever.mx/mouse-pro.webp",
      gallery: "https://cdn.pcforever.mx/mouse-pro-2.webp",
      video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      warranty: "24 meses en tienda",
      weight_kg: "0.3",
      is_featured: true,
    };

    const plan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: cost,
      form,
      publicPrice: 179,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.deepEqual(plan, { action: "skip" });
  });

  it("6. Duplicación de productos preserva costo, IVA, margen y enlace del distribuidor solo con datos cargados", () => {
    const product = makeReferenceProduct();
    const cost = makeReferenceCost();
    const cloned = buildClonedProductFormState(product, [product.slug], cost);

    assert.equal(cloned.id, undefined);
    assert.equal(cloned.cost_amount, "100");
    assert.equal(cloned.cost_price, "116");
    assert.equal(cloned.add_iva, true);
    assert.equal(cloned.supplier_url, "https://proveedor.pcforever.mx/mouse-test-001");

    const plan = planProductPricingSave({
      isEdit: false,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: null,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: null,
      form: cloned,
      publicPrice: 179,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.equal(plan.action, "save");
    if (plan.action === "save") {
      assert.equal(plan.payload.cost_amount, 100);
      assert.equal(plan.payload.cost_price, 116);
      assert.equal(plan.payload.add_iva, true);
      assert.equal(plan.payload.target_margin, 35);
      assert.equal(plan.payload.clear_cost, false);
      assert.equal(plan.payload.expected_updated_at, null);
    }

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/ProductsPanel.tsx"),
      "utf8",
    );
    assert.match(panelSrc, /function openClone[\s\S]*pricingQuery\.isError[\s\S]*!pricingQueryReady/);
  });

  it("7. Edición desde enlace directo (/admin?producto=slug) espera a pricingQueryReady y protege ante error", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/ProductsPanel.tsx"),
      "utf8",
    );
    assert.match(
      panelSrc,
      /useEffect\(\(\) => \{\s*if \(!producto\) return;[\s\S]*if \(pricingQuery\.isError\)[\s\S]*if \(!pricingQueryReady\) return;[\s\S]*\[producto, productsQuery\.data, pricingQueryReady, pricingQuery\.isError\]/,
    );
  });

  it("8. Campo de costo vacío al perder el foco (InlineCost y servidor) jamás guarda cero", () => {
    assert.deepEqual(parseInlineCostCommit("", 100), { action: "cancel" });
    assert.deepEqual(parseInlineCostCommit("   ", 100), { action: "cancel" });
    assert.deepEqual(parseInlineCostCommit("100", 100), { action: "unchanged" });
    assert.deepEqual(parseInlineCostCommit("-5", 100), {
      action: "invalid",
      error: "Costo inválido",
    });
    assert.deepEqual(parseInlineCostCommit("115.5", 100), { action: "save", amount: 115.5 });
    // Capturar explícitamente "0" sigue siendo posible de forma intencional
    assert.deepEqual(parseInlineCostCommit("0", 100), { action: "save", amount: 0 });

    // En servidor, cadenas vacías jamás se convierten a 0
    const parsedEmptyAmount = saveProductPricingInputSchema.safeParse({
      product_id: PROD_ID,
      cost_amount: "",
    });
    assert.equal(parsedEmptyAmount.success, false);

    const parsedEmptyCostPrice = saveProductPricingInputSchema.safeParse({
      product_id: PROD_ID,
      cost_price: "",
    });
    assert.equal(parsedEmptyCostPrice.success, false);
  });

  it("9. Eliminación explícita y autorizada de un costo exige confirmación en UI y clear_cost=true en servidor", async () => {
    const product = makeReferenceProduct();
    const cost = makeReferenceCost();
    const clearedForm = {
      ...buildAdminProductFormState(product, cost),
      cost_amount: "",
      cost_price: "",
    };

    // Sin confirmación explícita -> bloqueado en frontend
    const blockedPlan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: true,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: cost,
      form: clearedForm,
      publicPrice: 179,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.equal(blockedPlan.action, "block");
    if (blockedPlan.action === "block") {
      assert.equal(blockedPlan.reason, "confirm_clear_cost");
    }

    // Con confirmación explícita -> genera payload con clear_cost: true y expected_updated_at
    const confirmedPlan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: true,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: true,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_PERIFERICOS_ID,
      initialSnapshot: cost,
      form: clearedForm,
      publicPrice: 179,
      resolvedCategoryMargin: { margin: 35, wholesale: null },
    });
    assert.equal(confirmedPlan.action, "save");
    if (confirmedPlan.action !== "save") return;
    assert.equal(confirmedPlan.payload.clear_cost, true);
    assert.equal(confirmedPlan.payload.cost_amount, null);
    assert.equal(confirmedPlan.payload.cost_price, null);
    assert.equal(confirmedPlan.payload.expected_updated_at, INITIAL_UPDATED_AT);

    // En servidor: con clear_cost=true limpia costos pero conserva precio público $179
    const dbState: MockServerDbState = {
      productPrice: 179,
      existingPricing: { ...cost },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    const sb = createPricingServerMock(dbState);
    const res = await executeSaveProductPricing(sb, {
      product_id: PROD_ID,
      ...confirmedPlan.payload,
    });
    assert.deepEqual(res, { ok: true });
    assert.equal(dbState.updatedPricingRows.length, 1);
    assert.equal(dbState.updatedPricingRows[0]?.["cost_amount"], null);
    assert.equal(dbState.updatedPricingRows[0]?.["cost_price"], null);
    assert.equal(dbState.updatedPricingRows[0]?.["add_iva"], false);
    assert.equal(dbState.productPrice, 179);
  });

  it("10. Conservación del precio manual al cambiar costo o categoría", async () => {
    const cost = makeReferenceCost({ price_manual: true });
    const product = makeReferenceProduct({ price: 220 });
    const form = buildAdminProductFormState(product, cost);

    // Cambio de categoría con precio manual: conserva precio $220 y price_manual=true
    const plan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_GAMING_ID,
      initialSnapshot: cost,
      form,
      publicPrice: 220,
      resolvedCategoryMargin: { margin: 40, wholesale: null },
    });
    assert.equal(plan.action, "save");
    if (plan.action !== "save") return;
    assert.equal(plan.payload.price_manual, true);
    assert.equal(plan.payload.public_price, 220);
    assert.equal(plan.payload.cost_amount, 100);
    assert.equal(plan.payload.add_iva, true);

    const dbState: MockServerDbState = {
      productPrice: 220,
      existingPricing: { ...cost },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    await executeSaveProductPricing(createPricingServerMock(dbState), {
      product_id: PROD_ID,
      ...plan.payload,
    });
    assert.equal(dbState.productPrice, 220);
    assert.equal(dbState.updatedPricingRows[0]?.["price_manual"], true);
  });

  it("11. Conservación del cálculo automático ($100 + IVA = $116, margen 35% -> $179; cambio de categoría a 40% -> $194)", () => {
    const realCost = costInMxn(100, "MXN", 1, true);
    assert.equal(realCost, 116);
    assert.equal(suggestedPrice(realCost, 35, "peso"), 179);
    assert.equal(suggestedPrice(realCost, 40, "peso"), 194);

    const product = makeReferenceProduct({ price: 179 });
    const cost = makeReferenceCost();
    const formAfterCategoryChange = {
      ...buildAdminProductFormState(product, cost),
      category_id: CAT_GAMING_ID,
      price: "194.00",
    };

    const plan = planProductPricingSave({
      isEdit: true,
      productId: PROD_ID,
      pricingHydrated: true,
      pricingDirty: false,
      pricingQueryReady: true,
      pricingQueryError: false,
      clearCostConfirmed: false,
      initialCategoryId: CAT_PERIFERICOS_ID,
      currentCategoryId: CAT_GAMING_ID,
      initialSnapshot: cost,
      form: formAfterCategoryChange,
      publicPrice: 194,
      resolvedCategoryMargin: { margin: 40, wholesale: null },
    });
    assert.equal(plan.action, "save");
    if (plan.action !== "save") return;
    assert.equal(plan.payload.cost_amount, 100);
    assert.equal(plan.payload.cost_price, 116);
    assert.equal(plan.payload.add_iva, true);
    assert.equal(plan.payload.target_margin, 40);
    assert.equal(plan.payload.price_manual, false);
    assert.equal(plan.payload.public_price, 194);
    assert.equal(plan.payload.supplier_url, "https://proveedor.pcforever.mx/mouse-test-001");
  });

  it("12. Confirmación de pedido descuenta stock atómicamente sin alterar product_pricing ni disparar triggers de precio", () => {
    const ordersMigration = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261208000300_manual_orders.sql"),
      "utf8",
    );
    const pricingMigration = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261208000200_pricing_financing_and_quotes.sql"),
      "utf8",
    );

    // Ninguna función SQL de pedidos manuales toca product_pricing
    assert.equal(ordersMigration.includes("product_pricing"), false);
    assert.match(
      ordersMigration,
      /CREATE OR REPLACE FUNCTION public\.confirm_manual_order_payment_atomic[\s\S]*UPDATE public\.products\s+SET stock = v_stock_after\s+WHERE id = v_prod\.id;/,
    );
    // Los triggers de precios en products están acotados a columnas de precio/categoría y no se disparan en UPDATE stock
    assert.match(
      pricingMigration,
      /CREATE TRIGGER trg_products_before_price_guard\s+BEFORE INSERT OR UPDATE OF price, transfer_price, card_price, wholesale_price ON public\.products/,
    );
    assert.match(
      pricingMigration,
      /CREATE TRIGGER trg_products_after_sync\s+AFTER UPDATE OF price, category_id ON public\.products/,
    );
  });

  it("13. Cancelación de pedido pagado restaura inventario sin alterar información financiera ni duplicar devoluciones", () => {
    const ordersMigration = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261208000300_manual_orders.sql"),
      "utf8",
    );
    assert.match(
      ordersMigration,
      /CREATE OR REPLACE FUNCTION public\.cancel_manual_order_atomic[\s\S]*UPDATE public\.products\s+SET stock = v_stock_after\s+WHERE id = v_prod\.id;/,
    );
    assert.match(ordersMigration, /order_inv_mov_unique_restoration_idx/);
    assert.equal(ordersMigration.includes("product_pricing"), false);
  });

  it("14. Actualización de existencias en caché invalida pedidos, productos admin, catálogo, carrito y ensambles", () => {
    const invalidated: unknown[][] = [];
    const fakeQueryClient = {
      invalidateQueries({ queryKey }: { queryKey: readonly unknown[] }) {
        invalidated.push([...queryKey]);
      },
    };

    invalidateOrderInventoryCaches(fakeQueryClient, "order-123");

    for (const expectedKey of ORDER_INVENTORY_INVALIDATION_KEYS) {
      assert.ok(
        invalidated.some((k) => JSON.stringify(k) === JSON.stringify([...expectedKey])),
        `Debe invalidar la caché ${JSON.stringify(expectedKey)}`,
      );
    }
    assert.ok(
      invalidated.some((k) => k[0] === "admin-order-detail" && k[1] === "order-123"),
      "Debe invalidar el detalle del pedido",
    );
    // Confirmar que OrdersPanel usa este helper centralizado
    const ordersPanelSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/OrdersPanel.tsx"),
      "utf8",
    );
    assert.match(ordersPanelSrc, /invalidateOrderInventoryCaches\(queryClient, orderId\)/);
  });

  it("15. Protección ante guardados concurrentes o datos financieros desactualizados (expected_updated_at)", async () => {
    const cost = makeReferenceCost();

    // Caso A: timestamp desactualizado detectado antes de escribir
    const staleState: MockServerDbState = {
      productPrice: 179,
      existingPricing: { ...cost, updated_at: "2026-12-10T15:00:00.000000+00:00" },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    await assert.rejects(
      () =>
        executeSaveProductPricing(createPricingServerMock(staleState), {
          product_id: PROD_ID,
          cost_amount: 120,
          cost_price: 139.2,
          add_iva: true,
          target_margin: 35,
          expected_updated_at: INITIAL_UPDATED_AT,
        }),
      /cambió en otra sesión o pestaña/i,
    );
    assert.equal(staleState.updatedPricingRows.length, 0);
    assert.equal(staleState.upsertedRows.length, 0);

    // Caso B: carrera concurrente justo entre SELECT y UPDATE (0 filas actualizadas)
    const raceState: MockServerDbState = {
      productPrice: 179,
      existingPricing: { ...cost },
      simulateConcurrentChangeOnUpdate: true,
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    await assert.rejects(
      () =>
        executeSaveProductPricing(createPricingServerMock(raceState), {
          product_id: PROD_ID,
          cost_amount: 120,
          cost_price: 139.2,
          add_iva: true,
          target_margin: 35,
          expected_updated_at: INITIAL_UPDATED_AT,
        }),
      /cambió en otra sesión o pestaña/i,
    );
  });

  it("16. Solicitudes incompletas al servidor no pueden sobrescribir costos existentes ni vaciarlos sin clear_cost", async () => {
    const cost = makeReferenceCost();

    // Caso A: solicitud intenta enviar cost_amount=null y cost_price=null sin clear_cost=true -> RECHAZADA
    const wipeAttemptState: MockServerDbState = {
      productPrice: 179,
      existingPricing: { ...cost },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    await assert.rejects(
      () =>
        executeSaveProductPricing(createPricingServerMock(wipeAttemptState), {
          product_id: PROD_ID,
          cost_price: null,
          cost_amount: null,
          target_margin: null,
          add_iva: false,
          public_price: 179,
        }),
      /confirmación explícita \(clear_cost\)/i,
    );
    assert.equal(wipeAttemptState.updatedPricingRows.length, 0);
    assert.equal(wipeAttemptState.upsertedRows.length, 0);
    assert.equal(wipeAttemptState.existingPricing?.["cost_amount"], 100);
    assert.equal(wipeAttemptState.existingPricing?.["add_iva"], true);

    // Caso B: solicitud parcial que omite costos (undefined) y solo actualiza supplier_url -> CONSERVA costos, IVA y margen
    const partialState: MockServerDbState = {
      productPrice: 179,
      existingPricing: { ...cost },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };
    await executeSaveProductPricing(createPricingServerMock(partialState), {
      product_id: PROD_ID,
      supplier_url: "https://proveedor2.pcforever.mx/mouse-usb",
      expected_updated_at: INITIAL_UPDATED_AT,
    });
    assert.equal(partialState.updatedPricingRows.length, 1);
    const saved = partialState.updatedPricingRows[0]!;
    assert.equal(saved["cost_amount"], 100);
    assert.equal(saved["cost_price"], 116);
    assert.equal(saved["add_iva"], true);
    assert.equal(saved["target_margin"], 35);
    assert.equal(saved["supplier_url"], "https://proveedor2.pcforever.mx/mouse-usb");
    assert.equal(partialState.productPrice, 179);
  });

  it("17. Conservación integral de costos, IVA, márgenes y enlace del distribuidor (producto de referencia TEST-001)", async () => {
    // Escenario real de referencia: costo $100 MXN + IVA (16%) = $116 MXN, margen 35%, precio automático $179
    const dbState: MockServerDbState = {
      productPrice: 179,
      existingPricing: {
        // Estado real actual del registro afectado antes de restaurar (fila existente con nulos)
        product_id: PROD_ID,
        cost_price: null,
        cost_amount: null,
        cost_currency: "MXN",
        exchange_rate: null,
        add_iva: false,
        target_margin: null,
        margin_manual: false,
        price_manual: false,
        supplier_url: null,
        updated_at: "2026-12-10T14:37:54.562139+00:00",
      },
      upsertedRows: [],
      updatedPricingRows: [],
      updatedProducts: [],
    };

    // Verificar que resolveProductCostDisplayState conserva existingRow para restaurar sin conflicto
    const emptyWithRow = resolveProductCostDisplayState({
      isLoading: false,
      isError: false,
      hasData: true,
      cost: dbState.existingPricing as unknown as ProductCostRecord,
    });
    assert.equal(emptyWithRow.kind, "empty");
    if (emptyWithRow.kind === "empty") {
      assert.equal(emptyWithRow.existingRow?.updated_at, "2026-12-10T14:37:54.562139+00:00");
    }

    // Restaurar costo $100 MXN + IVA, margen 35% y link del distribuidor
    await executeSaveProductPricing(createPricingServerMock(dbState), {
      product_id: PROD_ID,
      cost_amount: 100,
      cost_price: 116,
      cost_currency: "MXN",
      add_iva: true,
      target_margin: 35,
      margin_manual: false,
      price_manual: false,
      public_price: 179,
      supplier_url: "https://proveedor.pcforever.mx/mouse-test-001",
      clear_cost: false,
      expected_updated_at: "2026-12-10T14:37:54.562139+00:00",
    });

    assert.equal(dbState.updatedPricingRows.length, 1);
    const restored = dbState.updatedPricingRows[0]!;
    assert.equal(restored["cost_amount"], 100);
    assert.equal(restored["cost_price"], 116);
    assert.equal(restored["add_iva"], true);
    assert.equal(restored["target_margin"], 35);
    assert.equal(restored["supplier_url"], "https://proveedor.pcforever.mx/mouse-test-001");
    assert.equal(restored["profit_amount"], 63);
    assert.equal(dbState.productPrice, 179);
  });
});
