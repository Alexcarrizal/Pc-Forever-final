import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Edit3,
  History,
  Loader2,
  Package,
  PackageCheck,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Truck,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { LegacyAssemblyReconstructionDialog } from "@/components/admin/LegacyAssemblyReconstructionDialog";
import { ManualOrderDialog } from "@/components/admin/ManualOrderDialog";
import { OrderFinancialPrivateView } from "@/components/admin/OrderFinancialPrivateView";
import { OrderVersionHistorySection } from "@/components/admin/OrderVersionHistorySection";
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
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  COMMISSION_ABSORPTION_MODALITY_META,
  COMMISSION_ABSORPTION_MODE_LABELS,
  formatExactPercent,
  type CommissionAbsorptionModalityKey,
  type CommissionAbsorptionMode,
} from "@/lib/financing";
import {
  canCancelOrderStatus,
  isPendingEditableStatus,
  ORDER_EVENT_LABELS,
  ORDER_INVENTORY_MOVEMENT_LABELS,
  ORDER_ITEM_TYPE_LABELS,
  ORDER_PAYMENT_CHANNEL_LABELS,
  ORDER_PAYMENT_METHOD_LABELS,
  ORDER_SALES_CHANNEL_LABELS,
  ORDER_SALES_CHANNELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  type OrderEventType,
  type OrderInventoryMovementType,
  type OrderPaymentChannel,
  type OrderPaymentMethod,
  type OrderSalesChannel,
  type OrderStatus,
} from "@/lib/order-state";
import {
  ASSEMBLY_PROFIT_DISCLAIMER,
  ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  buildOrderAssemblyFinancialBreakdown,
} from "@/lib/assembly-financial-breakdown";
import {
  assessOrderLegacyCompatibility,
  LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL,
  LEGACY_ASSEMBLY_NULL_QUOTE_LABEL,
  LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
  LEGACY_COMMISSION_UNAVAILABLE_LABEL,
  LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL,
  LEGACY_NET_UNAVAILABLE_LABEL,
  RECONSTRUCTED_SNAPSHOT_BADGE_LABEL,
} from "@/lib/order-legacy-compatibility";
import {
  buildCancellationPreview,
  buildPaymentConfirmationPreview,
  generateOrderOperationKey,
} from "@/lib/orders-admin.shared";
import {
  ADMIN_VALUE_UNAVAILABLE_LABEL,
  formatAdminDeductionMoney,
  formatAdminPercentOrUnavailable,
  formatAdminSignedMoneyOrUnavailable,
  formatAdminUiError,
  resolveActualCommissionDisplay,
  type OrderProtectionReadinessState,
} from "@/lib/admin-order-ui";
import {
  cancelManualOrder,
  confirmManualOrderPayment,
  getAdminOrderDetail,
  getManualOrderFormOptions,
  listAdminOrders,
  transitionManualOrderStatus,
  updateOrderOperationalFields,
} from "@/lib/orders.functions";
import {
  ORDER_SHIPPING_LABEL,
  ORDER_SHIPPING_METHODS,
  type AdminOrderDetailRecord,
  type AdminOrderSummaryRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";
import { invalidateOrderInventoryCaches } from "@/lib/product-pricing-guard";
import { formatMXN } from "@/lib/store-data";

function getStatusBadgeVariant(
  status: string,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "paid" || status === "shipped" || status === "delivered") return "default";
  if (status === "cancelled") return "destructive";
  return "outline";
}

function getStatusLabel(status: string): string {
  return ORDER_STATUS_LABELS[status as OrderStatus] ?? status;
}

function getPaymentLabel(method: string): string {
  return ORDER_PAYMENT_METHOD_LABELS[method as OrderPaymentMethod] ?? method;
}

function getPaymentChannelLabel(channel?: string | null): string {
  if (!channel) return "Sin canal de cobro";
  return ORDER_PAYMENT_CHANNEL_LABELS[channel as OrderPaymentChannel] ?? channel;
}

function getChannelLabel(channel?: string): string {
  if (!channel) return "Sin canal";
  return ORDER_SALES_CHANNEL_LABELS[channel as OrderSalesChannel] ?? channel;
}

type OrderDetailExpandedProps = {
  orderId: string;
  protectionStatus: OrderProtectionReadinessState;
  onEditPending: (detail: AdminOrderDetailRecord) => void;
  onRequestConfirmPayment: (detail: AdminOrderDetailRecord) => void;
  onRequestCancel: (detail: AdminOrderDetailRecord) => void;
  onRequestShip: (detail: AdminOrderDetailRecord) => void;
  onRequestDeliver: (detail: AdminOrderDetailRecord) => void;
  onOpenReconstructLine: (orderNumber: string, item: OrderLineItemRecord) => void;
};

