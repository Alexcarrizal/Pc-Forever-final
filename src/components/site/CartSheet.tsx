import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Minus, Plus, ShoppingCart, Trash2 } from "lucide-react";
import { useEffect, useMemo } from "react";
import { toast } from "sonner";

import { CartItemThumbnail } from "@/components/site/CartItemThumbnail";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useCart } from "@/hooks/useCart";
import { evaluateCartLines } from "@/lib/cart-state";
import { getProductsCartMeta } from "@/lib/catalog.functions";
import { fromCents } from "@/lib/money";
import { formatMXN } from "@/lib/store-data";

const SHEET_TONE_DOT_CLASS = {
  success: "bg-success",
  warning: "bg-amber-500",
  info: "bg-primary",
  destructive: "bg-destructive",
} as const;

export function CartSheet() {
  const { items, count, hydrated, setQty, remove, syncWithCatalogMeta, open, setOpen } = useCart();

  const itemSlugs = useMemo(
    () => Array.from(new Set(items.map((item) => item.slug))).sort(),
    [items],
  );
  const { data: catalogCartMeta } = useQuery({
    queryKey: ["cart-products-meta", itemSlugs],
    queryFn: () => getProductsCartMeta({ data: { slugs: itemSlugs } }),
    enabled: open && hydrated && itemSlugs.length > 0,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!catalogCartMeta) return;
    syncWithCatalogMeta(catalogCartMeta);
  }, [catalogCartMeta, syncWithCatalogMeta]);

  const evaluatedLines = useMemo(
    () =>
      evaluateCartLines({
        items,
        liveMeta: catalogCartMeta,
      }),
    [items, catalogCartMeta],
  );

  const liveSubtotal = fromCents(
    evaluatedLines.reduce((acc, line) => acc + line.effectiveLineCents, 0),
  );

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="relative" aria-label="Carrito">
          <ShoppingCart className="size-5" />
          {count > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 grid size-4.5 min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
              {count}
            </span>
          ) : null}
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-full flex-col bg-surface sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Tu carrito ({count})</SheetTitle>
        </SheetHeader>

        {items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <ShoppingCart className="size-10 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Aún no agregas productos.</p>
            <Button asChild onClick={() => setOpen(false)}>
              <Link to="/catalogo">Ir al catálogo</Link>
            </Button>
          </div>
        ) : (
          <>
            <div className="-mx-2 flex-1 space-y-3 overflow-y-auto px-2">
              {evaluatedLines.map((item) => {
                const isUnavailable = item.availability !== null && !item.availability.purchasable;
                const atStockLimit =
                  isUnavailable || (item.maxStock !== null && item.qty >= item.maxStock);

                return (
                  <div key={item.slug} className="surface-card flex gap-3 rounded-lg p-3">
                    <CartItemThumbnail
                      imageUrl={item.imageUrl}
                      name={item.name}
                      className="size-16 rounded-md"
                      iconClassName="size-6"
                    />
                    <div className="min-w-0 flex-1">
                      <Link
                        to="/producto/$slug"
                        params={{ slug: item.slug }}
                        onClick={() => setOpen(false)}
                        className="line-clamp-2 text-sm font-medium hover:text-primary"
                      >
                        {item.name}
                      </Link>
                      <p className="mt-1 text-sm font-semibold tabular-nums">
                        {formatMXN(item.lineTotal)}
                      </p>
                      {item.availabilityLabel && item.availabilityTone ? (
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span
                            className={`size-1.5 rounded-full ${SHEET_TONE_DOT_CLASS[item.availabilityTone]}`}
                          />
                          {item.availabilityLabel}
                        </p>
                      ) : null}
                      {item.blockingMessage ? (
                        <p className="mt-1 text-xs font-medium text-destructive">
                          {item.blockingMessage}
                        </p>
                      ) : null}
                      <div className="mt-2 flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-7"
                          aria-label="Quitar una unidad"
                          onClick={() => setQty(item.slug, item.qty - 1, item.maxStock)}
                        >
                          <Minus className="size-3.5" />
                        </Button>
                        <span className="w-6 text-center text-sm tabular-nums">{item.qty}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-7"
                          aria-label="Agregar una unidad"
                          disabled={atStockLimit}
                          onClick={() => {
                            const res = setQty(item.slug, item.qty + 1, item.maxStock);
                            if (res.cappedByStock && res.availableStock !== null) {
                              toast.info(
                                `Solo hay ${res.availableStock} unidad(es) disponibles de este producto.`,
                              );
                            }
                          }}
                        >
                          <Plus className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="ml-auto size-7 text-muted-foreground"
                          aria-label="Eliminar producto"
                          onClick={() => remove(item.slug)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-border pt-4">
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-muted-foreground">Subtotal</span>
                <span className="font-display text-xl font-bold tabular-nums">
                  {formatMXN(liveSubtotal)}
                </span>
              </div>
              <Button className="mt-4 w-full" asChild onClick={() => setOpen(false)}>
                <Link to="/carrito">Ver carrito y finalizar</Link>
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
