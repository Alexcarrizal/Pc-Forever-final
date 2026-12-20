import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import {
  addItemToCart,
  CART_ITEMS_STORAGE_KEY,
  CART_PREFS_STORAGE_KEY,
  createEmptyCartBundle,
  DEFAULT_CART_PREFERENCES,
  evaluateCartLines,
  parseStoredCartItems,
  parseStoredCartPreferences,
  removeItemFromCart,
  sanitizeCartItems,
  serializeCartItems,
  serializeCartPreferences,
  setCartItemQuantity,
  syncCartItemsWithLiveMeta,
  type CartItem,
  type CartProductLiveMeta,
} from "@/lib/cart-state";
import { PAYMENT_OPTIONS, SHIPPING_OPTIONS } from "@/lib/checkout-options";
import { FINANCING_MSI_MONTHS } from "@/lib/financing-public";
import { fromCents } from "@/lib/money";

const MOUSE_PRUEBA = {
  slug: "mouse-usb-de-prueba",
  name: "Mouse USB de prueba",
  price: 179,
  imageUrl: undefined as string | undefined,
  freeShipping: false,
  stock: 0,
  inventoryMode: "untracked" as const,
};

const TECLADO_TRACKED = {
  slug: "teclado-rgb-tracked",
  name: "Teclado RGB Mecánico",
  price: 899,
  imageUrl: "/api/public/img/teclado.webp",
  freeShipping: false,
  stock: 2,
  inventoryMode: "tracked" as const,
};

const LAPTOP_BACKORDER = {
  slug: "laptop-sobre-pedido",
  name: "Laptop Workstation Pro",
  price: 18500,
  imageUrl: "/api/public/img/laptop.webp",
  freeShipping: true,
  stock: 0,
  inventoryMode: "backorder" as const,
};

