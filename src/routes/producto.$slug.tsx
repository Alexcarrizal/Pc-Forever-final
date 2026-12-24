import { useEffect, useState } from "react";
import { Link, createFileRoute, isNotFound, notFound, redirect, useRouter } from "@tanstack/react-router";
import {
  Cpu,
  CreditCard,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Truck,
} from "lucide-react";

import { ProductCard } from "@/components/site/ProductCard";
import { AdminProductActions } from "@/components/site/AdminProductActions";
import { ShareButtons } from "@/components/site/ShareButtons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CatalogProduct } from "@/lib/catalog.functions";
import { getProductDetail, getProductRedirectTarget } from "@/lib/catalog.functions";
import { PAYMENT_OPTIONS } from "@/lib/checkout-options";
import { WHATSAPP_URL, formatMXN } from "@/lib/store-data";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  formatCurrencyMXN,
  normalizeEnabledPaymentMethods,
} from "@/lib/financing-public";
import { resolveVideoSource } from "@/lib/video-embed";
import { useCart } from "@/hooks/useCart";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { getSiteSettings } from "@/lib/site-settings.functions";
import { discounted } from "@/lib/money";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  resolveProductAvailability,
} from "@/lib/product-availability";
import { productShareImage } from "@/lib/product-share";
import {
  AUTHORIZED_WARRANTY_POLICY,
  buildProductFallbackHead,
  buildProductJsonLd,
  canonicalUrl,
  cleanPlainText,
  safeJsonLd,
} from "@/lib/seo";

const DETAIL_TONE_DOT_CLASS = {
  success: "bg-success",
  warning: "bg-amber-500",
  info: "bg-primary",
  destructive: "bg-destructive",
} as const;

function ExtraPrices({ price }: { price: number }) {
  const { data } = useQuery({ queryKey: ["site-settings"], queryFn: () => getSiteSettings() });
  const hasExtras = Boolean(data?.wholesale_enabled);
  if (!hasExtras || !data) return null;
  return (
    <div className="mt-2 space-y-0.5 text-sm text-muted-foreground">
      {data.wholesale_enabled ? (
        <p>
          Mayoreo desde {data.wholesale_min_qty} piezas:{" "}
          <span className="font-semibold text-foreground">
            {formatMXN(discounted(price, data.wholesale_discount))}
          </span>
        </p>
      ) : null}
    </div>
  );
}

function PaymentOptionsSection({ price }: { price: number }) {
  const { data: siteSettings } = useQuery({
    queryKey: ["site-settings"],
    queryFn: () => getSiteSettings(),
  });

  const enabledKeys = normalizeEnabledPaymentMethods(
    siteSettings?.enabled_payment_methods ?? DEFAULT_ENABLED_PAYMENT_METHODS,
  );

  const filteredMethods = PAYMENT_OPTIONS.filter((m) => enabledKeys.includes(m.id));
  const visibleMethods = filteredMethods.length > 0 ? filteredMethods : PAYMENT_OPTIONS;

  return (
    <section
      aria-labelledby="opciones-pago-heading"
      className="surface-card mt-4 space-y-4 rounded-xl p-5"
    >
      <div className="flex items-center gap-2">
        <CreditCard className="size-4 shrink-0 text-primary" />
        <h2
          id="opciones-pago-heading"
          className="font-display text-sm font-semibold tracking-tight"
        >
          Formas de pago
        </h2>
      </div>

      {visibleMethods.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {visibleMethods.map((method) => (
            <Badge
              key={method.id}
              variant="outline"
              className="border-border bg-background/60 text-xs font-normal text-foreground"
            >
              {method.label}
            </Badge>
          ))}
        </div>
      ) : null}

      <p className="text-xs leading-relaxed text-muted-foreground">
        Respetamos el precio público publicado ({formatCurrencyMXN(price)}) sin recargos adicionales.
      </p>
    </section>
  );
}

