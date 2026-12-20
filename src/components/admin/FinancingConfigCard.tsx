import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Info, Lock, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  buildDefaultCommissionAbsorptionPolicies,
  buildMsiBreakdown,
  COMMISSION_ABSORPTION_MODALITIES,
  COMMISSION_ABSORPTION_MODALITY_META,
  COMMISSION_ABSORPTION_MODE_LABELS,
  COMMISSION_ABSORPTION_MODES,
  FINANCING_MSI_MONTHS,
  formatExactPercent,
  isModalityPubliclyAuthorizedToPassCommission,
  normalizeCommissionAbsorptionPolicies,
  normalizeMsiEnabledMonths,
  normalizeMsiRates,
  PAYMENT_COMMISSION_CHANNEL_LABELS,
  PAYMENT_COMMISSION_CHANNELS,
  singlePaymentCommissionRates,
  validateCommissionAbsorptionPolicies,
  validateCommissionTotals,
  type CommissionAbsorptionModalityKey,
  type CommissionAbsorptionMode,
  type FinancingMsiMonthKey,
  type ModalityAbsorptionPolicy,
  type PaymentChannelRatesMap,
  type PaymentChannelTariffOverride,
  type PaymentCommissionChannel,
} from "@/lib/financing";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  DEFAULT_LAYAWAY_INFO_TEXT,
  normalizeEnabledPaymentMethods,
  PUBLIC_PAYMENT_METHOD_CATALOG,
  type PublicPaymentMethodKey,
} from "@/lib/financing-public";
import {
  formatTariffReferenceForInput,
  normalizeTariffReferenceForStorage,
  sanitizeTariffReferenceOnChange,
  TARIFF_REFERENCE_PLACEHOLDER,
} from "@/lib/admin-financing-presentation";
import type { PricingConfig } from "@/lib/pricing";

const mxn = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 2,
});

function DecimalInput({
  id,
  value,
  min = 0,
  max,
  ariaLabel,
  placeholder,
  onChange,
  className,
}: {
  id?: string;
  value: number;
  min?: number;
  max?: number;
  ariaLabel?: string;
  placeholder?: string;
  onChange: (next: number) => void;
  className?: string;
}) {
  const [text, setText] = useState(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(String(value));
    }
  }, [value, focused]);

  return (
    <Input
      id={id}
      type="number"
      inputMode="decimal"
      step="any"
      min={min}
      max={max}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={className}
      value={text}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        const parsed = Number(text);
        if (!Number.isFinite(parsed) || text.trim() === "") {
          setText(String(value));
          return;
        }
        const clamped = Math.max(min, max != null ? Math.min(max, parsed) : parsed);
        onChange(clamped);
        setText(String(clamped));
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        setText(nextText);
        if (nextText.trim() === "") return;
        const parsed = Number(nextText);
        if (!Number.isFinite(parsed)) return;
        if (parsed < min) return;
        if (max != null && parsed > max) return;
        onChange(parsed);
      }}
    />
  );
}

