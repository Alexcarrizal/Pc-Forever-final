import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { AlertTriangle, Copy, ExternalLink, Loader2, Package, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  deleteAdminProduct,
  listAdminBrands,
  listAdminCategories,
  listAdminProducts,
  saveAdminProduct,
  updateAdminProduct,
  type AdminProduct,
} from "@/lib/admin.functions";
import {
  ADMIN_INVENTORY_MODE_OPTIONS,
  EMPTY_ADMIN_PRODUCT_FORM,
  NO_CREDENTIAL_AUTOFILL_PROPS,
  buildAdminProductFormState,
  buildAdminProductSavePayload,
  buildClonedProductFormState,
  defaultNewProductCategory,
  formatNumberWithFallbackForInput,
  formatOptionalNumberForInput,
  isValidImageRef,
  normalizeOptionalExternalUrl,
  normalizeOptionalImageRef,
  normalizeProductGallery,
  parseAdminStockInput,
  resolveAdminProductInventoryPayload,
  slugifyProductName,
  validateOptionalProductVideoUrl,
  type AdminProductFormState,
} from "@/lib/admin.shared";
import {
  getProductAvailabilityLabel,
  getProductAvailabilityTone,
  resolveProductAvailability,
  type InventoryMode,
  type ProductAvailabilityTone,
} from "@/lib/product-availability";
import {
  hasRegisteredProductCost,
  isFinancialFormPatch,
  mergeLatePricingIntoForm,
  parseInlineCostCommit,
  planProductPricingSave,
  resolveProductCostDisplayState,
  type PricingCellDisplayState,
} from "@/lib/product-pricing-guard";
import type { ProductCostRecord } from "@/lib/pricing-admin.shared";
import { PricingSection } from "@/components/admin/PricingSection";
import { marginForCategory, usePricingAdmin } from "@/components/admin/pricing-section.helpers";
import { saveProductPricing } from "@/lib/pricing.functions";
import { IMAGE_FILE_INPUT_ACCEPT, uploadAdminImageFile } from "@/lib/image-upload";

const AVAILABILITY_BADGE_CLASS: Record<ProductAvailabilityTone, string> = {
  success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  warning: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  info: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  destructive: "border-destructive/40 bg-destructive/10 text-destructive",
};

const AVAILABILITY_DOT_CLASS: Record<ProductAvailabilityTone, string> = {
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  info: "bg-sky-500",
  destructive: "bg-destructive",
};

const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

/** Edición rápida del precio desde la tabla, sin abrir el formulario completo. */
function InlinePrice({
  product,
  isManual,
  disabled,
  onSaved,
}: {
  product: AdminProduct;
  isManual?: boolean;
  disabled?: boolean;
  onSaved: () => void;
}) {
  const updateProduct = updateAdminProduct;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(formatNumberWithFallbackForInput(product.price, 0));
  const [saving, setSaving] = useState(false);

  async function commit() {
    if (value.trim() === "") {
      setEditing(false);
      return;
    }
    const price = Number(value);
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Precio inválido");
      return;
    }
    if (price === product.price) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await updateProduct({
        data: {
          id: product.id,
          price,
          old_price: product.old_price,
          is_active: product.is_active,
        },
      });
      toast.success("Precio manual guardado");
      setEditing(false);
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo actualizar");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        disabled={disabled}
        className="rounded px-1 py-0.5 text-left tabular-nums hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        title={
          disabled
            ? "Reintenta cargar la información financiera antes de editar el precio"
            : isManual
              ? "Precio manual fijo (clic para editar)"
              : "Clic para editar el precio"
        }
        onClick={() => {
          setValue(formatNumberWithFallbackForInput(product.price, 0));
          setEditing(true);
        }}
      >
        <span>{currency.format(product.price)}</span>
        {isManual ? (
          <span className="block text-[11px] font-medium text-primary">Manual</span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Input
        autoFocus
        name={`inline_price_${product.id}`}
        type="number"
        min={0}
        step="0.01"
        className="h-8 w-24"
        value={value}
        disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void commit();
          if (e.key === "Escape") setEditing(false);
        }}
        aria-label={`Precio de ${product.name}`}
        {...NO_CREDENTIAL_AUTOFILL_PROPS}
      />
      {saving ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
    </div>
  );
}

