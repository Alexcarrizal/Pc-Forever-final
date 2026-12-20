import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { FinancingMsiMonths } from "@/lib/financing-public";
import type { PaymentMethod, ShippingMethod } from "@/lib/checkout-options";
import {
  addItemToCart,
  CART_ITEMS_STORAGE_KEY,
  CART_PREFS_STORAGE_KEY,
  createEmptyCartBundle,
  EMPTY_CART_BUNDLE,
  parseStoredCartItems,
  parseStoredCartPreferences,
  removeItemFromCart,
  serializeCartItems,
  serializeCartPreferences,
  setCartItemQuantity,
  syncCartItemsWithLiveMeta,
  type AddCartItemResult,
  type CartBundleState,
  type CartItem,
  type CartProductLiveMeta,
  type SetCartQtyResult,
} from "@/lib/cart-state";
import { fromCents, toCents } from "@/lib/money";

export type { CartItem };

type CartContextValue = {
  items: CartItem[];
  count: number;
  subtotal: number;
  hydrated: boolean;
  shipping: ShippingMethod;
  setShipping: (shipping: ShippingMethod) => void;
  payment: PaymentMethod;
  setPayment: (payment: PaymentMethod) => void;
  msiMonths: FinancingMsiMonths | null;
  setMsiMonths: (months: FinancingMsiMonths | null) => void;
  add: (item: Omit<CartItem, "qty">, qty?: number) => AddCartItemResult;
  setQty: (slug: string, qty: number, maxStock?: number | null) => SetCartQtyResult;
  remove: (slug: string) => void;
  clear: () => void;
  syncWithCatalogMeta: (liveMeta: Readonly<Record<string, CartProductLiveMeta>>) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
};

const CartContext = createContext<CartContextValue | null>(null);

const CART_SYNC_CHANNEL_NAME = "pcforever.cart.sync.v1";

function readBundleFromStorage(): CartBundleState {
  if (typeof window === "undefined") return EMPTY_CART_BUNDLE;
  try {
    const storedItems = parseStoredCartItems(window.localStorage.getItem(CART_ITEMS_STORAGE_KEY));
    const storedPrefs = parseStoredCartPreferences(
      window.localStorage.getItem(CART_PREFS_STORAGE_KEY),
    );
    return {
      items: storedItems,
      shipping: storedPrefs.shipping,
      payment: storedPrefs.payment,
      msiMonths: storedPrefs.msiMonths,
    };
  } catch {
    return EMPTY_CART_BUNDLE;
  }
}