export const Route = createFileRoute("/producto/$slug")({
  loader: async ({ params }) => {
    const result = await getProductDetail({ data: { slug: params.slug } });
    if (!result) {
      const destination = await getProductRedirectTarget({ data: { slug: params.slug } });
      if (destination) {
        throw redirect({
          to: "/producto/$slug",
          params: { slug: destination },
          statusCode: 301,
        });
      }
      throw notFound();
    }
    return result;
  },
  head: ({ loaderData, match }) => {
    if (!loaderData) {
      const isTransientError = match.status === "error" && !isNotFound(match.error);
      return buildProductFallbackHead(isTransientError ? "transient-error" : "not-found");
    }
    const { product } = loaderData;
    const cleanDescText = cleanPlainText(product.description ?? "");
    const title = `${product.name} | PC Forever`;
    const desc = `${product.name} en ${formatMXN(product.price)} MXN.${cleanDescText ? ` ${cleanDescText}` : ""}`.slice(0, 155);
    const pageUrl = canonicalUrl(`/producto/${encodeURIComponent(product.slug)}`);
    const imageUrl = productShareImage(product.imageUrl);
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "product" },
        { property: "og:url", content: pageUrl },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: desc },
        ...(imageUrl
          ? [
              { property: "og:image", content: imageUrl },
              { name: "twitter:image", content: imageUrl },
              { property: "og:image:alt", content: product.name },
              ...(imageUrl.includes("share=1")
                ? [
                    { property: "og:image:type", content: "image/jpeg" },
                    { property: "og:image:width", content: "1200" },
                    { property: "og:image:height", content: "630" },
                  ]
                : []),
            ]
          : []),
      ],
      links: [{ rel: "canonical", href: pageUrl }],
      scripts: [
        {
          type: "application/ld+json",
          children: safeJsonLd(buildProductJsonLd(product)),
        },
      ],
    };
  },
  notFoundComponent: ProductoNoEncontrado,
  errorComponent: ProductoErrorTemporal,
  component: ProductoDetalle,
});

