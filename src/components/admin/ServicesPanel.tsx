import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteAdminService,
  listAdminServices,
  saveAdminService,
  type AdminService,
} from "@/lib/admin.functions";

const EMPTY = {
  slug: "",
  name: "",
  description: "",
  price: "",
  sort_order: 0,
  is_active: true,
};

function slugify(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function ServicesPanel() {
  const queryClient = useQueryClient();
  const fetchServices = listAdminServices;
  const saveService = saveAdminService;
  const removeService = deleteAdminService;
  const [form, setForm] = useState<typeof EMPTY & { id?: string }>(EMPTY);

  const servicesQuery = useQuery({
    queryKey: ["admin-services"],
    queryFn: () => fetchServices(),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-services"] });
    void queryClient.invalidateQueries({ queryKey: ["public-services"] });
  };

  const save = useMutation({
    mutationFn: () =>
      saveService({
        data: {
          ...(form.id ? { id: form.id } : {}),
          slug: form.slug.trim() || slugify(form.name),
          name: form.name.trim(),
          description: form.description.trim(),
          price: form.price.trim(),
          sort_order: Number(form.sort_order) || 0,
          is_active: form.is_active,
        },
      }),
    onSuccess: () => {
      toast.success("Servicio guardado");
      setForm(EMPTY);
      invalidate();
    },
    onError: () => toast.error("Revisa los campos del servicio"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeService({ data: { id } }),
    onSuccess: () => {
      toast.success("Servicio eliminado");
      invalidate();
    },
    onError: () => toast.error("No pudimos eliminar el servicio"),
  });

  function edit(service: AdminService) {
    setForm({
      id: service.id,
      slug: service.slug,
      name: service.name,
      description: service.description,
      price: service.price,
      sort_order: service.sort_order,
      is_active: service.is_active,
    });
  }

  const services = servicesQuery.data ?? [];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Servicios técnicos</CardTitle>
          <CardDescription>Se muestran en la página de servicios y en el inicio.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {servicesQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : services.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay servicios creados.</p>
          ) : (
            services.map((service) => (
              <div
                key={service.id}
                className="flex items-center gap-3 rounded-lg border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{service.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {service.price || "Sin precio"} · Orden {service.sort_order} ·{" "}
                    {service.is_active ? "Activo" : "Oculto"}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => edit(service)}>
                  Editar
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Eliminar ${service.name}`}
                  onClick={() => remove.mutate(service.id)}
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
            {form.id ? "Editar servicio" : "Nuevo servicio"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="s-name">Nombre</Label>
            <Input
              id="s-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-slug">Slug</Label>
            <Input
              id="s-slug"
              placeholder={slugify(form.name) || "mantenimiento-preventivo"}
              value={form.slug}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-desc">Descripción</Label>
            <Textarea
              id="s-desc"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="s-price">Precio</Label>
              <Input
                id="s-price"
                placeholder="Desde $499"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="s-order">Orden</Label>
              <Input
                id="s-order"
                type="number"
                min={0}
                value={form.sort_order}
                onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
            <Label htmlFor="s-active">Activo</Label>
            <Switch
              id="s-active"
              checked={form.is_active}
              onCheckedChange={(is_active) => setForm({ ...form, is_active })}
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
              {form.id ? "Guardar cambios" : "Crear servicio"}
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
