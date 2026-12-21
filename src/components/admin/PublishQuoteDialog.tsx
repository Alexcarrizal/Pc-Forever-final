import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Store, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { listAdminCategories } from "@/lib/admin.functions";
import {
  ADMIN_INVENTORY_MODE_OPTIONS,
  NO_CREDENTIAL_AUTOFILL_PROPS,
  normalizeOptionalImageRef,
} from "@/lib/admin.shared";
import { formatAdminUiError } from "@/lib/admin-order-ui";
import { publishAssemblyQuoteAsProduct } from "@/lib/assembly.functions";
import {
  mapQuoteItemsToProductSpecs,
  suggestStoreCategoryForQuote,
  type AssemblyQuote,
} from "@/lib/assembly.shared";
import { IMAGE_FILE_INPUT_ACCEPT, uploadAdminImageFile } from "@/lib/image-upload";
import type { InventoryMode } from "@/lib/product-availability";
import { quoteMoney } from "./quote-print.helpers";

type CatalogProductImageRef = {
  id: string;
  image_url: string | null;
};

type PublishFormState = {
  name: string;
  category_id: string;
  price: string;
  image_url: string;
  badge: string;
  description: string;
  inventory_mode: InventoryMode;
  stock: string;
  is_active: boolean;
  is_featured: boolean;
  is_offer: boolean;
  free_shipping: boolean;
  update_existing: boolean;
};

function pickDefaultImageFromQuote(
  quote: AssemblyQuote,
  catalogProducts: readonly CatalogProductImageRef[],
): string {
  const imageByProductId = new Map<string, string>();
  for (const prod of catalogProducts) {
    const clean = normalizeOptionalImageRef(prod.image_url, { strict: true });
    if (clean) imageByProductId.set(prod.id, clean);
  }

  const preferredSlots = ["Gabinete", "Tarjeta de video (GPU)", "Enfriamiento"];
  for (const slotName of preferredSlots) {
    const match = quote.items.find((item) => item.slot === slotName && item.product_id);
    if (match?.product_id && imageByProductId.has(match.product_id)) {
      return imageByProductId.get(match.product_id) ?? "";
    }
  }
  for (const item of quote.items) {
    if (item.product_id && imageByProductId.has(item.product_id)) {
      return imageByProductId.get(item.product_id) ?? "";
    }
  }
  return "";
}

