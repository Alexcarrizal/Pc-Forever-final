import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Calculator, CheckCircle2, Info, Lock, RotateCcw, XCircle } from "lucide-react";

import {
  finalCostMxn,
  marginForCategory,
  usePricingAdmin,
  type CostInput,
} from "@/components/admin/pricing-section.helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  NO_CREDENTIAL_AUTOFILL_PROPS,
  formatOptionalNumberForInput,
  normalizeTextForInput,
} from "@/lib/admin.shared";
import { computeBreakdown, discountPct, IVA_RATE, suggestedPrice } from "@/lib/pricing";

const mxn = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const fmtPct = (v: number) => `${v.toLocaleString("es-MX", { maximumFractionDigits: 2 })}%`;

type Props = {
  isNew: boolean;
  cost: string;
  price: string;
  oldPrice: string;
  categoryId: string;
  categoryName: string;
  parentOf: (id: string) => string | null;
  costInput: CostInput;
  pricingHydrated?: boolean;
  hadExistingCost?: boolean;
  clearCostConfirmed?: boolean;
  onClearCostConfirmChange?: (confirmed: boolean) => void;
  onChange: (
    patch: Partial<CostInput> & { cost_price?: string; price?: string; old_price?: string },
    meta?: { userInitiated?: boolean },
  ) => void;
};

