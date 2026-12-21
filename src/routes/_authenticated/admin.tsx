import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Database, Loader2, Plus, ShieldAlert, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BrandsPanel } from "@/components/admin/BrandsPanel";
import { CategoriesPanel } from "@/components/admin/CategoriesPanel";
import { OrdersPanel } from "@/components/admin/OrdersPanel";
import { ProductsPanel } from "@/components/admin/ProductsPanel";
import { ServicesPanel } from "@/components/admin/ServicesPanel";
import { SitePanel } from "@/components/admin/SitePanel";
import { PricingPanel } from "@/components/admin/PricingPanel";
import { AssembliesPanel } from "@/components/admin/AssembliesPanel";
import {
  deleteAdminBanner,
  listAdminBanners,
  saveAdminBanner,
  seedInitialCatalogBase,
  type AdminBanner,
} from "@/lib/admin.functions";
import { useAuth } from "@/hooks/useAuth";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { IMAGE_FILE_INPUT_ACCEPT, uploadAdminImageFile } from "@/lib/image-upload";
import { normalizeOptionalImageRef } from "@/lib/product-normalization";

export const Route = createFileRoute("/_authenticated/admin")({
  ssr: false,
  validateSearch: (
    search: Record<string, unknown>,
  ): { producto?: string; categoria?: string } => ({
    ...(typeof search['producto'] === "string" && search['producto']
      ? { producto: search['producto'] as string }
      : {}),
    ...(typeof search['categoria'] === "string" && search['categoria']
      ? { categoria: search['categoria'] as string }
      : {}),
  }),
  head: () => ({
    meta: [
      { title: "Panel administrador · PC Forever" },
      {
        name: "description",
        content:
          "Panel interno de PC Forever para gestionar productos, precios, inventario y banners promocionales.",
      },
      { property: "og:title", content: "Panel administrador · PC Forever" },
      {
        property: "og:description",
        content: "Gestión de catálogo, precios y banners de PC Forever.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { isAdmin, loading } = useIsAdmin();
  const { categoria } = Route.useSearch();
  const [tab, setTab] = useState("productos");

  const seedBase = useMutation({
    mutationFn: () => seedInitialCatalogBase(),
    onSuccess: (res) => {
      const total = res.categoriesCreated + res.brandsCreated + res.servicesCreated;
      if (total > 0) {
        toast.success(
          `Base inicial creada (${res.categoriesCreated} categorías, ${res.brandsCreated} marcas, ${res.servicesCreated} servicios)`,
        );
      } else {
        toast.info("La base inicial ya estaba configurada.");
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin-categories"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-brands"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-services"] }),
        queryClient.invalidateQueries({ queryKey: ["catalog-filters"] }),
        queryClient.invalidateQueries({ queryKey: ["public-services"] }),
        queryClient.invalidateQueries({ queryKey: ["pricing-admin"] }),
      ]);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "No se pudo inicializar la base.");
    },
  });

  useEffect(() => {
    if (categoria) setTab("productos");
  }, [categoria]);

  if (loading) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-md px-4 py-20">
        <Card className="border-border bg-surface text-center">
          <CardHeader>
            <ShieldAlert className="mx-auto size-10 text-muted-foreground" />
            <CardTitle className="mt-3 font-display text-xl">Acceso restringido</CardTitle>
            <CardDescription>
              Esta sección es solo para administradores de PC Forever.
              {user?.email ? (
                <span className="mt-2 block text-xs text-muted-foreground">
                  Sesión actual: <strong className="text-foreground">{user.email}</strong>
                </span>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="secondary">
              <Link to="/cuenta">Volver a mi cuenta</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight">Panel administrador</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Gestiona catálogo, precios, inventario y banners promocionales.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={seedBase.isPending}
          onClick={() => seedBase.mutate()}
        >
          {seedBase.isPending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Database className="size-4" />
          )}
          Inicializar categorías y servicios base
        </Button>
      </header>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="productos">Productos</TabsTrigger>
          <TabsTrigger value="pedidos">Pedidos</TabsTrigger>
          <TabsTrigger value="categorias">Categorías</TabsTrigger>
          <TabsTrigger value="marcas">Marcas</TabsTrigger>
          <TabsTrigger value="servicios">Servicios</TabsTrigger>
          <TabsTrigger value="banners">Banners</TabsTrigger>
          <TabsTrigger value="sitio">Sitio</TabsTrigger>
          <TabsTrigger value="precios">Precios y márgenes</TabsTrigger>
          <TabsTrigger value="ensambles">Ensambles y cotizaciones</TabsTrigger>
        </TabsList>
        <TabsContent value="pedidos" className="mt-6">
          <OrdersPanel />
        </TabsContent>
        <TabsContent value="productos" className="mt-6">
          <ProductsPanel />
        </TabsContent>
        <TabsContent value="categorias" className="mt-6">
          <CategoriesPanel />
        </TabsContent>
        <TabsContent value="marcas" className="mt-6">
          <BrandsPanel />
        </TabsContent>
        <TabsContent value="servicios" className="mt-6">
          <ServicesPanel />
        </TabsContent>
        <TabsContent value="banners" className="mt-6">
          <BannersPanel />
        </TabsContent>
        <TabsContent value="sitio" className="mt-6">
          <SitePanel />
        </TabsContent>
        <TabsContent value="precios" className="mt-6">
          <PricingPanel />
        </TabsContent>
        <TabsContent value="ensambles" className="mt-6">
          <AssembliesPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}


const EMPTY_BANNER = {
  title: "",
  subtitle: "",
  image_url: "",
  link_url: "",
  cta_label: "",
  sort_order: 0,
  is_active: true,
};

function BannersPanel() {
  const queryClient = useQueryClient();
  const fetchBanners = listAdminBanners;
  const saveBanner = saveAdminBanner;
  const removeBanner = deleteAdminBanner;
  const [form, setForm] = useState<typeof EMPTY_BANNER & { id?: string }>(EMPTY_BANNER);
  const [uploadingImage, setUploadingImage] = useState(false);
  const bannerImageInputRef = useRef<HTMLInputElement | null>(null);

  async function handleBannerImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploaded = await uploadAdminImageFile(file);
      setForm((current) => ({ ...current, image_url: uploaded.url }));
      toast.success("Imagen del banner subida");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo subir la imagen");
    } finally {
      setUploadingImage(false);
    }
  }

  const previewBannerImage = normalizeOptionalImageRef(form.image_url, { strict: true });

  const bannersQuery = useQuery({ queryKey: ["admin-banners"], queryFn: () => fetchBanners() });

  const save = useMutation({
    mutationFn: () =>
      saveBanner({
        data: {
          ...(form.id ? { id: form.id } : {}),
          title: form.title.trim(),
          subtitle: form.subtitle.trim() || null,
          image_url: form.image_url.trim() || null,
          link_url: form.link_url.trim() || null,
          cta_label: form.cta_label.trim() || null,
          sort_order: Number(form.sort_order) || 0,
          is_active: form.is_active,
        },
      }),
    onSuccess: () => {
      toast.success("Banner guardado");
      setForm(EMPTY_BANNER);
      void queryClient.invalidateQueries({ queryKey: ["admin-banners"] });
    },
    onError: () => toast.error("Revisa los campos del banner"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeBanner({ data: { id } }),
    onSuccess: () => {
      toast.success("Banner eliminado");
      void queryClient.invalidateQueries({ queryKey: ["admin-banners"] });
    },
    onError: () => toast.error("No pudimos eliminar el banner"),
  });

  function edit(banner: AdminBanner) {
    setForm({
      id: banner.id,
      title: banner.title,
      subtitle: banner.subtitle ?? "",
      image_url: banner.image_url ?? "",
      link_url: banner.link_url ?? "",
      cta_label: banner.cta_label ?? "",
      sort_order: banner.sort_order,
      is_active: banner.is_active,
    });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Banners</CardTitle>
          <CardDescription>Promociones visibles en el sitio.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {bannersQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : (bannersQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay banners creados.</p>
          ) : (
            (bannersQuery.data ?? []).map((banner) => (
              <div
                key={banner.id}
                className="flex items-center gap-3 rounded-lg border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{banner.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    Orden {banner.sort_order} · {banner.is_active ? "Activo" : "Oculto"}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => edit(banner)}>
                  Editar
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Eliminar ${banner.title}`}
                  onClick={() => remove.mutate(banner.id)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">
            {form.id ? "Editar banner" : "Nuevo banner"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="b-title">Título</Label>
            <Input
              id="b-title"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="b-sub">Subtítulo</Label>
            <Input
              id="b-sub"
              value={form.subtitle}
              onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="b-img">Imagen</Label>
            <input
              ref={bannerImageInputRef}
              type="file"
              accept={IMAGE_FILE_INPUT_ACCEPT}
              className="sr-only"
              aria-label="Seleccionar imagen del banner desde la computadora"
              onChange={(e) => void handleBannerImageFileChange(e)}
            />
            <div className="flex items-center gap-2">
              <Input
                id="b-img"
                placeholder="https://… o sube un archivo"
                className="flex-1"
                value={form.image_url}
                onChange={(e) => setForm({ ...form, image_url: e.target.value })}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={uploadingImage}
                onClick={() => bannerImageInputRef.current?.click()}
              >
                {uploadingImage ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Upload className="size-4" />
                )}
                Subir
              </Button>
            </div>
            {previewBannerImage ? (
              <img
                src={previewBannerImage}
                alt="Vista previa del banner"
                className="h-20 w-full rounded-md border border-border object-cover"
              />
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="b-link">Enlace</Label>
            <Input
              id="b-link"
              value={form.link_url}
              onChange={(e) => setForm({ ...form, link_url: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="b-cta">Botón</Label>
              <Input
                id="b-cta"
                value={form.cta_label}
                onChange={(e) => setForm({ ...form, cta_label: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="b-order">Orden</Label>
              <Input
                id="b-order"
                type="number"
                min={0}
                value={form.sort_order}
                onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
            <Label htmlFor="b-active">Activo</Label>
            <Switch
              id="b-active"
              checked={form.is_active}
              onCheckedChange={(is_active) => setForm({ ...form, is_active })}
            />
          </div>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={!form.title.trim() || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              {form.id ? "Guardar cambios" : "Crear banner"}
            </Button>
            {form.id ? (
              <Button variant="secondary" onClick={() => setForm(EMPTY_BANNER)}>
                Cancelar
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