function OrderDetailExpanded({
  orderId,
  protectionStatus,
  onEditPending,
  onRequestConfirmPayment,
  onRequestCancel,
  onRequestShip,
  onRequestDeliver,
  onOpenReconstructLine,
}: OrderDetailExpandedProps) {
  const queryClient = useQueryClient();
  const fetchDetail = getAdminOrderDetail;
  const runSaveOperational = updateOrderOperationalFields;
  const opInFlightRef = useRef(false);

  const detailQuery = useQuery({
    queryKey: ["admin-order-detail", orderId],
    queryFn: () => fetchDetail({ data: { orderId } }),
  });

  const [editingOp, setEditingOp] = useState(false);
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [payRef, setPayRef] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [actualCommissionInput, setActualCommissionInput] = useState("");
  const [actualNetInput, setActualNetInput] = useState("");

  const startEditOperational = (detail: AdminOrderDetailRecord) => {
    setCarrier(detail.shipping_carrier ?? "");
    setTracking(detail.tracking_number ?? "");
    setPayRef(detail.payment_reference ?? "");
    setCustomerNotes(detail.notes ?? "");
    setInternalNotes(detail.accounting?.admin_notes ?? "");
    setActualCommissionInput(
      detail.accounting?.actual_commission_amount != null
        ? String(Number(detail.accounting.actual_commission_amount))
        : "",
    );
    setActualNetInput(
      detail.accounting?.actual_net_amount != null
        ? String(Number(detail.accounting.actual_net_amount))
        : "",
    );
    setEditingOp(true);
  };

  const opMutation = useMutation({
    mutationFn: () => {
      const currentDetail = detailQuery.data;
      if (!currentDetail?.updated_at) {
        throw new Error(
          "Falta la versión vigente del pedido para guardar con control de concurrencia. Recarga el detalle e intenta de nuevo.",
        );
      }

      const canReconcile = currentDetail.status !== "pending";
      const parsedComm =
        canReconcile && actualCommissionInput.trim() !== ""
          ? Number.parseFloat(actualCommissionInput)
          : null;
      const parsedNet =
        canReconcile && actualNetInput.trim() !== "" ? Number.parseFloat(actualNetInput) : null;

      if (parsedComm !== null && (!Number.isFinite(parsedComm) || parsedComm < 0)) {
        throw new Error("La comisión real confirmada debe ser un número mayor o igual a 0.");
      }
      if (
        parsedNet !== null &&
        (!Number.isFinite(parsedNet) ||
          parsedNet < -9_999_999.99 ||
          parsedNet > Number(currentDetail.total))
      ) {
        throw new Error(
          "El neto real confirmado está fuera de rango o supera el total pagado por el cliente.",
        );
      }

      return runSaveOperational({
        data: {
          orderId,
          expectedUpdatedAt: currentDetail.updated_at,
          shippingCarrier: carrier.trim() || null,
          trackingNumber: tracking.trim() || null,
          paymentReference: payRef.trim() || null,
          notes: customerNotes.trim() || null,
          adminNotes: internalNotes.trim() || null,
          actualCommissionAmount: parsedComm,
          actualNetAmount: parsedNet,
        },
      });
    },
    onSuccess: () => {
      opInFlightRef.current = false;
      toast.success("Datos operativos y conciliación actualizados.");
      setEditingOp(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-order-detail", orderId] });
      void queryClient.invalidateQueries({ queryKey: ["admin-orders"] });
    },
    onError: (err) => {
      opInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudieron guardar los datos operativos.");
      toast.error(formatted.message);
    },
  });

  const handleSaveOperational = () => {
    if (opInFlightRef.current || opMutation.isPending) return;
    opInFlightRef.current = true;
    opMutation.mutate();
  };

  if (detailQuery.isLoading) {
    return (
      <div className="grid place-items-center rounded-md border border-border bg-background/50 py-8">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    const formatted = formatAdminUiError(
      detailQuery.error,
      "No se pudo cargar el detalle del pedido. Intenta nuevamente.",
    );
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
      >
        <span>
          <strong>{formatted.title}:</strong> {formatted.message}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => void detailQuery.refetch()}
        >
          <RefreshCw className="mr-1.5 size-3" />
          Reintentar
        </Button>
      </div>
    );
  }

  const detail = detailQuery.data;
  const acc = detail.accounting;

  return (
    <div className="space-y-4 rounded-md border border-border bg-background/50 p-4 text-xs">
      {/* Barra de acciones contextuales del pedido */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-2">
          {isPendingEditableStatus(detail.status) ? (
            <>
              <Button
                type="button"
                size="sm"
                className="h-8 text-xs"
                onClick={() => onRequestConfirmPayment(detail)}
              >
                <CheckCircle2 className="mr-1.5 size-3.5" />
                Confirmar pago
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => onEditPending(detail)}
              >
                <Edit3 className="mr-1.5 size-3.5" />
                Editar pedido
              </Button>
            </>
          ) : null}

          {detail.status === "paid" ? (
            <>
              <Button
                type="button"
                size="sm"
                className="h-8 text-xs"
                onClick={() => onRequestShip(detail)}
              >
                <Truck className="mr-1.5 size-3.5" />
                Marcar como enviado
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => onRequestDeliver(detail)}
              >
                <PackageCheck className="mr-1.5 size-3.5" />
                Marcar como entregado
              </Button>
            </>
          ) : null}

          {detail.status === "shipped" ? (
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs"
              onClick={() => onRequestDeliver(detail)}
            >
              <PackageCheck className="mr-1.5 size-3.5" />
              Marcar como entregado
            </Button>
          ) : null}

          {canCancelOrderStatus(detail.status) ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-8 text-xs"
              onClick={() => onRequestCancel(detail)}
            >
              <Ban className="mr-1.5 size-3.5" />
              {detail.status === "paid" ? "Cancelar pedido pagado" : "Cancelar pedido"}
            </Button>
          ) : detail.status === "shipped" || detail.status === "delivered" ? (
            <span className="text-[11px] text-muted-foreground">
              Los pedidos enviados o entregados no se cancelan en el flujo ordinario.
            </span>
          ) : null}
        </div>

        {!editingOp ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 text-xs"
            onClick={() => startEditOperational(detail)}
          >
            <Edit3 className="mr-1.5 size-3.5" />
            Editar guía / notas
          </Button>
        ) : null}
      </div>

      {/* Datos cliente y entrega */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <p className="font-semibold text-foreground">Datos del cliente</p>
          <p className="text-muted-foreground">
            Nombre: <span className="text-foreground">{detail.customer_name}</span>
          </p>
          <p className="text-muted-foreground">
            Tipo:{" "}
            <span className="text-foreground">
              {detail.user_id ? "Cliente registrado vinculado" : "Cliente invitado (sin cuenta)"}
            </span>
          </p>
          <p className="text-muted-foreground">
            Teléfono: <span className="text-foreground">{detail.customer_phone ?? "—"}</span>
          </p>
          <p className="text-muted-foreground">
            Correo:{" "}
            <span className="text-foreground">
              {detail.customer_email ?? "Sin correo proporcionado"}
            </span>
          </p>
          <p className="text-muted-foreground">
            Canal: <span className="text-foreground">{getChannelLabel(detail.sales_channel)}</span>
          </p>
        </div>

        <div className="space-y-1">
          <p className="font-semibold text-foreground">Entrega y forma de pago</p>
          <p className="text-muted-foreground">
            Envío:{" "}
            <span className="text-foreground">
              {ORDER_SHIPPING_LABEL[detail.shipping_method] ?? detail.shipping_method}
            </span>
          </p>
          {detail.shipping_address ? (
            <p className="text-muted-foreground">
              Dirección: <span className="text-foreground">{detail.shipping_address}</span>
            </p>
          ) : null}
          {detail.shipping_postal_code ? (
            <p className="text-muted-foreground">
              CP: <span className="font-mono text-foreground">{detail.shipping_postal_code}</span>
            </p>
          ) : null}
          {detail.shipping_references ? (
            <p className="text-muted-foreground">
              Referencias: <span className="text-foreground">{detail.shipping_references}</span>
            </p>
          ) : null}
          {detail.shipping_carrier || detail.tracking_number ? (
            <p className="text-muted-foreground">
              Paquetería / Guía:{" "}
              <span className="text-foreground">
                {[detail.shipping_carrier, detail.tracking_number].filter(Boolean).join(" · ")}
              </span>
            </p>
          ) : null}
          <p className="text-muted-foreground">
            Pago:{" "}
            <span className="text-foreground">
              {getPaymentLabel(detail.payment_method)}
            </span>
          </p>
          {detail.payment_reference ? (
            <p className="text-muted-foreground">
              Referencia de pago:{" "}
              <span className="font-mono text-foreground">{detail.payment_reference}</span>
            </p>
          ) : null}
          {detail.payment_confirmed_at ? (
            <p className="text-muted-foreground">
              Pago confirmado:{" "}
              <span className="text-foreground">
                {new Date(detail.payment_confirmed_at).toLocaleString("es-MX")}
              </span>
            </p>
          ) : null}
          {detail.cancelled_at ? (
            <p className="text-destructive">
              Cancelado el: {new Date(detail.cancelled_at).toLocaleString("es-MX")}
              {acc?.cancellation_reason ? ` · Motivo: ${acc.cancellation_reason}` : ""}
            </p>
          ) : null}
        </div>
      </div>

      {/* Editor rápido de campos operativos */}
      {editingOp ? (
        <div className="space-y-3 rounded-md border border-border bg-surface p-3">
          <div className="flex items-center justify-between">
            <p className="font-semibold text-foreground">
              Editar datos operativos (sin alterar importes ni inventario)
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => setEditingOp(false)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-[11px]">Paquetería</Label>
              <Input
                value={carrier}
                onChange={(e) => setCarrier(e.target.value)}
                className="h-8 text-xs"
                placeholder="Estafeta, FedEx, DHL..."
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Número de guía</Label>
              <Input
                value={tracking}
                onChange={(e) => setTracking(e.target.value)}
                className="h-8 text-xs"
                placeholder="Guía de rastreo"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Referencia de pago</Label>
              <Input
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="h-8 text-xs"
                placeholder="Folio SPEI / recibo"
              />
            </div>
            <div className="space-y-1 sm:col-span-3">
              <Label className="text-[11px]">Observaciones del pedido</Label>
              <Textarea
                rows={2}
                value={customerNotes}
                onChange={(e) => setCustomerNotes(e.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1 sm:col-span-3">
              <Label className="text-[11px]">Notas internas administrativas</Label>
              <Textarea
                rows={2}
                value={internalNotes}
                onChange={(e) => setInternalNotes(e.target.value)}
                className="text-xs"
              />
            </div>
            {detail.status !== "pending" ? (
              <div className="grid gap-2 rounded-md border border-border bg-background/60 p-2.5 sm:col-span-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <p className="text-[11px] font-semibold text-foreground">
                    Conciliación contable real (opcional, solo administración)
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    Captura la comisión o el neto real confirmado por tu proveedor de cobro sin
                    modificar el total pagado por el cliente ({formatMXN(Number(detail.total))}).
                    Si capturas uno solo, el otro se calcula automáticamente.
                  </p>
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Comisión real confirmada (MXN)</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={actualCommissionInput}
                    onChange={(e) => setActualCommissionInput(e.target.value)}
                    className="h-8 text-xs"
                    placeholder="Ej. 417.60"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Neto real confirmado (MXN)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={actualNetInput}
                    onChange={(e) => setActualNetInput(e.target.value)}
                    className="h-8 text-xs"
                    placeholder="Ej. 9582.40"
                  />
                </div>
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => setEditingOp(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={opMutation.isPending}
              onClick={handleSaveOperational}
            >
              {opMutation.isPending ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Save className="mr-1.5 size-3.5" />
              )}
              Guardar datos operativos
            </Button>
          </div>
        </div>
      ) : null}

      {/* Artículos del pedido */}
      <div className="space-y-2 border-t border-border pt-3">
        <p className="font-semibold text-foreground">Artículos y conceptos ({detail.order_items.length})</p>
        <div className="space-y-1.5">
          {detail.order_items.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/60 bg-surface px-3 py-2"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="text-[10px]">
                    {ORDER_ITEM_TYPE_LABELS[item.item_type] ?? item.item_type}
                  </Badge>
                  {item.sku ? (
                    <span className="font-mono text-[10px] text-muted-foreground">{item.sku}</span>
                  ) : null}
                  {item.requires_sourcing ? (
                    <Badge variant="outline" className="text-[10px]">
                      Sobre pedido — requiere abastecimiento
                    </Badge>
                  ) : null}
                </div>
                <p className="font-medium text-foreground">
                  {item.qty} × {item.name} ({formatMXN(Number(item.unit_price))} c/u)
                </p>
                {Number(item.discount_amount) > 0 ? (
                  <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    Descuento línea: {formatAdminDeductionMoney(Number(item.discount_amount))}
                  </p>
                ) : null}
                {item.notes ? (
                  <p className="text-[11px] text-muted-foreground">Nota: {item.notes}</p>
                ) : null}
              </div>
              <span className="font-semibold tabular-nums text-foreground">
                {formatMXN(Number(item.line_total))}
              </span>
            </div>
          ))}
        </div>

        {/* Totales cliente + contabilidad interna admin */}
        <div className="grid gap-3 pt-2 sm:grid-cols-2">
          <div className="space-y-1 rounded-md border border-border bg-surface p-3 tabular-nums">
            <p className="font-semibold text-foreground">Totales del pedido</p>
            <div className="flex justify-between text-muted-foreground">
              <span>Subtotal:</span>
              <span>{formatMXN(Number(detail.subtotal))}</span>
            </div>
            {Number(detail.discount_amount ?? 0) > 0 ? (
              <div className="flex justify-between font-medium text-emerald-700 dark:text-emerald-400">
                <span>Descuento administrativo:</span>
                <span>{formatAdminDeductionMoney(Number(detail.discount_amount))}</span>
              </div>
            ) : null}
            <div className="flex justify-between text-muted-foreground">
              <span>Envío:</span>
              <span>
                {detail.shipping_cost_pending
                  ? "Pendiente de acordar"
                  : Number(detail.shipping_cost ?? 0) === 0
                    ? "Gratis ($0.00)"
                    : formatMXN(Number(detail.shipping_cost ?? 0))}
              </span>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5 font-bold text-foreground">
              <span>{detail.shipping_cost_pending ? "Total provisional:" : "Total:"}</span>
              <span>{formatMXN(Number(detail.total))}</span>
            </div>
          </div>

          <div className="space-y-1.5 rounded-md border border-border bg-surface p-3 tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-foreground">
                Contabilidad interna (exclusivo admin)
              </p>
              {acc?.commission_reconciled_at ? (
                <Badge variant="secondary" className="text-[10px]">
                  Conciliado
                </Badge>
              ) : !acc ? (
                <Badge variant="outline" className="text-[10px]">
                  Histórico sin contabilidad
                </Badge>
              ) : null}
            </div>
            {!acc ? (
              <div className="space-y-1.5 rounded border border-amber-300/70 bg-amber-50/70 p-2.5 text-[11px] text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100">
                <p className="font-semibold">{LEGACY_FINANCIAL_INFO_UNAVAILABLE_LABEL}</p>
                <div className="flex justify-between gap-2">
                  <span>Comisión estimada:</span>
                  <span className="text-right font-medium">
                    {LEGACY_COMMISSION_UNAVAILABLE_LABEL}
                  </span>
                </div>
                <div className="flex justify-between gap-2 border-t border-amber-300/60 pt-1 dark:border-amber-500/30">
                  <span>Neto estimado PCForeverMX:</span>
                  <span className="text-right font-semibold">{LEGACY_NET_UNAVAILABLE_LABEL}</span>
                </div>
              </div>
            ) : (
              <>
                {acc.modality_key_snapshot ? (
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Modalidad registrada:</span>
                    <span>
                      {COMMISSION_ABSORPTION_MODALITY_META[
                        acc.modality_key_snapshot as CommissionAbsorptionModalityKey
                      ]?.label ?? acc.modality_key_snapshot}
                    </span>
                  </div>
                ) : null}
                {acc.payment_channel_snapshot ? (
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Canal registrado en cálculo:</span>
                    <span>{getPaymentChannelLabel(acc.payment_channel_snapshot)}</span>
                  </div>
                ) : null}
                {acc.original_amount != null && acc.agreed_final_amount != null ? (
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Original / Acordado final:</span>
                    <span>
                      {formatMXN(Number(acc.original_amount))} /{" "}
                      {formatMXN(Number(acc.agreed_final_amount))}
                    </span>
                  </div>
                ) : null}
                {acc.commission_absorption_mode ? (
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Absorción aplicada:</span>
                    <span>
                      {COMMISSION_ABSORPTION_MODE_LABELS[
                        acc.commission_absorption_mode as CommissionAbsorptionMode
                      ] ?? acc.commission_absorption_mode}{" "}
                      (PC {Number(acc.merchant_absorption_pct ?? 100)}% / Cli{" "}
                      {Number(acc.customer_absorption_pct ?? 0)}%)
                    </span>
                  </div>
                ) : null}
                <div className="flex justify-between text-muted-foreground">
                  <span>
                    Comisión estimada ({formatExactPercent(Number(acc.internal_commission_pct ?? 0))}
                    {Number(acc.payment_fixed_fee_mxn ?? 0) > 0
                      ? ` + ${formatMXN(Number(acc.payment_fixed_fee_mxn ?? 0))} fija`
                      : ""}
                    ):
                  </span>
                  <span>{formatAdminDeductionMoney(Number(acc.internal_commission_amount ?? 0))}</span>
                </div>
                {Number(acc.internal_commission_amount ?? 0) > 0 ? (
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Comisión PC Forever / Cliente:</span>
                    <span>
                      {formatMXN(
                        Number(
                          acc.merchant_absorbed_commission_amount ??
                            acc.internal_commission_amount ??
                            0,
                        ),
                      )}{" "}
                      / {formatMXN(Number(acc.customer_absorbed_commission_amount ?? 0))}
                    </span>
                  </div>
                ) : null}
                <div className="flex justify-between border-t border-border pt-1.5 font-bold text-foreground">
                  <span>Neto estimado PCForeverMX:</span>
                  <span>{formatMXN(Number(acc.estimated_net_amount ?? detail.total))}</span>
                </div>
                {acc.actual_commission_amount != null || acc.actual_net_amount != null ? (
                  <div className="space-y-1 rounded border border-border/70 bg-background/60 p-2 text-[11px]">
                    <p className="font-semibold text-foreground">Conciliación real confirmada</p>
                    {acc.actual_commission_amount != null ? (
                      <div className="flex justify-between text-muted-foreground">
                        <span>Comisión real confirmada:</span>
                        <span>{formatAdminDeductionMoney(Number(acc.actual_commission_amount))}</span>
                      </div>
                    ) : null}
                    {acc.actual_net_amount != null ? (
                      <div className="flex justify-between font-semibold text-foreground">
                        <span>Neto real confirmado:</span>
                        <span>{formatMXN(Number(acc.actual_net_amount))}</span>
                      </div>
                    ) : null}
                    {acc.commission_reconciled_at ? (
                      <p className="text-[10px] text-muted-foreground">
                        Conciliado el{" "}
                        {new Date(acc.commission_reconciled_at).toLocaleString("es-MX")}
                      </p>
                    ) : null}
                  </div>
                ) : (() => {
                    const actualCommDisplay = resolveActualCommissionDisplay(detail);
                    if (actualCommDisplay.status !== "not_applicable_cash_in_store") return null;
                    return (
                      <div className="flex justify-between text-[11px] text-muted-foreground">
                        <span>Comisión real:</span>
                        <span className="font-medium text-foreground">
                          {actualCommDisplay.commissionValueLabel}
                        </span>
                      </div>
                    );
                  })()}
                {acc.discount_reason ? (
                  <p className="pt-1 text-[11px] text-muted-foreground">
                    Motivo descuento: {acc.discount_reason}
                  </p>
                ) : null}
                {acc.admin_notes ? (
                  <p className="whitespace-pre-line pt-1 text-[11px] text-muted-foreground">
                    Notas internas: {acc.admin_notes}
                  </p>
                ) : null}
                {(detail.accounting_history?.length ?? 0) === 0 ? (
                  <p className="pt-1 text-[10px] text-muted-foreground">
                    {LEGACY_ACCOUNTING_HISTORY_UNAVAILABLE_LABEL}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Desglose histórico del ensamble (exclusivo administración) */}
      {(() => {
        const legacyAssessment = assessOrderLegacyCompatibility({
          orderItems: detail.order_items,
          accounting: acc,
          accountingHistory: detail.accounting_history,
          assemblySnapshots: detail.assembly_snapshots,
          assemblySnapshotHistory: detail.assembly_snapshot_history,
        });
        const assemblyBreakdown = buildOrderAssemblyFinancialBreakdown({
          orderItems: detail.order_items,
          snapshots: detail.assembly_snapshots ?? [],
          snapshotHistory: detail.assembly_snapshot_history ?? [],
          accounting: acc,
          orderDiscountAmount: detail.discount_amount ?? 0,
        });
        if (!assemblyBreakdown.hasAnyAssemblyLine) return null;

        return (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <Cpu className="size-3.5 text-primary" />
                <span>Desglose histórico del ensamble ({assemblyBreakdown.lines.length})</span>
              </div>
              <Badge variant="outline" className="text-[10px]">
                {legacyAssessment.reconstructedSnapshotItemIds.length > 0
                  ? "Solo administración · Incluye reconstrucción posterior"
                  : legacyAssessment.hasLegacyAssemblyWithoutSnapshot
                    ? "Solo administración · Registro histórico incompleto"
                    : "Solo administración · Snapshot congelado"}
              </Badge>
            </div>

            <div className="space-y-3">
              {assemblyBreakdown.lines.map((line) => (
                <div
                  key={line.orderItemId}
                  className="space-y-3 rounded-md border border-border bg-surface p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/70 pb-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{line.orderItemName}</span>
                        {line.snapshot ? (
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            {line.snapshot.quote_folio}
                          </Badge>
                        ) : null}
                        {line.recordOrigin === "reconstructed" ? (
                          <Badge
                            variant="outline"
                            className="border-amber-500/60 bg-amber-50 text-[10px] text-amber-950 dark:bg-amber-950/40 dark:text-amber-100"
                          >
                            {RECONSTRUCTED_SNAPSHOT_BADGE_LABEL}
                          </Badge>
                        ) : null}
                        <Badge variant="outline" className="text-[10px] tabular-nums">
                          Cantidad: ×{line.lineQty}
                        </Badge>
                      </div>
                      {line.snapshot ? (
                        <p className="text-[11px] text-muted-foreground">
                          {line.recordOrigin === "reconstructed"
                            ? "Reconstrucción histórica v"
                            : "Snapshot v"}
                          {line.snapshot.schema_version} registrado el{" "}
                          {new Date(line.snapshot.captured_at).toLocaleString("es-MX")}
                        </p>
                      ) : null}
                      {line.recordOrigin === "reconstructed" && line.evidenceReference ? (
                        <p className="text-[11px] font-medium text-amber-900 dark:text-amber-200">
                          Evidencia verificable: {line.evidenceReference}
                        </p>
                      ) : null}
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="text-[11px] text-muted-foreground">Importe acordado línea</p>
                      <p className="font-bold text-foreground">{formatMXN(line.lineAgreedTotal)}</p>
                    </div>
                  </div>

                  {!line.hasSnapshot || !line.snapshot ? (
                    <div className="space-y-1 rounded border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100">
                      <p className="font-semibold">
                        {line.availabilityMessage ?? ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}
                      </p>
                      <p>{LEGACY_ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}</p>
                      {line.isLegacyNullQuoteId ? (
                        <p className="text-[10px] opacity-90">{LEGACY_ASSEMBLY_NULL_QUOTE_LABEL}</p>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <div className="space-y-1">
                        <p className="text-[11px] font-semibold text-foreground">
                          Componentes vendidos ({line.snapshot.components.length})
                        </p>
                        <div className="divide-y divide-border/50 rounded border border-border/70 bg-background/50">
                          {line.snapshot.components.map((comp) => (
                            <div
                              key={`${line.orderItemId}-${comp.key}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-medium text-foreground">{comp.slot}:</span>{" "}
                                <span className="break-words text-foreground">{comp.name}</span>
                                {comp.sku ? (
                                  <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                                    ({comp.sku})
                                  </span>
                                ) : null}
                              </div>
                              <div className="shrink-0 text-right tabular-nums text-muted-foreground">
                                <span>
                                  ×{comp.quantity} · {formatMXN(Number(comp.unit_cost))} c/u
                                </span>
                                <span className="ml-2 font-medium text-foreground">
                                  {formatMXN(Number(comp.line_cost))}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="space-y-1 rounded border border-border/70 bg-background/50 p-2.5 text-[11px] tabular-nums">
                          <p className="font-semibold text-foreground">
                            Costos y precio acordado (histórico)
                          </p>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Costo unitario con IVA:</span>
                            <span>{formatMXN(line.unitCostWithIva ?? 0)}</span>
                          </div>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Costo total línea con IVA (×{line.lineQty}):</span>
                            <span className="font-medium text-foreground">
                              {formatMXN(line.lineCostWithIva ?? 0)}
                            </span>
                          </div>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Total cotizado unitario original:</span>
                            <span>{formatMXN(line.quotedUnitTotal ?? 0)}</span>
                          </div>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Precio unitario acordado:</span>
                            <span>{formatMXN(line.agreedUnitPrice)}</span>
                          </div>
                          {line.lineDiscountAmount > 0 ? (
                            <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                              <span>Descuento en línea:</span>
                              <span>{formatAdminDeductionMoney(line.lineDiscountAmount)}</span>
                            </div>
                          ) : null}
                          <div className="flex justify-between border-t border-border/70 pt-1 font-semibold text-foreground">
                            <span>Importe acordado línea:</span>
                            <span>{formatMXN(line.lineAgreedTotal)}</span>
                          </div>
                        </div>

                        <div className="space-y-1 rounded border border-border/70 bg-background/50 p-2.5 text-[11px] tabular-nums">
                          <p className="font-semibold text-foreground">
                            Rentabilidad bruta y comisión prorrateada
                          </p>
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Utilidad bruta línea:</span>
                            <span
                              className={
                                line.isGrossLoss
                                  ? "font-semibold text-destructive"
                                  : "font-semibold text-emerald-700 dark:text-emerald-400"
                              }
                            >
                              {line.grossProfit != null
                                ? formatAdminSignedMoneyOrUnavailable(line.grossProfit)
                                : ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Margen bruto línea:</span>
                            <span
                              className={
                                line.isGrossLoss
                                  ? "font-medium text-destructive"
                                  : "font-medium text-foreground"
                              }
                            >
                              {line.grossMarginPct != null
                                ? formatAdminPercentOrUnavailable(line.grossMarginPct, 2)
                                : ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}
                            </span>
                          </div>
                          <div className="flex justify-between text-muted-foreground">
                            <span>
                              Comisión de pago{" "}
                              {line.commissionBasis === "reconciled"
                                ? "reconciliada"
                                : line.commissionBasis === "estimated"
                                  ? "estimada"
                                  : ""}
                              {assemblyBreakdown.hasMultipleOrderItems &&
                              line.commissionAllocationPct != null
                                ? ` (prorrateo ${line.commissionAllocationPct.toFixed(2)}%)`
                                : ""}
                              :
                            </span>
                            <span>
                              {line.allocatedCommissionAmount != null
                                ? formatAdminDeductionMoney(line.allocatedCommissionAmount)
                                : ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}
                            </span>
                          </div>
                          <div className="flex justify-between border-t border-border/70 pt-1 font-semibold">
                            <span className="text-foreground">
                              {line.profitAfterCommissionLabel}:
                            </span>
                            <span
                              className={
                                line.profitAfterCommission == null
                                  ? "text-muted-foreground"
                                  : line.isLossAfterCommission
                                    ? "text-destructive"
                                    : "text-emerald-700 dark:text-emerald-400"
                              }
                            >
                              {line.profitAfterCommission != null
                                ? formatAdminSignedMoneyOrUnavailable(line.profitAfterCommission)
                                : ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL}
                            </span>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>

            {assemblyBreakdown.hasOrderLevelDiscount ? (
              <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                Nota: este pedido incluye un descuento global administrativo de{" "}
                {formatMXN(assemblyBreakdown.orderLevelDiscountAmount)} aplicado al total del pedido
                y no prorrateado sobre el precio acordado de cada línea individual.
              </p>
            ) : null}

            <p className="text-[10px] text-muted-foreground">{ASSEMBLY_PROFIT_DISCLAIMER}</p>
          </div>
        );
      })()}

      {/* Vista financiera privada consolidada (costos con/sin IVA, margen vs ganancia, modos A/B/C) */}
      <OrderFinancialPrivateView
        detail={detail}
        protectionStatus={protectionStatus}
        onOpenReconstructLine={(item) => onOpenReconstructLine(detail.order_number, item)}
      />

      {/* Historial visual inmutable de versiones de ensambles y contabilidad + comparador */}
      <OrderVersionHistorySection detail={detail} />

      {/* Movimientos de inventario inmutables */}
      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <Package className="size-3.5" />
          <span>Movimientos de inventario ({detail.inventory_movements.length})</span>
        </div>
        {detail.inventory_movements.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            Sin movimientos de inventario registrados para este pedido.
          </p>
        ) : (
          <div className="space-y-1.5">
            {detail.inventory_movements.map((mov) => (
              <div
                key={mov.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/60 bg-surface px-3 py-2 text-[11px]"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={
                        mov.movement_type === "sale_deduction"
                          ? "default"
                          : mov.movement_type === "cancellation_restoration"
                            ? "secondary"
                            : "outline"
                      }
                      className="text-[10px]"
                    >
                      {ORDER_INVENTORY_MOVEMENT_LABELS[
                        mov.movement_type as OrderInventoryMovementType
                      ] ?? mov.movement_type}
                    </Badge>
                    <span className="font-medium text-foreground">
                      {mov.product_name_snapshot}
                    </span>
                    {mov.product_sku_snapshot ? (
                      <span className="font-mono text-muted-foreground">
                        ({mov.product_sku_snapshot})
                      </span>
                    ) : null}
                  </div>
                  {mov.notes ? <p className="text-muted-foreground">{mov.notes}</p> : null}
                </div>
                <div className="text-right tabular-nums">
                  <p className="font-semibold text-foreground">
                    {mov.movement_type === "sale_deduction"
                      ? `-${mov.quantity}`
                      : mov.movement_type === "cancellation_restoration"
                        ? `+${mov.quantity}`
                        : `${mov.quantity} u.`}
                    {mov.stock_before != null && mov.stock_after != null
                      ? ` (${mov.stock_before} → ${mov.stock_after})`
                      : ""}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {new Date(mov.created_at).toLocaleString("es-MX")}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Historial de eventos inmutable */}
      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <History className="size-3.5" />
          <span>Historial administrativo ({detail.events.length})</span>
        </div>
        {detail.events.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">Sin eventos registrados.</p>
        ) : (
          <div className="space-y-1.5">
            {detail.events.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded border border-border/60 bg-surface px-3 py-2 text-[11px]"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">
                      {ORDER_EVENT_LABELS[ev.event_type as OrderEventType] ?? ev.event_type}
                    </Badge>
                    {ev.from_status || ev.to_status ? (
                      <span className="text-muted-foreground">
                        {ev.from_status ? getStatusLabel(ev.from_status) : "Inicio"} →{" "}
                        {ev.to_status ? getStatusLabel(ev.to_status) : "—"}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-foreground">{ev.summary}</p>
                </div>
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                  {new Date(ev.created_at).toLocaleString("es-MX")}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function OrdersPanel() {
  const queryClient = useQueryClient();
  const fetchOrders = listAdminOrders;
  const runConfirmPayment = confirmManualOrderPayment;
  const runCancelOrder = cancelManualOrder;
  const runTransitionStatus = transitionManualOrderStatus;

  // Filtros
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [paymentFilter, setPaymentFilter] = useState<string>("all");
  const [shippingFilter, setShippingFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState("");
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({});

  // Diálogos de creación/edición y confirmaciones
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<AdminOrderDetailRecord | null>(null);

  const [confirmPaymentOrder, setConfirmPaymentOrder] = useState<AdminOrderDetailRecord | null>(
    null,
  );
  const [confirmPaymentOpKey, setConfirmPaymentOpKey] = useState("");
  const [confirmPayRef, setConfirmPayRef] = useState("");
  const [confirmPayNotes, setConfirmPayNotes] = useState("");

  const [cancelOrderTarget, setCancelOrderTarget] = useState<AdminOrderDetailRecord | null>(null);
  const [cancelOrderOpKey, setCancelOrderOpKey] = useState("");
  const [cancelReason, setCancelReason] = useState("");

  const [shipOrderTarget, setShipOrderTarget] = useState<AdminOrderDetailRecord | null>(null);
  const [shipOrderOpKey, setShipOrderOpKey] = useState("");
  const [shipCarrier, setShipCarrier] = useState("");
  const [shipTracking, setShipTracking] = useState("");
  const [shipNotes, setShipNotes] = useState("");

  const [deliverOrderTarget, setDeliverOrderTarget] = useState<AdminOrderDetailRecord | null>(null);
  const [deliverOrderOpKey, setDeliverOrderOpKey] = useState("");

  const fetchProtectionStatus = getManualOrderFormOptions;
  const confirmPaymentInFlightRef = useRef(false);
  const cancelInFlightRef = useRef(false);
  const shipInFlightRef = useRef(false);
  const deliverInFlightRef = useRef(false);

  const [reconstructTarget, setReconstructTarget] = useState<{
    orderNumber: string;
    item: OrderLineItemRecord;
  } | null>(null);

  const protectionQuery = useQuery({
    queryKey: ["admin-order-protection-status"],
    queryFn: () => fetchProtectionStatus(),
    staleTime: 60_000,
    retry: false,
  });

  const protectionStatus: OrderProtectionReadinessState = useMemo(() => {
    const isReady =
      !protectionQuery.isLoading &&
      !protectionQuery.isError &&
      protectionQuery.data?.assemblyOrdersReady === true;
    return {
      isLoading: protectionQuery.isLoading,
      isError: protectionQuery.isError,
      ready: isReady,
      contractVersion: isReady ? 6 : null,
      message: protectionQuery.data?.assemblyOrdersBlockedMessage ?? null,
    };
  }, [protectionQuery.data, protectionQuery.isError, protectionQuery.isLoading]);

  const ordersQuery = useQuery({
    queryKey: ["admin-orders"],
    queryFn: () => fetchOrders(),
  });

  const orders = useMemo<AdminOrderSummaryRecord[]>(
    () => ordersQuery.data ?? [],
    [ordersQuery.data],
  );

  // Indicadores reales basados únicamente en los datos obtenidos
  const kpis = useMemo(() => {
    const map: Record<OrderStatus, { count: number; total: number }> = {
      pending: { count: 0, total: 0 },
      paid: { count: 0, total: 0 },
      shipped: { count: 0, total: 0 },
      delivered: { count: 0, total: 0 },
      cancelled: { count: 0, total: 0 },
    };
    for (const o of orders) {
      if (o.status in map) {
        const key = o.status as OrderStatus;
        map[key].count += 1;
        map[key].total += Number(o.total ?? 0);
      }
    }
    return map;
  }, [orders]);

  const hasActiveFilters =
    statusFilter !== "all" ||
    channelFilter !== "all" ||
    paymentFilter !== "all" ||
    shippingFilter !== "all" ||
    dateFrom !== "" ||
    dateTo !== "" ||
    searchTerm.trim() !== "";

  const clearFilters = () => {
    setStatusFilter("all");
    setChannelFilter("all");
    setPaymentFilter("all");
    setShippingFilter("all");
    setDateFrom("");
    setDateTo("");
    setSearchTerm("");
  };

  const filteredOrders = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== "all" && order.status !== statusFilter) return false;
      if (channelFilter !== "all" && (order.sales_channel ?? "whatsapp") !== channelFilter)
        return false;
      if (paymentFilter !== "all" && order.payment_method !== paymentFilter) return false;
      if (shippingFilter !== "all" && order.shipping_method !== shippingFilter) return false;

      if (dateFrom) {
        const createdDay = order.created_at.slice(0, 10);
        if (createdDay < dateFrom) return false;
      }
      if (dateTo) {
        const createdDay = order.created_at.slice(0, 10);
        if (createdDay > dateTo) return false;
      }

      if (!query) return true;
      return (
        order.order_number.toLowerCase().includes(query) ||
        order.customer_name.toLowerCase().includes(query) ||
        (order.customer_email ?? "").toLowerCase().includes(query) ||
        (order.customer_phone ?? "").toLowerCase().includes(query) ||
        (order.payment_reference ?? "").toLowerCase().includes(query) ||
        (order.notes ?? "").toLowerCase().includes(query)
      );
    });
  }, [
    orders,
    statusFilter,
    channelFilter,
    paymentFilter,
    shippingFilter,
    dateFrom,
    dateTo,
    searchTerm,
  ]);

  const invalidateOrderQueries = (orderId?: string) => {
    invalidateOrderInventoryCaches(queryClient, orderId);
  };

  const confirmPaymentMutation = useMutation({
    mutationFn: () => {
      if (!confirmPaymentOrder) throw new Error("Sin pedido seleccionado.");
      return runConfirmPayment({
        data: {
          orderId: confirmPaymentOrder.id,
          operationKey: confirmPaymentOpKey,
          paymentReference: confirmPayRef.trim() || null,
          adminNotes: confirmPayNotes.trim() || null,
        },
      });
    },
    onSuccess: () => {
      confirmPaymentInFlightRef.current = false;
      const id = confirmPaymentOrder?.id;
      toast.success("Pago confirmado y movimientos de inventario registrados atómicamente.");
      setConfirmPaymentOrder(null);
      invalidateOrderQueries(id);
    },
    onError: (err) => {
      confirmPaymentInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudo confirmar el pago.");
      toast.error(formatted.message);
    },
  });

  const cancelOrderMutation = useMutation({
    mutationFn: () => {
      if (!cancelOrderTarget) throw new Error("Sin pedido seleccionado.");
      return runCancelOrder({
        data: {
          orderId: cancelOrderTarget.id,
          operationKey: cancelOrderOpKey,
          reason: cancelReason.trim() || null,
        },
      });
    },
    onSuccess: () => {
      cancelInFlightRef.current = false;
      const id = cancelOrderTarget?.id;
      toast.success("Pedido cancelado correctamente.");
      setCancelOrderTarget(null);
      invalidateOrderQueries(id);
    },
    onError: (err) => {
      cancelInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudo cancelar el pedido.");
      toast.error(formatted.message);
    },
  });

  const shipOrderMutation = useMutation({
    mutationFn: () => {
      if (!shipOrderTarget) throw new Error("Sin pedido seleccionado.");
      return runTransitionStatus({
        data: {
          orderId: shipOrderTarget.id,
          toStatus: "shipped",
          operationKey: shipOrderOpKey,
          shippingCarrier: shipCarrier.trim() || null,
          trackingNumber: shipTracking.trim() || null,
          notes: shipNotes.trim() || null,
        },
      });
    },
    onSuccess: () => {
      shipInFlightRef.current = false;
      const id = shipOrderTarget?.id;
      toast.success("Pedido marcado como Enviado.");
      setShipOrderTarget(null);
      invalidateOrderQueries(id);
    },
    onError: (err) => {
      shipInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudo marcar como enviado.");
      toast.error(formatted.message);
    },
  });

  const deliverOrderMutation = useMutation({
    mutationFn: () => {
      if (!deliverOrderTarget) throw new Error("Sin pedido seleccionado.");
      return runTransitionStatus({
        data: {
          orderId: deliverOrderTarget.id,
          toStatus: "delivered",
          operationKey: deliverOrderOpKey,
          shippingCarrier: null,
          trackingNumber: null,
          notes: null,
        },
      });
    },
    onSuccess: () => {
      deliverInFlightRef.current = false;
      const id = deliverOrderTarget?.id;
      toast.success("Pedido marcado como Entregado.");
      setDeliverOrderTarget(null);
      invalidateOrderQueries(id);
    },
    onError: (err) => {
      deliverInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudo marcar como entregado.");
      toast.error(formatted.message);
    },
  });

  const openConfirmPayment = (detail: AdminOrderDetailRecord) => {
    setConfirmPaymentOrder(detail);
    setConfirmPaymentOpKey(generateOrderOperationKey(`pay-${detail.id.slice(0, 8)}`));
    setConfirmPayRef(detail.payment_reference ?? "");
    setConfirmPayNotes("");
  };

  const openCancelOrder = (detail: AdminOrderDetailRecord) => {
    setCancelOrderTarget(detail);
    setCancelOrderOpKey(generateOrderOperationKey(`cancel-${detail.id.slice(0, 8)}`));
    setCancelReason("");
  };

  const openShipOrder = (detail: AdminOrderDetailRecord) => {
    setShipOrderTarget(detail);
    setShipOrderOpKey(generateOrderOperationKey(`ship-${detail.id.slice(0, 8)}`));
    setShipCarrier(detail.shipping_carrier ?? "");
    setShipTracking(detail.tracking_number ?? "");
    setShipNotes("");
  };

  const openDeliverOrder = (detail: AdminOrderDetailRecord) => {
    setDeliverOrderTarget(detail);
    setDeliverOrderOpKey(generateOrderOperationKey(`deliver-${detail.id.slice(0, 8)}`));
  };

  const paymentPreview = useMemo(() => {
    if (!confirmPaymentOrder) return null;
    return buildPaymentConfirmationPreview(
      confirmPaymentOrder.order_items,
      confirmPaymentOrder.current_product_stocks,
    );
  }, [confirmPaymentOrder]);

  const cancellationPreview = useMemo(() => {
    if (!cancelOrderTarget) return null;
    return buildCancellationPreview(
      cancelOrderTarget.status,
      cancelOrderTarget.inventory_movements,
    );
  }, [cancelOrderTarget]);

  const toggleDetails = (orderId: string) => {
    setExpandedOrderIds((prev) => ({ ...prev, [orderId]: !prev[orderId] }));
  };

  return (
    <div className="space-y-5">
      {/* Indicadores reales por estado */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(
          [
            ["pending", "Pendientes", Clock],
            ["paid", "Pagados", CheckCircle2],
            ["shipped", "Enviados", Truck],
            ["delivered", "Entregados", PackageCheck],
            ["cancelled", "Cancelados", Ban],
          ] as const
        ).map(([status, label, Icon]) => {
          const stat = kpis[status];
          const active = statusFilter === status;
          return (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(active ? "all" : status)}
              className={`rounded-lg border p-3 text-left transition-colors ${
                active
                  ? "border-primary bg-primary/10"
                  : "border-border bg-surface hover:border-primary/50"
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{label}</span>
                <Icon className="size-3.5" />
              </div>
              <p className="mt-1 font-display text-xl font-bold tabular-nums">{stat.count}</p>
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {formatMXN(stat.total)}
              </p>
            </button>
          );
        })}
      </div>

      {/* Tarjeta principal de pedidos */}
      <Card className="border-border bg-surface">
        <CardHeader className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="font-display text-lg">Pedidos manuales</CardTitle>
              <CardDescription>
                Registra ventas de WhatsApp, Facebook Marketplace, tienda física o web, confirma
                pagos con control atómico de inventario y consulta el historial completo.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingOrder(null);
                  setCreateDialogOpen(true);
                }}
              >
                <Plus className="mr-1.5 size-4" />
                Nuevo pedido
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void ordersQuery.refetch()}
                disabled={ordersQuery.isFetching}
              >
                {ordersQuery.isFetching ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 size-3.5" />
                )}
                Recargar
              </Button>
            </div>
          </div>

          {!protectionStatus.isLoading && !protectionStatus.ready ? (
            <div
              role="note"
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert
                  className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300"
                  aria-hidden="true"
                />
                <span>
                  {protectionStatus.message ??
                    "La venta y modificación comercial de ensambles permanece protegida hasta completar la actualización del historial financiero."}
                </span>
              </div>
            </div>
          ) : null}

          {/* Barra de búsqueda y filtros */}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar folio, cliente, teléfono, correo o referencia..."
                aria-label="Buscar pedidos"
                className="h-8 pl-8 text-xs"
              />
            </div>

            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-8 text-xs" aria-label="Filtrar por estado">
                <SelectValue placeholder="Estado" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los estados</SelectItem>
                {ORDER_STATUSES.map((st) => (
                  <SelectItem key={st} value={st}>
                    {ORDER_STATUS_LABELS[st]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={channelFilter} onValueChange={setChannelFilter}>
              <SelectTrigger className="h-8 text-xs" aria-label="Filtrar por canal">
                <SelectValue placeholder="Canal" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los canales</SelectItem>
                {ORDER_SALES_CHANNELS.map((ch) => (
                  <SelectItem key={ch} value={ch}>
                    {ORDER_SALES_CHANNEL_LABELS[ch]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={paymentFilter} onValueChange={setPaymentFilter}>
              <SelectTrigger className="h-8 text-xs" aria-label="Filtrar por pago">
                <SelectValue placeholder="Forma de pago" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas las formas de pago</SelectItem>
                {(["convenir", "efectivo", "transferencia"] as const).map((pm) => (
                  <SelectItem key={pm} value={pm}>
                    {ORDER_PAYMENT_METHOD_LABELS[pm]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={shippingFilter} onValueChange={setShippingFilter}>
              <SelectTrigger className="h-8 text-xs" aria-label="Filtrar por envío">
                <SelectValue placeholder="Método de envío" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los envíos</SelectItem>
                {ORDER_SHIPPING_METHODS.map((sm) => (
                  <SelectItem key={sm} value={sm}>
                    {ORDER_SHIPPING_LABEL[sm]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Fecha:</span>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Fecha desde"
              className="h-8 w-36 text-xs"
            />
            <span className="text-muted-foreground">a</span>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Fecha hasta"
              className="h-8 w-36 text-xs"
            />
            {hasActiveFilters ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={clearFilters}
              >
                <X className="mr-1 size-3.5" />
                Limpiar filtros
              </Button>
            ) : null}
            <span className="ml-auto text-muted-foreground tabular-nums">
              Mostrando {filteredOrders.length} de {orders.length}
            </span>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {ordersQuery.isLoading ? (
            <div className="grid place-items-center py-12">
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
            </div>
          ) : ordersQuery.isError ? (
            (() => {
              const formatted = formatAdminUiError(
                ordersQuery.error,
                "No se pudieron cargar los pedidos en este momento.",
              );
              return (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive"
                >
                  <span>
                    <strong>{formatted.title}:</strong> {formatted.message}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => void ordersQuery.refetch()}
                  >
                    <RefreshCw className="mr-1.5 size-3" />
                    Reintentar
                  </Button>
                </div>
              );
            })()
          ) : filteredOrders.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm text-muted-foreground">
                {orders.length === 0
                  ? "Aún no hay pedidos registrados. Usa «Nuevo pedido» para registrar tu primera venta."
                  : "No hay pedidos que coincidan con los filtros actuales."}
              </p>
            </div>
          ) : (
            filteredOrders.map((order) => {
              const isExpanded = Boolean(expandedOrderIds[order.id]);
              const shippingLabel =
                ORDER_SHIPPING_LABEL[order.shipping_method] ?? order.shipping_method;
              const paymentLabel = getPaymentLabel(order.payment_method);

              return (
                <div key={order.id} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold tabular-nums">
                          {order.order_number} · {formatMXN(Number(order.total))}
                        </p>
                        <Badge variant={getStatusBadgeVariant(order.status)}>
                          {getStatusLabel(order.status)}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {getChannelLabel(order.sales_channel)}
                        </Badge>
                        {order.shipping_cost_pending ? (
                          <Badge variant="outline" className="text-[11px]">
                            Envío pendiente (provisional)
                          </Badge>
                        ) : null}
                        {order.has_backorder_items ? (
                          <Badge variant="outline" className="text-[11px]">
                            Incluye sobre pedido
                          </Badge>
                        ) : null}
                      </div>

                      <p className="text-xs text-muted-foreground">
                        {new Date(order.created_at).toLocaleString("es-MX")} · {order.customer_name}
                        {order.customer_phone ? ` · ${order.customer_phone}` : ""}
                        {order.customer_email ? ` · ${order.customer_email}` : " · Sin correo"}
                        {order.user_id ? " · Registrado" : " · Invitado"}
                      </p>

                      <p className="text-xs text-muted-foreground">
                        {Array.isArray(order.items) && order.items.length > 0
                          ? order.items.map((i) => `${i.qty} × ${i.name}`).join(" · ")
                          : `${order.items_count} artículo(s)`}
                      </p>

                      <p className="text-xs text-muted-foreground">
                        Envío: {shippingLabel}
                        {order.shipping_postal_code ? ` (CP ${order.shipping_postal_code})` : ""} ·
                        Pago: {paymentLabel}
                        {order.accounting === null
                          ? ` · Contabilidad histórica: ${ADMIN_VALUE_UNAVAILABLE_LABEL}`
                          : order.accounting.actual_net_amount != null
                            ? ` · Neto real: ${formatMXN(Number(order.accounting.actual_net_amount))}`
                            : Number(order.accounting.internal_commission_amount) > 0
                              ? ` · Neto est.: ${formatMXN(Number(order.accounting.estimated_net_amount))}`
                              : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant={isExpanded ? "secondary" : "outline"}
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => toggleDetails(order.id)}
                        aria-expanded={isExpanded}
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="mr-1 size-3.5" />
                            Ocultar detalle
                          </>
                        ) : (
                          <>
                            <ChevronDown className="mr-1 size-3.5" />
                            Gestionar / Detalle
                          </>
                        )}
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <OrderDetailExpanded
                      orderId={order.id}
                      protectionStatus={protectionStatus}
                      onEditPending={(detail) => {
                        setEditingOrder(detail);
                        setCreateDialogOpen(true);
                      }}
                      onRequestConfirmPayment={openConfirmPayment}
                      onRequestCancel={openCancelOrder}
                      onRequestShip={openShipOrder}
                      onRequestDeliver={openDeliverOrder}
                      onOpenReconstructLine={(orderNumber, item) =>
                        setReconstructTarget({ orderNumber, item })
                      }
                    />
                  ) : null}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Diálogo crear / editar pedido pendiente */}
      <ManualOrderDialog
        open={createDialogOpen}
        onOpenChange={(open) => {
          setCreateDialogOpen(open);
          if (!open) setEditingOrder(null);
        }}
        editingOrder={editingOrder}
        onSaved={(orderId) => {
          setExpandedOrderIds((prev) => ({ ...prev, [orderId]: true }));
        }}
      />

      {/* Diálogo confirmación explícita de pago (pending -> paid) */}
      <AlertDialog
        open={Boolean(confirmPaymentOrder)}
        onOpenChange={(open) => {
          if (!open && !confirmPaymentMutation.isPending) setConfirmPaymentOrder(null);
        }}
      >
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Confirmar pago del pedido {confirmPaymentOrder?.order_number}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Al confirmar el pago, el pedido pasará a <strong>Pagado / Confirmado</strong>, sus
              artículos e importes quedarán inmutables y se descontará atómicamente el inventario de
              productos con stock controlado.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {confirmPaymentOrder && paymentPreview ? (
            <div className="space-y-3 text-xs">
              <div className="rounded-md border border-border bg-surface p-3">
                <div className="flex justify-between font-semibold tabular-nums">
                  <span>Total a confirmar:</span>
                  <span>{formatMXN(Number(confirmPaymentOrder.total))}</span>
                </div>
                <p className="mt-1 text-muted-foreground">
                  Método: {getPaymentLabel(confirmPaymentOrder.payment_method)}
                </p>
                {confirmPaymentOrder.shipping_cost_pending ? (
                  <div
                    role="alert"
                    className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 font-medium text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
                  >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                    <span>
                      Aviso: el costo de envío sigue marcado como pendiente de acordar. Si ya
                      acordaste el monto, edita el pedido antes de confirmar.
                    </span>
                  </div>
                ) : null}
              </div>

              {paymentPreview.blockingReasons.length > 0 ? (
                <div className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
                  <p className="font-semibold">No es posible confirmar el pago:</p>
                  {paymentPreview.blockingReasons.map((reason, idx) => (
                    <p key={idx}>• {reason}</p>
                  ))}
                </div>
              ) : null}

              {paymentPreview.trackedDeductions.length > 0 ? (
                <div className="space-y-1.5 rounded-md border border-border p-3">
                  <p className="font-semibold text-foreground">
                    Inventario a descontar al confirmar:
                  </p>
                  {paymentPreview.trackedDeductions.map((item) => (
                    <div
                      key={item.productId}
                      className={`flex justify-between tabular-nums ${
                        item.sufficient ? "text-muted-foreground" : "font-medium text-destructive"
                      }`}
                    >
                      <span className="truncate pr-2">
                        {item.qtyRequired} × {item.name}
                      </span>
                      <span className="shrink-0">
                        Stock: {item.currentStock} → {item.stockAfter}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {paymentPreview.backorderItems.length > 0 ? (
                <div className="space-y-1 rounded-md border border-border p-3">
                  <p className="font-semibold text-foreground">
                    Productos sobre pedido (sin descuento de stock):
                  </p>
                  {paymentPreview.backorderItems.map((b, idx) => (
                    <p key={idx} className="text-muted-foreground">
                      • {b.qty} × {b.name} — se registrará para abastecimiento con proveedor.
                    </p>
                  ))}
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="space-y-1">
                  <Label htmlFor="confirm-pay-ref" className="text-xs">
                    Referencia o folio del pago (opcional, sin datos de tarjeta)
                  </Label>
                  <Input
                    id="confirm-pay-ref"
                    value={confirmPayRef}
                    onChange={(e) => setConfirmPayRef(e.target.value)}
                    placeholder="Ej. Clave rastreo SPEI / folio recibo"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="confirm-pay-notes" className="text-xs">
                    Nota interna de confirmación (opcional)
                  </Label>
                  <Input
                    id="confirm-pay-notes"
                    value={confirmPayNotes}
                    onChange={(e) => setConfirmPayNotes(e.target.value)}
                    placeholder="Ej. Comprobante validado en banca"
                    className="h-8 text-xs"
                  />
                </div>
              </div>
            </div>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirmPaymentMutation.isPending}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={confirmPaymentMutation.isPending || !paymentPreview?.canConfirm}
              onClick={(e) => {
                e.preventDefault();
                if (confirmPaymentInFlightRef.current || confirmPaymentMutation.isPending) return;
                confirmPaymentInFlightRef.current = true;
                confirmPaymentMutation.mutate();
              }}
            >
              {confirmPaymentMutation.isPending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : null}
              Confirmar pago y aplicar inventario
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Diálogo confirmación explícita de cancelación (pending | paid -> cancelled) */}
      <AlertDialog
        open={Boolean(cancelOrderTarget)}
        onOpenChange={(open) => {
          if (!open && !cancelOrderMutation.isPending) setCancelOrderTarget(null);
        }}
      >
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Cancelar pedido {cancelOrderTarget?.order_number}
            </AlertDialogTitle>
            <AlertDialogDescription>
              El pedido quedará en estado <strong>Cancelado</strong> y conservará su historial
              completo (nunca se elimina del sistema).
            </AlertDialogDescription>
          </AlertDialogHeader>

          {cancelOrderTarget && cancellationPreview ? (
            <div className="space-y-3 text-xs">
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
                <span className="leading-relaxed">
                  {cancellationPreview.noAutomaticRefundNotice}
                </span>
              </div>

              {cancellationPreview.blockingReason ? (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
                  {cancellationPreview.blockingReason}
                </div>
              ) : null}

              {cancellationPreview.willRestoreInventory ? (
                <div className="space-y-1.5 rounded-md border border-border p-3">
                  <p className="font-semibold text-foreground">
                    Inventario que se restaurará exactamente desde movimientos previos:
                  </p>
                  {cancellationPreview.restorations.map((r) => (
                    <div
                      key={r.movementId}
                      className="flex justify-between tabular-nums text-muted-foreground"
                    >
                      <span className="truncate pr-2">{r.productName}</span>
                      <span className="shrink-0 font-semibold text-emerald-700 dark:text-emerald-400">
                        +{r.quantity} u.
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Este pedido no tiene descuentos de inventario pendientes por restaurar.
                </p>
              )}

              <div className="space-y-1">
                <Label htmlFor="cancel-order-reason" className="text-xs">
                  Motivo de cancelación (recomendado)
                </Label>
                <Textarea
                  id="cancel-order-reason"
                  rows={2}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Ej. Cliente desistió antes del envío / pago no recibido"
                  className="text-xs"
                />
              </div>
            </div>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelOrderMutation.isPending}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelOrderMutation.isPending || !cancellationPreview?.allowed}
              onClick={(e) => {
                e.preventDefault();
                if (cancelInFlightRef.current || cancelOrderMutation.isPending) return;
                cancelInFlightRef.current = true;
                cancelOrderMutation.mutate();
              }}
              className={buttonVariants({ variant: "destructive" })}
            >
              {cancelOrderMutation.isPending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : null}
              Confirmar cancelación
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Diálogo marcar como enviado */}
      <Dialog
        open={Boolean(shipOrderTarget)}
        onOpenChange={(open) => {
          if (!open && !shipOrderMutation.isPending) setShipOrderTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Marcar pedido {shipOrderTarget?.order_number} como Enviado</DialogTitle>
            <DialogDescription>
              Puedes registrar paquetería y número de guía. Una vez enviado, el pedido ya no podrá
              cancelarse en el flujo ordinario.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1 text-xs">
            <div className="space-y-1">
              <Label htmlFor="ship-carrier" className="text-xs">
                Paquetería / Mensajería (opcional)
              </Label>
              <Input
                id="ship-carrier"
                value={shipCarrier}
                onChange={(e) => setShipCarrier(e.target.value)}
                placeholder="Ej. Estafeta, FedEx, DHL, Uber"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ship-tracking" className="text-xs">
                Número de guía (opcional)
              </Label>
              <Input
                id="ship-tracking"
                value={shipTracking}
                onChange={(e) => setShipTracking(e.target.value)}
                placeholder="Guía de rastreo"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ship-notes" className="text-xs">
                Nota interna (opcional)
              </Label>
              <Input
                id="ship-notes"
                value={shipNotes}
                onChange={(e) => setShipNotes(e.target.value)}
                placeholder="Ej. Entregado a recolección 14:30"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShipOrderTarget(null)}
              disabled={shipOrderMutation.isPending}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={shipOrderMutation.isPending}
              onClick={() => {
                if (shipInFlightRef.current || shipOrderMutation.isPending) return;
                shipInFlightRef.current = true;
                shipOrderMutation.mutate();
              }}
            >
              {shipOrderMutation.isPending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : null}
              Marcar como enviado
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Diálogo marcar como entregado */}
      <AlertDialog
        open={Boolean(deliverOrderTarget)}
        onOpenChange={(open) => {
          if (!open && !deliverOrderMutation.isPending) setDeliverOrderTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Marcar pedido {deliverOrderTarget?.order_number} como Entregado
            </AlertDialogTitle>
            <AlertDialogDescription>
              El pedido pasará a estado final <strong>Entregado</strong> y no podrá cambiar de
              estado ni cancelarse en el flujo ordinario.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deliverOrderMutation.isPending}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={deliverOrderMutation.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (deliverInFlightRef.current || deliverOrderMutation.isPending) return;
                deliverInFlightRef.current = true;
                deliverOrderMutation.mutate();
              }}
            >
              {deliverOrderMutation.isPending ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" />
              ) : null}
              Confirmar entrega
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Diálogo administrativo de reconstrucción histórica (fail-closed) */}
      <LegacyAssemblyReconstructionDialog
        open={Boolean(reconstructTarget)}
        onOpenChange={(open) => {
          if (!open) setReconstructTarget(null);
        }}
        orderNumber={reconstructTarget?.orderNumber ?? ""}
        orderItem={reconstructTarget?.item ?? null}
        protectionStatus={protectionStatus}
      />
    </div>
  );
}