/** Edición rápida del costo de proveedor desde la tabla, sin abrir el formulario. */
function InlineCost({
  product,
  pricingDisplay,
  categoryMargin,
  onSaved,
}: {
  product: AdminProduct;
  pricingDisplay: PricingCellDisplayState;
  categoryMargin: { margin: number; wholesale: number | null };
  onSaved: () => void;
}) {
  const savePricing = saveProductPricing;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const cost =
    pricingDisplay.kind === "cost"
      ? pricingDisplay.cost
      : pricingDisplay.kind === "empty"
        ? pricingDisplay.existingRow
        : undefined;
  const currencyCode = cost?.cost_currency ?? "MXN";
  const currentAmount = pricingDisplay.kind === "cost" ? pricingDisplay.amount : null;

  async function commit() {
    const decision = parseInlineCostCommit(value, currentAmount);
    if (decision.action === "cancel" || decision.action === "unchanged") {
      setEditing(false);
      return;
    }
    if (decision.action === "invalid") {
      toast.error(decision.error);
      return;
    }
    const { amount } = decision;
    setSaving(true);
    try {
      await savePricing({
        data: {
          product_id: product.id,
          cost_price: amount,
          target_margin: cost?.margin_manual ? (cost.target_margin ?? null) : categoryMargin.margin,
          wholesale_margin: categoryMargin.wholesale,
          cost_currency: currencyCode,
          cost_amount: amount,
          exchange_rate: cost?.exchange_rate ?? null,
          add_iva: cost?.add_iva ?? false,
          margin_manual: cost?.margin_manual ?? false,
          price_manual: cost?.price_manual ?? false,
          supplier_url: cost?.supplier_url ?? null,
          clear_cost: false,
          expected_updated_at: cost?.updated_at ?? null,
        },
      });
      toast.success(
        cost?.price_manual
          ? "Costo actualizado (precio manual conservado)"
          : "Costo y precio actualizados",
      );
      setEditing(false);
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo actualizar el costo");
    } finally {
      setSaving(false);
    }
  }

  if (pricingDisplay.kind === "loading") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        {pricingDisplay.label}
      </span>
    );
  }

  if (pricingDisplay.kind === "error") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-destructive">
        <AlertTriangle className="size-3" />
        {pricingDisplay.label}
      </span>
    );
  }

  if (!editing) {
    return (
      <button
        type="button"
        className="rounded px-1 py-0.5 text-left tabular-nums hover:bg-muted"
        title="Clic para editar el costo de proveedor"
        onClick={() => {
          setValue(formatOptionalNumberForInput(currentAmount));
          setEditing(true);
        }}
      >
        {pricingDisplay.kind === "cost" ? (
          <span>
            {currencyCode === "USD" ? "US$" : "$"}
            {pricingDisplay.amount.toLocaleString("es-MX", { minimumFractionDigits: 2 })}
            <span className="ml-1 text-xs text-muted-foreground">{currencyCode}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{pricingDisplay.label}</span>
        )}
        {cost?.cost_price != null && (currencyCode === "USD" || cost.add_iva) ? (
          <span className="block text-xs text-muted-foreground">
            ≈ {currency.format(cost.cost_price)} MXN{cost.add_iva ? " c/IVA" : ""}
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Input
        autoFocus
        name={`inline_cost_${product.id}`}
        type="number"
        min={0}
        step="0.01"
        className="h-8 w-24"
        value={value}
        disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void commit();
          if (e.key === "Escape") setEditing(false);
        }}
        aria-label={`Costo de ${product.name}`}
        {...NO_CREDENTIAL_AUTOFILL_PROPS}
      />
      {saving ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
    </div>
  );
}

export function ProductsPanel() {
  const queryClient = useQueryClient();
  const { producto, categoria } = useSearch({ from: "/_authenticated/admin" });
  const navigate = useNavigate({ from: "/admin" });
  const fetchProducts = listAdminProducts;
  const fetchCategories = listAdminCategories;
  const fetchBrands = listAdminBrands;
  const saveProduct = saveAdminProduct;
  const removeProduct = deleteAdminProduct;

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<AdminProductFormState>(EMPTY_ADMIN_PRODUCT_FORM);
  const [pricingHydrated, setPricingHydrated] = useState(true);
  const [pricingDirty, setPricingDirty] = useState(false);
  const [initialCategoryId, setInitialCategoryId] = useState<string | null>(null);
  const [initialPricingSnapshot, setInitialPricingSnapshot] = useState<ProductCostRecord | null>(null);
  const [clearCostConfirmed, setClearCostConfirmed] = useState(false);
  const [uploadingMainImage, setUploadingMainImage] = useState(false);
  const [uploadingGalleryImages, setUploadingGalleryImages] = useState(false);
  const mainImageInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  async function handleMainImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadingMainImage(true);
    try {
      const uploaded = await uploadAdminImageFile(file);
      setForm((current) => ({ ...current, image_url: uploaded.url }));
      toast.success("Imagen principal subida");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo subir la imagen");
    } finally {
      setUploadingMainImage(false);
    }
  }

  async function handleGalleryFilesChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;

    const existing = normalizeProductGallery(form.gallery);
    const remainingSlots = Math.max(0, 12 - existing.length);
    if (remainingSlots === 0) {
      toast.error("Ya alcanzaste el máximo de 12 fotos adicionales.");
      return;
    }

    const queue = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      toast.warning(`Solo se subirán ${remainingSlots} fotos para respetar el límite de 12.`);
    }

    setUploadingGalleryImages(true);
    try {
      const uploadedUrls: string[] = [];
      for (const file of queue) {
        const uploaded = await uploadAdminImageFile(file);
        uploadedUrls.push(uploaded.url);
      }
      if (uploadedUrls.length > 0) {
        setForm((current) => ({
          ...current,
          gallery: normalizeProductGallery([...normalizeProductGallery(current.gallery), ...uploadedUrls]).join("\n"),
        }));
        toast.success(
          uploadedUrls.length === 1
            ? "Foto adicional subida"
            : `${uploadedUrls.length} fotos adicionales subidas`,
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron subir las imágenes");
    } finally {
      setUploadingGalleryImages(false);
    }
  }

  const productsQuery = useQuery({ queryKey: ["admin-products"], queryFn: () => fetchProducts() });
  const categoriesQuery = useQuery({
    queryKey: ["admin-categories"],
    queryFn: () => fetchCategories(),
  });
  const brandsQuery = useQuery({ queryKey: ["admin-brands"], queryFn: () => fetchBrands() });
  const pricingQuery = usePricingAdmin();
  const savePricing = saveProductPricing;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-products"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog-products"] });
    void queryClient.invalidateQueries({ queryKey: ["cart-products-meta"] });
    void queryClient.invalidateQueries({ queryKey: ["assembly-catalog"] });
  };

  const pricingQueryReady = Boolean(pricingQuery.isSuccess && pricingQuery.data);

  const save = useMutation({
    mutationFn: async () => {
      const built = buildAdminProductSavePayload(form);
      if (!built.ok) {
        throw new Error(built.error);
      }

      const cats = categoriesQuery.data ?? [];
      const resolvedCategoryMargin = pricingQuery.data
        ? marginForCategory(pricingQuery.data, form.category_id, (id) =>
            cats.find((c) => c.id === id)?.parent_id ?? null,
          )
        : null;

      const pricingPlan = planProductPricingSave({
        isEdit: Boolean(form.id),
        productId: form.id,
        pricingHydrated,
        pricingDirty,
        pricingQueryReady,
        pricingQueryError: pricingQuery.isError,
        clearCostConfirmed,
        initialCategoryId,
        currentCategoryId: form.category_id,
        initialSnapshot: initialPricingSnapshot,
        form,
        publicPrice: built.payload.price,
        resolvedCategoryMargin,
      });

      if (pricingPlan.action === "block") {
        throw new Error(pricingPlan.error);
      }

      const res = await saveProduct({ data: built.payload });
      if (pricingPlan.action === "save" && res.id) {
        await savePricing({
          data: {
            product_id: res.id,
            ...pricingPlan.payload,
          },
        });
      }
      return { ...res, savedPricing: pricingPlan.action === "save" };
    },
    onSuccess: (res) => {
      toast.success(form.id ? "Producto actualizado" : "Producto creado");
      setOpen(false);
      setForm(EMPTY_ADMIN_PRODUCT_FORM);
      setPricingHydrated(true);
      setPricingDirty(false);
      setInitialCategoryId(null);
      setInitialPricingSnapshot(null);
      setClearCostConfirmed(false);
      invalidate();
      if (res.savedPricing) {
        void queryClient.invalidateQueries({ queryKey: ["pricing-admin"] });
      }
    },
    onError: (error) => {
      const LABELS: Record<string, string> = {
        slug: "Slug", name: "Nombre", sku: "SKU", category_id: "Categoría", description: "Descripción",
        specs: "Especificaciones", image_url: "Imagen", gallery: "Galería", video_url: "Video", badge: "Etiqueta",
        price: "Precio", old_price: "Precio anterior", stock: "Cantidad disponible", inventory_mode: "Modo de inventario",
        extras: "Extras",
      };
      let msg =
        error instanceof Error
          ? error.message
          : typeof error === "object" && error && "message" in error
            ? String((error as { message: unknown }).message)
            : String(error);
      try {
        const parsed: unknown = JSON.parse(msg);
        if (Array.isArray(parsed) && parsed.length) {
          const issues = parsed as { path?: (string | number)[]; message?: string }[];
          msg = issues
            .map((i) => {
              let m = i.message ?? "inválido";
              const tooBig = /expected string to have <=(\d+) characters/.exec(m);
              if (tooBig) m = `máximo ${Number(tooBig[1]).toLocaleString("es-MX")} caracteres`;
              else if (/expected string to have >=1 characters|Too small/.test(m)) m = "no puede estar vacío";
              else if (/Invalid uuid|expected uuid/i.test(m)) m = "identificador inválido";
              return `${LABELS[String(i.path?.[0])] ?? String(i.path?.[0] ?? "Campo")}: ${m}`;
            })
            .join(" · ");
        } else if (parsed && typeof parsed === "object" && "error" in parsed) {
          const info = parsed as { error?: unknown; operationType?: unknown; path?: unknown };
          const rawErr = String(info.error ?? "");
          const op = typeof info.operationType === "string" ? info.operationType : "";
          const targetCol =
            typeof info.path === "string" && info.path ? info.path.split("/")[0] : "";
          const ctx = op && targetCol ? ` (${op} en ${targetCol})` : "";
          if (/quota exceeded/i.test(rawErr)) {
            msg = "Se excedió la cuota diaria de escritura en la base de datos. Intenta de nuevo mañana.";
          } else if (/permission|insufficient/i.test(rawErr)) {
            msg = `Datos rechazados por las reglas de seguridad${ctx}. Recarga la página y verifica los campos.`;
          } else if (rawErr) {
            msg = rawErr;
          }
        }
      } catch {
        /* mensaje normal */
      }
      toast.error(`No se pudo guardar — ${msg || "revisa los campos"}`);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeProduct({ data: { id } }),
    onSuccess: () => {
      toast.success("Producto eliminado");
      invalidate();
    },
    onError: () => toast.error("No pudimos eliminar el producto"),
  });

  function openNew() {
    setForm({
      ...EMPTY_ADMIN_PRODUCT_FORM,
      category_id: defaultNewProductCategory(categoria, categoriesQuery.data ?? []),
    });
    setPricingHydrated(true);
    setPricingDirty(false);
    setInitialCategoryId(null);
    setInitialPricingSnapshot(null);
    setClearCostConfirmed(false);
    setOpen(true);
  }

  function toForm(p: AdminProduct): AdminProductFormState {
    return buildAdminProductFormState(p, pricingQuery.data?.costs[p.id]);
  }

  function openEdit(p: AdminProduct) {
    if (pricingQuery.isError) {
      toast.error("No se pudo cargar la información financiera. Reintenta antes de editar productos.");
      return;
    }
    if (!pricingQueryReady) {
      toast.info("Cargando costos del catálogo… intenta nuevamente en un instante.");
      return;
    }
    const costSnapshot = pricingQuery.data?.costs[p.id] ?? null;
    setForm(toForm(p));
    setPricingHydrated(true);
    setPricingDirty(false);
    setInitialCategoryId(p.category_id);
    setInitialPricingSnapshot(costSnapshot);
    setClearCostConfirmed(false);
    setOpen(true);
  }

  function openClone(p: AdminProduct) {
    if (pricingQuery.isError) {
      toast.error("No se pudo cargar la información financiera. Reintenta antes de duplicar productos.");
      return;
    }
    if (!pricingQueryReady) {
      toast.info("Cargando costos del catálogo… intenta nuevamente en un instante.");
      return;
    }
    setForm(
      buildClonedProductFormState(
        p,
        (productsQuery.data ?? []).map((x) => x.slug),
        pricingQuery.data?.costs[p.id],
      ),
    );
    setPricingHydrated(true);
    setPricingDirty(false);
    setInitialCategoryId(null);
    setInitialPricingSnapshot(null);
    setClearCostConfirmed(false);
    setOpen(true);
    toast.info("Copia lista: ajusta los datos y guarda");
  }

  // Defensa adicional: si un diálogo existente quedara pendiente de hidratación y llegara pricingQuery,
  // hidrata únicamente campos financieros siempre que el administrador no haya modificado costos.
  useEffect(() => {
    if (!open || !form.id || pricingHydrated || pricingDirty || !pricingQueryReady || !pricingQuery.data) {
      return;
    }
    const costSnapshot = pricingQuery.data.costs[form.id];
    const merged = mergeLatePricingIntoForm(form, costSnapshot, { pricingHydrated, pricingDirty });
    if (merged.hydrated) {
      setForm(merged.form);
      setInitialPricingSnapshot(costSnapshot ?? null);
      setPricingHydrated(true);
    }
  }, [open, form, pricingHydrated, pricingDirty, pricingQueryReady, pricingQuery.data]);

  // Abre el formulario cuando se llega desde el sitio con /admin?producto=slug esperando a que pricingQuery cargue.
  useEffect(() => {
    if (!producto) return;
    if (pricingQuery.isError) {
      toast.error("No se pudo cargar la información financiera del producto. Reintenta antes de editar.");
      void navigate({ to: "/admin", search: {}, replace: true });
      return;
    }
    if (!pricingQueryReady) return;
    const match = (productsQuery.data ?? []).find((p) => p.slug === producto);
    if (!match) return;
    const costSnapshot = pricingQuery.data?.costs[match.id] ?? null;
    setForm(toForm(match));
    setPricingHydrated(true);
    setPricingDirty(false);
    setInitialCategoryId(match.category_id);
    setInitialPricingSnapshot(costSnapshot);
    setClearCostConfirmed(false);
    setOpen(true);
    void navigate({ to: "/admin", search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [producto, productsQuery.data, pricingQueryReady, pricingQuery.isError]);

  const allProducts = productsQuery.data ?? [];
  const categories = categoriesQuery.data ?? [];
  const categoryIds = categoria
    ? new Set([categoria, ...categories.filter((c) => c.parent_id === categoria).map((c) => c.id)])
    : null;
  const products = categoryIds
    ? allProducts.filter((p) => categoryIds.has(p.category_id))
    : allProducts;
  const activeCategory = categoria ? categories.find((c) => c.id === categoria) : undefined;
  const setCategoryFilter = (value: string) =>
    void navigate({
      to: "/admin",
      search: value === "todas" ? {} : { categoria: value },
      replace: true,
    });
  const brands = brandsQuery.data ?? [];
  const previewImageUrl = normalizeOptionalImageRef(form.image_url, { strict: true });
  const galleryImages = normalizeProductGallery(form.gallery, { strict: true });
  const trackedStockValidation = parseAdminStockInput(form.stock);
  const previewStock =
    form.inventory_mode === "tracked"
      ? trackedStockValidation.valid
        ? trackedStockValidation.value
        : -1
      : trackedStockValidation.valid
        ? trackedStockValidation.value
        : 0;
  const previewAvailability = resolveProductAvailability({
    is_active: form.is_active,
    price: Number(form.price) || 0,
    stock: previewStock,
    inventory_mode: form.inventory_mode,
  });
  const previewAvailabilityLabel = getProductAvailabilityLabel(previewAvailability);
  const previewAvailabilityTone = getProductAvailabilityTone(previewAvailability);
  const activeInventoryModeOption = ADMIN_INVENTORY_MODE_OPTIONS.find(
    (option) => option.value === form.inventory_mode,
  );

  return (
    <Card className="border-border bg-surface">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="font-display text-lg">Catálogo ({products.length})</CardTitle>
          <CardDescription>
            {activeCategory
              ? `Mostrando productos de "${activeCategory.name}".`
              : "Crea, edita o elimina productos del catálogo."}
          </CardDescription>
          <div className="mt-3 w-64">
            <Select value={categoria ?? "todas"} onValueChange={setCategoryFilter}>
              <SelectTrigger aria-label="Filtrar por categoría">
                <SelectValue placeholder="Todas las categorías" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas las categorías</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.parent_id ? `\u00A0\u00A0↳ ${c.name}` : c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <Button onClick={openNew}>
          <Plus className="size-4" /> Nuevo producto
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 overflow-x-auto">
        {pricingQuery.isError ? (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <div className="space-y-0.5">
                <p className="font-semibold">No se pudo cargar la información financiera de costos.</p>
                <p>
                  {pricingQuery.error instanceof Error
                    ? pricingQuery.error.message
                    : "Reintenta cargar los costos para habilitar la edición y duplicación sin riesgo de pérdida financiera."}
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pricingQuery.isFetching}
              onClick={() => void pricingQuery.refetch()}
            >
              {pricingQuery.isFetching ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 size-3.5" />
              )}
              Reintentar
            </Button>
          </div>
        ) : null}

        {productsQuery.isLoading ? (
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Producto</TableHead>
                <TableHead className="w-40">Costo</TableHead>
                <TableHead className="w-32">Precio</TableHead>
                <TableHead className="w-24">Estado</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => {
                const pricingDisplay = resolveProductCostDisplayState({
                  isLoading: pricingQuery.isLoading,
                  isError: pricingQuery.isError,
                  hasData: pricingQueryReady,
                  cost: pricingQuery.data?.costs[product.id],
                });
                const editActionsBlocked = pricingQuery.isError || !pricingQueryReady;
                const editBlockedTitle = pricingQuery.isError
                  ? "Reintenta cargar los costos antes de editar o duplicar"
                  : "Cargando costos…";

                return (
                  <TableRow key={product.id}>
                    <TableCell>
                      <div className="font-medium">{product.name}</div>
                      {product.sku ? (
                        <div className="text-xs text-muted-foreground">{product.sku}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <InlineCost
                        product={product}
                        pricingDisplay={pricingDisplay}
                        categoryMargin={marginForCategory(pricingQuery.data, product.category_id, (id) =>
                          categories.find((c) => c.id === id)?.parent_id ?? null,
                        )}
                        onSaved={() => {
                          invalidate();
                          void queryClient.invalidateQueries({ queryKey: ["pricing-admin"] });
                        }}
                      />
                    </TableCell>
                    <TableCell>
                      <InlinePrice
                        product={product}
                        isManual={Boolean(pricingQuery.data?.costs[product.id]?.price_manual)}
                        disabled={pricingQuery.isError}
                        onSaved={() => {
                          invalidate();
                          void queryClient.invalidateQueries({ queryKey: ["pricing-admin"] });
                        }}
                      />
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {(() => {
                        const avail = resolveProductAvailability({
                          is_active: product.is_active,
                          price: product.price,
                          stock: product.stock,
                          inventory_mode: product.inventory_mode,
                        });
                        const availLabel = getProductAvailabilityLabel(avail);
                        return (
                          <div>
                            <div>{product.is_active ? "Activo" : "Oculto"}</div>
                            <div className="text-xs text-muted-foreground">
                              {product.inventory_mode === "tracked"
                                ? `${availLabel} (${product.stock})`
                                : availLabel}
                            </div>
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="flex gap-1">
                      {(() => {
                        const supplierHref = normalizeOptionalExternalUrl(
                          pricingQuery.data?.costs[product.id]?.supplier_url,
                          { strict: true },
                        );
                        return supplierHref ? (
                          <Button size="icon" variant="secondary" asChild>
                            <a
                              href={supplierHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Abrir distribuidor de ${product.name}`}
                              title="Abrir link del distribuidor"
                            >
                              <ExternalLink className="size-4" />
                            </a>
                          </Button>
                        ) : null;
                      })()}
                      <Button
                        size="icon"
                        variant="secondary"
                        aria-label={`Editar ${product.name}`}
                        title={editActionsBlocked ? editBlockedTitle : `Editar ${product.name}`}
                        disabled={editActionsBlocked}
                        onClick={() => openEdit(product)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="secondary"
                        aria-label={`Clonar ${product.name}`}
                        title={editActionsBlocked ? editBlockedTitle : "Clonar producto"}
                        disabled={editActionsBlocked}
                        onClick={() => openClone(product)}
                      >
                        <Copy className="size-4" />
                      </Button>

                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Eliminar ${product.name}`}
                        onClick={() => {
                          if (confirm(`¿Eliminar "${product.name}"?`)) remove.mutate(product.id);
                        }}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-display">
              {form.id ? "Editar producto" : "Nuevo producto"}
            </DialogTitle>
            <DialogDescription>
              Los cambios se reflejan de inmediato en el catálogo público.
            </DialogDescription>
          </DialogHeader>

          <form
            key={`${form.id ?? "new"}-${open}`}
            autoComplete="off"
            noValidate
            onSubmit={(e) => e.preventDefault()}
            className="grid gap-4 sm:grid-cols-2"
          >
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="p-name">Nombre</Label>
              <Input
                id="p-name"
                name="product_title"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.name}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    name: e.target.value,
                    slug: f.id ? f.slug : slugifyProductName(e.target.value),
                  }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-slug">Slug (URL)</Label>
              <Input
                id="p-slug"
                name="product_url_slug"
                spellCheck={false}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-sku">SKU (opcional)</Label>
              <Input
                id="p-sku"
                name="product_sku_code"
                spellCheck={false}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Categoría</Label>
              <Select
                value={form.category_id}
                onValueChange={(category_id) => setForm({ ...form, category_id })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecciona categoría" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Marca</Label>
              <Select
                value={form.brand_id || "none"}
                onValueChange={(v) => setForm({ ...form, brand_id: v === "none" ? "" : v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Sin marca" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sin marca</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <PricingSection
              key={`${form.id ?? "new"}-${open}`}
              isNew={!form.id}
              cost={form.cost_price}
              costInput={{
                cost_currency: form.cost_currency,
                cost_amount: form.cost_amount,
                exchange_rate: form.exchange_rate,
                add_iva: form.add_iva,
                margin_manual: form.margin_manual,
                price_manual: form.price_manual,
                target_margin: form.target_margin,
                supplier_url: form.supplier_url,
              }}
              price={form.price}
              oldPrice={form.old_price}
              categoryId={form.category_id}
              categoryName={categories.find((c) => c.id === form.category_id)?.name ?? ""}
              parentOf={(id) => categories.find((c) => c.id === id)?.parent_id ?? null}
              pricingHydrated={pricingHydrated}
              hadExistingCost={hasRegisteredProductCost(initialPricingSnapshot)}
              clearCostConfirmed={clearCostConfirmed}
              onClearCostConfirmChange={setClearCostConfirmed}
              onChange={(patch, meta) => {
                setForm((f) => ({ ...f, ...patch }));
                if (meta?.userInitiated !== false && isFinancialFormPatch(patch)) {
                  setPricingDirty(true);
                }
              }}
            />
            <div className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                  <Package className="size-4 text-primary" /> Configuración de inventario
                </h3>
                <Badge
                  variant="outline"
                  className={`gap-1.5 ${AVAILABILITY_BADGE_CLASS[previewAvailabilityTone]}`}
                >
                  <span
                    className={`size-1.5 rounded-full ${AVAILABILITY_DOT_CLASS[previewAvailabilityTone]}`}
                  />
                  {previewAvailabilityLabel}
                </Badge>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="p-inventory-mode">Modo de inventario</Label>
                  <Select
                    value={form.inventory_mode}
                    onValueChange={(value) =>
                      setForm((f) => ({
                        ...f,
                        inventory_mode: value as InventoryMode,
                      }))
                    }
                  >
                    <SelectTrigger id="p-inventory-mode" aria-label="Modo de inventario">
                      <SelectValue placeholder="Selecciona modo de inventario" />
                    </SelectTrigger>
                    <SelectContent>
                      {ADMIN_INVENTORY_MODE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {activeInventoryModeOption ? (
                    <p className="text-xs text-muted-foreground">
                      {activeInventoryModeOption.description}
                    </p>
                  ) : null}
                </div>

                {form.inventory_mode === "tracked" ? (
                  <div className="space-y-2">
                    <Label htmlFor="p-stock">Cantidad disponible</Label>
                    <Input
                      id="p-stock"
                      name="product_stock_qty"
                      type="number"
                      min={0}
                      max={999999}
                      step={1}
                      inputMode="numeric"
                      placeholder="0"
                      {...NO_CREDENTIAL_AUTOFILL_PROPS}
                      value={form.stock}
                      onChange={(e) => setForm((f) => ({ ...f, stock: e.target.value }))}
                    />
                    {!trackedStockValidation.valid ? (
                      <p role="alert" className="text-xs text-destructive">
                        {trackedStockValidation.error}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Únicamente números enteros no negativos (0 = Agotado).
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col justify-center rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                    {form.inventory_mode === "backorder"
                      ? "En modo bajo pedido no se requiere capturar existencias físicas ni se descuenta stock al confirmar pedidos."
                      : "En modo sin control de inventario el producto permanece disponible comercialmente sin descontar unidades."}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  Previsualización de disponibilidad:{" "}
                </span>
                <span className="font-medium text-foreground">{previewAvailabilityLabel}</span>
                {previewAvailability.status === "in_stock" &&
                previewAvailability.availableStock != null
                  ? ` · ${previewAvailability.availableStock} ${previewAvailability.availableStock === 1 ? "unidad disponible" : "unidades disponibles"} en catálogo.`
                  : previewAvailability.status === "sold_out"
                    ? " · Sin existencias disponibles; no podrá comprarse hasta reponer inventario."
                    : previewAvailability.status === "backorder"
                      ? " · Se mostrará como Sobre pedido en catálogo, ficha y carrito."
                      : previewAvailability.status === "untracked"
                        ? " · Se mostrará como Disponible sin mostrar conteo físico."
                        : previewAvailability.unavailableReason === "inactive"
                          ? " · Producto oculto (inactivo en catálogo público)."
                          : previewAvailability.unavailableReason === "invalid_stock"
                            ? " · Corrige la cantidad disponible con un número entero mayor o igual a 0."
                            : " · Requiere un precio público mayor a $0.00 MXN para estar disponible."}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-badge">Etiqueta</Label>
              <Input
                id="p-badge"
                name="product_badge_label"
                placeholder="Nuevo, Oferta…"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.badge}
                onChange={(e) => setForm({ ...form, badge: e.target.value })}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="p-img">Imagen principal</Label>
              <input
                ref={mainImageInputRef}
                type="file"
                accept={IMAGE_FILE_INPUT_ACCEPT}
                className="sr-only"
                aria-label="Seleccionar imagen principal desde la computadora"
                onChange={(e) => void handleMainImageFileChange(e)}
              />
              <div className="flex flex-wrap items-center gap-2.5">
                <Input
                  id="p-img"
                  name="product_primary_image_ref"
                  inputMode="url"
                  spellCheck={false}
                  placeholder="https://…/foto.jpg o sube un archivo"
                  className="min-w-[200px] flex-1"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.image_url}
                  onChange={(e) => setForm({ ...form, image_url: e.target.value })}
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={uploadingMainImage}
                  onClick={() => mainImageInputRef.current?.click()}
                >
                  {uploadingMainImage ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  {uploadingMainImage ? "Subiendo…" : "Subir archivo"}
                </Button>
                {previewImageUrl ? (
                  <div className="group relative">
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
                      aria-label="Quitar imagen principal"
                      onClick={() => setForm((current) => ({ ...current, image_url: "" }))}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Sube una imagen desde tu computadora (JPG, PNG, WebP o GIF) o pega un enlace directo (https://…).
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="p-gallery">Fotos adicionales (URL o archivo)</Label>
                <input
                  ref={galleryInputRef}
                  type="file"
                  accept={IMAGE_FILE_INPUT_ACCEPT}
                  multiple
                  className="sr-only"
                  aria-label="Seleccionar fotos adicionales desde la computadora"
                  onChange={(e) => void handleGalleryFilesChange(e)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={uploadingGalleryImages || galleryImages.length >= 12}
                  onClick={() => galleryInputRef.current?.click()}
                >
                  {uploadingGalleryImages ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Upload className="size-3.5" />
                  )}
                  {uploadingGalleryImages ? "Subiendo…" : "Subir fotos"}
                </Button>
              </div>
              <Textarea
                id="p-gallery"
                name="product_gallery_refs"
                rows={3}
                spellCheck={false}
                placeholder={"https://…/foto-2.jpg\nhttps://…/foto-3.jpg"}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.gallery}
                onChange={(e) => setForm({ ...form, gallery: e.target.value })}
              />
              {galleryImages.length ? (
                <div className="flex flex-wrap gap-2" aria-label="Imágenes adicionales cargadas">
                  {galleryImages.map((url, index) => (
                    <div className="group relative" key={`${url}-${index}`}>
                      <img
                        src={url}
                        alt={`Imagen adicional ${index + 1}`}
                        className="product-image-clean size-16 rounded-md border border-border bg-product-image-bg object-contain"
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="destructive"
                        className="absolute -right-2 -top-2 size-6 opacity-90"
                        aria-label={`Quitar imagen adicional ${index + 1}`}
                        onClick={() =>
                          setForm((current) => ({
                            ...current,
                            gallery: normalizeProductGallery(current.gallery)
                              .filter((entry) => entry !== url)
                              .join("\n"),
                          }))
                        }
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Sube archivos desde tu computadora o pega una URL de imagen (https://…) por línea (máximo 12 fotos adicionales).
              </p>
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="product-external-video-url">Video (enlace externo)</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="product-external-video-url"
                  name="product_external_video_url"
                  type="url"
                  inputMode="url"
                  spellCheck={false}
                  className="flex-1"
                  placeholder="https://youtu.be/… o https://vimeo.com/… (opcional)"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.video_url}
                  onChange={(e) => setForm({ ...form, video_url: e.target.value })}
                />
                {form.video_url ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setForm((f) => ({ ...f, video_url: "" }))}
                  >
                    <Trash2 className="size-4" /> Quitar
                  </Button>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Opcional. Pega un enlace externo de YouTube, TikTok, Facebook, Instagram o Vimeo.
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="p-desc">Descripción</Label>
              <Textarea
                id="p-desc"
                name="product_description"
                rows={4}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-cpu">Procesador</Label>
              <Input
                id="p-cpu"
                name="product_spec_processor"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.processor}
                onChange={(e) => setForm({ ...form, processor: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-ram">RAM</Label>
              <Input
                id="p-ram"
                name="product_spec_ram"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.ram}
                onChange={(e) => setForm({ ...form, ram: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-sto">Almacenamiento</Label>
              <Input
                id="p-sto"
                name="product_spec_storage"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.storage}
                onChange={(e) => setForm({ ...form, storage: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-mb">Tarjeta madre</Label>
              <Input
                id="p-mb"
                name="product_spec_motherboard"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.motherboard}
                onChange={(e) => setForm({ ...form, motherboard: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-case">Gabinete</Label>
              <Input
                id="p-case"
                name="product_spec_pc_case"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.pc_case}
                onChange={(e) => setForm({ ...form, pc_case: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-psu">Fuente de poder</Label>
              <Input
                id="p-psu"
                name="product_spec_power_supply"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.power_supply}
                onChange={(e) => setForm({ ...form, power_supply: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-gpu">Tarjeta de video</Label>
              <Input
                id="p-gpu"
                name="product_spec_graphics_card"
                placeholder="NVIDIA RTX 4060 8GB"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.graphics_card}
                onChange={(e) => setForm({ ...form, graphics_card: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-os">Sistema</Label>
              <Input
                id="p-os"
                name="product_spec_operating_system"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.operating_system}
                onChange={(e) => setForm({ ...form, operating_system: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-war">Garantía</Label>
              <Input
                id="p-war"
                name="product_spec_warranty"
                placeholder="1 año con el fabricante"
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.warranty}
                onChange={(e) => setForm({ ...form, warranty: e.target.value })}
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="p-extras">Otros (componentes extra)</Label>
              <Textarea
                id="p-extras"
                name="product_spec_extras"
                rows={3}
                placeholder={"Enfriamiento líquido, kit de ventiladores RGB, teclado incluido…"}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.extras}
                onChange={(e) => setForm({ ...form, extras: e.target.value })}
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="specs">Especificaciones</Label>
              <p className="text-xs text-muted-foreground">
                Escribe o pega las especificaciones como en la descripción, sin llenar los componentes de arriba. Se muestran en la ficha del producto.
              </p>
              <Textarea
                id="specs"
                name="product_specs_text"
                rows={8}
                placeholder={"Pantalla: 14\" HD\nProcesador: Intel Core 3 100U\nPuertos: 2x USB 3.0, HDMI, jack 3.5mm…"}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={form.specs}
                onChange={(e) => setForm({ ...form, specs: e.target.value })}
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label>Dimensiones y peso del empaque</Label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Input
                  name="product_package_weight_kg"
                  aria-label="Peso en kilogramos"
                  type="number"
                  step="0.1"
                  placeholder="Peso kg"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.weight_kg}
                  onChange={(e) => setForm({ ...form, weight_kg: e.target.value })}
                />
                <Input
                  name="product_package_length_cm"
                  aria-label="Largo en centímetros"
                  type="number"
                  placeholder="Largo cm"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.length_cm}
                  onChange={(e) => setForm({ ...form, length_cm: e.target.value })}
                />
                <Input
                  name="product_package_width_cm"
                  aria-label="Ancho en centímetros"
                  type="number"
                  placeholder="Ancho cm"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.width_cm}
                  onChange={(e) => setForm({ ...form, width_cm: e.target.value })}
                />
                <Input
                  name="product_package_height_cm"
                  aria-label="Alto en centímetros"
                  type="number"
                  placeholder="Alto cm"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={form.height_cm}
                  onChange={(e) => setForm({ ...form, height_cm: e.target.value })}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Peso (kg) y medidas (cm) del empaque para referencia y futuras cotizaciones manuales de envío.
              </p>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <Label htmlFor="p-feat">Destacado</Label>
              <Switch
                id="p-feat"
                checked={form.is_featured}
                onCheckedChange={(is_featured) => setForm({ ...form, is_featured })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <Label htmlFor="p-act">Activo</Label>
              <Switch
                id="p-act"
                checked={form.is_active}
                onCheckedChange={(is_active) => setForm({ ...form, is_active })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <Label htmlFor="p-ship">Envío gratis</Label>
              <Switch
                id="p-ship"
                checked={form.free_shipping}
                onCheckedChange={(free_shipping) => setForm({ ...form, free_shipping })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <Label htmlFor="p-offer">Oferta</Label>
              <Switch
                id="p-offer"
                checked={form.is_offer}
                onCheckedChange={(is_offer) => setForm({ ...form, is_offer })}
              />
            </div>
          </form>

          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button
              disabled={save.isPending || (Boolean(form.id) && !pricingHydrated && pricingQuery.isLoading)}
              onClick={() => {
                const missing: string[] = [];
                if (!form.name.trim()) missing.push("Nombre");
                if (!form.category_id) missing.push("Categoría");
                if (missing.length > 0) {
                  toast.error(`Faltan campos obligatorios: ${missing.join(", ")}`);
                  return;
                }
                const inventory = resolveAdminProductInventoryPayload({
                  inventory_mode: form.inventory_mode,
                  stock: form.stock,
                });
                if (!inventory.ok) {
                  toast.error(inventory.error);
                  return;
                }
                const img = normalizeOptionalImageRef(form.image_url);
                if (img && !isValidImageRef(img)) {
                  toast.error("La imagen debe ser una URL (https://…) o un archivo subido");
                  return;
                }
                const invalidGalleryItem = normalizeProductGallery(form.gallery).find(
                  (ref) => !isValidImageRef(ref),
                );
                if (invalidGalleryItem) {
                  toast.error("Todas las fotos adicionales deben ser URLs válidas (https://…) o archivos subidos");
                  return;
                }
                const videoCheck = validateOptionalProductVideoUrl(form.video_url);
                if (!videoCheck.valid) {
                  toast.error(videoCheck.error);
                  return;
                }
                save.mutate();
              }}
            >
              {save.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
              {form.id ? "Guardar cambios" : "Crear producto"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
