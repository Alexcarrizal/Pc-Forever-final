import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { getSiteSettings, saveSiteSettings } from "@/lib/site-settings.functions";

export function SitePanel() {
  const queryClient = useQueryClient();
  const fetchSettings = getSiteSettings;
  const persist = saveSiteSettings;

  const settingsQuery = useQuery({ queryKey: ["site-settings"], queryFn: () => fetchSettings() });

  const [form, setForm] = useState({
    maintenance_mode: false,
    maintenance_title: "Sitio en construcción",
    maintenance_message: "Estamos actualizando nuestra página. Vuelve pronto.",
  });

  useEffect(() => {
    if (settingsQuery.data) setForm(settingsQuery.data);
  }, [settingsQuery.data]);

  const save = useMutation({
    mutationFn: () => persist({ data: form }),
    onSuccess: () => {
      toast.success("Configuración guardada");
      void queryClient.invalidateQueries({ queryKey: ["site-settings"] });
    },
    onError: () => toast.error("No pudimos guardar la configuración"),
  });

  if (settingsQuery.isLoading) {
    return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  }

  return (
    <Card className="max-w-2xl border-border bg-surface">
      <CardHeader>
        <CardTitle className="font-display text-lg">Página en construcción</CardTitle>
        <CardDescription>
          Al activarlo, los visitantes verán un aviso de mantenimiento. Los administradores siguen
          navegando el sitio con normalidad.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border px-3 py-3">
          <div>
            <Label htmlFor="maintenance">Modo mantenimiento</Label>
            <p className="text-xs text-muted-foreground">
              {form.maintenance_mode ? "Activo: el sitio está oculto." : "Inactivo: sitio público."}
            </p>
          </div>
          <Switch
            id="maintenance"
            checked={form.maintenance_mode}
            onCheckedChange={(maintenance_mode) => setForm({ ...form, maintenance_mode })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="m-title">Título</Label>
          <Input
            id="m-title"
            value={form.maintenance_title}
            onChange={(e) => setForm({ ...form, maintenance_title: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="m-msg">Mensaje</Label>
          <Textarea
            id="m-msg"
            rows={3}
            value={form.maintenance_message}
            onChange={(e) => setForm({ ...form, maintenance_message: e.target.value })}
          />
        </div>
        <Button disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Guardar
        </Button>
      </CardContent>
    </Card>
  );
}
