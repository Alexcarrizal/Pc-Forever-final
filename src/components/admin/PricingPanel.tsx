import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePricingAdmin } from "@/components/admin/pricing-section.helpers";
import { DailyExchangeRate } from "@/components/admin/DailyExchangeRate";
import { listAdminCategories } from "@/lib/admin.functions";
import { ROUNDING_OPTIONS, type PricingConfig } from "@/lib/pricing";
import {
  bulkReprice,
  deleteMargin,
  saveMargin,
  savePricingConfig,
  setCategoryMargin,
  type PricingMargin,
} from "@/lib/pricing.functions";

const mxn = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

function NumField({ id, label, value, onChange, suffix = "%" }: { id: string; label: string; value: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={id} type="number" step="0.01" min={0} value={value} onChange={(e) => onChange(Number(e.target.value))} />
        <span className="text-sm text-muted-foreground">{suffix}</span>
      </div>
    </div>
  );
}

function MarginRow({ m, onSaved }: { m: PricingMargin; onSaved: () => void }) {
  const save = saveMargin;
  const del = deleteMargin;
  const [name, setName] = useState(m.name);
  const [margin, setMargin] = useState(String(m.margin));
  const [wm, setWm] = useState(m.wholesale_margin == null ? "" : String(m.wholesale_margin));
  const dirty = name !== m.name || Number(margin) !== m.margin || wm !== (m.wholesale_margin == null ? "" : String(m.wholesale_margin));
  return (
    <div className="grid grid-cols-[1fr_90px_90px_auto] items-center gap-2">
      <Input value={name} onChange={(e) => setName(e.target.value)} />
      <Input type="number" step="0.01" value={margin} onChange={(e) => setMargin(e.target.value)} aria-label="Margen %" />
      <Input type="number" step="0.01" placeholder="—" value={wm} onChange={(e) => setWm(e.target.value)} aria-label="Margen mayoreo %" />
      <div className="flex gap-1">
        <Button size="icon" variant="ghost" disabled={!dirty} onClick={async () => {
          try {
            await save({ data: { id: m.id, name, margin: Number(margin), wholesale_margin: wm === "" ? null : Number(wm), sort_order: m.sort_order } });
            toast.success("Margen guardado");
            onSaved();
          } catch { toast.error("No se pudo guardar"); }
        }}><Save className="size-4" /></Button>
        <Button size="icon" variant="ghost" disabled={m.name === "Otros"} onClick={async () => {
          if (!confirm(`¿Eliminar el grupo "${m.name}"?`)) return;
          await del({ data: { id: m.id } });
          onSaved();
        }}><Trash2 className="size-4" /></Button>
      </div>
    </div>
  );
}

