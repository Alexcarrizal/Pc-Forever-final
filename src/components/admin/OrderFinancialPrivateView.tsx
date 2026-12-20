import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  Lock,
  ShieldAlert,
  Wrench,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  ADMIN_VALUE_UNAVAILABLE_LABEL,
  buildPrivateOrderFinancialSummary,
  formatAdminDeductionMoney,
  formatAdminMoneyOrUnavailable,
  formatAdminPercentOrUnavailable,
  type OrderProtectionReadinessState,
  type PrivateAssemblyLineFinancialView,
} from "@/lib/admin-order-ui";
import { ASSEMBLY_PROFIT_DISCLAIMER } from "@/lib/assembly-financial-breakdown";
import { formatCurrencyMXN } from "@/lib/financing-public";
import { computeCostWithoutIva } from "@/lib/numeric-precision";
import {
  LEGACY_ASSEMBLY_NULL_QUOTE_LABEL,
  LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  LEGACY_COMMISSION_UNAVAILABLE_LABEL,
  LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL,
  LEGACY_NET_UNAVAILABLE_LABEL,
  RECONSTRUCTED_SNAPSHOT_BADGE_LABEL,
} from "@/lib/order-legacy-compatibility";
import {
  ORDER_PAYMENT_CHANNEL_LABELS,
  ORDER_PAYMENT_METHOD_LABELS,
} from "@/lib/order-state";
import type { AdminOrderDetailRecord, OrderLineItemRecord } from "@/lib/orders.shared";
import { cn } from "@/lib/utils";

interface OrderFinancialPrivateViewProps {
  detail: AdminOrderDetailRecord;
  protectionStatus: OrderProtectionReadinessState;
  onOpenReconstructLine?: ((item: OrderLineItemRecord) => void) | undefined;
}

function MetricCell({
  label,
  value,
  subtext,
  tone = "default",
}: {
  label: string;
  value: string;
  subtext?: string | undefined;
  tone?: "default" | "positive" | "negative" | "muted" | "warning" | undefined;
}) {
  const isUnavailable = value === ADMIN_VALUE_UNAVAILABLE_LABEL;
  const valueClass = isUnavailable
    ? "text-muted-foreground italic"
    : tone === "positive"
      ? "text-emerald-700 dark:text-emerald-400"
      : tone === "negative"
        ? "text-destructive"
        : tone === "warning"
          ? "text-amber-900 dark:text-amber-200"
          : tone === "muted"
            ? "text-muted-foreground"
            : "text-foreground";

  return (
    <div className="rounded-md border border-border bg-background/70 px-3 py-2.5">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className={cn("mt-0.5 text-sm font-semibold tabular-nums", valueClass)}>{value}</div>
      {subtext ? (
        <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{subtext}</div>
      ) : null}
    </div>
  );
}

