import { useMemo, useState } from "react";
import { AlertTriangle, Lock, Plus, ShieldAlert, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  evaluateReconstructionUiGate,
  formatAdminPercentOrUnavailable,
  type OrderProtectionReadinessState,
} from "@/lib/admin-order-ui";
import { formatCurrencyMXN } from "@/lib/financing-public";
import { computeCostWithoutIva } from "@/lib/numeric-precision";
import {
  RECONSTRUCTED_SNAPSHOT_BADGE_LABEL,
  validateLegacyReconstructionAgainstOrderLine,
} from "@/lib/order-legacy-compatibility";
import { containsSensitiveCardData, type OrderLineItemRecord } from "@/lib/orders.shared";
import { cn } from "@/lib/utils";

interface DraftComponentRow {
  localId: string;
  slot: string;
  name: string;
  sku: string;
  quantity: string;
  unitCost: string;
}

interface LegacyAssemblyReconstructionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orderNumber: string;
  orderItem: OrderLineItemRecord | null;
  protectionStatus: OrderProtectionReadinessState;
}

function makeEmptyRow(index: number): DraftComponentRow {
  return {
    localId: `comp-${index}`,
    slot: index === 1 ? "CPU" : "Componente",
    name: "",
    sku: "",
    quantity: "1",
    unitCost: "",
  };
}

/**
 * Interfaz administrativa preparada para reconstrucción histórica verificable de
 * ensambles anteriores a Migración 08.
 *
 * IMPORTANTE: Durante la auditoría de Fase 3.5.4 la ejecución en servidor permanece
 * bloqueada de forma fail-closed (`evaluateReconstructionUiGate`). Ninguna reconstrucción
 * se presenta como snapshot original ni puede ejecutarse sin autorización expresa y RPC v6 verificado.
 */