export function PricingPanel() {
  const qc = useQueryClient();
  const { data, isLoading, isError, error, refetch, isFetching } = usePricingAdmin();
  const fetchCats = listAdminCategories;
  const cats = useQuery({ queryKey: ["admin-categories"], queryFn: () => fetchCats() });
  const saveCfg = savePricingConfig;
  const addMargin = saveMargin;
  const assign = setCategoryMargin;
  const reprice = bulkReprice;

  const [cfg, setCfg] = useState<PricingConfig | null>(null);
  useEffect(() => {
    if (data) setCfg(data.config);
  }, [data]);
  const set = (p: Partial<PricingConfig>) => setCfg((c) => (c ? { ...c, ...p } : c));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["pricing-admin"] });
    void qc.invalidateQueries({ queryKey: ["public-financing"] });
    void qc.invalidateQueries({ queryKey: ["site-settings"] });
  };

  const configReady = Boolean(data && cfg && !isError);

  const saveMut = useMutation({
    mutationFn: () => {
      if (!cfg || !configReady) {
        throw new Error("No es posible guardar sin cargar primero la configuración vigente.");
      }
      return saveCfg({
        data: {
          ...cfg,
          card_fee: 0,
          payment_fee: 0,
          payment_fixed_fee: 0,
          other_fee: 0,
          msi_enabled: false,
          msi_enabled_months: [],
          payment_channel_rates: {},
          transfer_enabled: false,
          enabled_payment_methods: ["convenir", "efectivo", "transferencia"],
        },
      });
    },
    onSuccess: (res) => {
      toast.success("Configuración guardada");
      if (
        res &&
        typeof res === "object" &&
        "pendingMigrationNotice" in res &&
        typeof res.pendingMigrationNotice === "string"
      ) {
        toast.info(res.pendingMigrationNotice);
      }
      refresh();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "No pudimos guardar"),
  });

  const [preview, setPreview] = useState<{ id: string; name: string; from: number; to: number }[] | null>(null);
  const previewMut = useMutation({
    mutationFn: () => {
      if (!configReady) {
        throw new Error("No es posible recalcular sin cargar primero la configuración vigente.");
      }
      return reprice({ data: { apply: false } });
    },
    onSuccess: (r) => setPreview(r.changes),
    onError: (err) => toast.error(err instanceof Error ? err.message : "No se pudo calcular la vista previa"),
  });
  const applyMut = useMutation({
    mutationFn: () => {
      if (!configReady) {
        throw new Error("No es posible aplicar el recálculo sin cargar primero la configuración vigente.");
      }
      return reprice({ data: { apply: true } });
    },
    onSuccess: (r) => {
      toast.success(`${r.changes.length} precios actualizados`);
      setPreview(null);
      void qc.invalidateQueries({ queryKey: ["admin-products"] });
      void qc.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "No se pudieron actualizar los precios"),
  });

  if (isError) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle className="font-display text-lg text-destructive">
            No se pudo cargar la configuración de precios
          </CardTitle>
          <CardDescription className="text-foreground/90">
            {error instanceof Error
              ? error.message
              : "Ocurrió un error al consultar la configuración vigente."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Por seguridad, no se muestran valores predeterminados y las acciones de guardado y recálculo masivo permanecen bloqueadas hasta confirmar la lectura real.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {isFetching ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Reintentar carga
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (isLoading || !data || !cfg) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <DailyExchangeRate data={data} />
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Márgenes por grupo</CardTitle>
          <CardDescription>Margen real sobre el precio de venta. Precio = Costo ÷ (1 − margen).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="grid grid-cols-[1fr_90px_90px_auto] gap-2 text-xs text-muted-foreground">
            <span>Grupo</span><span>Margen %</span><span>Mayoreo %</span><span />
          </div>
          {data.margins.map((m) => <MarginRow key={`${m.id}-${m.margin}-${m.name}-${m.wholesale_margin}`} m={m} onSaved={refresh} />)}
          <Button variant="outline" size="sm" onClick={async () => {
            await addMargin({ data: { name: `Nuevo grupo ${data.margins.length + 1}`, margin: 30, wholesale_margin: null, sort_order: data.margins.length + 1 } });
            refresh();
          }}><Plus className="size-4" /> Agregar grupo</Button>
        </CardContent>
      </Card>

      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Grupo de margen por categoría</CardTitle>
          <CardDescription>Las subcategorías sin grupo heredan el de su categoría principal; si no hay, se usa "Otros".</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {cats.isError ? (
            <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              <p>
                No se pudieron cargar las categorías:{" "}
                {cats.error instanceof Error ? cats.error.message : "Error de lectura"}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => void cats.refetch()}>
                Reintentar categorías
              </Button>
            </div>
          ) : (
            (cats.data ?? []).map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-3">
                <span className={c.parent_id ? "pl-4 text-sm text-muted-foreground" : "text-sm font-medium"}>{c.name}</span>
                <Select
                  value={data.categoryMargins[c.id] ?? "none"}
                  onValueChange={async (v) => {
                    await assign({ data: { category_id: c.id, pricing_margin_id: v === "none" ? null : v } });
                    refresh();
                  }}
                >
                  <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{c.parent_id ? "Heredar" : "Otros (predeterminado)"}</SelectItem>
                    {data.margins.map((m) => <SelectItem key={m.id} value={m.id}>{m.name} · {m.margin}%</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Redondeo y límites de margen</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-xs">Redondeo de precio</Label>
            <Select value={cfg.rounding} onValueChange={(v) => set({ rounding: v as PricingConfig["rounding"] })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{ROUNDING_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="sm:col-span-2">
            <NumField id="minm" label="Margen mínimo permitido" value={cfg.min_margin} onChange={(v) => set({ min_margin: v })} />
          </div>
          <NumField id="green" label="Verde desde (margen saludable)" value={cfg.green_threshold} onChange={(v) => set({ green_threshold: v })} />
          <NumField id="yellow" label="Amarillo desde (margen reducido)" value={cfg.yellow_threshold} onChange={(v) => set({ yellow_threshold: v })} />
        </CardContent>
      </Card>

      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Precio de mayoreo</CardTitle>
          <CardDescription>Se muestra en la página del producto cuando está activo.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2 sm:col-span-2">
            <Label htmlFor="wh-on">Precio de mayoreo</Label>
            <Switch id="wh-on" checked={cfg.wholesale_enabled} onCheckedChange={(v) => set({ wholesale_enabled: v })} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Cálculo de mayoreo</Label>
            <Select value={cfg.wholesale_mode} onValueChange={(v) => set({ wholesale_mode: v as "discount" | "margin" })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="discount">Descuento sobre precio público</SelectItem>
                <SelectItem value="margin">Margen de mayoreo por grupo</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <NumField id="whd" label="Descuento mayoreo" value={cfg.wholesale_discount} onChange={(v) => set({ wholesale_discount: v })} />
          <NumField id="whq" label="Mínimo de piezas" suffix="pzas" value={cfg.wholesale_min_qty} onChange={(v) => set({ wholesale_min_qty: Math.max(1, Math.round(v)) })} />
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-3 lg:col-span-2">
        <Button
          disabled={saveMut.isPending}
          onClick={() => saveMut.mutate()}
        >
          {saveMut.isPending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Guardar configuración
        </Button>
        <Button variant="outline" disabled={previewMut.isPending} onClick={() => previewMut.mutate()}>
          <RefreshCw className="size-4" /> Actualizar precios automáticamente
        </Button>
      </div>

      <AlertDialog open={preview !== null} onOpenChange={(o) => !o && setPreview(null)}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Actualizar precios</AlertDialogTitle>
            <AlertDialogDescription>
              {preview?.length
                ? `Se cambiarán ${preview.length} productos con cálculo automático. Los productos sin costo o con precio manual no se tocan.`
                : "No hay productos con cálculo automático cuyo precio cambie."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-64 space-y-1 overflow-auto text-sm">
            {preview?.map((c) => (
              <div key={c.id} className="flex justify-between gap-2">
                <span className="truncate">{c.name}</span>
                <span className="tabular-nums">{mxn.format(c.from)} → <strong>{mxn.format(c.to)}</strong></span>
              </div>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            {preview?.length ? (
              <AlertDialogAction onClick={() => applyMut.mutate()}>Confirmar y actualizar</AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
