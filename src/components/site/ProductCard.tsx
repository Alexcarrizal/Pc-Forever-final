import { Link } from "@tanstack/react-router";
import { Cpu, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AdminProductActions } from "@/components/site/AdminProductActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCart } from "@/hooks/useCart";
import type { CatalogProduct } from "@/lib/catalog.functions";
import type { PublicFinancingOptions } from "@/lib/financing-public";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  resolveInventoryMode,
  resolveProductAvailability,
} from "@/lib/product-availability";
import { normalizeOptionalImageRef, normalizeOptionalText } from "@/lib/product-normalization";
import { formatMXN } from "@/lib/store-data";

const TONE_DOT_CLASS = {
  success: "bg-success",
  warning: "bg-amber-500",
  info: "bg-primary",
  destructive: "bg-destructive",
} as const;

export function ProductCard({
  product,
  list = false,
}: {
  product: CatalogProduct;
  list?: boolean;
  financing?: PublicFinancingOptions | undefined;
}) {
  const { add } = useCart();
  const availability = resolveProductAvailability({
    is_active: true,
    price: product.price,
    stock: product.stock,
    inventory_mode: product.inventoryMode,
  });
  const soldOut = !availability.purchasable;
  const availabilityLabel = getProductAvailabilityLabel(availability);
  const availabilityTone = getProductAvailabilityTone(availability);
  const safeImageUrl = normalizeOptionalImageRef(product.imageUrl, { strict: true }) ?? undefined;
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const showImage = Boolean(safeImageUrl && failedImageUrl !== safeImageUrl);
  const safeBadge = normalizeOptionalText(product.badge);
  const hasValidDiscount =
    !soldOut &&
    product.oldPrice != null &&
    Number.isFinite(product.oldPrice) &&
    product.oldPrice > product.price;
  const discount = hasValidDiscount && product.oldPrice
    ? Math.round(((product.oldPrice - product.price) / product.oldPrice) * 100)
    : 0;

  return (
    <article
      className={`group surface-card hover-lift flex overflow-hidden rounded-xl ${
        list ? "flex-col sm:flex-row" : "flex-col"
      }`}
    >
      <Link
        to="/producto/$slug"
        params={{ slug: product.slug }}
        className={`relative grid place-items-center bg-product-image-bg ${
          list ? "aspect-[4/3] sm:aspect-auto sm:w-56 sm:shrink-0" : "aspect-[4/3]"
        }`}
      >
        {showImage && safeImageUrl ? (
          <img
            src={safeImageUrl}
            alt={product.name}
            loading="lazy"
            onError={() => setFailedImageUrl(safeImageUrl)}
            className="product-image-clean absolute inset-0 size-full object-contain p-4 transition-transform duration-500 group-hover:scale-105"
          />
        ) : (
          <>
            <div
              className="absolute inset-0 opacity-60"
              style={{ background: "var(--gradient-hero)" }}
              aria-hidden
            />
            <Cpu className="size-14 text-primary/60 transition-transform duration-500 group-hover:scale-110" />
          </>
        )}
        <div className="absolute left-3 top-3 flex flex-wrap gap-2">
          {soldOut ? (
            <Badge className="rounded-sm bg-destructive text-destructive-foreground">
              {availabilityLabel}
            </Badge>
          ) : null}
          {!soldOut && availability.status === "backorder" ? (
            <Badge
              variant="outline"
              className="rounded-sm border-amber-300 bg-amber-50/95 text-amber-800 dark:border-amber-500/40 dark:bg-background/85 dark:text-amber-300"
            >
              Sobre pedido
            </Badge>
          ) : null}
          {safeBadge ? (
            <Badge className="rounded-sm bg-gradient-brand text-primary-foreground">
              {safeBadge}
            </Badge>
          ) : null}
          {discount > 0 ? (
            <Badge variant="outline" className="rounded-sm border-primary/40 bg-background/70">
              -{discount}%
            </Badge>
          ) : null}
          {product.freeShipping ? (
            <Badge className="rounded-sm bg-primary text-primary-foreground">Envío gratis</Badge>
          ) : null}
        </div>
      </Link>

      <div className="flex min-w-0 flex-1 flex-col p-4">
        <div className="text-[11px] uppercase tracking-widest text-muted-foreground">
          <span className="truncate">{product.brand}</span>
        </div>

        <h3 className="mt-2 line-clamp-2 font-display text-base font-semibold leading-snug">
          <Link to="/producto/$slug" params={{ slug: product.slug }}>
            {product.name}
          </Link>
        </h3>

        <div className="mt-4">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-display text-xl font-bold">{formatMXN(product.price)}</span>
            {!soldOut && product.oldPrice && product.oldPrice > product.price ? (
              <span className="text-sm text-muted-foreground line-through">
                {formatMXN(product.oldPrice)}
              </span>
            ) : null}
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 rounded-full ${TONE_DOT_CLASS[availabilityTone]}`} />
            {availabilityLabel}
          </p>
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="flex-1" asChild>
            <Link to="/producto/$slug" params={{ slug: product.slug }}>
              Ver
            </Link>
          </Button>
          <Button
            type="button"
            className="flex-1"
            disabled={soldOut}
            onClick={() => {
              const result = add({
                slug: product.slug,
                name: product.name,
                price: product.price,
                imageUrl: safeImageUrl,
                freeShipping: Boolean(product.freeShipping),
                stock: product.stock,
                inventoryMode: resolveInventoryMode(product.inventoryMode, product.stock),
              });
              if (result.rejectedUnavailable) {
                toast.error("Producto no disponible", { description: product.name });
                return;
              }
              if (result.cappedByStock && result.addedQty === 0) {
                toast.info(
                  `Solo hay ${result.availableStock ?? product.stock} unidad(es) disponibles de este producto.`,
                  { description: product.name },
                );
                return;
              }
              toast.success("Agregado al carrito", { description: product.name });
            }}
          >
            <ShoppingCart className="size-4" /> Agregar
          </Button>
        </div>

        <AdminProductActions slug={product.slug} name={product.name} />
      </div>
    </article>
  );
}