export function LegacyAssemblyReconstructionDialog({
  open,
  onOpenChange,
  orderNumber,
  orderItem,
  protectionStatus,
}: LegacyAssemblyReconstructionDialogProps) {
  const [quoteFolio, setQuoteFolio] = useState("HIST-REC");
  const [quoteProjectName, setQuoteProjectName] = useState("");
  const [evidenceReference, setEvidenceReference] = useState("");
  const [reason, setReason] = useState("");
  const [confirmNotOriginal, setConfirmNotOriginal] = useState(false);
  const [rows, setRows] = useState<DraftComponentRow[]>([makeEmptyRow(1)]);

  const gate = useMemo(
    () => evaluateReconstructionUiGate(protectionStatus),
    [protectionStatus],
  );

  const parsedComponents = useMemo(() => {
    return rows
      .map((row, idx) => {
        const qty = Number.parseInt(row.quantity, 10);
        const unitCost = Number.parseFloat(row.unitCost);
        if (!row.name.trim() || !Number.isFinite(qty) || qty < 1 || !Number.isFinite(unitCost) || unitCost < 0) {
          return null;
        }
        return {
          key: `rec-${idx + 1}-${row.slot.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "item"}`,
          slot: row.slot.trim() || "Componente",
          product_id: null,
          name: row.name.trim(),
          sku: row.sku.trim() || null,
          quantity: qty,
          unit_cost: unitCost,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [rows]);

  const validation = useMemo<
    | { valid: true; computed: ReturnType<typeof validateLegacyReconstructionAgainstOrderLine> }
    | { valid: false; error: string }
    | null
  >(() => {
    if (!orderItem || parsedComponents.length === 0) return null;
    try {
      const computed = validateLegacyReconstructionAgainstOrderLine(
        {
          orderId: orderItem.order_id,
          orderItemId: orderItem.id,
          evidenceReference:
            evidenceReference.trim().length >= 10
              ? evidenceReference.trim()
              : "Evidencia pendiente de captura",
          reason: reason.trim().length >= 5 ? reason.trim() : "Motivo pendiente de captura",
          confirmReconstruction: true,
          components: parsedComponents,
          quoteFolio: quoteFolio.trim() || null,
          quoteProjectName: quoteProjectName.trim() || null,
          quotedGainPercent: 0,
          quotedUnitTotal: Number(orderItem.unit_price),
        },
        {
          id: orderItem.id,
          order_id: orderItem.order_id,
          item_type: orderItem.item_type,
          qty: orderItem.qty,
          unit_price: Number(orderItem.unit_price),
          discount_amount: Number(orderItem.discount_amount),
          line_total: Number(orderItem.line_total),
        },
      );
      return { valid: true, computed };
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Los componentes o importes históricos no son coherentes con la línea original.";
      return { valid: false, error: message };
    }
  }, [orderItem, parsedComponents, evidenceReference, reason, quoteFolio, quoteProjectName]);

  const costSplit = useMemo(() => {
    if (!validation || !validation.valid) return null;
    return computeCostWithoutIva(validation.computed.lineCostTotalWithIva, 16);
  }, [validation]);

  const hasCardDataWarning =
    containsSensitiveCardData(evidenceReference) || containsSensitiveCardData(reason);

  const evidenceValid = evidenceReference.trim().length >= 10 && evidenceReference.trim().length <= 500;
  const reasonValid = reason.trim().length >= 5 && reason.trim().length <= 400;

  const isFormValid = Boolean(
    orderItem &&
      quoteFolio.trim().length >= 2 &&
      parsedComponents.length > 0 &&
      validation?.valid &&
      evidenceValid &&
      reasonValid &&
      confirmNotOriginal &&
      !hasCardDataWarning,
  );

  const handleAddRow = () => {
    setRows((prev) => [...prev, makeEmptyRow(prev.length + 1)]);
  };

  const handleRemoveRow = (localId: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.localId !== localId)));
  };

  const handleUpdateRow = (localId: string, field: keyof DraftComponentRow, value: string) => {
    setRows((prev) => prev.map((r) => (r.localId === localId ? { ...r, [field]: value } : r)));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="font-display text-lg">
              Reconstrucción histórica de ensamble
            </DialogTitle>
            <span className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900 dark:border-sky-500/40 dark:bg-sky-950/40 dark:text-sky-200">
              {RECONSTRUCTED_SNAPSHOT_BADGE_LABEL}
            </span>
          </div>
          <DialogDescription>
            Pedido <span className="font-mono font-medium text-foreground">{orderNumber}</span> ·
            Herramienta administrativa para documentar costos históricos únicamente con evidencia
            verificable. Jamás sustituye ni sobrescribe un snapshot original.
          </DialogDescription>
        </DialogHeader>

        {/* Compuerta fail-closed de seguridad */}
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <ShieldAlert
            className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <div className="font-semibold">{gate.readinessLabel}</div>
            <p>{gate.blockedReason}</p>
          </div>
        </div>

        {/* Comparativa con la línea original del pedido */}
        {orderItem ? (
          <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
            <div className="text-xs font-semibold text-foreground">
              Línea original del pedido (inmutable · referencia de contraste)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
              <div>
                <div className="text-[11px] text-muted-foreground">Descripción</div>
                <div className="font-medium text-foreground">{orderItem.name}</div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Cantidad</div>
                <div className="font-semibold text-foreground">{orderItem.qty}</div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Precio unitario</div>
                <div className="font-semibold text-foreground">
                  {formatCurrencyMXN(Number(orderItem.unit_price))}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Importe pactado</div>
                <div className="font-semibold text-foreground">
                  {formatCurrencyMXN(Number(orderItem.line_total))}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Formulario de preparación y simulación de evidencia */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="rec-folio">Folio de referencia *</Label>
              <Input
                id="rec-folio"
                value={quoteFolio}
                onChange={(e) => setQuoteFolio(e.target.value)}
                placeholder="Ej. COT-2026-0012 o FACT-883"
                maxLength={60}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rec-project">Nombre del proyecto / ensamble</Label>
              <Input
                id="rec-project"
                value={quoteProjectName}
                onChange={(e) => setQuoteProjectName(e.target.value)}
                placeholder={orderItem?.name ?? "Ej. PC Workstation Ryzen 7"}
                maxLength={140}
              />
            </div>
          </div>

          {/* Tabla de componentes verificados por factura/comprobante */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs font-semibold">
                Componentes verificados en evidencia (costo unitario con IVA)
              </Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddRow}
                className="h-7 gap-1 text-xs"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                Agregar componente
              </Button>
            </div>

            <div className="space-y-2">
              {rows.map((row) => (
                <div
                  key={row.localId}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-md border border-border bg-background/70 p-2"
                >
                  <div className="sm:col-span-2">
                    <Input
                      aria-label="Categoría del componente"
                      value={row.slot}
                      onChange={(e) => handleUpdateRow(row.localId, "slot", e.target.value)}
                      placeholder="Slot (CPU)"
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <Input
                      aria-label="Nombre del componente"
                      value={row.name}
                      onChange={(e) => handleUpdateRow(row.localId, "name", e.target.value)}
                      placeholder="Nombre exacto según factura"
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Input
                      aria-label="Cantidad"
                      type="number"
                      min={1}
                      max={100}
                      value={row.quantity}
                      onChange={(e) => handleUpdateRow(row.localId, "quantity", e.target.value)}
                      placeholder="Cant."
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <Input
                      aria-label="Costo unitario con IVA"
                      type="number"
                      min={0}
                      step="0.01"
                      value={row.unitCost}
                      onChange={(e) => handleUpdateRow(row.localId, "unitCost", e.target.value)}
                      placeholder="Costo c/IVA MXN"
                      className="h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div className="sm:col-span-1 flex items-center justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => handleRemoveRow(row.localId)}
                      disabled={rows.length <= 1}
                      aria-label="Quitar componente"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Vista previa calculada frente a la línea original */}
          {validation && validation.valid && costSplit ? (
            <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
              <div className="text-xs font-semibold text-foreground">
                Vista previa financiera de reconstrucción (comparada contra la línea original)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs tabular-nums">
                <div>
                  <div className="text-[11px] text-muted-foreground">Costo sin IVA</div>
                  <div className="font-semibold text-foreground">
                    {formatCurrencyMXN(costSplit.costWithoutIva)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Costo con IVA</div>
                  <div className="font-semibold text-foreground">
                    {formatCurrencyMXN(validation.computed.lineCostTotalWithIva)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Utilidad bruta</div>
                  <div
                    className={cn(
                      "font-semibold",
                      validation.computed.lineGrossProfit < 0
                        ? "text-destructive"
                        : "text-emerald-700 dark:text-emerald-400",
                    )}
                  >
                    {formatCurrencyMXN(validation.computed.lineGrossProfit)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Margen sobre venta</div>
                  <div className="font-semibold text-foreground">
                    {formatAdminPercentOrUnavailable(validation.computed.lineGrossMarginPct)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Ganancia sobre costo</div>
                  <div className="font-semibold text-foreground">
                    {formatAdminPercentOrUnavailable(validation.computed.lineMarkupOnCostPct)}
                  </div>
                </div>
              </div>
            </div>
          ) : validation && !validation.valid ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              {validation.error}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="rec-evidence">
              Referencia de evidencia verificable * (10–500 caracteres)
            </Label>
            <Textarea
              id="rec-evidence"
              value={evidenceReference}
              onChange={(e) => setEvidenceReference(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Ej. Factura proveedor CVA #F-98231 del 14/10/2025 + PDF cotización firmada por el cliente."
            />
            <p className="text-[11px] text-muted-foreground">
              Incluye folio de factura, comprobante de compra o PDF histórico verificable. Nunca
              uses costos vigentes actuales ni datos de tarjeta.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rec-reason">Motivo administrativo * (5–400 caracteres)</Label>
            <Input
              id="rec-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={400}
              placeholder="Ej. Registro de evidencia histórica anterior a Migración 08."
            />
          </div>

          {hasCardDataWarning ? (
            <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              No captures números de tarjeta ni códigos CVV/CVC en la evidencia o el motivo.
            </div>
          ) : null}

          <div className="flex items-start gap-3 rounded-md border border-border bg-surface p-3">
            <Switch
              id="rec-confirm-not-original"
              checked={confirmNotOriginal}
              onCheckedChange={setConfirmNotOriginal}
            />
            <Label
              htmlFor="rec-confirm-not-original"
              className="cursor-pointer text-xs leading-relaxed font-normal"
            >
              Confirmo expresamente que los costos provienen de evidencia verificable y reconozco
              que este registro quedará marcado permanentemente como{" "}
              <strong>«{RECONSTRUCTED_SNAPSHOT_BADGE_LABEL}»</strong>, sin sustituir un snapshot
              original.
            </Label>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cerrar
          </Button>
          <Button
            type="button"
            disabled={!gate.canExecute || !isFormValid}
            className="gap-1.5"
            title={!gate.canExecute ? gate.blockedReason : undefined}
          >
            <Lock className="size-3.5" aria-hidden="true" />
            {gate.canExecute
              ? "Registrar reconstrucción verificada"
              : "Ejecución bloqueada (auditoría)"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