export function PricingSection({
  isNew,
  cost,
  price,
  oldPrice,
  categoryId,
  categoryName,
  parentOf,
  costInput,
  pricingHydrated = true,
  hadExistingCost = false,
  clearCostConfirmed = false,
  onClearCostConfirmChange,
  onChange,
}: Props) {
  const { data, isError, error, refetch, isFetching } = usePricingAdmin();
  const cfg = data?.config ?? null;
  const dailyRate = data?.exchangeRate.rate;
  const groupTarget = marginForCategory(data, categoryId, parentOf);
  const manualM = costInput.margin_manual && costInput.target_margin !== "" ? Number(costInput.target_margin) : null;
  const target = manualM != null && manualM >= 0 && manualM <= 95 ? { ...groupTarget, margin: manualM } : groupTarget;
  const isManualPrice = costInput.price_manual;
  const financialInputsDisabled = (!isNew && !pricingHydrated) || isError;
  useEffect(() => {
    if (!data || !cfg || isError || (!isNew && !pricingHydrated)) return;
    if (costInput.cost_currency !== "USD" || dailyRate == null) return;
    const next = { ...costInput, exchange_rate: formatOptionalNumberForInput(dailyRate) };
    const finalCost = finalCostMxn(next);
    const costPrice = next.cost_amount.trim() !== "" ? finalCost.toFixed(2) : cost;
    if (next.exchange_rate !== costInput.exchange_rate || costPrice !== cost) {
      onChange(
        {
          exchange_rate: next.exchange_rate,
          cost_price: costPrice,
          ...(!isManualPrice && next.exchange_rate !== costInput.exchange_rate && next.cost_amount.trim() !== ""
            ? { price: suggestedPrice(finalCost, target.margin, cfg.rounding).toFixed(2) }
            : {}),
        },
        { userInitiated: false },
      );
    }
  }, [data, cfg, isError, isNew, pricingHydrated, dailyRate, costInput, cost, isManualPrice, onChange, target.margin]);
  const setCost = (patch: Partial<CostInput>) => {
    const next = { ...costInput, ...patch };
    if (next.cost_currency === "USD" && dailyRate != null) {
      next.exchange_rate = formatOptionalNumberForInput(dailyRate);
    }
    if (next.cost_amount.trim() !== "" && clearCostConfirmed) {
      onClearCostConfirmChange?.(false);
    }
    const fc = finalCostMxn(next);
    const zeroCost = next.cost_amount.trim() !== "" && Number(next.cost_amount) === 0;
    onChange(
      {
        ...patch,
        exchange_rate: next.exchange_rate,
        cost_price: next.cost_amount.trim() !== "" ? fc.toFixed(2) : "",
        ...(zeroCost ? { price: "0" } : {}),
      },
      { userInitiated: true },
    );
  };
  const costN = Number(cost) || 0;
  const priceN = Number(price) || 0;
  const oldN = Number(oldPrice) || 0;

  const b = useMemo(
    () =>
      cfg
        ? computeBreakdown({
            cost: costN,
            targetMargin: target.margin,
            wholesaleMargin: target.wholesale,
            publicPrice: priceN,
            cfg,
          })
        : null,
    [costN, priceN, target.margin, target.wholesale, cfg],
  );

  // En modo automático (!price_manual), el precio público sigue al sugerido solo cuando la configuración real cargó.
  // En modo manual (price_manual === true), nunca se sobrescribe automáticamente.
  const [kept, setKept] = useState<number | null>(null);
  const initialSuggested = useRef<number | null>(null);
  useEffect(() => {
    if (!data || !b || isError || (!isNew && !pricingHydrated)) return;
    if (!isManualPrice && costN > 0 && b.suggested > 0 && b.suggested !== priceN) {
      onChange({ price: b.suggested.toFixed(2) }, { userInitiated: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isError, isNew, pricingHydrated, isManualPrice, costN, b?.suggested]);
  useEffect(() => {
    if (initialSuggested.current == null && data && b) initialSuggested.current = b.suggested;
  }, [data, b]);

  const showNotice =
    Boolean(
      b &&
        isManualPrice &&
        costN > 0 &&
        b.suggested > 0 &&
        Math.abs(b.suggested - priceN) >= 0.01 &&
        kept !== b.suggested,
    );

  const returnToAutomatic = () => {
    setKept(null);
    onChange({
      price_manual: false,
      ...(costN > 0 && b && b.suggested > 0 ? { price: b.suggested.toFixed(2) } : {}),
    });
  };

  const off = discountPct(oldN, priceN);

  const status =
    !b || costN <= 0
      ? null
      : priceN > 0 && priceN < costN
        ? { icon: XCircle, cls: "border-destructive/50 bg-destructive/10 text-destructive", text: "ADVERTENCIA: Este precio representa una pérdida." }
        : b.belowMinimum
          ? { icon: AlertTriangle, cls: "border-destructive/40 bg-destructive/10 text-destructive", text: "Este precio reduce el margen por debajo del mínimo permitido." }
          : b.level === "green"
            ? { icon: CheckCircle2, cls: "border-primary/40 bg-primary/10 text-primary", text: "Margen saludable." }
            : b.level === "yellow"
              ? { icon: AlertTriangle, cls: "border-border bg-muted text-foreground", text: "Margen reducido." }
              : { icon: AlertTriangle, cls: "border-destructive/40 bg-destructive/10 text-destructive", text: "Venta por debajo del margen mínimo recomendado." };

  const Row = ({ label, value, strong, hint }: { label: string; value: string; strong?: boolean; hint?: string }) => (
    <div className="flex items-center justify-between gap-2 py-1 text-sm">
      <span className="flex items-center gap-1 text-muted-foreground">
        {label}
        {hint ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="size-3.5 cursor-help" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{hint}</TooltipContent>
          </Tooltip>
        ) : null}
      </span>
      <span className={strong ? "font-display font-semibold" : "tabular-nums"}>{value}</span>
    </div>
  );

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:col-span-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
            <Calculator className="size-4 text-primary" /> Configuración de precios
          </h3>
          <Badge variant="secondary" className="gap-1">
            <Lock className="size-3" /> Costo privado
          </Badge>
        </div>

        {isError ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive sm:flex-row sm:items-center sm:justify-between"
          >
            <span>
              {error instanceof Error
                ? error.message
                : "No se pudo leer la configuración de precios vigente. El cálculo automático está pausado."}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              Reintentar
            </Button>
          </div>
        ) : null}

        {!isNew && !pricingHydrated && !isError ? (
          <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            Cargando costos y configuración financiera del producto…
          </div>
        ) : null}

        {hadExistingCost && pricingHydrated && costInput.cost_amount.trim() === "" ? (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
          >
            <p className="font-medium">
              Estás por eliminar el costo registrado de este producto. El precio público vigente se
              conservará, pero se perderá el costo y la simulación de rentabilidad hasta capturar uno
              nuevo.
            </p>
            <label className="flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={clearCostConfirmed}
                onChange={(e) => onClearCostConfirmChange?.(e.target.checked)}
              />
              Confirmo que deseo eliminar el costo registrado de este producto
            </label>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="p-cost">Costo del proveedor</Label>
            <div className="flex gap-2">
              <select
                aria-label="Moneda del costo"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                disabled={financialInputsDisabled}
                value={costInput.cost_currency}
                onChange={(e) => setCost({ cost_currency: e.target.value as "MXN" | "USD" })}
              >
                <option value="MXN">MXN</option>
                <option value="USD">USD</option>
              </select>
              <Input
                id="p-cost"
                name="product_supplier_cost"
                type="number"
                min={0}
                step="0.01"
                placeholder="0.00"
                disabled={financialInputsDisabled}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={costInput.cost_amount}
                onChange={(e) => setCost({ cost_amount: e.target.value })}
              />
            </div>
            {costInput.cost_currency === "USD" ? (
              <div className="flex items-center gap-2">
                <Label htmlFor="p-fx" className="shrink-0 text-xs text-muted-foreground">Tipo de cambio del día</Label>
                <Input
                  id="p-fx"
                  name="product_usd_exchange_rate"
                  type="number"
                  min={0}
                  step="0.0001"
                  placeholder="18.50"
                  {...NO_CREDENTIAL_AUTOFILL_PROPS}
                  value={formatOptionalNumberForInput(dailyRate ?? costInput.exchange_rate)}
                  readOnly
                />
              </div>
            ) : null}
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                disabled={financialInputsDisabled}
                checked={costInput.add_iva}
                onChange={(e) => setCost({ add_iva: e.target.checked })}
              />
              Sumar IVA ({IVA_RATE}%)
            </label>
            <p className="text-xs text-muted-foreground">
              Costo real: <span className="font-medium text-foreground">{mxn.format(costN)}</span>
              {costInput.cost_currency === "USD" && dailyRate == null ? " · tipo de cambio diario pendiente en Precios y márgenes" : ""}
            </p>
            <div className="space-y-1">
              <Label htmlFor="p-supplier" className="text-xs text-muted-foreground">Link del distribuidor</Label>
              <Input
                id="p-supplier"
                name="product_supplier_url"
                type="url"
                inputMode="url"
                spellCheck={false}
                placeholder="https://…"
                disabled={financialInputsDisabled}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={normalizeTextForInput(costInput.supplier_url)}
                onChange={(e) => onChange({ supplier_url: e.target.value }, { userInitiated: true })}
              />
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="p-price">Precio público</Label>
              {isManualPrice ? (
                <Badge variant="outline" className="gap-1 border-primary/40 text-primary">
                  <Lock className="size-3" /> Precio manual
                </Badge>
              ) : costN > 0 ? (
                <Badge variant="secondary">Automático</Badge>
              ) : null}
            </div>
            <Input
              id="p-price"
              name="product_public_price"
              type="number"
              min={0}
              step="0.01"
              disabled={financialInputsDisabled}
              {...NO_CREDENTIAL_AUTOFILL_PROPS}
              value={price}
              onChange={(e) => {
                onChange({ price: e.target.value, price_manual: true }, { userInitiated: true });
              }}
            />
            <p className="text-xs text-muted-foreground">
              {isManualPrice
                ? "Precio fijado manualmente: se conserva aunque cambie el costo, margen o tipo de cambio."
                : costN > 0
                  ? "Se calcula automáticamente; si lo editas quedará fijo como precio manual."
                  : "Precio que verá el cliente."}
            </p>
            {isManualPrice ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                disabled={financialInputsDisabled}
                onClick={returnToAutomatic}
              >
                <RotateCcw className="size-3" /> Regresar a cálculo automático
              </Button>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-old">Precio anterior</Label>
            <Input
              id="p-old"
              name="product_compare_at_price"
              type="number"
              min={0}
              {...NO_CREDENTIAL_AUTOFILL_PROPS}
              value={oldPrice}
              onChange={(e) => onChange({ old_price: e.target.value })}
            />
            {off > 0 ? <Badge className="mt-1">{off}% OFF</Badge> : null}
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          Categoría <span className="font-medium text-foreground">{categoryName || "—"}</span> · grupo{" "}
          <span className="font-medium text-foreground">{target.name}</span> · margen objetivo{" "}
          <span className="font-medium text-primary">{fmtPct(target.margin)}</span>
          {manualM != null ? " (manual)" : ""}
        </p>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={financialInputsDisabled}
              checked={costInput.margin_manual}
              onChange={(e) =>
                onChange(
                  {
                    margin_manual: e.target.checked,
                    target_margin: e.target.checked ? costInput.target_margin || String(groupTarget.margin) : "",
                  },
                  { userInitiated: true },
                )
              }
            />
            Margen de ganancia manual
          </label>
          {costInput.margin_manual ? (
            <div className="flex items-center gap-1">
              <Input
                aria-label="Margen manual"
                name="product_manual_margin"
                type="number"
                min={0}
                max={94}
                step="0.1"
                className="h-8 w-24"
                disabled={financialInputsDisabled}
                {...NO_CREDENTIAL_AUTOFILL_PROPS}
                value={costInput.target_margin}
                onChange={(e) => onChange({ target_margin: e.target.value }, { userInitiated: true })}
              />
              <span className="text-muted-foreground">%</span>
            </div>
          ) : null}
        </div>

        {showNotice && b ? (
          <div className="flex flex-col gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <span>
              {isNew ? "El precio sugerido automático es" : "Tienes precio manual activo; el sugerido automático actual es"}{" "}
              <strong>{mxn.format(b.suggested)}</strong>.
            </span>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={returnToAutomatic}>
                Regresar a cálculo automático
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setKept(b.suggested)}>
                Mantener precio manual
              </Button>
            </div>
          </div>
        ) : null}

        {costN > 0 ? (
          cfg && b ? (
            <>
              <Separator />
              <div className="grid gap-x-8 sm:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Previsualización de precio
                  </p>
                  <Row label="Costo" value={mxn.format(costN)} />
                  <Row label="Precio calculado" value={mxn.format(b.suggested)} hint="Costo ÷ (1 − margen), con el redondeo configurado." />
                  <Row label="Precio público" value={mxn.format(priceN)} strong />
                  <Row label="Utilidad" value={mxn.format(b.profit)} />
                  <Row label="Margen real" value={fmtPct(b.realMargin)} hint="(Precio − Costo) ÷ Precio" />
                  {b.wholesale != null ? (
                    <Row label={`Mayoreo (desde ${cfg.wholesale_min_qty} pzas)`} value={mxn.format(b.wholesale)} />
                  ) : null}
                </div>
                <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Límites de margen
                  </p>
                  <Row
                    label="Precio público vigente"
                    value={mxn.format(priceN)}
                    hint="Importe publicado al cliente."
                  />
                  <Row label={`Precio mínimo (${fmtPct(cfg.min_margin)})`} value={mxn.format(b.minimumPrice)} />
                  <Row label="Descuento máximo permitido" value={fmtPct(b.maxDiscountPct)} />
                  <Row label="Margen mínimo permitido" value={fmtPct(cfg.min_margin)} />
                </div>
              </div>
              {status ? (
                <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${status.cls}`}>
                  <status.icon className="size-4" /> {status.text}
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Cargando configuración de precios…
            </p>
          )
        ) : (
          <p className="text-xs text-muted-foreground">
            Captura el costo para ver el cálculo automático. Si lo dejas vacío, el precio público se conserva tal cual.
          </p>
        )}
      </div>
    </TooltipProvider>
  );
}
