import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Calculator,
  CheckCircle2,
  Info,
  Loader2,
  Scale,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listAdminProducts } from "@/lib/admin.functions";
import {
  calculateProfitabilitySimulation,
  COMMISSION_ABSORPTION_MODE_LABELS,
  COMMISSION_ABSORPTION_MODES,
  evaluateCatalogFinancingRisks,
  formatExactPercent,
  normalizeMsiEnabledMonths,
  normalizeMsiRates,
  PAYMENT_COMMISSION_CHANNEL_LABELS,
  PAYMENT_COMMISSION_CHANNELS,
  PROFITABILITY_NON_FISCAL_NOTICE,
  type CommissionAbsorptionMode,
  type PaymentCommissionChannel,
  type ProfitabilityAlertLevel,
  type ProfitabilitySimulationResult,
} from "@/lib/financing";
import {
  APPROXIMATE_INSTALLMENTS_COLUMN_LABEL,
  APPROXIMATE_INSTALLMENTS_NOTICE,
  formatProfitabilityMarginDisplay,
  resolveModalityRowStatusPresentation,
  type ModalityRowStatusPresentation,
} from "@/lib/admin-financing-presentation";
import type { PricingConfig } from "@/lib/pricing";
import { simulateProfitability, type PricingAdminData } from "@/lib/pricing.functions";

const mxn = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 2,
});

function alertBadge(level: ProfitabilityAlertLevel) {
  switch (level) {
    case "positive":
      return (
        <Badge
          variant="outline"
          className="border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <CheckCircle2 className="mr-1 size-3 shrink-0" aria-hidden="true" />
          Saludable
        </Badge>
      );
    case "low_margin":
      return (
        <Badge
          variant="outline"
          className="border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-500/50 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <AlertTriangle className="mr-1 size-3 shrink-0" aria-hidden="true" />
          Margen bajo
        </Badge>
      );
    case "break_even":
      return (
        <Badge
          variant="outline"
          className="border-amber-500 bg-amber-50 text-amber-950 dark:border-amber-500/50 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <Scale className="mr-1 size-3 shrink-0" aria-hidden="true" />
          Equilibrio
        </Badge>
      );
    case "loss":
      return (
        <Badge variant="destructive" className="font-medium">
          <XCircle className="mr-1 size-3 shrink-0" aria-hidden="true" />
          Pérdida
        </Badge>
      );
    case "invalid_config":
      return (
        <Badge variant="destructive" className="font-medium">
          <AlertTriangle className="mr-1 size-3 shrink-0" aria-hidden="true" />
          Config. inválida
        </Badge>
      );
  }
}