function buildDefaultDescription(quote: AssemblyQuote): string {
  const specs = mapQuoteItemsToProductSpecs(quote.items);
  return [
    "Equipo ensamblado a medida y probado antes de entrega.",
    specs.summaryText,
    quote.notes.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function PublishQuoteDialog({
  quote,
  catalogProducts,
  onClose,
  onPublished,
}: {
  quote: AssemblyQuote | null;
  catalogProducts: readonly CatalogProductImageRef[];
  onClose: () => void;
  onPublished: (result: { quoteId: string; productId: string; slug: string; updated: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);

  const categoriesQuery = useQuery({
    queryKey: ["admin-categories"],
    queryFn: () => listAdminCategories(),
    enabled: Boolean(quote),
  });
  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);

  const [form, setForm] = useState<PublishFormState>({
    name: "",
    category_id: "",
    price: "",
    image_url: "",
    badge: "",
    description: "",
    inventory_mode: "backorder",
    stock: "1",
    is_active: true,
    is_featured: false,
    is_offer: false,
    free_shipping: false,
    update_existing: true,
  });

  useEffect(() => {
    if (!quote) return;
    setForm({
      name: quote.project_name.slice(0, 160),
      category_id: "",
      price: String(Math.round(quote.total * 100) / 100),
      image_url: pickDefaultImageFromQuote(quote, catalogProducts),
      badge: "",
      description: buildDefaultDescription(quote),
      inventory_mode: "backorder",
      stock: "1",
      is_active: true,
      is_featured: false,
      is_offer: false,
      free_shipping: false,
      update_existing: Boolean(quote.published_product_id),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id]);

  // Pre-selecciona la categoría sugerida cuando las categorías de la tienda terminan de cargar
  useEffect(() => {
    if (!quote || categories.length === 0) return;
    setForm((current) => {
      if (current.category_id && categories.some((c) => c.id === current.category_id)) {
        return current;
      }
      return {
        ...current,
        category_id: suggestStoreCategoryForQuote(quote.category, categories),
      };
    });
  }, [quote, categories]);

  async function handleImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploaded = await uploadAdminImageFile(file);
      setForm((current) => ({ ...current, image_url: uploaded.url }));
      toast.success("Imagen subida");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo subir la imagen");
    } finally {
      setUploadingImage(false);
    }
  }

  const publishMutation = useMutation({
    mutationFn: async () => {
      if (!quote) throw new Error("No hay cotización seleccionada.");
      const parsedPrice = Number(form.price);
      if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
        throw new Error("Captura un precio de venta mayor a $0.");
      }
      if (!form.category_id) {
        throw new Error("Selecciona en qué categoría de la tienda se publicará.");
      }
      const parsedStock =
        form.inventory_mode === "tracked" ? Math.max(0, Math.floor(Number(form.stock) || 0)) : 0;

      return publishAssemblyQuoteAsProduct({
        data: {
          quote_id: quote.id,
          name: form.name.trim(),
          category_id: form.category_id,
          price: parsedPrice,
          image_url: form.image_url.trim() || null,
          badge: form.badge.trim() || null,
          description: form.description,
          inventory_mode: form.inventory_mode,
          stock: parsedStock,
          is_active: form.is_active,
          is_featured: form.is_featured,
          is_offer: form.is_offer,
          free_shipping: form.free_shipping,
          update_existing: form.update_existing,
        },
      });
    },
    onSuccess: (result) => {
      if (!quote) return;
      void queryClient.invalidateQueries({ queryKey: ["assembly-quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-products"] });
      void queryClient.invalidateQueries({ queryKey: ["pricing-admin"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-products"] });
      void queryClient.invalidateQueries({ queryKey: ["cart-products-meta"] });
      void queryClient.invalidateQueries({ queryKey: ["assembly-catalog"] });
      onPublished({
        quoteId: quote.id,
        productId: result.productId,
        slug: result.slug,
        updated: result.updated,
      });
      toast.success(
        result.updated
          ? "Publicación actualizada en la tienda"
          : "Cotización publicada a la venta en la tienda",
      );
      onClose();
    },
    onError: (error) => {
      const formatted = formatAdminUiError(
        error,
        "No pudimos publicar la cotización en la tienda.",
      );
      toast.error(formatted.message);
    },
  });

  const previewImageUrl = normalizeOptionalImageRef(form.image_url, { strict: true });
  const isAlreadyPublished = Boolean(quote?.published_product_id);

  return (
    <Dialog
      open={Boolean(quote)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !publishMutation.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display">
            <Store className="size-5 text-primary" aria-hidden="true" />
            {isAlreadyPublished ? "Actualizar publicación en tienda" : "Publicar cotización en tienda"}
          </DialogTitle>
          <DialogDescription>
            {quote
              ? `Convierte el ensamble ${quote.folio} en un producto listo para venta. Sus componentes se cargan automáticamente en las especificaciones.`
              : ""}
          </DialogDescription>
        </DialogHeader>

        {quote ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {isAlreadyPublished ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 text-xs sm:col-span-2">
                <div className="space-y-0.5">
                  <p className="font-medium text-foreground">
                    Esta cotización ya tiene un producto publicado en la tienda.
                  </p>
                  <p className="text-muted-foreground">
                    Elige si deseas actualizar ese producto o crear uno nuevo por separado.
                  </p>
                </div>
                {quote.published_product_slug ? (
                  <a
                    href={`/producto/${quote.published_product_slug}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    Ver en tienda
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                ) : null}
                <div className="flex w-full items-center justify-between border-t border-border/70 pt-2">
                  <Label htmlFor="publish-update-existing" className="text-xs">
                    Actualizar el producto ya publicado (desactívalo para crear uno nuevo)
                  </Label>
                  <Switch
                    id="publish-update-existing"
                    checked={form.update_existing}
                    onCheckedChange={(checked) =>
                      setForm((current) => ({ ...current, update_existing: checked }))
                    }
                  />
                </div>
              </div>
            ) : null}

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="publish-name">Nombre del producto en tienda</Label>
              <Input
                id="publish-name"
                maxLength={160}
                placeholder="Ej. PC Gamer Ryzen 5 + RTX 4060"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.name}
                onChange={(e) => setForm((current) => ({ ...current, name: e.target.value }))}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="publish-category">Categoría de la tienda</Label>
              <Select
                value={form.category_id}
                onValueChange={(category_id) =>
                  setForm((current) => ({ ...current, category_id }))
                }
              >
                <SelectTrigger id="publish-category" aria-label="Categoría de la tienda">
                  <SelectValue
                    placeholder={
                      categoriesQuery.isLoading ? "Cargando categorías…" : "Selecciona categoría"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((cat) => (
                    <SelectItem key={cat.id} value={cat.id}>
                      {cat.parent_id ? `\u00A0\u00A0↳ ${cat.name}` : cat.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Elige en qué sección del catálogo público aparecerá este equipo.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="publish-price">Precio de venta público (MXN)</Label>
              <Input
                id="publish-price"
                type="number"
                min={1}
                max={9999999}
                step="0.01"
                inputMode="decimal"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.price}
                onChange={(e) => setForm((current) => ({ ...current, price: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Cotizado: {quoteMoney(quote.total)} · Costo privado: {quoteMoney(quote.cost_total)}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="publish-inventory-mode">Modo de inventario</Label>
              <Select
                value={form.inventory_mode}
                onValueChange={(value) =>
                  setForm((current) => ({
                    ...current,
                    inventory_mode: value as InventoryMode,
                  }))
                }
              >
                <SelectTrigger id="publish-inventory-mode" aria-label="Modo de inventario">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADMIN_INVENTORY_MODE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {form.inventory_mode === "tracked" ? (
              <div className="space-y-2">
                <Label htmlFor="publish-stock">Cantidad disponible</Label>
                <Input
                  id="publish-stock"
                  type="number"
                  min={0}
                  max={999999}
                  step={1}
                  inputMode="numeric"
                  value={form.stock}
                  onChange={(e) => setForm((current) => ({ ...current, stock: e.target.value }))}
                />
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="publish-badge">Etiqueta (opcional)</Label>
                <Input
                  id="publish-badge"
                  maxLength={40}
                  placeholder="Ej. Armada, Nuevo, Oferta"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.badge}
                  onChange={(e) => setForm((current) => ({ ...current, badge: e.target.value }))}
                />
              </div>
            )}

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="publish-image">Imagen del producto</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept={IMAGE_FILE_INPUT_ACCEPT}
                className="sr-only"
                aria-label="Subir foto del equipo desde la computadora"
                onChange={(e) => void handleImageFileChange(e)}
              />
              <div className="flex flex-wrap items-center gap-2.5">
                <Input
                  id="publish-image"
                  inputMode="url"
                  spellCheck={false}
                  placeholder="https://…/foto.jpg o sube un archivo"
                  className="min-w-[200px] flex-1"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.image_url}
                  onChange={(e) => setForm((current) => ({ ...current, image_url: e.target.value }))}
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={uploadingImage}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploadingImage ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  {uploadingImage ? "Subiendo…" : "Subir archivo"}
                </Button>
                {previewImageUrl ? (
                  <div className="relative">
                    <img
                      src={previewImageUrl}
                      alt="Vista previa"
                      className="product-image-clean size-12 rounded-md border border-border bg-product-image-bg object-contain"
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="destructive"
                      className="absolute -right-2 -top-2 size-5 opacity-90"
                      aria-label="Quitar imagen"
                      onClick={() => setForm((current) => ({ ...current, image_url: "" }))}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Se toma la foto del gabinete automáticamente si existe, o puedes subir una foto desde tu computadora.
              </p>
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="publish-description">Descripción en tienda</Label>
              <Textarea
                id="publish-description"
                rows={4}
                value={form.description}
                onChange={(e) =>
                  setForm((current) => ({ ...current, description: e.target.value }))
                }
              />
            </div>

            <div className="grid gap-2.5 sm:col-span-2 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <Label htmlFor="publish-active" className="text-sm">
                  Activo en catálogo
                </Label>
                <Switch
                  id="publish-active"
                  checked={form.is_active}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, is_active: checked }))
                  }
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <Label htmlFor="publish-featured" className="text-sm">
                  Destacado
                </Label>
                <Switch
                  id="publish-featured"
                  checked={form.is_featured}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, is_featured: checked }))
                  }
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <Label htmlFor="publish-offer" className="text-sm">
                  Oferta
                </Label>
                <Switch
                  id="publish-offer"
                  checked={form.is_offer}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, is_offer: checked }))
                  }
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <Label htmlFor="publish-free-shipping" className="text-sm">
                  Envío gratis
                </Label>
                <Switch
                  id="publish-free-shipping"
                  checked={form.free_shipping}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, free_shipping: checked }))
                  }
                />
              </div>
            </div>
          </div>
        ) : null}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            disabled={publishMutation.isPending}
            onClick={onClose}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={
              publishMutation.isPending ||
              uploadingImage ||
              !form.name.trim() ||
              !form.category_id
            }
            onClick={() => publishMutation.mutate()}
          >
            {publishMutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Store className="size-4" />
            )}
            {publishMutation.isPending
              ? "Publicando…"
              : isAlreadyPublished && form.update_existing
                ? "Actualizar en tienda"
                : "Publicar en tienda"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
