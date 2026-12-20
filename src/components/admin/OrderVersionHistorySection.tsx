import { useMemo, useState } from "react";
import { ArrowRight, GitCompare, History, Lock, ShieldCheck } from "lucide-react";

import {
  buildAccountingVersionTimeline,
  buildAssemblyVersionTimeline,
  compareAccountingHistoryVersions,
  compareAssemblySnapshotVersions,
  formatAdminMoneyOrUnavailable,
  formatAdminPercentOrUnavailable,
  formatAdminSignedMoneyOrUnavailable,
  type AccountingVersionView,
  type AssemblyHistoryVersionView,
  type AssemblyLineHistoryGroup,
  type VersionStatusTag,
} from "@/lib/admin-order-ui";
import { formatCurrencyMXN } from "@/lib/financing-public";
import { LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL } from "@/lib/order-legacy-compatibility";
import type { AdminOrderDetailRecord } from "@/lib/orders.shared";
import { cn } from "@/lib/utils";

interface OrderVersionHistorySectionProps {
  detail: AdminOrderDetailRecord;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("es-MX", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

function StatusTagChip({ tag }: { tag: VersionStatusTag }) {
  const toneClass =
    tag.kind === "vigente"
      ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200"
      : tag.kind === "original"
        ? "border-border bg-surface text-foreground"
        : tag.kind === "reconstruido"
          ? "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-500/40 dark:bg-sky-950/40 dark:text-sky-200"
          : tag.kind === "retirado" || tag.kind === "convertido"
            ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
            : "border-border bg-muted/60 text-muted-foreground";

  return (
    <span className={cn("rounded border px-1.5 py-0.5 text-[10px] font-semibold", toneClass)}>
      {tag.label}
    </span>
  );
}

function AssemblyGroupVersionHistory({ group }: { group: AssemblyLineHistoryGroup }) {
  const [compareOpen, setCompareOpen] = useState(false);
  const [fromId, setFromId] = useState<string>(() =>
    group.versions.length >= 2 ? group.versions[1]!.id : (group.versions[0]?.id ?? ""),
  );
  const [toId, setToId] = useState<string>(() => group.versions[0]?.id ?? "");

  const fromVersion: AssemblyHistoryVersionView | undefined =
    group.versions.find((v) => v.id === fromId) ?? group.versions[group.versions.length - 1];
  const toVersion: AssemblyHistoryVersionView | undefined =
    group.versions.find((v) => v.id === toId) ?? group.versions[0];

  const comparison = useMemo(() => {
    if (!compareOpen || !fromVersion || !toVersion) return null;
    return compareAssemblySnapshotVersions(fromVersion, toVersion);
  }, [compareOpen, fromVersion, toVersion]);

  return (
    <div className="rounded-lg border border-border bg-background/80 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{group.displayName}</span>
            <span className="font-mono text-xs text-muted-foreground">{group.quoteFolio}</span>
            <StatusTagChip tag={group.lineOutcomeTag} />
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {group.versions.length} {group.versions.length === 1 ? "versión inmutable" : "versiones inmutables"}
            {group.lifecycleEvents.length > 0
              ? ` · ${group.lifecycleEvents.length} evento(s) de ciclo de vida`
              : ""}
          </p>
        </div>

        {group.versions.length >= 2 ? (
          <button
            type="button"
            onClick={() => setCompareOpen((v) => !v)}
            aria-expanded={compareOpen}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GitCompare className="size-3.5 text-primary" aria-hidden="true" />
            {compareOpen ? "Ocultar comparador" : "Comparar versiones"}
          </button>
        ) : null}
      </div>

      {/* Comparador de versiones de solo lectura */}
      {compareOpen && comparison && fromVersion && toVersion ? (
        <div className="rounded-md border border-primary/30 bg-surface p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Lock className="size-3.5 text-primary" aria-hidden="true" />
              Comparador de solo lectura (registros inmutables)
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Base:</span>
                <select
                  value={fromVersion.id}
                  onChange={(e) => setFromId(e.target.value)}
                  className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                >
                  {group.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} · {v.quoteFolio}
                    </option>
                  ))}
                </select>
              </label>
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <label className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Comparar con:</span>
                <select
                  value={toVersion.id}
                  onChange={(e) => setToId(e.target.value)}
                  className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                >
                  {group.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} · {v.quoteFolio}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto rounded border border-border bg-background">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-surface text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-1.5 font-medium">Concepto</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">
                    v{fromVersion.versionNumber} (anterior)
                  </th>
                  <th className="px-2.5 py-1.5 text-right font-medium">
                    v{toVersion.versionNumber} (nueva)
                  </th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Diferencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {comparison.fieldDiffs.map((diff) => (
                  <tr
                    key={diff.key}
                    className={cn(
                      diff.changed && "bg-primary/5 font-medium",
                    )}
                  >
                    <td className="px-2.5 py-1.5 text-foreground">{diff.label}</td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                      {diff.beforeDisplay}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-foreground">
                      {diff.afterDisplay}
                    </td>
                    <td
                      className={cn(
                        "px-2.5 py-1.5 text-right tabular-nums",
                        !diff.changed
                          ? "text-muted-foreground"
                          : diff.direction === "up"
                            ? "text-emerald-700 dark:text-emerald-400"
                            : diff.direction === "down"
                              ? "text-destructive"
                              : "text-foreground",
                      )}
                    >
                      {diff.deltaDisplay ?? (diff.changed ? "Modificado" : "Sin cambio")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {comparison.componentDiffs.some((c) => c.status !== "unchanged") ? (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-foreground">
                Cambios en componentes del ensamble
              </div>
              <div className="overflow-x-auto rounded border border-border bg-background">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-surface text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-2.5 py-1.5 font-medium">Estado</th>
                      <th className="px-2.5 py-1.5 font-medium">Componente</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Antes</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Después</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Delta costo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {comparison.componentDiffs
                      .filter((c) => c.status !== "unchanged")
                      .map((c) => (
                        <tr key={c.key}>
                          <td className="px-2.5 py-1.5">
                            <span
                              className={cn(
                                "rounded border px-1.5 py-0.5 text-[10px] font-semibold",
                                c.status === "added"
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200"
                                  : c.status === "removed"
                                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                                    : "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100",
                              )}
                            >
                              {c.status === "added"
                                ? "Agregado"
                                : c.status === "removed"
                                  ? "Retirado"
                                  : "Modificado"}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5">
                            <span className="text-muted-foreground">{c.slot}: </span>
                            <span className="font-medium text-foreground">{c.name}</span>
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                            {c.beforeLineCost != null
                              ? `${c.beforeQty} × ${formatCurrencyMXN(c.beforeUnitCost ?? 0)}`
                              : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-foreground">
                            {c.afterLineCost != null
                              ? `${c.afterQty} × ${formatCurrencyMXN(c.afterUnitCost ?? 0)}`
                              : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-medium tabular-nums">
                            {formatAdminSignedMoneyOrUnavailable(c.lineCostDelta)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Los componentes base son idénticos entre las versiones seleccionadas.
            </p>
          )}
        </div>
      ) : null}

      {/* Lista cronológica de versiones inmutables */}
      <ol className="space-y-2">
        {group.versions.map((ver) => (
          <li
            key={ver.id}
            className={cn(
              "rounded-md border p-3 text-xs space-y-2",
              ver.isCurrentPointer
                ? "border-emerald-300/80 bg-emerald-50/30 dark:border-emerald-500/30 dark:bg-emerald-950/15"
                : "border-border bg-surface/60",
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-semibold text-foreground">
                    v{ver.versionNumber}
                  </span>
                  <span className="font-medium text-foreground">{ver.eventLabel}</span>
                  {ver.tags.map((tag) => (
                    <StatusTagChip key={`${ver.id}-${tag.kind}`} tag={tag} />
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {formatDateTime(ver.capturedAt)} · Responsable: {ver.actorName}
                  {ver.actorEmail ? ` (${ver.actorEmail})` : ""}
                </p>
              </div>
              <span className="font-mono text-[11px] text-muted-foreground">
                Folio: {ver.quoteFolio}
              </span>
            </div>

            <div className="rounded bg-background/80 px-2.5 py-1.5 text-[11px] text-foreground">
              <span className="font-medium text-muted-foreground">Motivo: </span>
              {ver.changeReason}
              {ver.evidenceReference ? (
                <div className="mt-0.5 text-sky-900 dark:text-sky-200">
                  <span className="font-medium">Evidencia verificable: </span>
                  {ver.evidenceReference}
                </div>
              ) : null}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px] tabular-nums">
              <div>
                <div className="text-muted-foreground">Cantidad</div>
                <div className="font-semibold text-foreground">{ver.lineQty}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Costo sin / con IVA</div>
                <div className="font-semibold text-foreground">
                  {formatCurrencyMXN(ver.lineCostWithoutIva)} / {formatCurrencyMXN(ver.lineCostWithIva)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Importe pactado</div>
                <div className="font-semibold text-foreground">
                  {formatCurrencyMXN(ver.lineAgreedTotal)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Descuento línea</div>
                <div className="font-semibold text-foreground">
                  {formatCurrencyMXN(ver.lineDiscountAmount)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Utilidad bruta</div>
                <div
                  className={cn(
                    "font-semibold",
                    ver.lineGrossProfit < 0
                      ? "text-destructive"
                      : "text-emerald-700 dark:text-emerald-400",
                  )}
                >
                  {formatCurrencyMXN(ver.lineGrossProfit)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Margen / Ganancia</div>
                <div className="font-semibold text-foreground">
                  {formatAdminPercentOrUnavailable(ver.saleMarginPct)} /{" "}
                  {formatAdminPercentOrUnavailable(ver.markupOnCostPct)}
                </div>
              </div>
            </div>

            <div className="text-[11px] text-muted-foreground">
              Componentes registrados ({ver.components.length}):{" "}
              {ver.components
                .slice(0, 4)
                .map((c) => `${c.slot}: ${c.name} (×${c.quantity})`)
                .join(" · ")}
              {ver.components.length > 4 ? ` · +${ver.components.length - 4} más` : ""}
            </div>
          </li>
        ))}
      </ol>

      {/* Eventos de retiro o conversión que sobreviven a la eliminación de la línea */}
      {group.lifecycleEvents.some(
        (ev) => ev.eventType === "line_removed" || ev.eventType === "line_converted",
      ) ? (
        <div className="space-y-1.5 border-t border-border/70 pt-2">
          <div className="text-[11px] font-semibold text-muted-foreground">
            Eventos de retiro o conversión preservados
          </div>
          {group.lifecycleEvents
            .filter((ev) => ev.eventType === "line_removed" || ev.eventType === "line_converted")
            .map((ev) => (
              <div
                key={ev.id}
                className="rounded-md border border-amber-300 bg-amber-50/70 px-2.5 py-2 text-[11px] text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                  <span>
                    {ev.label}
                    {ev.fromItemType && ev.toItemType
                      ? ` (${ev.fromItemType} → ${ev.toItemType})`
                      : ""}
                  </span>
                  <span>
                    {formatDateTime(ev.createdAt)} · {ev.actorName}
                  </span>
                </div>
                <p className="mt-0.5">Motivo: {ev.reason}</p>
              </div>
            ))}
        </div>
      ) : null}
    </div>
  );
}

function AccountingHistoryBlock({ versions }: { versions: AccountingVersionView[] }) {
  const [compareOpen, setCompareOpen] = useState(false);
  const [fromId, setFromId] = useState<string>(() =>
    versions.length >= 2 ? versions[1]!.id : (versions[0]?.id ?? ""),
  );
  const [toId, setToId] = useState<string>(() => versions[0]?.id ?? "");

  const fromVersion = versions.find((v) => v.id === fromId) ?? versions[versions.length - 1];
  const toVersion = versions.find((v) => v.id === toId) ?? versions[0];

  const comparison = useMemo(() => {
    if (!compareOpen || !fromVersion || !toVersion) return null;
    return compareAccountingHistoryVersions(fromVersion, toVersion);
  }, [compareOpen, fromVersion, toVersion]);

  if (versions.length === 0) {
    return (
      <div className="rounded-md border border-border bg-background/70 p-3 text-xs text-muted-foreground">
        {LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-foreground">
          Versiones contables y de comisiones ({versions.length})
        </div>
        {versions.length >= 2 ? (
          <button
            type="button"
            onClick={() => setCompareOpen((v) => !v)}
            aria-expanded={compareOpen}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GitCompare className="size-3.5 text-primary" aria-hidden="true" />
            {compareOpen ? "Ocultar comparador contable" : "Comparar versiones contables"}
          </button>
        ) : null}
      </div>

      {compareOpen && comparison && fromVersion && toVersion ? (
        <div className="rounded-md border border-primary/30 bg-background p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <Lock className="size-3.5 text-primary" aria-hidden="true" />
              Comparación contable de solo lectura
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Versión contable base"
                value={fromVersion.id}
                onChange={(e) => setFromId(e.target.value)}
                className="rounded border border-border bg-surface px-2 py-1 text-xs text-foreground"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} · {v.eventLabel}
                  </option>
                ))}
              </select>
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <select
                aria-label="Versión contable a comparar"
                value={toVersion.id}
                onChange={(e) => setToId(e.target.value)}
                className="rounded border border-border bg-surface px-2 py-1 text-xs text-foreground"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} · {v.eventLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded border border-border">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-surface text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-2.5 py-1.5 font-medium">Condición financiera</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">
                    v{fromVersion.versionNumber}
                  </th>
                  <th className="px-2.5 py-1.5 text-right font-medium">
                    v{toVersion.versionNumber}
                  </th>
                  <th className="px-2.5 py-1.5 text-right font-medium">Diferencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {comparison.fieldDiffs.map((diff) => (
                  <tr key={diff.key} className={cn(diff.changed && "bg-primary/5 font-medium")}>
                    <td className="px-2.5 py-1.5 text-foreground">{diff.label}</td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                      {diff.beforeDisplay}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-foreground">
                      {diff.afterDisplay}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums">
                      {diff.deltaDisplay ?? (diff.changed ? "Modificado" : "Sin cambio")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <ol className="space-y-2">
        {versions.map((ver) => {
          const prevAmt = ver.previousSnapshot?.["agreed_final_amount"];
          const nextAmt = ver.newSnapshot?.["agreed_final_amount"];
          const prevComm = ver.previousSnapshot?.["internal_commission_amount"];
          const nextComm = ver.newSnapshot?.["internal_commission_amount"];
          const nextNet = ver.newSnapshot?.["estimated_net_amount"];

          return (
            <li
              key={ver.id}
              className={cn(
                "rounded-md border p-3 text-xs space-y-1.5",
                ver.isCurrent
                  ? "border-emerald-300/80 bg-emerald-50/30 dark:border-emerald-500/30 dark:bg-emerald-950/15"
                  : "border-border bg-background/70",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-semibold text-foreground">
                      v{ver.versionNumber}
                    </span>
                    <span className="font-medium text-foreground">{ver.eventLabel}</span>
                    {ver.tags.map((tag) => (
                      <StatusTagChip key={`${ver.id}-${tag.kind}`} tag={tag} />
                    ))}
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {formatDateTime(ver.createdAt)} · Responsable: {ver.actorName}
                    {ver.actorEmail ? ` (${ver.actorEmail})` : ""} · Política: {ver.ratePolicyLabel}
                  </p>
                </div>
              </div>

              <div className="rounded bg-surface px-2.5 py-1.5 text-[11px] text-foreground">
                <span className="font-medium text-muted-foreground">Motivo: </span>
                {ver.reason}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] tabular-nums">
                <div>
                  <span className="text-muted-foreground">Importe acordado: </span>
                  {prevAmt != null ? (
                    <>
                      <span className="text-muted-foreground line-through">
                        {formatAdminMoneyOrUnavailable(Number(prevAmt))}
                      </span>{" "}
                      →{" "}
                    </>
                  ) : null}
                  <span className="font-semibold text-foreground">
                    {formatAdminMoneyOrUnavailable(nextAmt != null ? Number(nextAmt) : null)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">Comisión estimada: </span>
                  {prevComm != null ? (
                    <>
                      <span className="text-muted-foreground line-through">
                        {formatAdminMoneyOrUnavailable(Number(prevComm))}
                      </span>{" "}
                      →{" "}
                    </>
                  ) : null}
                  <span className="font-semibold text-foreground">
                    {formatAdminMoneyOrUnavailable(nextComm != null ? Number(nextComm) : null)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">Ingreso neto estimado: </span>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatAdminMoneyOrUnavailable(nextNet != null ? Number(nextNet) : null)}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function OrderVersionHistorySection({ detail }: OrderVersionHistorySectionProps) {
  const assemblyGroups = useMemo(() => buildAssemblyVersionTimeline(detail), [detail]);
  const accountingVersions = useMemo(() => buildAccountingVersionTimeline(detail), [detail]);
  const [activeTab, setActiveTab] = useState<"assemblies" | "accounting">(() =>
    assemblyGroups.length > 0 ? "assemblies" : "accounting",
  );

  const totalAssemblyVersions = assemblyGroups.reduce((sum, g) => sum + g.versions.length, 0);

  return (
    <section
      aria-label="Historial visual inmutable de versiones"
      className="rounded-xl border border-border bg-surface p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div>
          <div className="flex items-center gap-2">
            <History className="size-4 text-primary shrink-0" aria-hidden="true" />
            <h4 className="font-display text-sm font-semibold tracking-tight text-foreground">
              Historial de versiones inmutables (solo lectura)
            </h4>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Cada cambio comercial o financiero conserva sus versiones anteriores sin sobrescribir ni
            eliminar evidencia histórica.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Categoría de historial"
          className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "assemblies"}
            onClick={() => setActiveTab("assemblies")}
            className={cn(
              "rounded px-2.5 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              activeTab === "assemblies"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Ensambles ({totalAssemblyVersions})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "accounting"}
            onClick={() => setActiveTab("accounting")}
            className={cn(
              "rounded px-2.5 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              activeTab === "accounting"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Contabilidad ({accountingVersions.length})
          </button>
        </div>
      </div>

      {activeTab === "assemblies" ? (
        assemblyGroups.length === 0 ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-background/70 p-3 text-xs text-muted-foreground">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>
              Este pedido no tiene versiones históricas de ensambles registradas (sin líneas de
              ensamble o pendiente de Migración 08).
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            {assemblyGroups.map((group) => (
              <AssemblyGroupVersionHistory key={group.lineIdentityId} group={group} />
            ))}
          </div>
        )
      ) : (
        <AccountingHistoryBlock versions={accountingVersions} />
      )}
    </section>
  );
}
