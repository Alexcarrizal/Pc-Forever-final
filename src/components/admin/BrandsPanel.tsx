import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deleteAdminBrand,
  listAdminBrands,
  saveAdminBrand,
  type AdminBrand,
} from "@/lib/admin.functions";

const EMPTY = { slug: "", name: "" };

function slugify(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function BrandsPanel() {
  const queryClient = useQueryClient();
  const fetchBrands = listAdminBrands;
  const saveBrand = saveAdminBrand;
  const removeBrand = deleteAdminBrand;
  const [form, setForm] = useState<typeof EMPTY & { id?: string }>(EMPTY);

  const brandsQuery = useQuery({ queryKey: ["admin-brands"], queryFn: () => fetchBrands() });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-brands"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog-filters"] });
  };

  const save = useMutation({
    mutationFn: () =>
      saveBrand({
        data: {
          ...(form.id ? { id: form.id } : {}),
          slug: form.slug.trim() || slugify(form.name),
          name: form.name.trim(),
        },
      }),
    onSuccess: () => {
      toast.success("Marca guardada");
      setForm(EMPTY);
      invalidate();
    },
    onError: () => toast.error("Revisa el nombre y el slug de la marca"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeBrand({ data: { id } }),
    onSuccess: () => {
      toast.success("Marca eliminada");
      invalidate();
    },
    onError: () => toast.error("No se puede eliminar: tiene productos asignados"),
  });

  function edit(brand: AdminBrand) {
    setForm({ id: brand.id, slug: brand.slug, name: brand.name });
  }

  const brands = brandsQuery.data ?? [];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Marcas ({brands.length})</CardTitle>
          <CardDescription>Marcas disponibles al crear o editar productos.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {brandsQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : brands.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay marcas.</p>
          ) : (
            brands.map((brand) => (
              <div
                key={brand.id}
                className="flex items-center gap-3 rounded-lg border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{brand.name}</p>
                  <p className="truncate text-xs text-muted-foreground">/{brand.slug}</p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => edit(brand)}>
                  Editar
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Eliminar ${brand.name}`}
                  onClick={() => {
                    if (confirm(`¿Eliminar la marca "${brand.name}"?`)) remove.mutate(brand.id);
                  }}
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
            {form.id ? "Editar marca" : "Nueva marca"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="m-name">Nombre</Label>
            <Input
              id="m-name"
              value={form.name}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  name: e.target.value,
                  slug: f.id ? f.slug : slugify(e.target.value),
                }))
              }
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="m-slug">Slug</Label>
            <Input
              id="m-slug"
              value={form.slug}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
            />
          </div>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={!form.name.trim() || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              {form.id ? "Guardar cambios" : "Crear marca"}
            </Button>
            {form.id ? (
              <Button variant="secondary" onClick={() => setForm(EMPTY)}>
                Cancelar
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