export function FinancingConfigCard({
  cfg,
  onChange,
}: {
  cfg: PricingConfig;
  onChange: (patch: Partial<PricingConfig>) => void;
}) {
  const [showChannelOverrides, setShowChannelOverrides] = useState(() => {
    const map = cfg.payment_channel_rates ?? {};
    return Boolean(map.terminal_fisica || map.enlace_manual);
  });
  const [showReferenceNote, setShowReferenceNote] = useState(false);

  const safeRates = normalizeMsiRates(cfg.msi_rates);
  const fixedFee = Number.isFinite(cfg.payment_fixed_fee ?? 0) ? (cfg.payment_fixed_fee ?? 0) : 0;
  const channelRates: PaymentChannelRatesMap = cfg.payment_channel_rates ?? {};
  const enabledPaymentMethods = normalizeEnabledPaymentMethods(
    cfg.enabled_payment_methods ?? DEFAULT_ENABLED_PAYMENT_METHODS,
  );
  const layawayEnabled = cfg.layaway_enabled ?? true;
  const layawayInfoText = cfg.layaway_info_text ?? DEFAULT_LAYAWAY_INFO_TEXT;

  const absorptionPolicies = normalizeCommissionAbsorptionPolicies(
    cfg.commission_absorption_policies,
    cfg,
  );

  const single = singlePaymentCommissionRates(cfg.payment_fee, cfg.payment_fee_iva);
  const rows = buildMsiBreakdown({
    payment_fee: cfg.payment_fee,
    payment_fee_iva: cfg.payment_fee_iva,
    msi_rates: safeRates,
    msi_enabled_months: cfg.msi_enabled_months,
  });
  const validationErrors = [
    ...validateCommissionTotals({
      payment_fee: cfg.payment_fee,
      payment_fixed_fee: fixedFee,
      payment_fee_iva: cfg.payment_fee_iva,
      msi_rates: safeRates,
      payment_channel_rates: channelRates,
    }),
    ...validateCommissionAbsorptionPolicies(cfg.commission_absorption_policies),
  ];

  const patchAbsorptionPolicy = (
    key: CommissionAbsorptionModalityKey,
    patch: Partial<ModalityAbsorptionPolicy>,
  ) => {
    const current = absorptionPolicies[key];
    const nextPolicy: ModalityAbsorptionPolicy = {
      ...current,
      ...patch,
    };
    if (patch.absorption_mode === "pc_forever_100") {
      nextPolicy.customer_share_pct = 0;
    } else if (patch.absorption_mode === "customer_100") {
      nextPolicy.customer_share_pct = 100;
    } else if (
      patch.absorption_mode === "shared" &&
      (nextPolicy.customer_share_pct <= 0 || nextPolicy.customer_share_pct >= 100)
    ) {
      nextPolicy.customer_share_pct = 50;
    }
    onChange({
      commission_absorption_policies: {
        ...absorptionPolicies,
        [key]: nextPolicy,
      },
    });
  };

  const syncAbsorptionFromGeneralTariffs = () => {
    const defaults = buildDefaultCommissionAbsorptionPolicies(cfg);
    const merged = { ...defaults };
    for (const key of COMMISSION_ABSORPTION_MODALITIES) {
      const existing = absorptionPolicies[key];
      merged[key] = {
        ...defaults[key],
        absorption_mode: existing.absorption_mode,
        customer_share_pct: existing.customer_share_pct,
        compliance_authorized: existing.compliance_authorized,
        compliance_reference: existing.compliance_reference,
      };
    }
    onChange({ commission_absorption_policies: merged });
  };

  const handleToggleTerm = (months: number, enabled: boolean) => {
    const current = normalizeMsiEnabledMonths(cfg.msi_enabled_months);
    const next = enabled ? [...current, months] : current.filter((m) => m !== months);
    onChange({ msi_enabled_months: normalizeMsiEnabledMonths(next) });
  };

  const handleRateChange = (key: FinancingMsiMonthKey, nextRate: number) => {
    onChange({
      msi_rates: {
        ...safeRates,
        [key]: nextRate,
      },
    });
  };

  const handleTogglePaymentMethod = (methodKey: PublicPaymentMethodKey, checked: boolean) => {
    const current = new Set<PublicPaymentMethodKey>(enabledPaymentMethods);
    if (checked) {
      current.add(methodKey);
    } else {
      if (current.size <= 1) return;
      current.delete(methodKey);
    }
    const next = normalizeEnabledPaymentMethods(Array.from(current));
    onChange({ enabled_payment_methods: next });
  };

  const toggleChannelOverride = (channel: PaymentCommissionChannel, enabled: boolean) => {
    const next: PaymentChannelRatesMap = { ...channelRates };
    if (enabled) {
      next[channel] = {
        payment_fee: cfg.payment_fee,
        payment_fixed_fee: fixedFee,
        msi_rates: { ...safeRates },
      };
    } else {
      delete next[channel];
    }
    onChange({ payment_channel_rates: next });
  };

  const patchChannelOverride = (
    channel: PaymentCommissionChannel,
    patch: Partial<PaymentChannelTariffOverride>,
  ) => {
    const current = channelRates[channel] ?? {};
    onChange({
      payment_channel_rates: {
        ...channelRates,
        [channel]: {
          ...current,
          ...patch,
        },
      },
    });
  };

  const patchChannelMsiRate = (
    channel: PaymentCommissionChannel,
    key: FinancingMsiMonthKey,
    value: number,
  ) => {
    const current = channelRates[channel] ?? {};
    patchChannelOverride(channel, {
      msi_rates: {
        ...(current.msi_rates ?? {}),
        [key]: value,
      },
    });
  };

  const formattedUpdatedAt = cfg.financing_tariff_updated_at
    ? new Date(cfg.financing_tariff_updated_at).toLocaleString("es-MX", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;

  return (
    <Card className="border-border bg-surface lg:col-span-2">
      <CardHeader>
        <CardTitle className="font-display text-lg">
          Comisiones manuales, financiamiento a MSI y formas de pago
        </CardTitle>
        <CardDescription>
          Parámetros administrativos privados de comisiones y configuración pública de formas de
          pago. Fórmula aditiva exacta: Comisión antes de IVA = Importe × (Base + Adicional MSI) /
          100 + Comisión fija; Total con IVA = Comisión antes de IVA × (1 + IVA / 100). Las tasas
          internas nunca se exponen al cliente.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* Parámetros generales de comisiones y MSI */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor="financing-base-fee" className="text-xs">
              Comisión base (%)
            </Label>
            <div className="flex items-center gap-2">
              <DecimalInput
                id="financing-base-fee"
                value={cfg.payment_fee}
                min={0}
                max={50}
                onChange={(v) => onChange({ payment_fee: v })}
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="financing-fixed-fee" className="text-xs">
              Comisión fija (MXN)
            </Label>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">$</span>
              <DecimalInput
                id="financing-fixed-fee"
                value={fixedFee}
                min={0}
                max={9999.99}
                onChange={(v) => onChange({ payment_fixed_fee: v })}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="financing-fee-iva" className="text-xs">
              IVA sobre comisiones
            </Label>
            <div className="flex items-center gap-2">
              <DecimalInput
                id="financing-fee-iva"
                value={cfg.payment_fee_iva}
                min={0}
                max={50}
                onChange={(v) => onChange({ payment_fee_iva: v })}
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="financing-msi-min" className="text-xs">
              Compra mínima MSI
            </Label>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">$</span>
              <DecimalInput
                id="financing-msi-min"
                value={cfg.msi_min_amount}
                min={0}
                max={9_999_999.99}
                onChange={(v) => onChange({ msi_min_amount: v })}
              />
            </div>
          </div>

          <div className="flex flex-col justify-end">
            <div className="flex h-10 items-center justify-between rounded-lg border border-border px-3">
              <Label htmlFor="financing-msi-enabled" className="text-xs font-medium">
                MSI activos
              </Label>
              <Switch
                id="financing-msi-enabled"
                checked={cfg.msi_enabled}
                onCheckedChange={(v) => onChange({ msi_enabled: v })}
              />
            </div>
          </div>
        </div>

        {/* Referencia de tarifa contractual */}
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="financing-tariff-ref" className="text-xs">
              Referencia o nota de tarifa vigente (opcional, solo interno)
            </Label>
            <Input
              id="financing-tariff-ref"
              autoComplete="off"
              maxLength={240}
              placeholder={TARIFF_REFERENCE_PLACEHOLDER}
              value={formatTariffReferenceForInput(cfg.financing_tariff_reference)}
              onChange={(e) =>
                onChange({
                  financing_tariff_reference: sanitizeTariffReferenceOnChange(e.target.value),
                })
              }
              onBlur={() =>
                onChange({
                  financing_tariff_reference: normalizeTariffReferenceForStorage(
                    cfg.financing_tariff_reference,
                  ),
                })
              }
            />
          </div>
          {formattedUpdatedAt ? (
            <p className="text-xs text-muted-foreground sm:pb-2">
              Última actualización tarifaria: <strong>{formattedUpdatedAt}</strong>
            </p>
          ) : null}
        </div>

        {/* Resumen pago único (comisión adicional MSI = 0) */}
        <div className="rounded-lg border border-border bg-background/50 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div>
              <span className="font-medium">Pago con tarjeta o enlace en 1 exhibición</span>
              <span className="ml-2 text-xs text-muted-foreground">
                Comisión adicional MSI: 0.00%
                {fixedFee > 0 ? ` · Cuota fija: ${mxn.format(fixedFee)} + IVA` : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 tabular-nums">
              <span className="text-xs text-muted-foreground">
                Base:{" "}
                <strong className="text-foreground">{formatExactPercent(single.baseFeePct)}</strong>
              </span>
              <span className="text-xs text-muted-foreground">
                Antes de IVA:{" "}
                <strong className="text-foreground">
                  {formatExactPercent(single.totalBeforeIvaPct)}
                </strong>
              </span>
              <span className="text-xs text-muted-foreground">
                Total con IVA ({formatExactPercent(cfg.payment_fee_iva, 0)}):{" "}
                <strong
                  className={
                    single.totalWithIvaPct >= 100 ? "text-destructive" : "text-primary"
                  }
                >
                  {formatExactPercent(single.totalWithIvaPct)}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {validationErrors.length > 0 ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-xs text-destructive"
          >
            <p className="font-semibold">Revisa las comisiones antes de guardar:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {validationErrors.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Comisiones adicionales por plazo */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Comisiones adicionales por plazo (MSI)</h3>
              <p className="text-xs text-muted-foreground">
                {cfg.msi_enabled
                  ? `MSI activos a partir de ${mxn.format(cfg.msi_min_amount)} (sin recargos al cliente; sujeto a tarjetas participantes).`
                  : "Los meses sin intereses están desactivados globalmente. Tus porcentajes y selección por plazo se conservan guardados."}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-xs text-muted-foreground"
              onClick={() => setShowReferenceNote((v) => !v)}
            >
              <Info className="size-3.5" />
              Referencia informativa
              {showReferenceNote ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </div>

          {showReferenceNote ? (
            <div className="rounded-lg border border-border bg-background/60 p-3 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">
                Aviso sobre tarifas públicas de referencia y cumplimiento Profeco
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4">
                <li>
                  Las tarifas publicadas por proveedores son únicamente una{" "}
                  <strong>referencia general</strong> y nunca sobrescriben automáticamente los
                  porcentajes guardados por tu comercio. Confirma siempre las tasas reales en tu
                  contrato o panel vigente.
                </li>
                <li>
                  El precio mostrado al cliente en catálogo, ficha y carrito debe respetarse sin
                  recargos por pagar con tarjeta o enlace manual (criterio Profeco). Las comisiones
                  configuradas aquí son estrictamente internas para tu análisis de rentabilidad y
                  contabilidad de pedidos.
                </li>
              </ul>
            </div>
          ) : null}

          <div
            className="overflow-x-auto rounded-lg border border-border"
            tabIndex={0}
            aria-label="Tabla de comisiones adicionales por plazo MSI"
          >
            <table className="w-full min-w-[680px] text-sm">
              <thead className="border-b border-border bg-background/60 text-xs text-foreground/80">
                <tr>
                  <th className="px-3 py-2.5 text-left font-medium">Plazo</th>
                  <th className="px-3 py-2.5 text-center font-medium">Activo</th>
                  <th className="px-3 py-2.5 text-left font-medium">Comisión adicional MSI</th>
                  <th className="px-3 py-2.5 text-right font-medium">Comisión base</th>
                  <th className="px-3 py-2.5 text-right font-medium">Total antes de IVA</th>
                  <th className="px-3 py-2.5 text-right font-medium">Total con IVA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => {
                  const muted = !cfg.msi_enabled || !row.enabled;
                  const invalidTotal = row.totalWithIvaPct >= 100;
                  return (
                    <tr
                      key={row.months}
                      className={
                        invalidTotal
                          ? "bg-destructive/10"
                          : muted
                            ? "bg-background/20 text-muted-foreground"
                            : ""
                      }
                    >
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap">
                        {row.months} MSI
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div className="flex justify-center">
                          <Switch
                            checked={row.enabled}
                            aria-label={`Activar ${row.months} MSI`}
                            onCheckedChange={(checked) => handleToggleTerm(row.months, checked)}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex w-36 items-center gap-1.5">
                          <DecimalInput
                            value={row.additionalMsiPct}
                            min={0}
                            max={99.9999}
                            ariaLabel={`Comisión adicional ${row.months} MSI (%)`}
                            className="h-8 text-sm tabular-nums"
                            onChange={(v) => handleRateChange(row.key, v)}
                          />
                          <span className="text-xs text-muted-foreground">%</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                        {formatExactPercent(row.baseFeePct)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                        {formatExactPercent(row.totalBeforeIvaPct)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap ${
                          invalidTotal ? "text-destructive" : ""
                        }`}
                      >
                        {formatExactPercent(row.totalWithIvaPct)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Tarifas diferenciadas opcionales por canal (terminal física vs enlace manual) */}
        <div className="rounded-lg border border-border bg-background/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">
                Tarifas diferenciadas por canal de cobro (opcional)
              </h3>
              <p className="text-xs text-muted-foreground">
                Si tu proveedor cobra tasas distintas entre terminal física y enlace de pago manual,
                puedes activarlas aquí. Si se dejan desactivadas, ambos canales usan la tarifa
                general anterior sin duplicar comisiones.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowChannelOverrides((v) => !v)}
            >
              {showChannelOverrides ? "Ocultar canales" : "Configurar por canal"}
              {showChannelOverrides ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </div>

          {showChannelOverrides ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {PAYMENT_COMMISSION_CHANNELS.map((channel) => {
                const override = channelRates[channel];
                const isCustom = Boolean(override);
                return (
                  <div
                    key={channel}
                    className="space-y-3 rounded-lg border border-border bg-surface p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          {PAYMENT_COMMISSION_CHANNEL_LABELS[channel]}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {isCustom
                            ? "Usando tarifa específica para este canal."
                            : "Heredando la tarifa general vigente."}
                        </p>
                      </div>
                      <Switch
                        checked={isCustom}
                        aria-label={`Personalizar tarifa para ${PAYMENT_COMMISSION_CHANNEL_LABELS[channel]}`}
                        onCheckedChange={(checked) => toggleChannelOverride(channel, checked)}
                      />
                    </div>

                    {isCustom && override ? (
                      <div className="space-y-3 border-t border-border pt-3">
                        <div className="grid grid-cols-3 gap-2">
                          <div className="space-y-1">
                            <Label className="text-[11px]">Base (%)</Label>
                            <DecimalInput
                              value={override.payment_fee ?? cfg.payment_fee}
                              min={0}
                              max={50}
                              className="h-8 text-xs tabular-nums"
                              onChange={(v) => patchChannelOverride(channel, { payment_fee: v })}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[11px]">Fija (MXN)</Label>
                            <DecimalInput
                              value={override.payment_fixed_fee ?? fixedFee}
                              min={0}
                              max={9999.99}
                              className="h-8 text-xs tabular-nums"
                              onChange={(v) =>
                                patchChannelOverride(channel, { payment_fixed_fee: v })
                              }
                            />
                          </div>
                          <div className="flex items-end pb-1.5 text-[11px] text-muted-foreground">
                            IVA aplicado: {formatExactPercent(cfg.payment_fee_iva)} (tasa general)
                          </div>
                        </div>

                        <div className="space-y-1">
                          <p className="text-[11px] font-medium text-muted-foreground">
                            Sobretasa adicional MSI en este canal (%)
                          </p>
                          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                            {FINANCING_MSI_MONTHS.map((m) => {
                              const key = String(m) as FinancingMsiMonthKey;
                              const val = override.msi_rates?.[key] ?? safeRates[key];
                              return (
                                <div key={m} className="space-y-0.5">
                                  <Label className="text-[11px] text-muted-foreground">
                                    {m} MSI
                                  </Label>
                                  <DecimalInput
                                    value={val}
                                    min={0}
                                    max={99.9999}
                                    className="h-8 text-xs tabular-nums"
                                    onChange={(v) => patchChannelMsiRate(channel, key, v)}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Absorción de comisiones por modalidad (9 modalidades configurables + candado normativo) */}
        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">
                Absorción de comisiones por modalidad (9 modalidades)
              </h3>
              <p className="text-xs text-muted-foreground">
                Define de forma independiente el canal, comisiones, cuota fija, IVA, monto mínimo y
                quién absorbe la comisión en tarjeta de débito, tarjeta de crédito, enlace manual y
                los 6 plazos MSI. Efectivo y transferencia jamás llevan comisión.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              onClick={syncAbsorptionFromGeneralTariffs}
            >
              <RefreshCw className="size-3.5" />
              Sincronizar tasas desde tarifa general
            </Button>
          </div>

          <div
            role="note"
            className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <Lock className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300" />
            <div className="space-y-1">
              <p className="font-semibold">
                Política pública vigente: Modo A (PC Forever absorbe 100% de las comisiones)
              </p>
              <p>
                Los Modos <strong>B (Cliente 100%)</strong> y <strong>C (Compartida)</strong>{" "}
                pueden guardarse y utilizarse en la{" "}
                <strong>calculadora de simulación administrativa</strong> para análisis de
                márgenes, pero su <strong>activación pública está bloqueada en servidor y BD</strong>{" "}
                mientras no exista una liberación contractual explícita. Ninguna referencia de texto
                ni la generación de enlaces manuales desbloquean recargos al cliente, y ninguna
                opción con cargo al cliente puede etiquetarse como «meses sin intereses».
              </p>
            </div>
          </div>

          <div
            className="overflow-x-auto rounded-lg border border-border"
            tabIndex={0}
            aria-label="Tabla de absorción de comisiones por modalidad"
          >
            <table className="w-full min-w-[1060px] text-xs">
              <thead className="border-b border-border bg-background/60 text-foreground/80">
                <tr>
                  <th className="px-2.5 py-2 text-left font-medium">Modalidad</th>
                  <th className="px-2 py-2 text-center font-medium">Activa</th>
                  <th className="px-2 py-2 text-left font-medium">Canal</th>
                  <th className="px-2 py-2 text-left font-medium">Base %</th>
                  <th className="px-2 py-2 text-left font-medium">Adic. MSI %</th>
                  <th className="px-2 py-2 text-left font-medium">Fija (MXN)</th>
                  <th className="px-2 py-2 text-left font-medium">IVA %</th>
                  <th className="px-2 py-2 text-left font-medium">Mínimo (MXN)</th>
                  <th className="px-2 py-2 text-left font-medium">Modo de absorción</th>
                  <th className="px-2 py-2 text-left font-medium">% Cliente</th>
                  <th className="px-2.5 py-2 text-left font-medium">Estado público</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {COMMISSION_ABSORPTION_MODALITIES.map((key) => {
                  const meta = COMMISSION_ABSORPTION_MODALITY_META[key];
                  const policy = absorptionPolicies[key];
                  const isMsi = meta.msiMonths !== null;
                  const publiclyAuthorized = isModalityPubliclyAuthorizedToPassCommission(policy);
                  const blockedForPublic =
                    policy.absorption_mode !== "pc_forever_100" && !publiclyAuthorized;

                  return (
                    <tr
                      key={key}
                      className={!policy.enabled ? "bg-background/30 text-muted-foreground" : ""}
                    >
                      <td className="px-2.5 py-2 font-medium whitespace-nowrap">{meta.label}</td>
                      <td className="px-2 py-2 text-center">
                        <div className="flex justify-center">
                          <Switch
                            checked={policy.enabled}
                            aria-label={`Activar modalidad ${meta.label}`}
                            onCheckedChange={(checked) =>
                              patchAbsorptionPolicy(key, { enabled: checked })
                            }
                          />
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        {meta.allowedChannels.length === 1 ? (
                          <span className="inline-flex h-8 w-36 items-center rounded-md border border-border/60 bg-background/40 px-2.5 text-xs text-muted-foreground">
                            {meta.allowedChannels[0] === "terminal_fisica"
                              ? "Terminal física"
                              : "Enlace manual"}
                          </span>
                        ) : (
                          <Select
                            value={policy.channel}
                            onValueChange={(v) =>
                              patchAbsorptionPolicy(key, { channel: v as PaymentCommissionChannel })
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-36 text-xs"
                              aria-label={`Canal de ${meta.label}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {meta.allowedChannels.map((ch) => (
                                <SelectItem key={ch} value={ch}>
                                  {ch === "terminal_fisica" ? "Terminal física" : "Enlace manual"}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <DecimalInput
                          value={policy.base_fee_pct}
                          min={0}
                          max={50}
                          ariaLabel={`Comisión base ${meta.label} (%)`}
                          className="h-8 w-20 text-xs tabular-nums"
                          onChange={(v) => patchAbsorptionPolicy(key, { base_fee_pct: v })}
                        />
                      </td>
                      <td className="px-2 py-2">
                        {isMsi ? (
                          <DecimalInput
                            value={policy.additional_msi_pct}
                            min={0}
                            max={99.9999}
                            ariaLabel={`Sobretasa MSI ${meta.label} (%)`}
                            className="h-8 w-20 text-xs tabular-nums"
                            onChange={(v) => patchAbsorptionPolicy(key, { additional_msi_pct: v })}
                          />
                        ) : (
                          <span className="text-muted-foreground">0.00%</span>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <DecimalInput
                          value={policy.fixed_fee_mxn}
                          min={0}
                          max={9999.99}
                          ariaLabel={`Comisión fija ${meta.label} (MXN)`}
                          className="h-8 w-20 text-xs tabular-nums"
                          onChange={(v) => patchAbsorptionPolicy(key, { fixed_fee_mxn: v })}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <DecimalInput
                          value={policy.iva_pct}
                          min={0}
                          max={50}
                          ariaLabel={`IVA comisión ${meta.label} (%)`}
                          className="h-8 w-16 text-xs tabular-nums"
                          onChange={(v) => patchAbsorptionPolicy(key, { iva_pct: v })}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <DecimalInput
                          value={policy.min_amount}
                          min={0}
                          max={9_999_999.99}
                          ariaLabel={`Monto mínimo ${meta.label} (MXN)`}
                          className="h-8 w-24 text-xs tabular-nums"
                          onChange={(v) => patchAbsorptionPolicy(key, { min_amount: v })}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Select
                          value={policy.absorption_mode}
                          onValueChange={(v) =>
                            patchAbsorptionPolicy(key, {
                              absorption_mode: v as CommissionAbsorptionMode,
                            })
                          }
                        >
                          <SelectTrigger
                            className="h-8 w-44 text-xs"
                            aria-label={`Modo de absorción ${meta.label}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {COMMISSION_ABSORPTION_MODES.map((mode) => (
                              <SelectItem key={mode} value={mode}>
                                {COMMISSION_ABSORPTION_MODE_LABELS[mode]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="px-2 py-2">
                        {policy.absorption_mode === "shared" ? (
                          <DecimalInput
                            value={policy.customer_share_pct}
                            min={0.01}
                            max={99.99}
                            ariaLabel={`Porcentaje absorbido por cliente ${meta.label}`}
                            className="h-8 w-20 text-xs tabular-nums"
                            onChange={(v) => patchAbsorptionPolicy(key, { customer_share_pct: v })}
                          />
                        ) : (
                          <span className="text-muted-foreground">
                            {policy.absorption_mode === "customer_100" ? "100%" : "0%"}
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        {policy.absorption_mode === "pc_forever_100" ? (
                          <Badge
                            variant="outline"
                            className="border-emerald-300 bg-emerald-50 text-[10px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200"
                          >
                            Público: Modo A (0% recargo)
                          </Badge>
                        ) : blockedForPublic ? (
                          <Badge
                            variant="outline"
                            className="border-amber-300 bg-amber-50 text-[10px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
                          >
                            <Lock className="mr-1 size-3" />
                            Solo simulación (bloqueado)
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            Autorizado ({policy.compliance_reference})
                          </Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Formas de pago visibles en tienda pública (8 modalidades autorizadas) */}
        <div className="space-y-3 border-t border-border pt-4">
          <div>
            <h3 className="text-sm font-semibold">
              Formas de pago habilitadas en tienda pública
            </h3>
            <p className="text-xs text-muted-foreground">
              Controla qué modalidades se muestran en la ficha de producto y en el carrito por
              WhatsApp. Debe permanecer al menos una forma de pago activa.
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {PUBLIC_PAYMENT_METHOD_CATALOG.map((method) => {
              const active = enabledPaymentMethods.includes(method.id);
              const isLast = active && enabledPaymentMethods.length <= 1;
              return (
                <div
                  key={method.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background/40 p-3"
                >
                  <div className="space-y-0.5">
                    <Label
                      htmlFor={`pay-method-${method.id}`}
                      className="text-xs font-medium leading-tight"
                    >
                      {method.label}
                    </Label>
                    <p className="text-[11px] text-muted-foreground">{method.hint}</p>
                  </div>
                  <Switch
                    id={`pay-method-${method.id}`}
                    checked={active}
                    disabled={isLast}
                    onCheckedChange={(checked) => handleTogglePaymentMethod(method.id, checked)}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* Apartado informativo (WhatsApp, sin automatización ni reserva de stock) */}
        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Apartado informativo por WhatsApp</h3>
              <p className="text-xs text-muted-foreground">
                Modalidad exclusivamente informativa: nunca crea abonos automáticos, calendarios ni
                reserva inventario automáticamente.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="layaway-enabled" className="text-xs">
                Mostrar información de apartado
              </Label>
              <Switch
                id="layaway-enabled"
                checked={layawayEnabled}
                onCheckedChange={(v) => onChange({ layaway_enabled: v })}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="layaway-info-text" className="text-xs">
              Texto informativo mostrado al cliente (10 a 600 caracteres)
            </Label>
            <Textarea
              id="layaway-info-text"
              rows={2}
              maxLength={600}
              value={layawayInfoText}
              onChange={(e) => onChange({ layaway_info_text: e.target.value })}
              placeholder={DEFAULT_LAYAWAY_INFO_TEXT}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