function ProductoDetalle() {
  const { product, relacionados } = Route.useLoaderData() as {
    product: CatalogProduct;
    relacionados: CatalogProduct[];
  };
  const { add: addToCart, setOpen: setCartOpen } = useCart();
  const [failedImages, setFailedImages] = useState<Record<string, true>>({});
  const availability = resolveProductAvailability({
    is_active: true,
    price: product.price,
    stock: product.stock,
    inventory_mode: product.inventoryMode,
  });
  const soldOut = !availability.purchasable;
  const availabilityLabel = getProductAvailabilityLabel(availability);
  const availabilityTone = getProductAvailabilityTone(availability);
  const images = Array.from(
    new Set(
      [product.imageUrl, ...(product.gallery ?? [])].filter(
        (src): src is string =>
          typeof src === "string" &&
          (/^https?:\/\//i.test(src) || (src.startsWith("/") && !src.startsWith("//"))),
      ),
    ),
  );
  const [active, setActive] = useState(0);
  useEffect(() => {
    setActive(0);
    setFailedImages({});
  }, [product.slug]);
  const video = resolveVideoSource(product.videoUrl);
  const safeActive = active < images.length ? active : 0;
  const current = images[safeActive] ?? images[0];
  const discount =
    !soldOut && product.oldPrice != null && Number.isFinite(product.oldPrice) && product.oldPrice > product.price
      ? Math.round(((product.oldPrice - product.price) / product.oldPrice) * 100)
      : 0;

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
      <nav className="text-xs text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Inicio
        </Link>{" "}
        / <Link to="/catalogo" className="hover:text-foreground">Catálogo</Link> /{" "}
        <span className="text-foreground">{product.name}</span>
      </nav>

      <div className="mt-8 grid min-w-0 grid-cols-1 gap-10 lg:grid-cols-2">
        {/* Galería */}
        <div className="min-w-0">
          <div className="surface-card relative grid aspect-square place-items-center overflow-hidden rounded-2xl bg-product-image-bg">
            {current && !failedImages[current] ? (
              <img
                src={current}
                alt={product.name}
                onError={() => setFailedImages((prev) => ({ ...prev, [current]: true }))}
                className="product-image-clean absolute inset-0 size-full object-contain p-4"
              />
            ) : (
              <>
                <div className="absolute inset-0" style={{ background: "var(--gradient-hero)" }} aria-hidden />
                <Cpu className="size-32 text-primary/60" />
              </>
            )}
          </div>
          {images.length > 1 ? (
            <div className="mt-4 grid grid-cols-4 gap-3">
              {images.map((src, i) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setActive(i)}
                  aria-label={`Ver foto ${i + 1} de ${product.name}`}
                  className={`surface-card relative aspect-square overflow-hidden rounded-lg bg-product-image-bg transition-colors hover:border-primary/50 ${
                    i === safeActive ? "border-primary" : ""
                  }`}
                >
                  <img
                    src={src}
                    alt={`${product.name} foto ${i + 1}`}
                    loading="lazy"
                    className="product-image-clean absolute inset-0 size-full object-contain p-2"
                  />
                </button>
              ))}
            </div>
          ) : null}

          {video ? (
            <div className="surface-card mt-4 overflow-hidden rounded-2xl">
              <iframe
                src={video.src}
                title={`Video de ${product.name}`}
                loading="lazy"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
                className="aspect-video w-full bg-black"
              />
            </div>
          ) : null}
        </div>

        {/* Info */}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {soldOut ? (
              <Badge className="bg-destructive text-destructive-foreground">
                {availabilityLabel}
              </Badge>
            ) : null}
            {!soldOut && availability.status === "backorder" ? (
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-300"
              >
                Sobre pedido
              </Badge>
            ) : null}
            <Badge variant="outline" className="border-primary/40 text-primary">
              {product.brand}
            </Badge>
            {product.badge ? (
              <Badge className="bg-gradient-brand text-primary-foreground">{product.badge}</Badge>
            ) : null}
            {product.freeShipping ? (
              <Badge className="bg-primary text-primary-foreground">
                <Truck className="mr-1 size-3.5" />
                Envío gratis
              </Badge>
            ) : null}
            {product.sku ? (
              <span className="text-xs text-muted-foreground">· SKU {product.sku}</span>
            ) : null}
          </div>

          <h1 className="mt-4 text-3xl font-bold leading-tight">{product.name}</h1>
          {product.description ? (
            <p className="mt-4 leading-relaxed text-muted-foreground">{product.description}</p>
          ) : null}

          <div className="surface-card mt-8 rounded-xl p-6">
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="font-display text-3xl font-bold">{formatMXN(product.price)}</span>
              {!soldOut && product.oldPrice && product.oldPrice > product.price ? (
                <>
                  <span className="text-lg text-muted-foreground line-through">
                    {formatMXN(product.oldPrice)}
                  </span>
                  <Badge className="bg-gradient-brand text-primary-foreground">-{discount}%</Badge>
                </>
              ) : null}
            </div>
            {!soldOut ? <ExtraPrices price={product.price} /> : null}
            <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
              <span className={`size-2 rounded-full ${DETAIL_TONE_DOT_CLASS[availabilityTone]}`} />
              {availabilityLabel}
            </p>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Button
                type="button"
                size="lg"
                className="flex-1"
                disabled={soldOut}
                onClick={() => {
                  const result = addToCart({
                    slug: product.slug,
                    name: product.name,
                    price: product.price,
                    imageUrl: product.imageUrl,
                    freeShipping: Boolean(product.freeShipping),
                    stock: product.stock,
                    inventoryMode: availability.inventoryMode,
                  });
                  if (result.rejectedUnavailable) {
                    toast.error("Producto no disponible", { description: product.name });
                    return;
                  }
                  if (result.cappedByStock && result.addedQty === 0) {
                    toast.info(
                      `Ya tienes el máximo disponible (${result.availableStock ?? product.stock}) en tu carrito.`,
                      { description: product.name },
                    );
                  }
                  setCartOpen(true);
                }}
              >
                Comprar ahora
              </Button>
              <Button
                type="button"
                size="lg"
                variant="secondary"
                className="flex-1"
                disabled={soldOut}
                onClick={() => {
                  const result = addToCart({
                    slug: product.slug,
                    name: product.name,
                    price: product.price,
                    imageUrl: product.imageUrl,
                    freeShipping: Boolean(product.freeShipping),
                    stock: product.stock,
                    inventoryMode: availability.inventoryMode,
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
                <ShoppingCart className="size-4" /> Agregar al carrito
              </Button>
            </div>
            <Button size="lg" variant="outline" className="mt-3 w-full" asChild>
              <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
                <MessageCircle className="size-4" /> {soldOut ? "Consultar disponibilidad" : "Comprar por WhatsApp"}
              </a>
            </Button>

            <ShareButtons productName={product.name} slug={product.slug} imageUrl={product.imageUrl} />

            <AdminProductActions slug={product.slug} name={product.name} redirectTo="/catalogo" />

            <div className="mt-6 grid gap-3 border-t border-border pt-5 text-xs text-muted-foreground sm:grid-cols-2">
              <p className="flex items-center gap-2">
                <Truck className="size-4 shrink-0 text-primary" /> Envío nacional
              </p>
              <p className="flex items-center gap-2">
                <ShieldCheck className="size-4 shrink-0 text-primary" /> Garantía por escrito
              </p>
            </div>
          </div>

          {!soldOut ? <PaymentOptionsSection price={product.price} /> : null}
        </div>
      </div>

      {/* Detalle */}
      <Tabs defaultValue="specs" className="mt-16">
        <TabsList>
          <TabsTrigger value="specs">Especificaciones</TabsTrigger>
          <TabsTrigger value="envio">Envío y garantía</TabsTrigger>
          <TabsTrigger value="opiniones">Opiniones</TabsTrigger>
        </TabsList>
        <TabsContent value="specs" className="surface-card mt-6 rounded-xl p-6">
          {Array.isArray(product.specs) ? (
            product.specs.length > 0 ? (
              <dl className="divide-y divide-border">
                {product.specs.map((s: { label: string; value: string }) => (
                  <div key={s.label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">{s.label}</dt>
                    <dd className="text-sm font-medium">{s.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm leading-relaxed text-muted-foreground">
                Sin especificaciones capturadas.
              </p>
            )
          ) : (
            <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
              {product.specs || "Sin especificaciones capturadas."}
            </p>
          )}
        </TabsContent>
        <TabsContent value="envio" className="surface-card mt-6 rounded-xl p-6 text-sm text-muted-foreground">
          <p>
            Enviamos a toda la República Mexicana, tenemos envíos locales, por medio de UBER, o
            puedes pasar directamente a nuestro local.
          </p>
          <p className="mt-4">{AUTHORIZED_WARRANTY_POLICY}</p>
        </TabsContent>
        <TabsContent value="opiniones" className="surface-card mt-6 rounded-xl p-6 text-sm text-muted-foreground">
          Aún no hay opiniones publicadas de este producto. Sé el primero en compartir tu
          experiencia después de tu compra.
        </TabsContent>
      </Tabs>

      {relacionados.length > 0 ? (
        <section className="mt-16">
          <h2 className="text-2xl font-bold">Productos relacionados</h2>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {relacionados.map((p) => (
              <ProductCard key={p.slug} product={p} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ProductoNoEncontrado() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-24 text-center">
      <h1 className="text-3xl font-bold">Producto no disponible</h1>
      <p className="mt-3 text-muted-foreground">
        Es posible que se haya agotado o cambiado de nombre. Revisa el catálogo completo.
      </p>
      <Button className="mt-8" asChild>
        <Link to="/catalogo">Ir al catálogo</Link>
      </Button>
    </div>
  );
}

function ProductoErrorTemporal() {
  const router = useRouter();
  return (
    <div role="alert" className="mx-auto max-w-2xl px-4 py-24 text-center">
      <h1 className="text-3xl font-bold">No pudimos cargar este producto en este momento</h1>
      <p className="mt-3 text-muted-foreground">
        El catálogo presenta una interrupción temporal. Intenta de nuevo en unos instantes.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Button type="button" onClick={() => void router.invalidate()}>
          <RefreshCw className="size-4" /> Reintentar
        </Button>
        <Button variant="outline" asChild>
          <Link to="/catalogo">Ir al catálogo</Link>
        </Button>
      </div>
    </div>
  );
}