function renderRowStatusCell(status: ModalityRowStatusPresentation) {
  if (status.primaryKind === "not_eligible") {
    return (
      <div className="flex flex-col items-center gap-1">
        <Badge
          variant="outline"
          className="border-slate-400 bg-slate-100 font-semibold text-slate-900 dark:border-slate-500 dark:bg-slate-800 dark:text-slate-100"
        >
          <Ban className="mr-1 size-3 shrink-0" aria-hidden="true" />
          {status.primaryLabel}
        </Badge>
        <span className="text-[11px] font-medium text-foreground/85 whitespace-nowrap">
          Mínimo {mxn.format(status.requiredMinAmountMxn)}
        </span>
        {status.hypotheticalEstimateLabel ? (
          <span className="text-[10px] text-muted-foreground whitespace-nowrap">
            {status.hypotheticalEstimateLabel}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-1">
      {alertBadge(status.primaryKind)}
      {!status.isEnabledInStore && status.primaryKind !== "invalid_config" ? (
        <span className="text-[10px] text-muted-foreground whitespace-nowrap">
          Inactivo en tienda
        </span>
      ) : null}
    </div>
  );
}

export function ProfitabilityCalculatorCard({
  cfg,
  data,
}: {
  cfg: PricingConfig;
  data: PricingAdminData;
}) {
  const fetchProducts = listAdminProducts;
  const runServerSimulation = simulateProfitability;

  const productsQuery = useQuery({
    queryKey: ["admin-products"],
    queryFn: () => fetchProducts(),
  });

  const [selectedProductId, setSelectedProductId] = useState<string>("manual");
  const [salePrice, setSalePrice] = useState<string>("10000");
  const [commercialCost, setCommercialCost] = useState<string>("7200");
  const [costIncludesIva, setCostIncludesIva] = useState<boolean>(true);
  const [discountAmount, setDiscountAmount] = useState<string>("0");
  const [shippingCharged, setShippingCharged] = useState<string>("0");
  const [shippingAbsorbed, setShippingAbsorbed] = useState<string>("0");
  const [targetMode, setTargetMode] = useState<"none" | "profit" | "margin">("none");
  const [targetValue, setTargetValue] = useState<string>("");
  const [channel, setChannel] = useState<"general" | PaymentCommissionChannel>("general");
  const [absorptionMode, setAbsorptionMode] = useState<"configured" | CommissionAbsorptionMode>(
    "configured",
  );
  const [customerShareInput, setCustomerShareInput] = useState<string>("50");
  const [serverVerified, setServerVerified] = useState<{
    result: ProfitabilitySimulationResult;
    verifiedAt: string;
  } | null>(null);

  const financingConfig = useMemo(
    () => ({
      payment_fee: cfg.payment_fee,
      payment_fixed_fee: cfg.payment_fixed_fee ?? 0,
      payment_fee_iva: cfg.payment_fee_iva,
      msi_enabled: cfg.msi_enabled,
      msi_min_amount: cfg.msi_min_amount,
      msi_rates: normalizeMsiRates(cfg.msi_rates),
      msi_enabled_months: normalizeMsiEnabledMonths(cfg.msi_enabled_months),
      payment_channel_rates: cfg.payment_channel_rates ?? {},
      commission_absorption_policies: cfg.commission_absorption_policies,
      financing_tariff_reference: cfg.financing_tariff_reference ?? null,
      financing_tariff_updated_at: cfg.financing_tariff_updated_at ?? null,
    }),
    [cfg],
  );

  const parsedInputs = useMemo(() => {
    const parseNonNeg = (s: string) => {
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const parsedTarget = Number(targetValue);
    const parsedShare = Number(customerShareInput);
    const clampedShare =
      Number.isFinite(parsedShare) && parsedShare > 0 && parsedShare < 100
        ? Math.round(parsedShare * 100) / 100
        : 50;
    return {
      salePrice: parseNonNeg(salePrice),
      commercialCost: parseNonNeg(commercialCost),
      productCostIncludesIva: costIncludesIva,
      discountAmount: parseNonNeg(discountAmount),
      shippingChargedToCustomer: parseNonNeg(shippingCharged),
      shippingAbsorbedCost: parseNonNeg(shippingAbsorbed),
      targetProfitMxn:
        targetMode === "profit" && targetValue.trim() !== "" && Number.isFinite(parsedTarget) && parsedTarget >= 0
          ? parsedTarget
          : null,
      targetMarginPct:
        targetMode === "margin" &&
        targetValue.trim() !== "" &&
        Number.isFinite(parsedTarget) &&
        parsedTarget >= 0 &&
        parsedTarget <= 95
          ? parsedTarget
          : null,
      paymentChannel: channel === "general" ? null : channel,
      absorptionMode,
      customerSharePct: absorptionMode === "shared" ? clampedShare : null,
    };
  }, [
    salePrice,
    commercialCost,
    costIncludesIva,
    discountAmount,
    shippingCharged,
    shippingAbsorbed,
    targetMode,
    targetValue,
    channel,
    absorptionMode,
    customerShareInput,
  ]);

  const previewSimulation = useMemo(
    () =>
      calculateProfitabilitySimulation({
        ...parsedInputs,
        lowMarginThresholdPct: cfg.min_margin,
        includeSplitModalities: true,
        absorptionSimulation: {
          mode: parsedInputs.absorptionMode,
          customerSharePct: parsedInputs.customerSharePct,
        },
        config: financingConfig,
      }),
    [parsedInputs, cfg.min_margin, financingConfig],
  );

  const activeResult = serverVerified?.result ?? previewSimulation;

  const verifyMutation = useMutation({
    mutationFn: () =>
      runServerSimulation({
        data: {
          salePrice: parsedInputs.salePrice,
          commercialCost: parsedInputs.commercialCost,
          productCostIncludesIva: parsedInputs.productCostIncludesIva,
          discountAmount: parsedInputs.discountAmount,
          shippingChargedToCustomer: parsedInputs.shippingChargedToCustomer,
          shippingAbsorbedCost: parsedInputs.shippingAbsorbedCost,
          targetProfitMxn: parsedInputs.targetProfitMxn,
          targetMarginPct: parsedInputs.targetMarginPct,
          paymentChannel: parsedInputs.paymentChannel,
          absorptionMode: parsedInputs.absorptionMode,
          customerSharePct: parsedInputs.customerSharePct,
          includeSplitModalities: true,
        },
      }),
    onSuccess: (result) => {
      setServerVerified({
        result,
        verifiedAt: new Date().toLocaleTimeString("es-MX"),
      });
      toast.success("Simulación validada en servidor con la configuración guardada");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "No se pudo validar en servidor");
    },
  });

  const handleSelectProduct = (productId: string) => {
    setSelectedProductId(productId);
    setServerVerified(null);
    if (productId === "manual") return;
    const prod = (productsQuery.data ?? []).find((p) => p.id === productId);
    if (!prod) return;
    setSalePrice(String(prod.price));
    const costInfo = data.costs[prod.id];
    if (costInfo?.cost_price != null && Number.isFinite(costInfo.cost_price)) {
      setCommercialCost(String(costInfo.cost_price));
      setCostIncludesIva(true);
    } else {
      setCommercialCost("0");
    }
  };

  // Bloque 6: Advertencias informativas de margen en catálogo (estrictamente solo lectura)
  const catalogRisks = useMemo(() => {
    const activeProducts = (productsQuery.data ?? [])
      .filter((p) => p.is_active)
      .map((p) => ({ id: p.id, name: p.name, price: p.price }));
    return evaluateCatalogFinancingRisks({
      products: activeProducts,
      costsByProductId: data.costs,
      config: financingConfig,
      lowMarginThresholdPct: cfg.min_margin,
      paymentChannel: channel === "general" ? null : channel,
    });
  }, [productsQuery.data, data.costs, financingConfig, cfg.min_margin, channel]);

  return (
    <div className="space-y-6 lg:col-span-2">
      {/* Bloque 5: Calculadora administrativa de rentabilidad */}
      <Card className="border-border bg-surface">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 font-display text-lg">
                <Calculator className="size-5 text-primary" />
                Calculadora administrativa de rentabilidad (solo interno)
              </CardTitle>
              <CardDescription>
                Compara comisiones internas, importe neto recibido, ganancia comercial estimada y
                precio general sugerido de catálogo (sin recargos por tarjeta) en efectivo,
                transferencia, 1 exhibición y todos los plazos MSI.
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={verifyMutation.isPending}
              onClick={() => verifyMutation.mutate()}
            >
              {verifyMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <ShieldCheck className="size-4" />
              )}
              Validar en servidor
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {/* Selector opcional de producto del catálogo */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1 sm:col-span-2">
              <Label className="text-xs">Cargar datos desde un producto del catálogo (opcional)</Label>
              <Select value={selectedProductId} onValueChange={handleSelectProduct}>
                <SelectTrigger>
                  <SelectValue placeholder="Captura manual libre" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">Captura manual libre</SelectItem>
                  {(productsQuery.data ?? []).map((p) => {
                    const hasCost = data.costs[p.id]?.cost_price != null;
                    return (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} · {mxn.format(p.price)}
                        {hasCost ? "" : " (sin costo capturado)"}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Canal tarifario a simular</Label>
              <Select
                value={channel}
                onValueChange={(v) => {
                  setChannel(v as "general" | PaymentCommissionChannel);
                  setServerVerified(null);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">Tarifa general vigente</SelectItem>
                  {PAYMENT_COMMISSION_CHANNELS.map((ch) => (
                    <SelectItem key={ch} value={ch}>
                      {PAYMENT_COMMISSION_CHANNEL_LABELS[ch]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Simular precio general objetivo</Label>
              <div className="flex gap-2">
                <Select
                  value={targetMode}
                  onValueChange={(v) => {
                    setTargetMode(v as "none" | "profit" | "margin");
                    setServerVerified(null);
                  }}
                >
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin objetivo</SelectItem>
                    <SelectItem value="profit">Utilidad ($)</SelectItem>
                    <SelectItem value="margin">Margen (%)</SelectItem>
                  </SelectContent>
                </Select>
                {targetMode !== "none" ? (
                  <Input
                    type="number"
                    min={0}
                    max={targetMode === "margin" ? 95 : 9_999_999}
                    step="any"
                    placeholder={targetMode === "margin" ? "Ej. 18" : "Ej. 1500"}
                    value={targetValue}
                    onChange={(e) => {
                      setTargetValue(e.target.value);
                      setServerVerified(null);
                    }}
                  />
                ) : null}
              </div>
            </div>
          </div>

          {/* Captura de importes */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1">
              <Label htmlFor="calc-sale-price" className="text-xs">
                Precio de venta (MXN)
              </Label>
              <Input
                id="calc-sale-price"
                type="number"
                min={0}
                step="any"
                value={salePrice}
                onChange={(e) => {
                  setSalePrice(e.target.value);
                  setServerVerified(null);
                }}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="calc-cost" className="text-xs">
                Costo comercial (MXN)
              </Label>
              <Input
                id="calc-cost"
                type="number"
                min={0}
                step="any"
                value={commercialCost}
                onChange={(e) => {
                  setCommercialCost(e.target.value);
                  setServerVerified(null);
                }}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="calc-discount" className="text-xs">
                Descuento comercial (MXN)
              </Label>
              <Input
                id="calc-discount"
                type="number"
                min={0}
                step="any"
                value={discountAmount}
                onChange={(e) => {
                  setDiscountAmount(e.target.value);
                  setServerVerified(null);
                }}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="calc-ship-charged" className="text-xs">
                Envío cobrado al cliente
              </Label>
              <Input
                id="calc-ship-charged"
                type="number"
                min={0}
                step="any"
                value={shippingCharged}
                onChange={(e) => {
                  setShippingCharged(e.target.value);
                  setServerVerified(null);
                }}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="calc-ship-absorbed" className="text-xs">
                Envío absorbido por tienda
              </Label>
              <Input
                id="calc-ship-absorbed"
                type="number"
                min={0}
                step="any"
                value={shippingAbsorbed}
                onChange={(e) => {
                  setShippingAbsorbed(e.target.value);
                  setServerVerified(null);
                }}
              />
            </div>
          </div>

          {/* Selector de escenario de absorción de comisiones (solo simulación interna) */}
          <div className="grid gap-4 rounded-lg border border-border bg-background/40 p-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-xs">Modo de absorción a simular</Label>
              <Select
                value={absorptionMode}
                onValueChange={(v) => {
                  setAbsorptionMode(v as "configured" | CommissionAbsorptionMode);
                  setServerVerified(null);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="configured">Política configurada por modalidad</SelectItem>
                  {COMMISSION_ABSORPTION_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {COMMISSION_ABSORPTION_MODE_LABELS[mode]}
                      {mode !== "pc_forever_100" ? " (solo simulación)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {absorptionMode === "shared" ? (
              <div className="space-y-1">
                <Label htmlFor="calc-customer-share" className="text-xs">
                  % absorbido por el cliente (PC Forever absorbe{" "}
                  {(100 - (parsedInputs.customerSharePct ?? 50)).toFixed(2)}%)
                </Label>
                <Input
                  id="calc-customer-share"
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  value={customerShareInput}
                  onChange={(e) => {
                    setCustomerShareInput(e.target.value);
                    setServerVerified(null);
                  }}
                />
              </div>
            ) : null}

            <div className="flex items-center text-xs text-muted-foreground lg:col-span-1">
              {absorptionMode === "customer_100" || absorptionMode === "shared" ? (
                <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200">
                  Simulación administrativa activa ({COMMISSION_ABSORPTION_MODE_LABELS[absorptionMode]}
                  ). No modifica los precios públicos del catálogo ni activa recargos en tienda.
                </div>
              ) : (
                <span>
                  Evalúa en vivo el impacto de absorber el 100%, trasladar o compartir la comisión
                  con IVA en cada modalidad.
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/40 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <Checkbox
                id="calc-cost-iva"
                checked={costIncludesIva}
                onCheckedChange={(v) => {
                  setCostIncludesIva(Boolean(v));
                  setServerVerified(null);
                }}
              />
              <Label htmlFor="calc-cost-iva" className="text-xs font-normal">
                El costo comercial capturado ya incluye IVA
              </Label>
            </div>
            <div className="flex flex-wrap items-center gap-4 tabular-nums">
              <span>
                Importe base de catálogo:{" "}
                <strong className="text-foreground">{mxn.format(activeResult.chargedAmount)}</strong>
              </span>
              <span>
                Costo total aplicable:{" "}
                <strong className="text-foreground">
                  {mxn.format(activeResult.totalApplicableCost)}
                </strong>
              </span>
              {serverVerified ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="size-3.5" />
                  Validado en servidor ({serverVerified.verifiedAt})
                </span>
              ) : (
                <span className="text-muted-foreground">
                  Vista previa en vivo (usa «Validar en servidor» para confirmar con la configuración
                  guardada)
                </span>
              )}
            </div>
          </div>

          {!activeResult.validConfig ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <p className="font-semibold">Configuración tarifaria inválida:</p>
              <ul className="mt-1 list-disc pl-4">
                {activeResult.configErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Tabla comparativa de rentabilidad y absorción */}
          <div
            className="overflow-x-auto rounded-lg border border-border"
            tabIndex={0}
            aria-label="Tabla comparativa de rentabilidad por modalidad de pago"
          >
            <table className="w-full min-w-[1220px] text-xs">
              <thead className="border-b border-border bg-background/60 text-foreground/80">
                <tr>
                  <th className="px-2.5 py-2 text-left font-medium whitespace-nowrap">Modalidad</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Precio público</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Precio modalidad</th>
                  <th
                    className="px-2 py-2 text-right font-medium whitespace-nowrap"
                    title="Mensualidad aproximada por redondeo a dos decimales"
                  >
                    {APPROXIMATE_INSTALLMENTS_COLUMN_LABEL}
                  </th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Com. PC Forever</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Com. cliente</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">IVA comisión</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Neto recibido</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Ganancia final</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Margen final</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Equilibrio</th>
                  {targetMode !== "none" ? (
                    <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Precio gral.*</th>
                  ) : null}
                  <th className="px-2.5 py-2 text-center font-medium whitespace-nowrap">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {activeResult.rows.map((row) => {
                  const rowStatus = resolveModalityRowStatusPresentation({
                    row,
                    globalMsiMinAmount: cfg.msi_min_amount,
                    absorptionPolicies: cfg.commission_absorption_policies,
                  });
                  const marginDisplay = formatProfitabilityMarginDisplay({
                    estimatedGainMxn: row.estimatedGainMxn,
                    chargedAmount: row.chargedAmount,
                    netMarginOnSalePct: row.netMarginOnSalePct,
                  });
                  const isNotEligible = !rowStatus.isEligibleByMinimum;
                  const isMuted =
                    isNotEligible || (row.msiMonths != null && !row.enabledInStore);

                  const marginColorClass =
                    marginDisplay.sign === "negative"
                      ? "font-medium text-destructive"
                      : marginDisplay.sign === "zero"
                        ? "font-medium text-amber-800 dark:text-amber-300"
                        : row.alertLevel === "low_margin"
                          ? "font-medium text-amber-800 dark:text-amber-300"
                          : "font-medium text-emerald-800 dark:text-emerald-300";

                  return (
                    <tr
                      key={row.modalityKey}
                      className={
                        isNotEligible
                          ? "bg-muted/35 dark:bg-muted/20"
                          : row.alertLevel === "loss"
                            ? "bg-destructive/5"
                            : isMuted
                              ? "bg-background/25"
                              : ""
                      }
                    >
                      <td className="px-2.5 py-2 font-medium whitespace-nowrap">
                        <div className={isNotEligible ? "text-foreground/85" : "text-foreground"}>
                          {row.label}
                        </div>
                        <div className="text-[11px] font-normal text-muted-foreground">
                          {row.totalWithIvaPct > 0 || row.fixedFeeMxn > 0
                            ? `${formatExactPercent(row.totalWithIvaPct)}${row.fixedFeeMxn > 0 ? ` + ${mxn.format(row.fixedFeeMxn)} fija` : ""}`
                            : "0.00% comisión"}
                          {row.totalCommissionMxn > 0
                            ? ` · PC ${row.effectiveMerchantSharePct}% / Cli ${row.effectiveCustomerSharePct}%`
                            : ""}
                          {row.msiMonths != null && !row.enabledInStore ? " · Inactivo" : ""}
                          {isNotEligible
                            ? ` · No elegible (mín. ${mxn.format(rowStatus.requiredMinAmountMxn)} · cálculo hipotético)`
                            : ""}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {mxn.format(row.originalPublicPriceMxn)}
                      </td>
                      <td className="px-2 py-2 text-right font-semibold whitespace-nowrap">
                        {mxn.format(row.chargedAmount)}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {row.monthlyInstallment != null ? mxn.format(row.monthlyInstallment) : "—"}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {mxn.format(row.merchantAbsorbedCommissionMxn)}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {mxn.format(row.customerAbsorbedCommissionMxn)}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {mxn.format(row.commissionIvaMxn)}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {mxn.format(row.netReceivedMxn)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-semibold whitespace-nowrap ${
                          row.estimatedGainMxn < 0
                            ? "text-destructive"
                            : row.estimatedGainMxn === 0
                              ? "text-amber-800 dark:text-amber-300"
                              : "text-emerald-800 dark:text-emerald-300"
                        }`}
                      >
                        {mxn.format(row.estimatedGainMxn)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right ${
                          marginDisplay.isSubCentPercent ? "min-w-[140px] leading-snug" : "whitespace-nowrap"
                        } ${marginColorClass}`}
                        aria-label={marginDisplay.ariaLabel}
                      >
                        {marginDisplay.label}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {row.breakEvenPriceMxn != null ? mxn.format(row.breakEvenPriceMxn) : "—"}
                      </td>
                      {targetMode !== "none" ? (
                        <td className="px-2 py-2 text-right font-medium whitespace-nowrap">
                          {row.suggestedGeneralPriceMxn != null
                            ? mxn.format(row.suggestedGeneralPriceMxn)
                            : "Inviable"}
                        </td>
                      ) : null}
                      <td className="px-2.5 py-2 text-center align-middle">
                        {renderRowStatusCell(rowStatus)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div
            role="note"
            className="space-y-2 rounded-lg border border-border bg-background/60 p-3.5 text-xs text-foreground/85"
          >
            <p className="flex items-start gap-2 leading-relaxed">
              <Info className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span>{APPROXIMATE_INSTALLMENTS_NOTICE}</span>
            </p>
            <p className="leading-relaxed text-muted-foreground">{PROFITABILITY_NON_FISCAL_NOTICE}</p>
            {targetMode !== "none" ? (
              <p className="leading-relaxed text-muted-foreground">
                * El <strong>precio general objetivo</strong> es únicamente una referencia de
                catálogo general para evaluar márgenes; <strong>jamás</strong> modifica precios
                públicos de forma automática ni activa recargos en tienda.
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* Bloque 6: Advertencias informativas de margen en catálogo (solo lectura) */}
      <Card className="border-border bg-surface">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 font-display text-lg">
            <AlertTriangle className="size-5 text-amber-700 dark:text-amber-300" />
            Alertas de margen en catálogo con MSI activos (solo lectura)
          </CardTitle>
          <CardDescription>
            Revisión informativa de productos activos con costo capturado cuyo margen neto caería
            por debajo del margen mínimo ({cfg.min_margin}%) o en pérdida al venderse en los plazos
            MSI activos. Esta vista nunca modifica precios ni desactiva MSI automáticamente.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!cfg.msi_enabled ? (
            <p className="text-sm text-muted-foreground">
              Los meses sin intereses están desactivados globalmente; no hay alertas activas de MSI.
            </p>
          ) : productsQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Evaluando catálogo activo...
            </div>
          ) : catalogRisks.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-4 shrink-0" />
              Ningún producto activo con costo capturado presenta pérdida o margen por debajo del{" "}
              {cfg.min_margin}% en los plazos MSI habilitados.
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Se detectaron <strong>{catalogRisks.length}</strong> producto(s) activo(s) con
                advertencia informativa en alguno de los plazos MSI activos.
              </p>
              <div
                className="max-h-72 overflow-auto rounded-lg border border-border"
                tabIndex={0}
                aria-label="Tabla de alertas informativas de margen en catálogo con MSI activos"
              >
                <table className="w-full min-w-[680px] text-xs sm:text-sm">
                  <thead className="sticky top-0 border-b border-border bg-surface text-xs text-foreground/80">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Producto</th>
                      <th className="px-3 py-2 text-right font-medium">Precio público</th>
                      <th className="px-3 py-2 text-right font-medium">Costo</th>
                      <th className="px-3 py-2 text-left font-medium">Plazos con pérdida</th>
                      <th className="px-3 py-2 text-left font-medium">Plazos margen bajo</th>
                      <th className="px-3 py-2 text-right font-medium">Peor escenario</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {catalogRisks.map((item) => {
                      const worstMarginDisplay = formatProfitabilityMarginDisplay({
                        estimatedGainMxn: item.worstEstimatedGainMxn,
                        chargedAmount: item.salePrice,
                        netMarginOnSalePct: item.worstNetMarginPct,
                      });
                      return (
                        <tr key={item.productId}>
                          <td className="px-3 py-2 font-medium">{item.productName}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {mxn.format(item.salePrice)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {mxn.format(item.commercialCost)}
                          </td>
                          <td className="px-3 py-2">
                            {item.lossMonths.length > 0 ? (
                              <span className="font-medium text-destructive">
                                {item.lossMonths.map((m) => `${m}m`).join(", ")}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {item.lowMarginMonths.length > 0 ? (
                              <span className="text-amber-800 dark:text-amber-300">
                                {item.lowMarginMonths.map((m) => `${m}m`).join(", ")}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <span
                              className={
                                item.worstEstimatedGainMxn < 0
                                  ? "font-semibold text-destructive"
                                  : "text-amber-800 dark:text-amber-300"
                              }
                            >
                              {item.worstMonths} MSI: {mxn.format(item.worstEstimatedGainMxn)} (
                              {worstMarginDisplay.label})
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