function AssemblyLineFinanceCard({
  line,
  orderItem,
  onOpenReconstructLine,
}: {
  line: PrivateAssemblyLineFinancialView;
  orderItem: OrderLineItemRecord | undefined;
  onOpenReconstructLine?: ((item: OrderLineItemRecord) => void) | undefined;
}) {
  const [showComponents, setShowComponents] = useState(false);

  return (
    <div className="rounded-lg border border-border bg-background/80 p-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/70 pb-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{line.orderItemName}</span>
            {line.snapshot ? (
              <span className="font-mono text-xs text-muted-foreground">
                {line.snapshot.quote_folio} · v{line.snapshot.version_number ?? 1}
              </span>
            ) : null}
            {line.recordOrigin === "reconstructed" ? (
              <span className="rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-900 dark:border-sky-500/40 dark:bg-sky-950/40 dark:text-sky-200">
                {RECONSTRUCTED_SNAPSHOT_BADGE_LABEL}
              </span>
            ) : line.hasSnapshot ? (
              <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200">
                Snapshot original
              </span>
            ) : (
              <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
                Sin snapshot histórico
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            Cantidad: {line.lineQty} · Precio unitario pactado: {formatCurrencyMXN(line.agreedUnitPrice)}
            {line.lineDiscountAmount > 0
              ? ` · Descuento línea: ${formatAdminDeductionMoney(line.lineDiscountAmount)}`
              : ""}
            {line.lineOriginalQuotedTotal != null
              ? ` · Cotizado original: ${formatCurrencyMXN(line.lineOriginalQuotedTotal)}`
              : ""}
          </p>
          {line.evidenceReference ? (
            <p className="mt-1 text-[11px] text-sky-900 dark:text-sky-200">
              Evidencia verificable: {line.evidenceReference}
            </p>
          ) : null}
        </div>

        {!line.hasSnapshot && orderItem && onOpenReconstructLine ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenReconstructLine(orderItem)}
            className="shrink-0 gap-1.5 text-xs"
          >
            <Wrench className="size-3.5" aria-hidden="true" />
            Preparar reconstrucción histórica
          </Button>
        ) : null}
      </div>

      {!line.hasSnapshot ? (
        <div
          role="note"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100 space-y-1.5"
        >
          <p className="font-medium">{LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}</p>
          {line.isLegacyNullQuoteId ? (
            <p className="text-[11px]">{LEGACY_ASSEMBLY_NULL_QUOTE_LABEL}</p>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 pt-1 text-[11px]">
            <div>
              <span className="text-muted-foreground">Costo histórico: </span>
              <span className="font-medium italic">{ADMIN_VALUE_UNAVAILABLE_LABEL}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Utilidad bruta histórica: </span>
              <span className="font-medium italic">{ADMIN_VALUE_UNAVAILABLE_LABEL}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Margen histórico: </span>
              <span className="font-medium italic">{ADMIN_VALUE_UNAVAILABLE_LABEL}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Ganancia sobre costo: </span>
              <span className="font-medium italic">{ADMIN_VALUE_UNAVAILABLE_LABEL}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Importe pactado: </span>
              <span className="font-semibold tabular-nums">{formatCurrencyMXN(line.lineAgreedTotal)}</span>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <MetricCell
              label="Costo sin IVA"
              value={formatAdminMoneyOrUnavailable(line.lineCostWithoutIva)}
              subtext={
                line.lineCostIvaAmount != null
                  ? `IVA (16%): ${formatCurrencyMXN(line.lineCostIvaAmount)}`
                  : undefined
              }
            />
            <MetricCell
              label="Costo con IVA"
              value={formatAdminMoneyOrUnavailable(line.lineCostWithIva)}
              subtext={
                line.unitCostWithIva != null
                  ? `Unitario: ${formatCurrencyMXN(line.unitCostWithIva)}`
                  : undefined
              }
            />
            <MetricCell
              label="Importe acordado"
              value={formatCurrencyMXN(line.lineAgreedTotal)}
              subtext={
                line.allocatedOrderDiscountAmount > 0
                  ? `Tras desc. global: ${formatCurrencyMXN(line.effectiveAgreedAfterOrderDiscount)}`
                  : "Precio neto de línea"
              }
            />
            <MetricCell
              label="Utilidad bruta"
              value={formatAdminMoneyOrUnavailable(line.grossProfit)}
              tone={
                line.grossProfit == null
                  ? "muted"
                  : line.grossProfit < 0
                    ? "negative"
                    : "positive"
              }
              subtext="Antes de comisión"
            />
            <MetricCell
              label="Margen sobre venta"
              value={formatAdminPercentOrUnavailable(line.grossMarginPct)}
              tone={
                line.grossMarginPct == null
                  ? "muted"
                  : line.grossMarginPct < 0
                    ? "negative"
                    : "default"
              }
              subtext="(Venta - Costo) / Venta"
            />
            <MetricCell
              label="Ganancia sobre costo"
              value={formatAdminPercentOrUnavailable(line.markupOnCostPct)}
              tone={
                line.markupOnCostPct == null
                  ? "muted"
                  : line.markupOnCostPct < 0
                    ? "negative"
                    : "default"
              }
              subtext="(Venta - Costo) / Costo"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-surface px-3 py-2 text-xs">
            <div className="space-y-0.5">
              <div className="text-muted-foreground">
                {line.profitAfterCommissionLabel}
                {line.allocatedCommissionAmount != null
                  ? ` (comisión asignada: ${formatCurrencyMXN(line.allocatedCommissionAmount)}${line.commissionAllocationPct != null ? ` · ${line.commissionAllocationPct.toFixed(1)}%` : ""})`
                  : ""}
              </div>
              {line.hasOrderLevelDiscount && line.allocatedOrderDiscountAmount > 0 ? (
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  Tras descuento global asignado ({formatAdminDeductionMoney(line.allocatedOrderDiscountAmount)}):{" "}
                  <span
                    className={cn(
                      "font-semibold",
                      (line.profitAfterOrderDiscountAndCommission ?? 0) < 0
                        ? "text-destructive"
                        : "text-foreground",
                    )}
                  >
                    {formatAdminMoneyOrUnavailable(line.profitAfterOrderDiscountAndCommission)}
                  </span>
                </div>
              ) : null}
            </div>
            <div
              className={cn(
                "text-sm font-semibold tabular-nums",
                line.profitAfterCommission == null
                  ? "text-muted-foreground italic"
                  : line.profitAfterCommission < 0
                    ? "text-destructive"
                    : "text-emerald-700 dark:text-emerald-400",
              )}
            >
              {formatAdminMoneyOrUnavailable(line.profitAfterCommission)}
            </div>
          </div>

          {line.snapshot && line.snapshot.components.length > 0 ? (
            <div>
              <button
                type="button"
                onClick={() => setShowComponents((v) => !v)}
                aria-expanded={showComponents}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
              >
                {showComponents ? (
                  <ChevronUp className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                )}
                {showComponents
                  ? `Ocultar componentes históricos (${line.snapshot.components.length})`
                  : `Ver componentes históricos capturados (${line.snapshot.components.length})`}
              </button>

              {showComponents ? (
                <div className="mt-2 overflow-x-auto rounded-md border border-border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-surface text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Categoría</th>
                        <th className="px-2.5 py-1.5 font-medium">Componente</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">Cant.</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">Sin IVA</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">Con IVA</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">Total línea</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {line.snapshot.components.map((comp) => {
                        const unitSplit = computeCostWithoutIva(Number(comp.unit_cost), 16);
                        return (
                          <tr key={comp.key}>
                            <td className="px-2.5 py-1.5 text-muted-foreground">{comp.slot}</td>
                            <td className="px-2.5 py-1.5">
                              <div className="font-medium text-foreground">{comp.name}</div>
                              {comp.sku ? (
                                <div className="font-mono text-[10px] text-muted-foreground">
                                  SKU: {comp.sku}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {comp.quantity}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                              {formatCurrencyMXN(unitSplit.costWithoutIva)}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {formatCurrencyMXN(Number(comp.unit_cost))}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-medium tabular-nums">
                              {formatCurrencyMXN(Number(comp.line_cost))}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export function OrderFinancialPrivateView({
  detail,
  protectionStatus,
  onOpenReconstructLine,
}: OrderFinancialPrivateViewProps) {
  const summary = useMemo(() => buildPrivateOrderFinancialSummary(detail), [detail]);
  const itemById = useMemo(
    () => new Map(detail.order_items.map((item) => [item.id, item])),
    [detail.order_items],
  );
  const acc = detail.accounting;

  const paymentMethodLabel =
    (ORDER_PAYMENT_METHOD_LABELS as Record<string, string>)[detail.payment_method] ??
    detail.payment_method;
  const paymentChannelLabel = acc?.payment_channel_snapshot
    ? ((ORDER_PAYMENT_CHANNEL_LABELS as Record<string, string>)[acc.payment_channel_snapshot] ??
      acc.payment_channel_snapshot)
    : ADMIN_VALUE_UNAVAILABLE_LABEL;

  return (
    <section
      aria-label="Resumen financiero privado administrativo"
      className="rounded-xl border border-border bg-surface p-4 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Lock className="size-4 text-primary shrink-0" aria-hidden="true" />
            <h4 className="font-display text-sm font-semibold tracking-tight text-foreground">
              Vista financiera privada (solo administración)
            </h4>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Costos históricos con y sin IVA, descuentos e ingreso neto. Nunca visible para clientes ni
            en documentos públicos.
          </p>
        </div>

        {!protectionStatus.isLoading && !protectionStatus.ready ? (
          <span className="inline-flex items-center gap-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
            <ShieldAlert className="size-3.5 text-amber-800 dark:text-amber-300" aria-hidden="true" />
            Protección v6 pendiente
          </span>
        ) : null}
      </div>

      {/* Avisos de compatibilidad histórica cuando faltan datos previos a Migración 08 */}
      {summary.legacyAssessment.isLegacyWithoutAccounting ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-semibold">{LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL}</p>
            <p>
              {LEGACY_COMMISSION_UNAVAILABLE_LABEL}. {LEGACY_NET_UNAVAILABLE_LABEL}. Los importes
              desconocidos se muestran como «{ADMIN_VALUE_UNAVAILABLE_LABEL}» y nunca como $0.00.
            </p>
          </div>
        </div>
      ) : null}

      {/* Bloque 1: Importes, descuentos e ingreso neto del pedido */}
      <div
        className={cn(
          "grid grid-cols-2 gap-2.5",
          (summary.estimatedCommissionAmount ?? 0) > 0
            ? "sm:grid-cols-3 lg:grid-cols-5"
            : "sm:grid-cols-4",
        )}
      >
        <MetricCell
          label="Precio original"
          value={formatCurrencyMXN(summary.originalOrderAmount)}
          subtext={
            summary.shippingCost == null
              ? "Envío pendiente por acordar"
              : summary.shippingCost > 0
                ? `Incluye envío: ${formatCurrencyMXN(summary.shippingCost)}`
                : "Sin cargo de envío"
          }
        />
        <MetricCell
          label="Descuentos totales"
          value={formatAdminDeductionMoney(summary.totalDiscounts)}
          tone={summary.totalDiscounts > 0 ? "warning" : "default"}
          subtext={`Líneas: ${formatCurrencyMXN(summary.lineDiscountsTotal)} · Global: ${formatCurrencyMXN(summary.orderLevelDiscount)}`}
        />
        <MetricCell
          label="Importe acordado"
          value={formatCurrencyMXN(summary.agreedOrderAmount)}
          subtext={paymentMethodLabel}
        />
        {(summary.estimatedCommissionAmount ?? 0) > 0 ? (
          <>
            <MetricCell
              label="Comisión estimada"
              value={formatAdminMoneyOrUnavailable(summary.estimatedCommissionAmount)}
              subtext={
                summary.estimatedCommissionPct != null
                  ? `Tasa: ${formatAdminPercentOrUnavailable(summary.estimatedCommissionPct, 2)} · ${paymentChannelLabel}`
                  : LEGACY_COMMISSION_UNAVAILABLE_LABEL
              }
            />
            <MetricCell
              label="Comisión real conciliada"
              value={summary.actualCommissionDisplay.commissionValueLabel}
              tone={summary.actualCommissionDisplay.status === "reconciled" ? "default" : "muted"}
              subtext={summary.actualCommissionDisplay.commissionSubtext}
            />
          </>
        ) : (
          <MetricCell
            label="Ingreso neto"
            value={formatAdminMoneyOrUnavailable(summary.estimatedNetRevenue)}
            tone={summary.estimatedNetRevenue != null ? "positive" : "muted"}
            subtext="Sin comisión por forma de pago"
          />
        )}
      </div>

      {/* Bloque 2: Ingreso neto y absorción de comisiones (solo si existe comisión en un pedido histórico) */}
      {(summary.estimatedCommissionAmount ?? 0) > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
          <MetricCell
            label="Ingreso neto estimado"
            value={formatAdminMoneyOrUnavailable(summary.estimatedNetRevenue)}
            tone={summary.estimatedNetRevenue != null ? "positive" : "muted"}
            subtext={
              summary.estimatedNetRevenue != null
                ? "Importe acordado menos comisión estimada"
                : LEGACY_NET_UNAVAILABLE_LABEL
            }
          />
          <MetricCell
            label="Ingreso neto real"
            value={summary.actualCommissionDisplay.netValueLabel}
            tone={summary.actualCommissionDisplay.status === "reconciled" ? "positive" : "muted"}
            subtext={summary.actualCommissionDisplay.netSubtext}
          />

          <div className="rounded-md border border-border bg-background/70 px-3 py-2.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Absorción de comisión
              </span>
              {summary.absorption ? (
                <span className="rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
                  {summary.absorption.codeLabel} · {summary.absorption.shortBadge}
                </span>
              ) : (
                <span className="text-[11px] italic text-muted-foreground">
                  {ADMIN_VALUE_UNAVAILABLE_LABEL}
                </span>
              )}
            </div>
            {summary.absorption ? (
              <>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-foreground">
                  <span>
                    PC Forever ({summary.absorption.merchantPct}%):{" "}
                    <strong>
                      {formatAdminMoneyOrUnavailable(summary.merchantAbsorbedCommissionAmount)}
                    </strong>
                  </span>
                  <span>
                    Cliente ({summary.absorption.customerPct}%):{" "}
                    <strong>
                      {formatAdminMoneyOrUnavailable(summary.customerAbsorbedCommissionAmount)}
                    </strong>
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {summary.absorption.publicPolicyNote}
                </p>
              </>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Registro histórico sin desglose de absorción de comisiones.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {/* Bloque 3: Desglose de ensambles o disponibilidad explícita de costo histórico */}
      {summary.assemblyLines.length > 0 ? (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Rentabilidad de ensambles ({summary.assemblyLines.length}{" "}
              {summary.assemblyLines.length === 1 ? "línea" : "líneas"})
            </h5>
            <span className="text-[11px] text-muted-foreground">
              Margen sobre venta ≠ Ganancia sobre costo (markup)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <MetricCell
              label={summary.assemblyCostWithIva == null ? "Costo histórico" : "Costo ensambles sin IVA"}
              value={formatAdminMoneyOrUnavailable(summary.assemblyCostWithoutIva)}
              subtext={
                summary.assemblyCostIvaAmount != null
                  ? `IVA (16%): ${formatCurrencyMXN(summary.assemblyCostIvaAmount)}`
                  : "Sin snapshot histórico verificable"
              }
            />
            <MetricCell
              label="Costo ensambles con IVA"
              value={formatAdminMoneyOrUnavailable(summary.assemblyCostWithIva)}
              subtext="Costo histórico congelado"
            />
            <MetricCell
              label={summary.assemblyGrossProfit == null ? "Utilidad bruta histórica" : "Utilidad bruta"}
              value={formatAdminMoneyOrUnavailable(summary.assemblyGrossProfit)}
              tone={
                summary.assemblyGrossProfit == null
                  ? "muted"
                  : summary.assemblyGrossProfit < 0
                    ? "negative"
                    : "positive"
              }
              subtext="Antes de comisión"
            />
            <MetricCell
              label={summary.assemblySaleMarginPct == null ? "Margen histórico" : "Margen sobre venta"}
              value={formatAdminPercentOrUnavailable(summary.assemblySaleMarginPct)}
              tone={
                summary.assemblySaleMarginPct == null
                  ? "muted"
                  : summary.assemblySaleMarginPct < 0
                    ? "negative"
                    : "default"
              }
              subtext="(Venta - Costo) / Venta"
            />
            <MetricCell
              label="Ganancia sobre costo"
              value={formatAdminPercentOrUnavailable(summary.assemblyMarkupOnCostPct)}
              tone={
                summary.assemblyMarkupOnCostPct == null
                  ? "muted"
                  : summary.assemblyMarkupOnCostPct < 0
                    ? "negative"
                    : "default"
              }
              subtext="(Venta - Costo) / Costo"
            />
            <MetricCell
              label="Utilidad operativa tras comisión"
              value={formatAdminMoneyOrUnavailable(summary.assemblyProfitAfterCommission)}
              tone={
                summary.assemblyProfitAfterCommission == null
                  ? "muted"
                  : summary.assemblyProfitAfterCommission < 0
                    ? "negative"
                    : "positive"
              }
              subtext="Referencia operativa (no contable final)"
            />
          </div>

          <div className="space-y-2.5">
            {summary.assemblyLines.map((line) => (
              <AssemblyLineFinanceCard
                key={line.orderItemId}
                line={line}
                orderItem={itemById.get(line.orderItemId)}
                onOpenReconstructLine={onOpenReconstructLine}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Costo y rentabilidad histórica
            </h5>
            <span className="text-[11px] text-muted-foreground">
              Sin sustitución por costos actuales del catálogo
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <MetricCell
              label="Costo histórico"
              value={summary.historicalCostView.historicalCostLabel}
              tone="muted"
              subtext="Sin costo histórico verificable"
            />
            <MetricCell
              label="Utilidad bruta histórica"
              value={summary.historicalCostView.historicalGrossProfitLabel}
              tone="muted"
              subtext="Requiere costo histórico verificable"
            />
            <MetricCell
              label="Margen histórico"
              value={summary.historicalCostView.historicalMarginLabel}
              tone="muted"
              subtext="(Venta - Costo) / Venta"
            />
            <MetricCell
              label="Ganancia sobre costo"
              value={summary.historicalCostView.historicalMarkupOnCostLabel}
              tone="muted"
              subtext="(Venta - Costo) / Costo"
            />
          </div>

          <p className="text-[11px] leading-snug text-muted-foreground">
            {summary.historicalCostView.explanation}
          </p>
        </div>
      )}

      {/* Aviso explícito obligatorio: utilidad después de comisión != utilidad neta contable final */}
      <div className="flex items-start gap-2 rounded-md border border-border/80 bg-background/60 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p>{summary.assemblyLines.length > 0 ? ASSEMBLY_PROFIT_DISCLAIMER : summary.orderProfitDisclaimer}</p>
      </div>
    </section>
  );
}
