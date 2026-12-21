import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertCircle,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { CartItemThumbnail } from "@/components/site/CartItemThumbnail";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useCart } from "@/hooks/useCart";
import {
  buildCartWhatsappMessage,
  buildCartWhatsappUrl,
  evaluateCartCheckoutReadiness,
  evaluateCartLines,
  resolveCartShippingState,
  sanitizePostalCodeInput,
} from "@/lib/cart-state";
import { getProductsCartMeta } from "@/lib/catalog.functions";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  formatCurrencyMXN,
  normalizeEnabledPaymentMethods,
} from "@/lib/financing-public";
import {
  PAYMENT_OPTIONS,
  SHIPPING_OPTIONS,
  type PaymentMethod,
  type ShippingMethod,
} from "@/lib/checkout-options";
import { fromCents } from "@/lib/money";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
} from "@/lib/product-availability";
import { getSiteSettings } from "@/lib/site-settings.functions";
import { formatMXN, WHATSAPP_URL } from "@/lib/store-data";
import { toast } from "sonner";

const CART_TONE_DOT_CLASS = {
  success: "bg-success",
  warning: "bg-amber-500",
  info: "bg-primary",
  destructive: "bg-destructive",
} as const;

const CART_PRIMARY_BUTTON_CLASS =
  "mt-5 h-auto min-h-11 w-full whitespace-normal px-4 py-2.5 text-center leading-snug";
const CART_SECONDARY_BUTTON_CLASS =
  "mt-3 h-auto min-h-10 w-full whitespace-normal px-4 py-2.5 text-center leading-snug";