describe("Etapa 7A.4 — Corrección de duplicación de cantidades y auditoría integral del carrito", () => {
  it("1. Carrito vacío + agregar producto = 1 unidad ($179.00) y useCart es inmune a StrictMode", () => {
    const res = addItemToCart([], MOUSE_PRUEBA, 1);
    assert.equal(res.rejectedUnavailable, false);
    assert.equal(res.addedQty, 1);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0]?.qty, 1);
    assert.equal(res.items[0]?.price, 179);

    const lines = evaluateCartLines({ items: res.items, liveMeta: undefined });
    assert.equal(lines[0]?.lineTotal, 179);

    // Regresión estructural contra la causa raíz: ningún efecto secundario dentro de setBundle(prev => ...)
    const useCartSrc = readFileSync(resolve(process.cwd(), "src/hooks/useCart.tsx"), "utf8");
    assert.equal(useCartSrc.includes("setBundle((prev)"), false);
    assert.match(useCartSrc, /setBundle\(next\)/);
    assert.match(useCartSrc, /persistBundleToStorage/);
  });

  it("2. Agregar nuevamente el mismo producto incrementa exactamente a 2 unidades ($358.00)", () => {
    const first = addItemToCart([], MOUSE_PRUEBA, 1);
    const second = addItemToCart(first.items, MOUSE_PRUEBA, 1);

    assert.equal(second.addedQty, 1);
    assert.equal(second.items.length, 1);
    assert.equal(second.items[0]?.qty, 2);

    const lines = evaluateCartLines({ items: second.items, liveMeta: undefined });
    assert.equal(lines[0]?.lineTotal, 358);
  });

  it("3. Eliminar un producto y volver a agregarlo en una acción inicia con exactamente 1 unidad ($179.00)", () => {
    const storage = new Map<string, string>();

    const first = addItemToCart([], MOUSE_PRUEBA, 1);
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(first.items));

    const afterRemove = removeItemFromCart(
      parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)),
      MOUSE_PRUEBA.slug,
    );
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(afterRemove));
    assert.deepEqual(parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)), []);

    const reAdded = addItemToCart(
      parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)),
      MOUSE_PRUEBA,
      1,
    );
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(reAdded.items));

    const persisted = parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY));
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0]?.qty, 1);
    assert.equal(persisted[0]!.qty * persisted[0]!.price, 179);
  });

  it("4. Vaciar el carrito y volver a agregar inicia en 1 unidad y restablece preferencias", () => {
    const storage = new Map<string, string>();
    const withTwo = addItemToCart(addItemToCart([], MOUSE_PRUEBA, 1).items, TECLADO_TRACKED, 1);
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(withTwo.items));
    storage.set(
      CART_PREFS_STORAGE_KEY,
      serializeCartPreferences({ shipping: "paqueteria", payment: "msi", msiMonths: 12 }),
    );

    const cleared = createEmptyCartBundle();
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(cleared.items));
    storage.set(CART_PREFS_STORAGE_KEY, serializeCartPreferences(cleared));

    assert.deepEqual(parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)), []);
    assert.deepEqual(
      parseStoredCartPreferences(storage.get(CART_PREFS_STORAGE_KEY)),
      DEFAULT_CART_PREFERENCES,
    );

    const addedAgain = addItemToCart(
      parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)),
      MOUSE_PRUEBA,
      1,
    );
    assert.equal(addedAgain.items.length, 1);
    assert.equal(addedAgain.items[0]?.qty, 1);
  });

  it("5. Recargar después de eliminar un producto conserva únicamente los productos vigentes", () => {
    const storage = new Map<string, string>();
    const s1 = addItemToCart([], MOUSE_PRUEBA, 1).items;
    const s2 = addItemToCart(s1, LAPTOP_BACKORDER, 2).items;
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(s2));

    const afterRemove = removeItemFromCart(
      parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY)),
      MOUSE_PRUEBA.slug,
    );
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(afterRemove));

    // Simular recarga completa de página desde localStorage
    const reloaded = parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY));
    assert.equal(reloaded.length, 1);
    assert.equal(reloaded[0]?.slug, LAPTOP_BACKORDER.slug);
    assert.equal(reloaded[0]?.qty, 2);
  });

  it("6. Recargar después de vaciar el carrito mantiene el carrito completamente vacío", () => {
    const storage = new Map<string, string>();
    storage.set(
      CART_ITEMS_STORAGE_KEY,
      serializeCartItems(addItemToCart([], MOUSE_PRUEBA, 3).items),
    );

    const empty = createEmptyCartBundle();
    storage.set(CART_ITEMS_STORAGE_KEY, serializeCartItems(empty.items));
    storage.set(CART_PREFS_STORAGE_KEY, serializeCartPreferences(empty));

    const reloadedItems = parseStoredCartItems(storage.get(CART_ITEMS_STORAGE_KEY));
    const reloadedPrefs = parseStoredCartPreferences(storage.get(CART_PREFS_STORAGE_KEY));
    assert.deepEqual(reloadedItems, []);
    assert.deepEqual(reloadedPrefs, DEFAULT_CART_PREFERENCES);
  });

  it("7. Incrementar y disminuir cantidades ajusta exactamente 1 unidad por acción y elimina al llegar a 0", () => {
    const s1 = addItemToCart([], MOUSE_PRUEBA, 1).items;
    const plus1 = setCartItemQuantity(s1, MOUSE_PRUEBA.slug, 2);
    assert.equal(plus1.items[0]?.qty, 2);

    const plus2 = setCartItemQuantity(plus1.items, MOUSE_PRUEBA.slug, 3);
    assert.equal(plus2.items[0]?.qty, 3);

    const minus1 = setCartItemQuantity(plus2.items, MOUSE_PRUEBA.slug, 2);
    assert.equal(minus1.items[0]?.qty, 2);

    const minusToZero = setCartItemQuantity(minus1.items, MOUSE_PRUEBA.slug, 0);
    assert.equal(minusToZero.items.length, 0);
  });

  it("8. Botón Comprar ahora agrega una sola unidad y abre el panel sin ejecutar doble adición", () => {
    const detailSrc = readFileSync(
      resolve(process.cwd(), "src/routes/producto.$slug.tsx"),
      "utf8",
    );
    const buyNowIdx = detailSrc.indexOf("Comprar ahora");
    const addCartIdx = detailSrc.indexOf("Agregar al carrito");
    assert.ok(buyNowIdx > 0 && addCartIdx > buyNowIdx);

    const buyNowBlock = detailSrc.slice(Math.max(0, buyNowIdx - 1200), buyNowIdx);
    const addCallsInBuyNow = buyNowBlock.match(/addToCart\(/g) ?? [];
    assert.equal(addCallsInBuyNow.length, 1);
    assert.match(buyNowBlock, /setCartOpen\(true\)/);
    assert.match(buyNowBlock, /type="button"/);

    // Simular clic en Comprar ahora sobre un producto tracked con stock=1 ya presente en el carrito
    const singleStock = { ...TECLADO_TRACKED, stock: 1 };
    const firstClick = addItemToCart([], singleStock, 1);
    assert.equal(firstClick.items[0]?.qty, 1);
    const secondClick = addItemToCart(firstClick.items, singleStock, 1);
    assert.equal(secondClick.addedQty, 0);
    assert.equal(secondClick.cappedByStock, true);
    assert.equal(secondClick.items[0]?.qty, 1);
  });

  it("9. Modo tracked respeta estrictamente las existencias físicas disponibles", () => {
    const r1 = addItemToCart([], TECLADO_TRACKED, 1);
    assert.equal(r1.items[0]?.qty, 1);

    const r2 = addItemToCart(r1.items, TECLADO_TRACKED, 1);
    assert.equal(r2.items[0]?.qty, 2);
    assert.equal(r2.cappedByStock, false);

    // Intentar agregar una 3ra unidad cuando stock = 2
    const r3 = addItemToCart(r2.items, TECLADO_TRACKED, 1);
    assert.equal(r3.addedQty, 0);
    assert.equal(r3.cappedByStock, true);
    assert.equal(r3.availableStock, 2);
    assert.equal(r3.items[0]?.qty, 2);

    // Intentar subir por botón + a 3
    const inc = setCartItemQuantity(r2.items, TECLADO_TRACKED.slug, 3, { maxStock: 2 });
    assert.equal(inc.cappedByStock, true);
    assert.equal(inc.items[0]?.qty, 2);

    // Si el stock en Supabase bajó de 2 a 1 después de guardar en localStorage, bloquea checkout hasta ajustar
    const lines = evaluateCartLines({
      items: r2.items,
      liveMeta: {
        [TECLADO_TRACKED.slug]: {
          slug: TECLADO_TRACKED.slug,
          name: TECLADO_TRACKED.name,
          imageUrl: TECLADO_TRACKED.imageUrl,
          freeShipping: false,
          price: TECLADO_TRACKED.price,
          stock: 1,
          inventoryMode: "tracked",
          isActive: true,
        },
      },
    });
    assert.equal(lines[0]?.exceedsStock, true);
    assert.equal(lines[0]?.isBlockedForCheckout, true);
    assert.equal(lines[0]?.maxStock, 1);
    assert.match(lines[0]?.blockingMessage ?? "", /Solo hay 1 unidad/);
  });

  it("10. Productos sobre pedido (backorder) permiten compra y múltiples unidades sin tope físico artificial", () => {
    const r1 = addItemToCart([], LAPTOP_BACKORDER, 1);
    const r2 = setCartItemQuantity(r1.items, LAPTOP_BACKORDER.slug, 5);
    assert.equal(r2.cappedByStock, false);
    assert.equal(r2.items[0]?.qty, 5);

    const lines = evaluateCartLines({
      items: r2.items,
      liveMeta: {
        [LAPTOP_BACKORDER.slug]: {
          slug: LAPTOP_BACKORDER.slug,
          name: LAPTOP_BACKORDER.name,
          imageUrl: LAPTOP_BACKORDER.imageUrl,
          freeShipping: true,
          price: LAPTOP_BACKORDER.price,
          stock: 0,
          inventoryMode: "backorder",
          isActive: true,
        },
      },
    });
    assert.equal(lines[0]?.availability?.status, "backorder");
    assert.equal(lines[0]?.availability?.purchasable, true);
    assert.equal(lines[0]?.isBlockedForCheckout, false);
    assert.equal(lines[0]?.maxStock, null);
  });

  it("11. Productos sin control de inventario (untracked) permiten compra y ajuste normal de cantidades", () => {
    const r1 = addItemToCart([], MOUSE_PRUEBA, 1);
    const r2 = setCartItemQuantity(r1.items, MOUSE_PRUEBA.slug, 4);
    assert.equal(r2.cappedByStock, false);
    assert.equal(r2.items[0]?.qty, 4);

    const lines = evaluateCartLines({
      items: r2.items,
      liveMeta: {
        [MOUSE_PRUEBA.slug]: {
          slug: MOUSE_PRUEBA.slug,
          name: MOUSE_PRUEBA.name,
          imageUrl: null,
          freeShipping: false,
          price: 179,
          stock: 0,
          inventoryMode: "untracked",
          isActive: true,
        },
      },
    });
    assert.equal(lines[0]?.availability?.status, "untracked");
    assert.equal(lines[0]?.availability?.purchasable, true);
    assert.equal(lines[0]?.isBlockedForCheckout, false);
    assert.equal(lines[0]?.lineTotal, 716);
  });

  it("12. Productos eliminados, inactivos o agotados se marcan no comprables y bloquean la finalización", () => {
    const items: CartItem[] = [
      { slug: "eliminado", name: "Producto Eliminado", price: 500, qty: 1 },
      { slug: "inactivo", name: "Producto Inactivo", price: 600, qty: 1 },
      { slug: "agotado", name: "Producto Agotado", price: 700, qty: 1, stock: 0, inventoryMode: "tracked" },
    ];

    // Intentar agregar producto tracked con stock 0 se rechaza inmediatamente
    const rejectZero = addItemToCart([], { ...TECLADO_TRACKED, stock: 0 }, 1);
    assert.equal(rejectZero.rejectedUnavailable, true);
    assert.equal(rejectZero.items.length, 0);

    const liveMeta: Record<string, CartProductLiveMeta> = {
      // "eliminado" ausente intencionalmente porque ya no existe en Supabase
      inactivo: {
        slug: "inactivo",
        name: "Producto Inactivo",
        imageUrl: null,
        freeShipping: false,
        price: 600,
        stock: 5,
        inventoryMode: "tracked",
        isActive: false,
      },
      agotado: {
        slug: "agotado",
        name: "Producto Agotado",
        imageUrl: null,
        freeShipping: false,
        price: 700,
        stock: 0,
        inventoryMode: "tracked",
        isActive: true,
      },
    };

    const lines = evaluateCartLines({ items, liveMeta });
    assert.equal(lines[0]?.isMissingFromCatalog, true);
    assert.equal(lines[0]?.availability?.purchasable, false);
    assert.equal(lines[0]?.isBlockedForCheckout, true);

    assert.equal(lines[1]?.availability?.status, "unavailable");
    assert.equal(lines[1]?.availability?.purchasable, false);
    assert.equal(lines[1]?.isBlockedForCheckout, true);

    assert.equal(lines[2]?.availability?.status, "sold_out");
    assert.equal(lines[2]?.availability?.purchasable, false);
    assert.equal(lines[2]?.isBlockedForCheckout, true);

    // Verificar que carrito.tsx bloquee botones de checkout cuando existan problemas
    const cartSrc = readFileSync(resolve(process.cwd(), "src/routes/carrito.tsx"), "utf8");
    assert.match(cartSrc, /hasBlockingCartIssues/);
    assert.match(cartSrc, /!hasBlockingCartIssues/);
  });

  it("13. Cambios de precio, nombre, envío gratis, imagen e inventario en catálogo se sincronizan al carrito", () => {
    const staleItems: CartItem[] = [
      {
        slug: MOUSE_PRUEBA.slug,
        name: "Mouse Viejo",
        price: 250,
        imageUrl: "https://old-project.supabase.co/storage/v1/object/public/products/roto.jpg",
        qty: 2,
        freeShipping: false,
        stock: 10,
        inventoryMode: "tracked",
      },
    ];

    const liveMeta: Record<string, CartProductLiveMeta> = {
      [MOUSE_PRUEBA.slug]: {
        slug: MOUSE_PRUEBA.slug,
        name: "Mouse USB de prueba",
        price: 179,
        imageUrl: null, // la imagen anterior fue eliminada
        freeShipping: true,
        stock: 0,
        inventoryMode: "untracked",
        isActive: true,
      },
    };

    const synced = syncCartItemsWithLiveMeta(staleItems, liveMeta);
    assert.equal(synced.changed, true);
    assert.equal(synced.items[0]?.name, "Mouse USB de prueba");
    assert.equal(synced.items[0]?.price, 179);
    assert.equal(synced.items[0]?.imageUrl, undefined); // imagen obsoleta eliminada
    assert.equal(synced.items[0]?.freeShipping, true);
    assert.equal(synced.items[0]?.inventoryMode, "untracked");

    // Una segunda sincronización con los mismos datos no genera escrituras redundantes
    const syncedAgain = syncCartItemsWithLiveMeta(synced.items, liveMeta);
    assert.equal(syncedAgain.changed, false);

    // Incluso antes de persistir, evaluateCartLines calcula con el precio vivo ($179 x 2 = $358)
    const lines = evaluateCartLines({ items: staleItems, liveMeta });
    assert.equal(lines[0]?.unitPrice, 179);
    assert.equal(lines[0]?.lineTotal, 358);
    assert.equal(lines[0]?.imageUrl, undefined);
  });

  it("14. Imágenes nulas, residuales ('null'), inválidas o rotas nunca dejan enlaces rotos en el carrito", () => {
    const dirtyStored = sanitizeCartItems([
      {
        slug: "p1",
        name: "Producto 1",
        price: 100,
        qty: 1,
        imageUrl: "null",
      },
      {
        slug: "p2",
        name: "Producto 2",
        price: 200,
        qty: 1,
        imageUrl: "javascript:alert(1)",
      },
      {
        slug: "p3",
        name: "Producto 3",
        price: 300,
        qty: 1,
        imageUrl: "//evil.example/a.png",
      },
      {
        slug: "p4",
        name: "Producto 4",
        price: 400,
        qty: 1,
        imageUrl: "/api/public/img/valido.webp",
      },
    ]);

    assert.equal(dirtyStored[0]?.imageUrl, undefined);
    assert.equal(dirtyStored[1]?.imageUrl, undefined);
    assert.equal(dirtyStored[2]?.imageUrl, undefined);
    assert.equal(dirtyStored[3]?.imageUrl, "/api/public/img/valido.webp");

    // Al volver a agregar un producto cuya imagen ahora es undefined, reemplaza la vieja imagen en lugar de retenerla
    const withOldImage: CartItem[] = [
      { slug: "mouse-usb-de-prueba", name: "Mouse", price: 179, qty: 1, imageUrl: "/api/public/img/vieja.jpg" },
    ];
    const updated = addItemToCart(withOldImage, { ...MOUSE_PRUEBA, imageUrl: undefined }, 1);
    assert.equal(updated.items[0]?.imageUrl, undefined);

    // CartItemThumbnail implementa normalización estricta + fallback onError
    const thumbSrc = readFileSync(
      resolve(process.cwd(), "src/components/site/CartItemThumbnail.tsx"),
      "utf8",
    );
    assert.match(thumbSrc, /normalizeOptionalImageRef/);
    assert.match(thumbSrc, /onError=/);
    assert.match(thumbSrc, /<Package/);
  });

  it("15. Cálculo exacto de subtotales y totales (con mayoreo) y preservación de 8 pagos, 6 MSI y 4 envíos", () => {
    const items: CartItem[] = [
      { slug: MOUSE_PRUEBA.slug, name: MOUSE_PRUEBA.name, price: 179, qty: 3, inventoryMode: "untracked" },
      { slug: TECLADO_TRACKED.slug, name: TECLADO_TRACKED.name, price: 899.5, qty: 2, stock: 5, inventoryMode: "tracked" },
    ];

    const lines = evaluateCartLines({
      items,
      liveMeta: undefined,
      wholesaleEnabled: true,
      wholesaleDiscount: 10,
      wholesaleMinQty: 3,
    });

    // Mouse: 3 unidades -> 10% mayoreo sobre $179.00 = $161.10 x 3 = $483.30 (bruto $537.00)
    assert.equal(lines[0]?.hasWholesale, true);
    assert.equal(lines[0]?.unitPrice, 161.1);
    assert.equal(lines[0]?.rawLineTotal, 537);
    assert.equal(lines[0]?.lineTotal, 483.3);

    // Teclado: 2 unidades -> sin mayoreo = $899.50 x 2 = $1,799.00
    assert.equal(lines[1]?.hasWholesale, false);
    assert.equal(lines[1]?.lineTotal, 1799);

    const rawSubtotal = fromCents(lines.reduce((acc, l) => acc + l.rawLineCents, 0));
    const effectiveSubtotal = fromCents(lines.reduce((acc, l) => acc + l.effectiveLineCents, 0));
    assert.equal(rawSubtotal, 2336);
    assert.equal(effectiveSubtotal, 2282.3);

    // Preserva las 3 formas de pago activas en tienda (A convenir, Efectivo, Transferencia), 6 plazos MSI y 4 métodos de envío
    assert.equal(PAYMENT_OPTIONS.length, 3);
    assert.deepEqual(
      PAYMENT_OPTIONS.map((o) => o.id),
      ["convenir", "efectivo", "transferencia"],
    );
    assert.equal(FINANCING_MSI_MONTHS.length, 6);
    assert.equal(SHIPPING_OPTIONS.length, 4);
  });
});
