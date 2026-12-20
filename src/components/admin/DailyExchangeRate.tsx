import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dailyExchangeRateSchema } from "@/lib/exchange-rate.shared";
import { saveDailyExchangeRate, type PricingAdminData } from "@/lib/pricing.functions";

export function DailyExchangeRate({ data }: { data: PricingAdminData }) {
  const [rate, setRate] = useState("");
  const qc = useQueryClient();
  const save = saveDailyExchangeRate;
  useEffect(() => { setRate(data.exchangeRate.rate == null ? "" : String(data.exchangeRate.rate)); }, [data.exchangeRate.rate]);
  const mutation = useMutation({
    mutationFn: () => save({ data: { rate: Number(rate) } }),
    onSuccess: async (result) => {
      await Promise.all(["pricing-admin", "admin-products", "catalog-products", "catalog", "home", "product", "assembly-catalog"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
      toast.success(`Tipo de cambio guardado: costos y precios de ${result.updated} productos en USD actualizados`);
    },
    onError: (error) => toast.error("No se pudo actualizar el tipo de cambio", { description: error.message }),
  });
  const updated = data.exchangeRate.updatedAt;
  const usdCount = Object.values(data.costs).filter((cost) => cost.cost_currency === "USD").length;
  const valid = rate.trim() !== "" && dailyExchangeRateSchema.safeParse({ rate: Number(rate) }).success;

  return (
    <section className="space-y-4 border-b border-border pb-6 lg:col-span-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">Tipo de cambio del día</h2>
        <span className="text-sm text-muted-foreground">{usdCount} productos en USD</span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-2">
          <Label htmlFor="daily-usd-rate">1 USD en pesos mexicanos</Label>
          <Input id="daily-usd-rate" className="w-48" type="number" min="0.0001" max="1000" step="0.0001" placeholder="0.0000" value={rate} onChange={(event) => setRate(event.target.value)} disabled={mutation.isPending} />
        </div>
        <Button disabled={!valid || mutation.isPending} onClick={() => mutation.mutate()}>
          <RefreshCw className={`size-4 ${mutation.isPending ? "animate-spin" : ""}`} />
          {mutation.isPending ? "Actualizando…" : "Guardar y actualizar precios USD"}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Última actualización: {updated ? new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", dateStyle: "long", timeStyle: "short" }).format(new Date(updated)) : "Pendiente"}
      </p>
    </section>
  );
}