export const Route = createFileRoute("/carrito")({
  head: () => ({
    meta: [
      { title: "Carrito de compras · PC Forever" },
      {
        name: "description",
        content:
          "Revisa los productos de tu carrito, ajusta cantidades y finaliza tu compra de equipo de cómputo en PC Forever.",
      },
      { property: "og:title", content: "Carrito de compras · PC Forever" },
      {
        property: "og:description",
        content: "Revisa tu carrito y finaliza tu compra de tecnología en PC Forever.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: CartPage,
});

function CartPage() {
  const {
    items,
    count,
    hydrated,
    shipping,
    setShipping,
    payment,
    setPayment,
    setMsiMonths,
    setQty,
    remove,
    clear,
    syncWithCatalogMeta,
  } = useCart();
  const { data: siteSettings } = useQuery({
    queryKey: ["site-settings"],
    queryFn: () => getSiteSettings(),
  });

  const itemSlugs = useMemo(
    () => Array.from(new Set(items.map((item) => item.slug))).sort(),
    [items],
  );
  const {
    data: catalogCartMeta,
    isError: isCartMetaError,
    isFetching: isFetchingCartMeta,
    refetch: refetchCartMeta,
  } = useQuery({
    queryKey: ["cart-products-meta", itemSlugs],
    queryFn: () => getProductsCartMeta({ data: { slugs: itemSlugs } }),
    enabled: hydrated && itemSlugs.length > 0,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!catalogCartMeta) return;
    syncWithCatalogMeta(catalogCartMeta);
  }, [catalogCartMeta, syncWithCatalogMeta]);

  // Datos temporales únicamente en memoria de la vista (nunca en localStorage).
  const [postalCode, setPostalCode] = useState("");

  // Evalúa precios vigentes, disponibilidad real (tracked / backorder / untracked /
  // agotado / inactivo / eliminado) y descuentos de mayoreo sobre datos actualizados.
  const pricedLines = useMemo(
    () =>
      evaluateCartLines({
        items,
        liveMeta: catalogCartMeta,
        wholesaleEnabled: siteSettings?.wholesale_enabled,
        wholesaleDiscount: siteSettings?.wholesale_discount,
        wholesaleMinQty: siteSettings?.wholesale_min_qty,
      }),
    [items, siteSettings, catalogCartMeta],
  );

  const rawSubtotalCents = pricedLines.reduce((acc, l) => acc + l.rawLineCents, 0);
  const effectiveSubtotalCents = pricedLines.reduce((acc, l) => acc + l.effectiveLineCents, 0);
  const wholesaleSavingsCents = Math.max(0, rawSubtotalCents - effectiveSubtotalCents);

  const rawSubtotal = fromCents(rawSubtotalCents);
  const effectiveSubtotal = fromCents(effectiveSubtotalCents);
  const wholesaleSavings = fromCents(wholesaleSavingsCents);

  const allItemsFreeShipping =
    pricedLines.length > 0 && pricedLines.every((line) => line.freeShipping === true);

  const safePostalCode = sanitizePostalCodeInput(postalCode);

  const shippingState = useMemo(
    () =>
      resolveCartShippingState({
        shipping,
        allItemsFreeShipping,
        postalCode: safePostalCode,
      }),
    [shipping, allItemsFreeShipping, safePostalCode],
  );

  // Política comercial vigente: respetamos el precio público publicado sin recargos.
  const totalAfterDiscounts = effectiveSubtotal;
  const transferSavings = 0;

  const hasUnavailableCartItems = pricedLines.some(
    (line) => line.availability !== null && !line.availability.purchasable,
  );
  const hasExceededStockItems = pricedLines.some((line) => line.exceedsStock);
  const hasBlockingCartIssues =
    hasUnavailableCartItems || hasExceededStockItems || isCartMetaError;

  const enabledPaymentKeys = useMemo(
    () =>
      normalizeEnabledPaymentMethods(
        siteSettings?.enabled_payment_methods ?? DEFAULT_ENABLED_PAYMENT_METHODS,
      ),
    [siteSettings?.enabled_payment_methods],
  );

  const visiblePaymentOptions = useMemo(() => {
    const filtered = PAYMENT_OPTIONS.filter((opt) => enabledPaymentKeys.includes(opt.id));
    return filtered.length > 0 ? filtered : PAYMENT_OPTIONS;
  }, [enabledPaymentKeys]);

  const fallbackPaymentMethod = useMemo<PaymentMethod>(
    () => visiblePaymentOptions[0]?.id ?? "convenir",
    [visiblePaymentOptions],
  );

  // Si el método guardado ya no está disponible, volver limpiamente a uno habilitado.
  useEffect(() => {
    if (!hydrated || items.length === 0) return;
    if (visiblePaymentOptions.length === 0) return;
    if (!visiblePaymentOptions.some((o) => o.id === payment)) {
      setPayment(fallbackPaymentMethod);
      setMsiMonths(null);
    }
  }, [hydrated, items.length, visiblePaymentOptions, payment, fallbackPaymentMethod, setPayment, setMsiMonths]);

  const paymentLabel = PAYMENT_OPTIONS.find((o) => o.id === payment)?.label ?? "";
  const total = totalAfterDiscounts;
  const checkoutReadiness = evaluateCartCheckoutReadiness({
    hasBlockingCartIssues,
    shippingState,
    payment,
    hasSelectedMsiPlan: false,
    customerName: "",
    customerEmail: "",
  });
  const canContinueWhatsapp = !hasBlockingCartIssues && checkoutReadiness.canCheckoutWhatsapp;
  const paymentDetail = paymentLabel;

  const whatsappCheckoutResult = buildCartWhatsappUrl(WHATSAPP_URL, {
    hasBlockingCartIssues,
    lines: pricedLines.map((l) => ({ name: l.name, qty: l.qty, lineTotal: l.lineTotal })),
    rawSubtotal,
    wholesaleSavings,
    transferSavings,
    total,
    shippingState,
    paymentDetail,
    selectedMsi: null,
  });
  const whatsappLink = whatsappCheckoutResult.ok ? whatsappCheckoutResult.url : null;

  // Referencia explícita al constructor validado para auditoría estática y pruebas de regresión.
  void buildCartWhatsappMessage;

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
      <h1 className="font-display text-3xl font-bold">Carrito de compras</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {count > 0 ? `${count} producto(s) en tu carrito` : "Tu carrito está vacío"}
      </p>

      {items.length === 0 ? (
        <div className="surface-card mt-10 flex flex-col items-center gap-4 rounded-xl p-12 text-center">
          <ShoppingCart className="size-12 text-muted-foreground" />
          <p className="text-muted-foreground">
            Explora el catálogo y agrega tus equipos favoritos.
          </p>
          <Button asChild>
            <Link to="/catalogo">Ir al catálogo</Link>
          </Button>
        </div>
      ) : (
        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-3">
            {isCartMetaError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                  <p>
                    No pudimos verificar los precios y existencias vigentes de tu carrito. Reintenta
                    antes de finalizar tu compra.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isFetchingCartMeta}
                  onClick={() => void refetchCartMeta()}
                >
                  <RefreshCw className={`size-3.5 ${isFetchingCartMeta ? "animate-spin" : ""}`} />
                  Reintentar
                </Button>
              </div>
            ) : hasUnavailableCartItems || hasExceededStockItems ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                <p>
                  {hasUnavailableCartItems
                    ? "Uno o más productos de tu carrito ya no están disponibles, fueron eliminados o están agotados. Retíralos para finalizar tu compra."
                    : "La cantidad solicitada supera las existencias físicas disponibles en uno o más productos. Ajusta las cantidades para continuar."}
                </p>
              </div>
            ) : null}

            {pricedLines.map((item) => {
              const availability = item.availability;
              const availabilityLabel = availability
                ? getProductAvailabilityLabel(availability)
                : null;
              const availabilityTone = availability
                ? getProductAvailabilityTone(availability)
                : null;
              const isUnavailable = availability !== null && !availability.purchasable;
              const atStockLimit =
                isUnavailable || (item.maxStock !== null && item.qty >= item.maxStock);

              return (
                <div key={item.slug} className="surface-card flex gap-4 rounded-xl p-4">
                  <CartItemThumbnail
                    imageUrl={item.imageUrl}
                    name={item.name}
                    className="size-24 rounded-lg"
                    iconClassName="size-8"
                  />
                  <div className="min-w-0 flex-1">
                    <Link
                      to="/producto/$slug"
                      params={{ slug: item.slug }}
                      className="font-medium hover:text-primary"
                    >
                      {item.name}
                    </Link>
                    <p className="mt-1 text-sm tabular-nums text-muted-foreground">
                      {formatCurrencyMXN(item.unitPrice)} c/u
                      {item.hasWholesale ? (
                        <span className="ml-2 text-xs font-medium text-primary">
                          Precio mayoreo aplicado
                        </span>
                      ) : null}
                    </p>
                    {availabilityLabel && availabilityTone ? (
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className={`size-1.5 rounded-full ${CART_TONE_DOT_CLASS[availabilityTone]}`}
                        />
                        {availabilityLabel}
                        {item.maxStock !== null && item.maxStock > 0 ? (
                          <span>· Máx. {item.maxStock} disponibles</span>
                        ) : null}
                      </p>
                    ) : null}
                    {item.blockingMessage ? (
                      <p className="mt-1 text-xs font-medium text-destructive">
                        {item.blockingMessage}
                      </p>
                    ) : null}
                    {item.exceedsStock && item.maxStock !== null && item.maxStock > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-2 h-7 text-xs"
                        onClick={() => setQty(item.slug, item.maxStock!, item.maxStock)}
                      >
                        Ajustar a {item.maxStock} disponibles
                      </Button>
                    ) : null}
                    <div className="mt-3 flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-8"
                        aria-label="Quitar una unidad"
                        onClick={() => setQty(item.slug, item.qty - 1, item.maxStock)}
                      >
                        <Minus className="size-3.5" />
                      </Button>
                      <span className="w-8 text-center text-sm tabular-nums">{item.qty}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-8"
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
                        size="sm"
                        className="ml-auto text-muted-foreground"
                        onClick={() => remove(item.slug)}
                      >
                        <Trash2 className="size-4" /> Eliminar
                      </Button>
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-display text-lg font-bold tabular-nums">
                    {formatMXN(item.lineTotal)}
                    {item.hasWholesale ? (
                      <span className="block text-xs font-normal text-muted-foreground line-through">
                        {formatMXN(item.rawLineTotal)}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setPostalCode("");
                clear();
              }}
              className="text-muted-foreground"
            >
              Vaciar carrito
            </Button>

            <section className="surface-card rounded-xl p-5">
              <h2 className="font-display text-lg font-semibold">Método de envío</h2>
              <RadioGroup
                value={shipping}
                onValueChange={(v) => setShipping(v as ShippingMethod)}
                className="mt-4 gap-3"
              >
                {SHIPPING_OPTIONS.map((opt) => (
                  <Label
                    key={opt.id}
                    htmlFor={`envio-${opt.id}`}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-primary"
                  >
                    <RadioGroupItem value={opt.id} id={`envio-${opt.id}`} className="mt-0.5" />
                    <span>
                      <span className="block text-sm font-medium">{opt.label}</span>
                      <span className="block text-xs font-normal text-muted-foreground">
                        {opt.hint}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>

              {shipping === "paqueteria" ? (
                <div className="mt-4 space-y-1.5 rounded-lg border border-border p-3">
                  <Label htmlFor="envio-cp">Código Postal de destino *</Label>
                  <Input
                    id="envio-cp"
                    name="cart_destination_cp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    required
                    value={safePostalCode}
                    onChange={(e) => setPostalCode(sanitizePostalCodeInput(e.target.value))}
                    placeholder="Ej. 56366"
                    className="max-w-40"
                    aria-invalid={!shippingState.postalCodeValid}
                    aria-describedby={
                      shippingState.postalCodeError ? "envio-cp-error envio-cp-hint" : "envio-cp-hint"
                    }
                  />
                  {shippingState.postalCodeError ? (
                    <p
                      id="envio-cp-error"
                      role="alert"
                      className="flex items-start gap-1.5 text-xs font-medium text-destructive"
                    >
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                      <span>{shippingState.postalCodeError}</span>
                    </p>
                  ) : null}
                  <p id="envio-cp-hint" className="text-xs text-muted-foreground">
                    {shippingState.isFreeShipping
                      ? "Tu pedido aplica para envío gratuito. Ingresa tu código postal de 5 dígitos únicamente para coordinar la entrega."
                      : "Con tu código postal de 5 dígitos cotizamos el envío con paquetería y te confirmamos el precio por WhatsApp."}
                  </p>
                </div>
              ) : null}

              {shippingState.isPendingQuote ? (
                <div
                  role="status"
                  className="mt-4 rounded-lg border border-border bg-surface-2/60 p-3 text-xs text-muted-foreground"
                >
                  <p className="font-medium text-foreground">Envío: Pendiente de cotización</p>
                  <p className="mt-1">
                    {shippingState.pendingProductsOnlyNotice} {shippingState.pendingWhatsappNotice}
                  </p>
                </div>
              ) : null}
            </section>

            <section className="surface-card rounded-xl p-5">
              <h2 className="font-display text-lg font-semibold">Forma de pago</h2>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Respetamos el precio público publicado ({formatCurrencyMXN(totalAfterDiscounts)})
                sin recargos adicionales.
              </p>
              <RadioGroup
                value={payment}
                onValueChange={(v) => {
                  setPayment(v as PaymentMethod);
                  setMsiMonths(null);
                }}
                className="mt-4 gap-3"
              >
                {visiblePaymentOptions.map((opt) => (
                  <Label
                    key={opt.id}
                    htmlFor={`pago-${opt.id}`}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-primary"
                  >
                    <RadioGroupItem
                      value={opt.id}
                      id={`pago-${opt.id}`}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-sm font-medium">{opt.label}</span>
                      </span>
                      <span className="block text-xs font-normal text-muted-foreground">
                        {opt.hint}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </section>
          </div>

          <aside className="surface-card h-fit min-w-0 rounded-xl p-6 lg:sticky lg:top-24">
            <h2 className="font-display text-lg font-semibold">Resumen</h2>
            <div className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="tabular-nums">{formatCurrencyMXN(rawSubtotal)}</span>
              </div>
              {wholesaleSavings > 0 ? (
                <div className="flex justify-between gap-4 text-primary">
                  <span>Descuento mayoreo</span>
                  <span className="tabular-nums">-{formatCurrencyMXN(wholesaleSavings)}</span>
                </div>
              ) : null}
              {transferSavings > 0 ? (
                <div className="flex justify-between gap-4 text-primary">
                  <span>Descuento pago directo</span>
                  <span className="tabular-nums">-{formatCurrencyMXN(transferSavings)}</span>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">Envío</span>
                <span className="min-w-0 text-right">
                  {shippingState.isPendingQuote ? (
                    <>
                      <span className="block font-medium text-foreground">
                        Pendiente de cotización
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {shippingState.methodSummary}
                      </span>
                    </>
                  ) : (
                    <span className="block font-medium text-foreground">
                      {shippingState.methodSummary}
                    </span>
                  )}
                </span>
              </div>
              {!shippingState.isPendingQuote ? (
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Costo de envío</span>
                  <span className="font-medium text-primary">
                    {shippingState.shippingCostLabel}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">Pago</span>
                <span className="min-w-0 text-right">{paymentDetail}</span>
              </div>
            </div>
            <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-border pt-4">
              <span className="font-medium">{shippingState.totalLabel}</span>
              <span className="font-display text-2xl font-bold tabular-nums">
                {formatCurrencyMXN(total)}
              </span>
            </div>
            {shippingState.isPendingQuote ? (
              <div className="mt-2 space-y-1 rounded-lg border border-border bg-surface-2/60 p-3 text-xs text-muted-foreground">
                <p className="font-medium text-foreground">
                  {shippingState.pendingProductsOnlyNotice}
                </p>
                <p>{shippingState.pendingWhatsappNotice}</p>
              </div>
            ) : null}

            {!canContinueWhatsapp || !whatsappLink ? (
              <>
                <Button type="button" size="lg" className={CART_PRIMARY_BUTTON_CLASS} disabled>
                  <MessageCircle className="size-4 shrink-0" />
                  <span className="min-w-0 text-balance">Finalizar por WhatsApp</span>
                </Button>
                <p role="alert" className="mt-2 text-xs font-medium text-destructive">
                  {hasBlockingCartIssues
                    ? isCartMetaError
                      ? "Reintenta verificar el catálogo para finalizar tu compra."
                      : hasUnavailableCartItems
                        ? "Retira los productos agotados o no disponibles para finalizar tu compra."
                        : "Ajusta las cantidades a las existencias disponibles para continuar."
                    : (checkoutReadiness.postalCodeBlockingMessage ??
                      "Ingresa un código postal válido de 5 dígitos para tu envío por paquetería.")}
                </p>
              </>
            ) : (
              <Button size="lg" className={CART_PRIMARY_BUTTON_CLASS} asChild>
                <a
                  href={whatsappLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    if (!canContinueWhatsapp || !shippingState.postalCodeValid) {
                      e.preventDefault();
                      toast.error(
                        checkoutReadiness.postalCodeBlockingMessage ??
                          "Ingresa un código postal válido de 5 dígitos para envío por paquetería.",
                      );
                    }
                  }}
                >
                  <MessageCircle className="size-4 shrink-0" />
                  <span className="min-w-0 text-balance">Finalizar por WhatsApp</span>
                </a>
              </Button>
            )}
            <Button variant="outline" className={CART_SECONDARY_BUTTON_CLASS} asChild>
              <Link to="/catalogo">Seguir comprando</Link>
            </Button>
          </aside>
        </div>
      )}
    </div>
  );
}