function persistBundleToStorage(
  next: CartBundleState,
  channel: BroadcastChannel | null,
  senderId: string,
) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CART_ITEMS_STORAGE_KEY, serializeCartItems(next.items));
    window.localStorage.setItem(
      CART_PREFS_STORAGE_KEY,
      serializeCartPreferences({
        shipping: next.shipping,
        payment: next.payment,
        msiMonths: next.msiMonths,
      }),
    );
    if (channel) {
      channel.postMessage({ type: "sync", senderId });
    }
  } catch {
    /* ignore storage quota / privacy errors */
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [bundle, setBundle] = useState<CartBundleState>(EMPTY_CART_BUNDLE);
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const bundleRef = useRef<CartBundleState>(EMPTY_CART_BUNDLE);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const instanceIdRef = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `cart-${Math.random().toString(36).slice(2)}`,
  );

  useEffect(() => {
    const initial = readBundleFromStorage();
    bundleRef.current = initial;
    setBundle(initial);
    setHydrated(true);

    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === CART_ITEMS_STORAGE_KEY ||
        event.key === CART_PREFS_STORAGE_KEY
      ) {
        const synced = readBundleFromStorage();
        bundleRef.current = synced;
        setBundle(synced);
      }
    };
    window.addEventListener("storage", handleStorage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(CART_SYNC_CHANNEL_NAME);
        channel.onmessage = (event: MessageEvent<{ senderId?: string }>) => {
          if (event.data?.senderId === instanceIdRef.current) return;
          const synced = readBundleFromStorage();
          bundleRef.current = synced;
          setBundle(synced);
        };
        channelRef.current = channel;
      } catch {
        channel = null;
        channelRef.current = null;
      }
    }

    return () => {
      window.removeEventListener("storage", handleStorage);
      if (channel) {
        channel.close();
        if (channelRef.current === channel) {
          channelRef.current = null;
        }
      }
    };
  }, []);

  /**
   * Ejecuta cada transición de estado FUERA de `setBundle(prev => ...)` para que
   * React StrictMode nunca invoque dos veces el cálculo ni la escritura en localStorage.
   */
  const commitBundle = useCallback((next: CartBundleState) => {
    bundleRef.current = next;
    persistBundleToStorage(next, channelRef.current, instanceIdRef.current);
    setBundle(next);
  }, []);

  const readLatestBundle = useCallback((): CartBundleState => {
    if (typeof window !== "undefined") {
      return readBundleFromStorage();
    }
    return bundleRef.current;
  }, []);

  const setShipping = useCallback(
    (shipping: ShippingMethod) => {
      const base = readLatestBundle();
      commitBundle({ ...base, shipping });
    },
    [readLatestBundle, commitBundle],
  );

  const setPayment = useCallback(
    (payment: PaymentMethod) => {
      const base = readLatestBundle();
      commitBundle({ ...base, payment });
    },
    [readLatestBundle, commitBundle],
  );

  const setMsiMonths = useCallback(
    (msiMonths: FinancingMsiMonths | null) => {
      const base = readLatestBundle();
      commitBundle({ ...base, msiMonths });
    },
    [readLatestBundle, commitBundle],
  );

  const add = useCallback(
    (item: Omit<CartItem, "qty">, qty = 1): AddCartItemResult => {
      const base = readLatestBundle();
      const result = addItemToCart(base.items, item, qty);
      if (!result.rejectedUnavailable) {
        commitBundle({ ...base, items: result.items });
      }
      return result;
    },
    [readLatestBundle, commitBundle],
  );

  const setQty = useCallback(
    (slug: string, qty: number, maxStock?: number | null): SetCartQtyResult => {
      const base = readLatestBundle();
      const result = setCartItemQuantity(base.items, slug, qty, { maxStock });
      commitBundle({ ...base, items: result.items });
      return result;
    },
    [readLatestBundle, commitBundle],
  );

  const remove = useCallback(
    (slug: string) => {
      const base = readLatestBundle();
      const nextItems = removeItemFromCart(base.items, slug);
      commitBundle({ ...base, items: nextItems });
    },
    [readLatestBundle, commitBundle],
  );

  const clear = useCallback(() => {
    commitBundle(createEmptyCartBundle());
  }, [commitBundle]);

  const syncWithCatalogMeta = useCallback(
    (liveMeta: Readonly<Record<string, CartProductLiveMeta>>) => {
      const base = readLatestBundle();
      const synced = syncCartItemsWithLiveMeta(base.items, liveMeta);
      if (synced.changed) {
        commitBundle({ ...base, items: synced.items });
      }
    },
    [readLatestBundle, commitBundle],
  );

  const value = useMemo<CartContextValue>(() => {
    const subtotalCents = bundle.items.reduce((acc, i) => acc + toCents(i.price) * i.qty, 0);
    return {
      items: bundle.items,
      count: bundle.items.reduce((acc, i) => acc + i.qty, 0),
      subtotal: fromCents(subtotalCents),
      hydrated,
      shipping: bundle.shipping,
      setShipping,
      payment: bundle.payment,
      setPayment,
      msiMonths: bundle.msiMonths,
      setMsiMonths,
      add,
      setQty,
      remove,
      clear,
      syncWithCatalogMeta,
      open,
      setOpen,
    };
  }, [
    bundle,
    hydrated,
    setShipping,
    setPayment,
    setMsiMonths,
    add,
    setQty,
    remove,
    clear,
    syncWithCatalogMeta,
    open,
  ]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart debe usarse dentro de CartProvider");
  return ctx;
}
