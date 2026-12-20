import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteAdminCategory,
  listAdminCategories,
  saveAdminCategory,
  type AdminCategory,
} from "@/lib/admin.functions";

const EMPTY = { slug: "", name: "", description: "", parent_id: "" };

function slugify(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function CategoriesPanel() {
  const queryClient = useQueryClient();
  const fetchCategories = listAdminCategories;
  const saveCategory = saveAdminCategory;
  const removeCategory = deleteAdminCategory;
  const [form, setForm] = useState<typeof EMPTY & { id?: string }>(EMPTY);

  const categoriesQuery = useQuery({
    queryKey: ["admin-categories"],
    queryFn: () => fetchCategories(),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-categories"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };

  const save = useMutation({
    mutationFn: () =>
      saveCategory({
        data: {
          ...(form.id ? { id: form.id } : {}),
          slug: form.slug.trim() || slugify(form.name),
          name: form.name.trim(),
          description: form.description.trim() || null,
          sort_order: 0,
          parent_id: form.parent_id || null,
        },
      }),
    onSuccess: () => {
      toast.success("Categoría guardada");
      setForm(EMPTY);
      invalidate();
    },
    onError: () => toast.error("Revisa el nombre y el slug de la categoría"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeCategory({ data: { id } }),
    onSuccess: () => {
      toast.success("Categoría eliminada");
      invalidate();
    },
    onError: () => toast.error("No se puede eliminar: tiene productos asignados"),
  });

  function edit(category: AdminCategory) {
    setForm({
      id: category.id,
      slug: category.slug,
      name: category.name,
      description: category.description ?? "",
      parent_id: category.parent_id ?? "",
    });
  }

  const categories = categoriesQuery.data ?? [];
  const byId = new Map(categories.map((c) => [c.id, c]));
  const roots = categories.filter((c) => !c.parent_id || !byId.has(c.parent_id));
  const ordered: { category: AdminCategory; depth: number }[] = [];
  for (const root of roots) {
    ordered.push({ category: root, depth: 0 });
    for (const child of categories.filter((c) => c.parent_id === root.id)) {
      ordered.push({ category: child, depth: 1 });
    }
  }
  const parentOptions = categories.filter((c) => !c.parent_id && c.id !== form.id);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Categorías ({categories.length})</CardTitle>
          <CardDescription>Organiza categorías y subcategorías de tu catálogo.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {categoriesQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : categories.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay categorías.</p>
          ) : (
            ordered.map(({ category, depth }) => (
              <div
                key={category.id}
                style={{ marginLeft: depth * 24 }}
                className="flex items-center gap-3 rounded-lg border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {depth > 0 ? <span className="text-muted-foreground">↳ </span> : null}
                    {category.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    /{category.slug}
                    {depth > 0 ? " · Subcategoría" : ""}
                  </p>

                </div>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/admin" search={{ categoria: category.id }}>
                    Ver productos
                  </Link>
                </Button>
                <Button size="sm" variant="secondary" onClick={() => edit(category)}>
                  Editar
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Eliminar ${category.name}`}
                  onClick={() => {
                    if (confirm(`¿Eliminar la categoría "${category.name}"?`))
                      remove.mutate(category.id);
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
            {form.id ? "Editar categoría" : "Nueva categoría"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="c-name">Nombre</Label>
            <Input
              id="c-name"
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
            <Label htmlFor="c-slug">Slug</Label>
            <Input
              id="c-slug"
              value={form.slug}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="c-parent">Categoría padre</Label>
            <Select
              value={form.parent_id || "none"}
              onValueChange={(v) => setForm({ ...form, parent_id: v === "none" ? "" : v })}
            >
              <SelectTrigger id="c-parent">
                <SelectValue placeholder="Ninguna (categoría principal)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Ninguna (categoría principal)</SelectItem>
                {parentOptions.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Elige una para convertirla en subcategoría.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="c-desc">Descripción</Label>
            <Textarea
              id="c-desc"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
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
              {form.id ? "Guardar cambios" : "Crear categoría"}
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
