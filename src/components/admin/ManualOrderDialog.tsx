import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Loader2,
  Minus,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserX,
  Wrench,
  Cpu,
  FileText,
} from "lucide-react";
import { toast } from "sonner";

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
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  describePendingOrderEditCategories,
  formatAdminDeductionMoney,
  formatAdminSignedMoneyOrUnavailable,
  formatAdminUiError,
  getCommissionAbsorptionPresentation,
  resolveRatePolicyUiState,
} from "@/lib/admin-order-ui";
import {
  COMMISSION_ABSORPTION_MODE_LABELS,
  formatExactPercent,
} from "@/lib/financing";
import {
  defaultPaymentChannelForMethod,
  isMsiOrderPaymentMethod,
  ORDER_ITEM_TYPE_LABELS,
  ORDER_PAYMENT_CHANNEL_LABELS,
  ORDER_PAYMENT_CHANNELS,
  ORDER_PAYMENT_METHOD_LABELS,
  ORDER_PAYMENT_METHODS,
  ORDER_SALES_CHANNEL_LABELS,
  ORDER_SALES_CHANNELS,
  type OrderItemType,
  type OrderPaymentChannel,
  type OrderPaymentMethod,
  type OrderSalesChannel,
} from "@/lib/order-state";
import {
  calculateAdminOrderFinancials,
  generateOrderOperationKey,
  validateMsiSelectionForOrder,
} from "@/lib/orders-admin.shared";
import {
  ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE,
  COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
  COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE,
  MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH,
  MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH,
  buildAllowedArchivedLineQuoteMap,
  hasPendingOrderAssemblyCommercialChange,
  isArchivedQuoteAllowedOnLine,
  normalizeCommercialAssemblyChangeReason,
  orderItemsContainAssembly,
} from "@/lib/assembly-order-guard";
import {
  buildOrderFinancialChangeImpact,
  classifyPendingOrderEdit,
  FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE,
  FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE,
  MAX_FINANCIAL_CHANGE_REASON_LENGTH,
  MIN_FINANCIAL_CHANGE_REASON_LENGTH,
  normalizeFinancialChangeReason,
} from "@/lib/order-financial-protection";
import {
  detectAmbiguousLegacyAssemblyCommercialEdit,
  evaluatePreMigration08PendingOrderTransition,
  LEGACY_COMMISSION_UNAVAILABLE_LABEL,
  LEGACY_NET_UNAVAILABLE_LABEL,
} from "@/lib/order-legacy-compatibility";
import {
  createManualOrder,
  getManualOrderFormOptions,
  updatePendingManualOrder,
} from "@/lib/orders.functions";
import {
  containsSensitiveCardData,
  manualOrderInputSchema,
  ORDER_SHIPPING_LABEL,
  ORDER_SHIPPING_METHODS,
  pendingOrderUpdateInputSchema,
  type AdminOrderDetailRecord,
  type CommissionRatePolicy,
  type ManualOrderAssemblyOption,
  type ManualOrderCatalogProduct,
  type ManualOrderFormInput,
  type ManualOrderServiceOption,
  type OrderShippingMethod,
  type PendingOrderUpdateFormInput,
} from "@/lib/orders.shared";
import {
  getProductAvailabilityLabel,
  resolveProductAvailability,
} from "@/lib/product-availability";
import { formatMXN } from "@/lib/store-data";

type DraftLineItem = {
  localId: string;
  existingItemId: string | null;
  refreshSnapshot: boolean;
  item_type: OrderItemType;
  product_id: string | null;
  service_id: string | null;
  assembly_quote_id: string | null;
  name: string;
  sku: string | null;
  image_url: string | null;
  inventory_mode: string | null;
  current_stock: number | null;
  qty: number;
  unit_price: string;
  discount_amount: string;
  notes: string;
};

type ManualOrderDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingOrder?: AdminOrderDetailRecord | null;
  onSaved?: (orderId: string) => void;
};

function parseNumericPriceFromService(rawPrice: string): number {
  const cleaned = rawPrice.replace(/[^0-9.]/g, "");
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function makeLocalId(): string {
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ManualOrderDialog({
  open,
  onOpenChange,
  editingOrder = null,
  onSaved,
}: ManualOrderDialogProps) {
  const isEditing = Boolean(editingOrder);
  const queryClient = useQueryClient();
  const fetchOptions = getManualOrderFormOptions;
  const runCreateOrder = createManualOrder;
  const runUpdateOrder = updatePendingManualOrder;

  const [operationKey, setOperationKey] = useState<string>(() =>
    generateOrderOperationKey("create-order"),
  );
  const [customerMode, setCustomerMode] = useState<"guest" | "registered">("guest");
  const [userId, setUserId] = useState<string>("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [salesChannel, setSalesChannel] = useState<OrderSalesChannel>("whatsapp");

  const [shippingMethod, setShippingMethod] = useState<OrderShippingMethod>("convenir");
  const [shippingAddress, setShippingAddress] = useState("");
  const [shippingPostalCode, setShippingPostalCode] = useState("");
  const [shippingReferences, setShippingReferences] = useState("");
  const [shippingCarrier, setShippingCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [shippingCostPending, setShippingCostPending] = useState(false);
  const [shippingCost, setShippingCost] = useState("0");

  const [paymentMethod, setPaymentMethod] = useState<OrderPaymentMethod>("convenir");
  const [paymentChannel, setPaymentChannel] = useState<OrderPaymentChannel>("convenir");
  const [msiMonths, setMsiMonths] = useState<string>("3");
  const [isHistoricalSale, setIsHistoricalSale] = useState(false);
  const [paymentReference, setPaymentReference] = useState("");

  const [discountAmount, setDiscountAmount] = useState("0");
  const [discountReason, setDiscountReason] = useState("");
  const [notes, setNotes] = useState("");
  const [adminNotes, setAdminNotes] = useState("");

  const [items, setItems] = useState<DraftLineItem[]>([]);
  const [productSearch, setProductSearch] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualSku, setManualSku] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [manualQty, setManualQty] = useState("1");
  const [confirmCommercialAssemblyChange, setConfirmCommercialAssemblyChange] = useState(false);
  const [commercialAssemblyChangeReason, setCommercialAssemblyChangeReason] = useState("");
  const [commissionRatePolicy, setCommissionRatePolicy] =
    useState<CommissionRatePolicy>("keep_historical");
  const [confirmFinancialChange, setConfirmFinancialChange] = useState(false);
  const [financialChangeReason, setFinancialChangeReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const saveInFlightRef = useRef(false);

  const optionsQuery = useQuery({
    queryKey: ["admin-manual-order-options"],
    queryFn: () => fetchOptions(),
    enabled: open,
    staleTime: 30_000,
  });

  const financingConfig = optionsQuery.data?.financingConfig ?? null;
  const catalogProducts = useMemo(
    () => optionsQuery.data?.products ?? [],
    [optionsQuery.data?.products],
  );
  const catalogServices = optionsQuery.data?.services ?? [];
  const assemblyQuotes = useMemo(
    () => optionsQuery.data?.assemblies ?? [],
    [optionsQuery.data?.assemblies],
  );
  const registeredCustomers = optionsQuery.data?.customers ?? [];
  // Política fail-closed: mientras no exista confirmación explícita del servidor,
  // la creación y modificación comercial de ensambles permanece bloqueada.
  const assemblyOrdersReady = optionsQuery.data?.assemblyOrdersReady === true;
  const assemblyBlockedMessage =
    optionsQuery.data?.assemblyOrdersBlockedMessage ?? ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE;

  // Hidratar formulario al abrir (creación limpia o edición de pendiente)
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setProductSearch("");
    setManualName("");
    setManualSku("");
    setManualPrice("");
    setManualQty("1");
    setConfirmCommercialAssemblyChange(false);
    setCommercialAssemblyChangeReason("");
    setCommissionRatePolicy("keep_historical");
    setConfirmFinancialChange(false);
    setFinancialChangeReason("");
    setDiscardConfirmOpen(false);
    saveInFlightRef.current = false;

    if (editingOrder) {
      setCustomerMode(editingOrder.user_id ? "registered" : "guest");
      setUserId(editingOrder.user_id ?? "");
      setCustomerName(editingOrder.customer_name);
      setCustomerPhone(editingOrder.customer_phone ?? "");
      setCustomerEmail(editingOrder.customer_email ?? "");
      setSalesChannel(
        (ORDER_SALES_CHANNELS as readonly string[]).includes(editingOrder.sales_channel ?? "")
          ? (editingOrder.sales_channel as OrderSalesChannel)
          : "whatsapp",
      );
      setShippingMethod(
        (ORDER_SHIPPING_METHODS as readonly string[]).includes(editingOrder.shipping_method)
          ? (editingOrder.shipping_method as OrderShippingMethod)
          : "convenir",
      );
      setShippingAddress(editingOrder.shipping_address ?? "");
      setShippingPostalCode(editingOrder.shipping_postal_code ?? "");
      setShippingReferences(editingOrder.shipping_references ?? "");
      setShippingCarrier(editingOrder.shipping_carrier ?? "");
      setTrackingNumber(editingOrder.tracking_number ?? "");
      setShippingCostPending(Boolean(editingOrder.shipping_cost_pending));
      setShippingCost(String(Number(editingOrder.shipping_cost ?? 0)));
      const hydratedPaymentMethod: OrderPaymentMethod = (
        ORDER_PAYMENT_METHODS as readonly string[]
      ).includes(editingOrder.payment_method)
        ? (editingOrder.payment_method as OrderPaymentMethod)
        : "convenir";
      setPaymentMethod(hydratedPaymentMethod);
      setPaymentChannel(
        (ORDER_PAYMENT_CHANNELS as readonly string[]).includes(editingOrder.payment_channel ?? "")
          ? (editingOrder.payment_channel as OrderPaymentChannel)
          : defaultPaymentChannelForMethod(hydratedPaymentMethod),
      );
      setMsiMonths(editingOrder.msi_months ? String(editingOrder.msi_months) : "3");
      setIsHistoricalSale(false);
      setPaymentReference(editingOrder.payment_reference ?? "");
      setDiscountAmount(String(Number(editingOrder.discount_amount ?? 0)));
      setDiscountReason(editingOrder.accounting?.discount_reason ?? "");
      setNotes(editingOrder.notes ?? "");
      setAdminNotes(editingOrder.accounting?.admin_notes ?? "");

      const hydratedItems: DraftLineItem[] = editingOrder.order_items.map((line) => {
        const liveStock = line.product_id
          ? editingOrder.current_product_stocks[line.product_id]
          : undefined;
        return {
          localId: line.id,
          existingItemId: line.id,
          refreshSnapshot: false,
          item_type: line.item_type,
          product_id: line.product_id,
          service_id: line.service_id,
          assembly_quote_id: line.assembly_quote_id,
          name: line.name,
          sku: line.sku,
          image_url: line.image_url,
          inventory_mode: liveStock?.inventory_mode ?? line.inventory_mode_snapshot,
          current_stock: liveStock ? liveStock.stock : null,
          qty: line.qty,
          unit_price: String(Number(line.unit_price)),
          discount_amount: String(Number(line.discount_amount ?? 0)),
          notes: line.notes ?? "",
        };
      });
      setItems(hydratedItems);
    } else {
      setOperationKey(generateOrderOperationKey("create-order"));
      setCustomerMode("guest");
      setUserId("");
      setCustomerName("");
      setCustomerPhone("");
      setCustomerEmail("");
      setSalesChannel("whatsapp");
      setShippingMethod("convenir");
      setShippingAddress("");
      setShippingPostalCode("");
      setShippingReferences("");
      setShippingCarrier("");
      setTrackingNumber("");
      setShippingCostPending(false);
      setShippingCost("0");
      setPaymentMethod("convenir");
      setPaymentChannel("convenir");
      setMsiMonths(String(financingConfig?.msi_enabled_months[0] ?? 3));
      setIsHistoricalSale(false);
      setPaymentReference("");
      setDiscountAmount("0");
      setDiscountReason("");
      setNotes("");
      setAdminNotes("");
      setItems([]);
    }
  }, [open, editingOrder, financingConfig?.msi_enabled_months]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return catalogProducts.slice(0, 12);
    return catalogProducts
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? "").toLowerCase().includes(q) ||
          p.slug.toLowerCase().includes(q),
      )
      .slice(0, 20);
  }, [catalogProducts, productSearch]);

  const addCatalogProduct = (product: ManualOrderCatalogProduct) => {
    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (line) => line.item_type === "product" && line.product_id === product.id,
      );
      if (existingIdx >= 0) {
        return prev.map((line, i) =>
          i === existingIdx ? { ...line, qty: Math.min(100, line.qty + 1) } : line,
        );
      }
      return [
        ...prev,
        {
          localId: makeLocalId(),
          existingItemId: null,
          refreshSnapshot: false,
          item_type: "product",
          product_id: product.id,
          service_id: null,
          assembly_quote_id: null,
          name: product.name,
          sku: product.sku,
          image_url: product.image_url,
          inventory_mode: product.inventory_mode,
          current_stock: product.stock,
          qty: 1,
          unit_price: String(product.price),
          discount_amount: "0",
          notes: "",
        },
      ];
    });
  };

  const addServiceOption = (service: ManualOrderServiceOption) => {
    const suggestedPrice = parseNumericPriceFromService(service.price);
    setItems((prev) => [
      ...prev,
      {
        localId: makeLocalId(),
        existingItemId: null,
        refreshSnapshot: false,
        item_type: "service",
        product_id: null,
        service_id: service.id,
        assembly_quote_id: null,
        name: service.name,
        sku: null,
        image_url: null,
        inventory_mode: null,
        current_stock: null,
        qty: 1,
        unit_price: String(suggestedPrice),
        discount_amount: "0",
        notes: service.price ? `Tarifa referencia: ${service.price}` : "",
      },
    ]);
  };

  const addAssemblyOption = (quote: ManualOrderAssemblyOption) => {
    if (!assemblyOrdersReady) {
      toast.error(assemblyBlockedMessage);
      return;
    }
    setItems((prev) => [
      ...prev,
      {
        localId: makeLocalId(),
        existingItemId: null,
        refreshSnapshot: false,
        item_type: "assembly",
        product_id: null,
        service_id: null,
        assembly_quote_id: quote.id,
        name: quote.project_name,
        sku: quote.folio,
        image_url: null,
        inventory_mode: null,
        current_stock: null,
        qty: 1,
        unit_price: String(quote.total),
        discount_amount: "0",
        notes: `Cotización ${quote.folio} (${quote.customer_name})`,
      },
    ]);
  };

  const addManualLine = () => {
    const cleanName = manualName.trim();
    const parsedPrice = Number.parseFloat(manualPrice);
    const parsedQty = Number.parseInt(manualQty, 10);
    if (!cleanName) {
      toast.error("Escribe el nombre o descripción del concepto manual.");
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      toast.error("Ingresa un precio unitario válido (0 o mayor).");
      return;
    }
    if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 100) {
      toast.error("La cantidad debe ser un entero entre 1 y 100.");
      return;
    }

    setItems((prev) => [
      ...prev,
      {
        localId: makeLocalId(),
        existingItemId: null,
        refreshSnapshot: false,
        item_type: "manual",
        product_id: null,
        service_id: null,
        assembly_quote_id: null,
        name: cleanName,
        sku: manualSku.trim() || null,
        image_url: null,
        inventory_mode: null,
        current_stock: null,
        qty: parsedQty,
        unit_price: String(parsedPrice),
        discount_amount: "0",
        notes: "",
      },
    ]);
    setManualName("");
    setManualSku("");
    setManualPrice("");
    setManualQty("1");
  };

  const updateLine = (localId: string, patch: Partial<DraftLineItem>) => {
    if (!assemblyOrdersReady) {
      const target = items.find((line) => line.localId === localId);
      const touchesCommercialAssemblyField =
        patch.qty !== undefined ||
        patch.unit_price !== undefined ||
        patch.discount_amount !== undefined ||
        patch.assembly_quote_id !== undefined ||
        patch.item_type !== undefined ||
        patch.refreshSnapshot !== undefined;
      if (
        (target?.item_type === "assembly" || patch.item_type === "assembly") &&
        touchesCommercialAssemblyField
      ) {
        toast.error(assemblyBlockedMessage);
        return;
      }
    }
    setItems((prev) =>
      prev.map((line) => (line.localId === localId ? { ...line, ...patch } : line)),
    );
  };

  const removeLine = (localId: string) => {
    if (!assemblyOrdersReady) {
      const target = items.find((line) => line.localId === localId);
      if (target?.item_type === "assembly") {
        toast.error(assemblyBlockedMessage);
        return;
      }
    }
    setItems((prev) => prev.filter((line) => line.localId !== localId));
  };

  const handleSelectRegisteredCustomer = (selectedId: string) => {
    setUserId(selectedId);
    const found = registeredCustomers.find((c) => c.id === selectedId);
    if (found) {
      if (!customerName.trim() || isEditing === false) {
        setCustomerName(found.full_name);
      }
      if (found.email) {
        setCustomerEmail(found.email);
      }
    }
  };

  // Vista previa financiera reactiva en centavos enteros
  const financialPreview = useMemo(() => {
    if (items.length === 0) return { data: null, error: null as string | null };
    if (!financingConfig) {
      return { data: null, error: null };
    }
    try {
      const parsedItems = items.map((line) => ({
        qty: Math.max(1, Math.trunc(line.qty)),
        unit_price: Number.parseFloat(line.unit_price) || 0,
        discount_amount: Number.parseFloat(line.discount_amount) || 0,
      }));
      const disc = Number.parseFloat(discountAmount) || 0;
      const ship = Number.parseFloat(shippingCost) || 0;
      const preview = calculateAdminOrderFinancials({
        items: parsedItems,
        discount_amount: disc,
        shipping_method: shippingMethod,
        shipping_cost: ship,
        shipping_cost_pending: shippingCostPending,
        payment_method: paymentMethod,
        payment_channel: paymentChannel,
        msi_months: isMsiOrderPaymentMethod(paymentMethod)
          ? Number.parseInt(msiMonths, 10) || null
          : null,
        financingConfig,
      });
      return { data: preview, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : "Error en el cálculo de importes.",
      };
    }
  }, [
    items,
    discountAmount,
    shippingCost,
    shippingMethod,
    shippingCostPending,
    paymentMethod,
    paymentChannel,
    msiMonths,
    financingConfig,
  ]);

  const editClassification = useMemo(() => {
    if (!isEditing || !editingOrder) return null;
    return classifyPendingOrderEdit({
      existingOrder: editingOrder,
      existingItems: editingOrder.order_items,
      existingAccounting: editingOrder.accounting,
      incomingOrder: {
        user_id: customerMode === "registered" ? userId || null : null,
        customer_name: customerName,
        customer_phone: customerPhone,
        customer_email: customerEmail.trim() || null,
        sales_channel: salesChannel,
        shipping_method: shippingMethod,
        shipping_address: shippingAddress.trim() || null,
        shipping_postal_code: shippingPostalCode.trim() || null,
        shipping_references: shippingReferences.trim() || null,
        shipping_carrier: shippingCarrier.trim() || null,
        tracking_number: trackingNumber.trim() || null,
        shipping_cost_pending: shippingMethod === "recoger_tienda" ? false : shippingCostPending,
        shipping_cost:
          shippingMethod === "recoger_tienda" || shippingCostPending
            ? 0
            : Number.parseFloat(shippingCost) || 0,
        payment_method: paymentMethod,
        payment_channel: paymentChannel,
        msi_months: isMsiOrderPaymentMethod(paymentMethod)
          ? Number.parseInt(msiMonths, 10) || null
          : null,
        is_historical_sale: isHistoricalSale,
        payment_reference: paymentReference.trim() || null,
        discount_amount: Number.parseFloat(discountAmount) || 0,
        discount_reason: discountReason.trim() || null,
        notes: notes.trim() || null,
        admin_notes: adminNotes.trim() || null,
        items: items.map((line) => ({
          id: line.existingItemId,
          item_type: line.item_type,
          product_id: line.product_id,
          service_id: line.service_id,
          assembly_quote_id: line.assembly_quote_id,
          name: line.name,
          sku: line.sku,
          qty: line.qty,
          unit_price: line.unit_price,
          discount_amount: line.discount_amount,
          notes: line.notes.trim() || null,
          refresh_assembly_snapshot: line.refreshSnapshot,
        })),
      },
      ratePolicy: commissionRatePolicy,
    });
  }, [
    isEditing,
    editingOrder,
    customerMode,
    userId,
    customerName,
    customerPhone,
    customerEmail,
    salesChannel,
    shippingMethod,
    shippingAddress,
    shippingPostalCode,
    shippingReferences,
    shippingCarrier,
    trackingNumber,
    shippingCostPending,
    shippingCost,
    paymentMethod,
    paymentChannel,
    msiMonths,
    isHistoricalSale,
    paymentReference,
    discountAmount,
    discountReason,
    notes,
    adminNotes,
    items,
    commissionRatePolicy,
  ]);

  const financialImpact = useMemo(() => {
    if (!isEditing || !editingOrder || !editClassification) return null;
    return buildOrderFinancialChangeImpact({
      classification: editClassification,
      existingOrder: editingOrder,
      existingAccounting: editingOrder.accounting,
      incomingOrder: {
        user_id: customerMode === "registered" ? userId || null : null,
        customer_name: customerName,
        customer_phone: customerPhone,
        customer_email: customerEmail.trim() || null,
        sales_channel: salesChannel,
        shipping_method: shippingMethod,
        shipping_cost_pending: shippingMethod === "recoger_tienda" ? false : shippingCostPending,
        shipping_cost:
          shippingMethod === "recoger_tienda" || shippingCostPending
            ? 0
            : Number.parseFloat(shippingCost) || 0,
        payment_method: paymentMethod,
        payment_channel: paymentChannel,
        msi_months: isMsiOrderPaymentMethod(paymentMethod)
          ? Number.parseInt(msiMonths, 10) || null
          : null,
        is_historical_sale: isHistoricalSale,
        discount_amount: Number.parseFloat(discountAmount) || 0,
        items: items.map((line) => ({
          id: line.existingItemId,
          item_type: line.item_type,
          assembly_quote_id: line.assembly_quote_id,
          qty: line.qty,
          unit_price: line.unit_price,
          discount_amount: line.discount_amount,
        })),
      },
      currentTariffPreview: financialPreview.data,
      financingConfig,
      ratePolicy: commissionRatePolicy,
    });
  }, [
    isEditing,
    editingOrder,
    editClassification,
    customerMode,
    userId,
    customerName,
    customerPhone,
    customerEmail,
    salesChannel,
    shippingMethod,
    shippingCostPending,
    shippingCost,
    paymentMethod,
    paymentChannel,
    msiMonths,
    isHistoricalSale,
    discountAmount,
    items,
    financialPreview.data,
    financingConfig,
    commissionRatePolicy,
  ]);

  const msiValidation = useMemo(() => {
    if (isEditing && editClassification && !editClassification.requiresCurrentTariffValidation) {
      return { valid: true };
    }
    if (!financialPreview.data || !financingConfig) {
      return { valid: true };
    }
    return validateMsiSelectionForOrder({
      paymentMethod,
      msiMonths: isMsiOrderPaymentMethod(paymentMethod)
        ? Number.parseInt(msiMonths, 10) || null
        : null,
      orderTotal: financialPreview.data.total,
      financingConfig,
      isHistoricalSale,
      paymentChannel,
    });
  }, [
    isEditing,
    editClassification,
    paymentMethod,
    msiMonths,
    financialPreview.data,
    financingConfig,
    isHistoricalSale,
    paymentChannel,
  ]);

  const hasCommercialAssemblyChange = useMemo(() => {
    if (!isEditing || !editingOrder) return false;
    return hasPendingOrderAssemblyCommercialChange(
      editingOrder.order_items,
      items.map((line) => ({
        id: line.existingItemId,
        item_type: line.item_type,
        assembly_quote_id: line.assembly_quote_id,
        qty: line.qty,
        unit_price: line.unit_price,
        discount_amount: line.discount_amount,
        refresh_assembly_snapshot: line.refreshSnapshot,
      })),
    );
  }, [isEditing, editingOrder, items]);

  const requiresFinancialConfirmation = Boolean(
    isEditing && editClassification?.requiresFinancialConfirmation,
  );
  const ratePolicyUi = useMemo(
    () =>
      resolveRatePolicyUiState({
        classification: editClassification,
        userSelectedPolicy: commissionRatePolicy,
      }),
    [editClassification, commissionRatePolicy],
  );
  const editCategorySummaries = useMemo(
    () => describePendingOrderEditCategories(editClassification),
    [editClassification],
  );
  const historicalRatesBlocked = Boolean(
    isEditing &&
      editClassification &&
      !editClassification.isPurelyOperational &&
      commissionRatePolicy === "keep_historical" &&
      !editClassification.historicalRatesApplicable,
  );
  const isDirty = useMemo(() => {
    if (isEditing) {
      return Boolean(
        editClassification &&
          (editClassification.hasOperationalChange ||
            editClassification.hasCommercialChange ||
            editClassification.hasFinancialChange),
      );
    }
    return Boolean(
      items.length > 0 ||
        customerName.trim().length > 0 ||
        customerPhone.trim().length > 0 ||
        customerEmail.trim().length > 0 ||
        notes.trim().length > 0 ||
        adminNotes.trim().length > 0,
    );
  }, [
    isEditing,
    editClassification,
    items.length,
    customerName,
    customerPhone,
    customerEmail,
    notes,
    adminNotes,
  ]);

  const hasAnyAssemblyInDraft = useMemo(() => orderItemsContainAssembly(items), [items]);
  const isAssemblyActionBlockedByMigration08 =
    !assemblyOrdersReady && (isEditing ? hasCommercialAssemblyChange : hasAnyAssemblyInDraft);

  const ambiguousLegacyAssemblyCheck = useMemo(() => {
    if (!isEditing || !editingOrder) {
      return { blocked: false as const, reason: null, affectedLineIds: [] as string[] };
    }
    return detectAmbiguousLegacyAssemblyCommercialEdit({
      existingItems: editingOrder.order_items,
      incomingItems: items.map((line) => ({
        id: line.existingItemId,
        item_type: line.item_type,
        assembly_quote_id: line.assembly_quote_id,
        qty: line.qty,
        unit_price: line.unit_price,
        discount_amount: line.discount_amount,
        refresh_assembly_snapshot: line.refreshSnapshot,
      })),
      existingSnapshots: editingOrder.assembly_snapshots ?? [],
      existingSnapshotHistory: editingOrder.assembly_snapshot_history ?? [],
    });
  }, [isEditing, editingOrder, items]);

  const transitionDecision = useMemo(() => {
    if (!isEditing || !editingOrder || !editClassification) return null;
    return evaluatePreMigration08PendingOrderTransition({
      migration08Ready: assemblyOrdersReady,
      classification: editClassification,
      ratePolicy: editClassification.isPurelyOperational ? "keep_historical" : commissionRatePolicy,
      existingAccounting: editingOrder.accounting,
    });
  }, [isEditing, editingOrder, editClassification, assemblyOrdersReady, commissionRatePolicy]);

  const legacyOrTransitionBlockMessage = useMemo(() => {
    if (ambiguousLegacyAssemblyCheck.blocked) {
      return ambiguousLegacyAssemblyCheck.reason;
    }
    if (
      transitionDecision &&
      (transitionDecision.action === "block_transition_operational" ||
        transitionDecision.action === "block_transition_historical_rates" ||
        transitionDecision.action === "block_missing_accounting")
    ) {
      return transitionDecision.reason;
    }
    return null;
  }, [ambiguousLegacyAssemblyCheck, transitionDecision]);

  const activeAssemblyQuoteIds = useMemo(
    () => new Set(assemblyQuotes.map((q) => q.id)),
    [assemblyQuotes],
  );
  const allowedArchivedLineQuoteMap = useMemo(
    () =>
      isEditing && editingOrder
        ? buildAllowedArchivedLineQuoteMap(editingOrder.order_items)
        : new Map<string, string>(),
    [isEditing, editingOrder],
  );

  const saveMutation = useMutation({
    mutationFn: async (validatedOrder: ManualOrderFormInput | PendingOrderUpdateFormInput) => {
      if (isEditing && editingOrder) {
        if (!editingOrder.updated_at) {
          throw new Error(
            "Falta la versión vigente del pedido para guardar con control de concurrencia. Recarga el detalle e intenta de nuevo.",
          );
        }
        return runUpdateOrder({
          data: {
            orderId: editingOrder.id,
            order: validatedOrder,
            expectedUpdatedAt: editingOrder.updated_at,
            ...(hasCommercialAssemblyChange
              ? {
                  confirmCommercialAssemblyChange,
                  commercialAssemblyChangeReason: commercialAssemblyChangeReason.trim(),
                }
              : {}),
            commissionRatePolicy: editClassification?.isPurelyOperational
              ? "keep_historical"
              : commissionRatePolicy,
            ...(requiresFinancialConfirmation
              ? {
                  confirmFinancialChange,
                  financialChangeReason: financialChangeReason.trim(),
                }
              : {}),
          },
        });
      }
      return runCreateOrder({
        data: {
          order: validatedOrder as ManualOrderFormInput,
          operationKey,
        },
      });
    },
    onSuccess: (res) => {
      saveInFlightRef.current = false;
      const orderNumber = typeof res?.order_number === "string" ? res.order_number : "";
      const orderId = typeof res?.order_id === "string" ? res.order_id : editingOrder?.id ?? "";
      toast.success(
        isEditing
          ? `Pedido ${orderNumber} actualizado correctamente.`
          : `Pedido ${orderNumber} registrado en estado Pendiente (sin descuento de inventario).`,
      );
      if (!isEditing) {
        setOperationKey(generateOrderOperationKey("create-order"));
      }
      void queryClient.invalidateQueries({ queryKey: ["admin-orders"] });
      if (orderId) {
        void queryClient.invalidateQueries({ queryKey: ["admin-order-detail", orderId] });
      }
      setDiscardConfirmOpen(false);
      onOpenChange(false);
      if (orderId && onSaved) onSaved(orderId);
    },
    onError: (err) => {
      saveInFlightRef.current = false;
      const formatted = formatAdminUiError(err, "No se pudo guardar el pedido.");
      setFormError(formatted.message);
      toast.error(formatted.message);
    },
  });

  const handleRequestClose = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true);
      return;
    }
    if (saveMutation.isPending) return;
    if (isDirty) {
      setDiscardConfirmOpen(true);
      return;
    }
    onOpenChange(false);
  };

  const handleSubmit = () => {
    if (saveInFlightRef.current || saveMutation.isPending) return;
    setFormError(null);

    if (customerMode === "registered" && !userId) {
      setFormError("Selecciona un cliente registrado real o cambia a Cliente invitado.");
      return;
    }

    const rawOrder = {
      user_id: customerMode === "registered" ? userId : null,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: customerEmail.trim() === "" ? null : customerEmail.trim(),
      sales_channel: salesChannel,
      shipping_method: shippingMethod,
      shipping_address: shippingAddress.trim() || null,
      shipping_postal_code: shippingPostalCode.trim() || null,
      shipping_references: shippingReferences.trim() || null,
      shipping_carrier: shippingCarrier.trim() || null,
      tracking_number: trackingNumber.trim() || null,
      shipping_cost_pending: shippingMethod === "recoger_tienda" ? false : shippingCostPending,
      shipping_cost:
        shippingMethod === "recoger_tienda" || shippingCostPending
          ? 0
          : Number.parseFloat(shippingCost) || 0,
      payment_method: paymentMethod,
      payment_channel: paymentChannel,
      msi_months: isMsiOrderPaymentMethod(paymentMethod)
        ? Number.parseInt(msiMonths, 10) || null
        : null,
      is_historical_sale: isHistoricalSale,
      payment_reference: paymentReference.trim() || null,
      discount_amount: Number.parseFloat(discountAmount) || 0,
      discount_reason: discountReason.trim() || null,
      notes: notes.trim() || null,
      admin_notes: adminNotes.trim() || null,
      items: items.map((line) => ({
        ...(line.existingItemId ? { id: line.existingItemId } : {}),
        ...(line.refreshSnapshot ? { refresh_assembly_snapshot: true } : {}),
        item_type: line.item_type,
        product_id: line.product_id,
        service_id: line.service_id,
        assembly_quote_id: line.assembly_quote_id,
        name: line.name,
        sku: line.sku,
        qty: line.qty,
        unit_price: Number.parseFloat(line.unit_price),
        discount_amount: Number.parseFloat(line.discount_amount) || 0,
        notes: line.notes.trim() || null,
      })),
    };

    const parsed = isEditing
      ? pendingOrderUpdateInputSchema.safeParse(rawOrder)
      : manualOrderInputSchema.safeParse(rawOrder);
    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message ?? "Revisa los campos obligatorios.";
      setFormError(firstError);
      return;
    }

    if (financialPreview.error) {
      setFormError(financialPreview.error);
      return;
    }

    if (!msiValidation.valid) {
      setFormError(msiValidation.reason ?? "Configuración de MSI no válida.");
      return;
    }

    if (isAssemblyActionBlockedByMigration08) {
      setFormError(assemblyBlockedMessage);
      return;
    }

    if (legacyOrTransitionBlockMessage) {
      setFormError(legacyOrTransitionBlockMessage);
      return;
    }

    if (optionsQuery.data) {
      const forbiddenArchivedLine = parsed.data.items.find(
        (line) =>
          line.item_type === "assembly" &&
          line.assembly_quote_id &&
          !activeAssemblyQuoteIds.has(line.assembly_quote_id) &&
          !isArchivedQuoteAllowedOnLine(line, allowedArchivedLineQuoteMap),
      );
      if (forbiddenArchivedLine) {
        setFormError(
          "La cotización de ensamble seleccionada está archivada y solo puede conservarse en su línea original del pedido. No puede incorporarse a pedidos nuevos ni a nuevas líneas.",
        );
        return;
      }
    }

    if (isEditing && hasCommercialAssemblyChange) {
      if (!confirmCommercialAssemblyChange) {
        setFormError(COMMERCIAL_ASSEMBLY_CHANGE_CONFIRMATION_REQUIRED_MESSAGE);
        return;
      }
      const checkedReason = normalizeCommercialAssemblyChangeReason(
        commercialAssemblyChangeReason,
      );
      if (!checkedReason.valid) {
        setFormError(COMMERCIAL_ASSEMBLY_CHANGE_REASON_REQUIRED_MESSAGE);
        return;
      }
      if (containsSensitiveCardData(commercialAssemblyChangeReason)) {
        setFormError(
          "No ingreses números de tarjeta ni códigos CVV/CVC en el motivo del cambio comercial en ensambles.",
        );
        return;
      }
    }

    if (isEditing && editClassification && !editClassification.isPurelyOperational) {
      if (historicalRatesBlocked) {
        setFormError(
          editClassification.historicalRatesInapplicableReason ??
            "Las tarifas históricas no son aplicables a la nueva modalidad o canal. Selecciona explícitamente aplicar tarifas vigentes.",
        );
        return;
      }
      if (requiresFinancialConfirmation) {
        if (!confirmFinancialChange) {
          setFormError(FINANCIAL_CHANGE_CONFIRMATION_REQUIRED_MESSAGE);
          return;
        }
        const checkedFinReason = normalizeFinancialChangeReason(financialChangeReason);
        if (!checkedFinReason.valid) {
          setFormError(FINANCIAL_CHANGE_REASON_REQUIRED_MESSAGE);
          return;
        }
        if (containsSensitiveCardData(financialChangeReason)) {
          setFormError(
            "No ingreses números de tarjeta ni códigos CVV/CVC en el motivo del cambio financiero o de tarifas.",
          );
          return;
        }
      }
    }

    saveInFlightRef.current = true;
    saveMutation.mutate(parsed.data);
  };

  const commercialChangeReasonCheck = normalizeCommercialAssemblyChangeReason(
    commercialAssemblyChangeReason,
  );
  const financialChangeReasonCheck = normalizeFinancialChangeReason(financialChangeReason);

  const hasCardDataWarning =
    containsSensitiveCardData(paymentReference) ||
    containsSensitiveCardData(notes) ||
    containsSensitiveCardData(adminNotes) ||
    (isEditing &&
      hasCommercialAssemblyChange &&
      containsSensitiveCardData(commercialAssemblyChangeReason)) ||
    (isEditing &&
      requiresFinancialConfirmation &&
      containsSensitiveCardData(financialChangeReason));

  return (
    <>
    <Dialog open={open} onOpenChange={handleRequestClose}>
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-lg">
            {isEditing ? `Editar pedido pendiente ${editingOrder?.order_number ?? ""}` : "Nuevo pedido manual"}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? "Puedes modificar cliente, artículos, envío y forma de pago mientras el pedido esté en estado Pendiente."
              : "Registra ventas de WhatsApp, Facebook Marketplace, local físico o enlaces manuales. El pedido nace en estado Pendiente sin descontar inventario."}
          </DialogDescription>
        </DialogHeader>

        {optionsQuery.isLoading ? (
          <div className="grid place-items-center py-12">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : optionsQuery.isError ? (
          (() => {
            const formatted = formatAdminUiError(
              optionsQuery.error,
              "No se pudieron cargar las opciones del catálogo y configuración.",
            );
            return (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive"
              >
                <span>
                  <strong>{formatted.title}:</strong> {formatted.message}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => void optionsQuery.refetch()}
                >
                  <RefreshCw className="mr-1.5 size-3" />
                  Reintentar
                </Button>
              </div>
            );
          })()
        ) : (
          <div className="space-y-6 py-2">
            {isEditing && editCategorySummaries.length > 0 ? (
              <section
                aria-label="Clasificación de cambios pendientes"
                className="rounded-lg border border-border bg-surface p-3 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    Clasificación de modificaciones detectadas
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {editCategorySummaries.map((cat) => (
                      <span
                        key={cat.category}
                        className={
                          cat.category === "operational"
                            ? "rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-200"
                            : cat.category === "commercial"
                              ? "rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
                              : "rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-900 dark:border-sky-500/40 dark:bg-sky-950/40 dark:text-sky-200"
                        }
                      >
                        {cat.title}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  {editCategorySummaries.map((cat) => (
                    <div
                      key={`desc-${cat.category}`}
                      className="rounded border border-border/70 bg-background/70 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-semibold text-foreground">{cat.title}: </span>
                      <span className="text-muted-foreground">{cat.description}</span>
                      {cat.fields.length > 0 ? (
                        <div className="mt-0.5 text-muted-foreground">
                          Campos: {cat.fields.join(", ")}.
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {formError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{formError}</span>
              </div>
            ) : null}

            {/* SECCIÓN A: Cliente y origen */}
            <section className="space-y-3 rounded-lg border border-border bg-background/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">1. Cliente y origen del pedido</h3>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={customerMode === "guest" ? "default" : "outline"}
                    className="h-7 text-xs"
                    onClick={() => {
                      setCustomerMode("guest");
                      setUserId("");
                    }}
                  >
                    <UserX className="mr-1.5 size-3.5" />
                    Cliente invitado
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={customerMode === "registered" ? "default" : "outline"}
                    className="h-7 text-xs"
                    onClick={() => setCustomerMode("registered")}
                  >
                    <UserCheck className="mr-1.5 size-3.5" />
                    Cliente registrado
                  </Button>
                </div>
              </div>

              {customerMode === "registered" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="order-registered-user" className="text-xs">
                    Vincular cuenta real registrada (solo por selección explícita)
                  </Label>
                  <Select value={userId} onValueChange={handleSelectRegisteredCustomer}>
                    <SelectTrigger id="order-registered-user">
                      <SelectValue placeholder="Selecciona un cliente registrado..." />
                    </SelectTrigger>
                    <SelectContent>
                      {registeredCustomers.length === 0 ? (
                        <SelectItem value="__empty__" disabled>
                          No hay clientes registrados todavía
                        </SelectItem>
                      ) : (
                        registeredCustomers.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.full_name} {c.email ? `(${c.email})` : ""}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    Los pedidos de clientes invitados jamás se vinculan automáticamente por correo ni
                    teléfono y no crean cuentas en Supabase Auth.
                  </p>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="order-customer-name" className="text-xs">
                    Nombre completo *
                  </Label>
                  <Input
                    id="order-customer-name"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Ej. Carlos Méndez López"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="order-customer-phone" className="text-xs">
                    Teléfono / WhatsApp *
                  </Label>
                  <Input
                    id="order-customer-phone"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Ej. 55 1234 5678"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="order-customer-email" className="text-xs">
                    Correo electrónico (opcional)
                  </Label>
                  <Input
                    id="order-customer-email"
                    type="email"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="Dejar vacío si no proporcionó correo"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="order-sales-channel" className="text-xs">
                    Origen / Canal de venta
                  </Label>
                  <Select
                    value={salesChannel}
                    onValueChange={(v) => setSalesChannel(v as OrderSalesChannel)}
                  >
                    <SelectTrigger id="order-sales-channel">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ORDER_SALES_CHANNELS.map((ch) => (
                        <SelectItem key={ch} value={ch}>
                          {ORDER_SALES_CHANNEL_LABELS[ch]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </section>

            {/* SECCIÓN B: Artículos y conceptos */}
            <section className="space-y-3 rounded-lg border border-border bg-background/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">2. Productos y conceptos del pedido</h3>
                <Badge variant="outline" className="text-[11px]">
                  Los pedidos pendientes no reservan ni descuentan stock
                </Badge>
              </div>

              <Tabs defaultValue="product" className="w-full">
                <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4">
                  <TabsTrigger value="product" className="text-xs">
                    <Package className="mr-1.5 size-3.5" />
                    Catálogo
                  </TabsTrigger>
                  <TabsTrigger value="service" className="text-xs">
                    <Wrench className="mr-1.5 size-3.5" />
                    Servicios
                  </TabsTrigger>
                  <TabsTrigger value="assembly" className="text-xs">
                    <Cpu className="mr-1.5 size-3.5" />
                    Ensambles
                  </TabsTrigger>
                  <TabsTrigger value="manual" className="text-xs">
                    <FileText className="mr-1.5 size-3.5" />
                    Manual
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="product" className="mt-3 space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Buscar por nombre, SKU o slug en el catálogo..."
                      className="pl-8 text-xs"
                    />
                  </div>
                  <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                    {filteredProducts.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        {catalogProducts.length === 0
                          ? "Aún no hay productos en el catálogo. Puedes registrar conceptos manuales o servicios."
                          : "Sin coincidencias en el catálogo."}
                      </p>
                    ) : (
                      filteredProducts.map((p) => {
                        const availLabel = getProductAvailabilityLabel(
                          resolveProductAvailability(p),
                        );
                        return (
                          <div
                            key={p.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface px-2.5 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-foreground">
                                {p.name}
                                {!p.is_active ? " (Inactivo)" : ""}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                {p.sku ? <span>SKU: {p.sku}</span> : null}
                                <span className="font-semibold text-foreground">
                                  {formatMXN(p.price)}
                                </span>
                                <Badge variant="outline" className="h-5 text-[10px]">
                                  {availLabel}
                                  {p.inventory_mode === "tracked" ? ` (${p.stock})` : ""}
                                </Badge>
                              </div>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 shrink-0 text-xs"
                              onClick={() => addCatalogProduct(p)}
                            >
                              <Plus className="mr-1 size-3" />
                              Agregar
                            </Button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="service" className="mt-3">
                  <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                    {catalogServices.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No hay servicios activos registrados.
                      </p>
                    ) : (
                      catalogServices.map((srv) => (
                        <div
                          key={srv.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface px-2.5 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{srv.name}</p>
                            <p className="truncate text-[11px] text-muted-foreground">
                              {srv.price || "Precio por acordar"}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 shrink-0 text-xs"
                            onClick={() => addServiceOption(srv)}
                          >
                            <Plus className="mr-1 size-3" />
                            Agregar
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="assembly" className="mt-3 space-y-2.5">
                  {!assemblyOrdersReady ? (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
                    >
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                        aria-hidden="true"
                      />
                      <p className="font-medium">{assemblyBlockedMessage}</p>
                    </div>
                  ) : null}
                  <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                    {assemblyQuotes.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No hay cotizaciones de ensamble guardadas.
                      </p>
                    ) : (
                      assemblyQuotes.map((q) => (
                        <div
                          key={q.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface px-2.5 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">
                              {q.folio} · {q.project_name}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {q.customer_name} · Total: {formatMXN(q.total)}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 shrink-0 text-xs"
                            disabled={!assemblyOrdersReady}
                            title={
                              assemblyOrdersReady
                                ? "Agregar ensamble al pedido"
                                : assemblyBlockedMessage
                            }
                            onClick={() => addAssemblyOption(q)}
                          >
                            <Plus className="mr-1 size-3" />
                            Agregar
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="manual" className="mt-3 space-y-2">
                  <div className="grid gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <Input
                        value={manualName}
                        onChange={(e) => setManualName(e.target.value)}
                        placeholder="Concepto manual (ej. Armado + instalación OS)"
                        className="text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Input
                        value={manualSku}
                        onChange={(e) => setManualSku(e.target.value)}
                        placeholder="SKU opc."
                        className="text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Input
                        type="number"
                        min={1}
                        max={100}
                        value={manualQty}
                        onChange={(e) => setManualQty(e.target.value)}
                        placeholder="Cant."
                        className="text-xs"
                      />
                    </div>
                    <div className="sm:col-span-3 flex gap-1.5">
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={manualPrice}
                        onChange={(e) => setManualPrice(e.target.value)}
                        placeholder="Precio MXN"
                        className="text-xs"
                      />
                      <Button type="button" size="sm" onClick={addManualLine} className="shrink-0">
                        <Plus className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Los conceptos manuales se guardan en el pedido sin crear productos en el catálogo
                    ni afectar inventario.
                  </p>
                </TabsContent>
              </Tabs>

              {/* Lista de líneas agregadas */}
              <div className="space-y-2 pt-2">
                {items.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border py-5 text-center text-xs text-muted-foreground">
                    Agrega al menos un producto, servicio, ensamble o concepto manual al pedido.
                  </p>
                ) : (
                  items.map((line) => {
                    const parsedUnit = Number.parseFloat(line.unit_price) || 0;
                    const parsedDisc = Number.parseFloat(line.discount_amount) || 0;
                    const lineTotal = Math.max(0, parsedUnit * line.qty - parsedDisc);
                    const isTrackedLow =
                      line.item_type === "product" &&
                      line.inventory_mode === "tracked" &&
                      line.current_stock != null &&
                      line.qty > line.current_stock;
                    const isAssemblyLineLocked =
                      !assemblyOrdersReady && line.item_type === "assembly";

                    return (
                      <div
                        key={line.localId}
                        className="space-y-2 rounded-md border border-border bg-surface p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="secondary" className="text-[10px]">
                                {ORDER_ITEM_TYPE_LABELS[line.item_type]}
                              </Badge>
                              {line.sku ? (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  {line.sku}
                                </span>
                              ) : null}
                              {line.inventory_mode === "backorder" ? (
                                <Badge variant="outline" className="text-[10px]">
                                  Sobre pedido (requerirá abastecimiento)
                                </Badge>
                              ) : null}
                              {line.inventory_mode === "tracked" && line.current_stock != null ? (
                                <Badge
                                  variant={isTrackedLow ? "destructive" : "outline"}
                                  className="text-[10px]"
                                >
                                  Stock actual: {line.current_stock}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="font-medium text-foreground">{line.name}</p>
                            {isTrackedLow ? (
                              <p className="text-[11px] text-destructive">
                                Aviso: la cantidad ({line.qty}) supera el stock actual (
                                {line.current_stock}). Podrás guardar en Pendiente, pero no podrás
                                confirmar pago hasta contar con stock.
                              </p>
                            ) : null}
                            {isAssemblyLineLocked ? (
                              <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                                {assemblyBlockedMessage}
                              </p>
                            ) : null}
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                            disabled={isAssemblyLineLocked}
                            title={
                              isAssemblyLineLocked
                                ? assemblyBlockedMessage
                                : `Eliminar ${line.name}`
                            }
                            onClick={() => removeLine(line.localId)}
                            aria-label={`Eliminar ${line.name}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-12 sm:items-end">
                          <div className="sm:col-span-3 space-y-1">
                            <Label className="text-[11px]">Cantidad</Label>
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 w-8 p-0"
                                disabled={isAssemblyLineLocked}
                                onClick={() =>
                                  updateLine(line.localId, { qty: Math.max(1, line.qty - 1) })
                                }
                              >
                                <Minus className="size-3" />
                              </Button>
                              <Input
                                type="number"
                                min={1}
                                max={100}
                                disabled={isAssemblyLineLocked}
                                value={line.qty}
                                onChange={(e) =>
                                  updateLine(line.localId, {
                                    qty: Math.min(
                                      100,
                                      Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                                    ),
                                  })
                                }
                                className="h-8 text-center text-xs tabular-nums"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 w-8 p-0"
                                disabled={isAssemblyLineLocked}
                                onClick={() =>
                                  updateLine(line.localId, { qty: Math.min(100, line.qty + 1) })
                                }
                              >
                                <Plus className="size-3" />
                              </Button>
                            </div>
                          </div>

                          <div className="sm:col-span-3 space-y-1">
                            <Label className="text-[11px]">Precio unitario (MXN)</Label>
                            <Input
                              type="number"
                              min={0}
                              step="0.01"
                              disabled={isAssemblyLineLocked}
                              value={line.unit_price}
                              onChange={(e) =>
                                updateLine(line.localId, { unit_price: e.target.value })
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-3 space-y-1">
                            <Label className="text-[11px]">Descuento línea (MXN)</Label>
                            <Input
                              type="number"
                              min={0}
                              step="0.01"
                              disabled={isAssemblyLineLocked}
                              value={line.discount_amount}
                              onChange={(e) =>
                                updateLine(line.localId, { discount_amount: e.target.value })
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-3 text-right">
                            <p className="text-[11px] text-muted-foreground">Importe línea</p>
                            <p className="text-sm font-semibold tabular-nums">
                              {formatMXN(lineTotal)}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* SECCIÓN C: Envío y entrega */}
            <section className="space-y-3 rounded-lg border border-border bg-background/40 p-4">
              <h3 className="text-sm font-semibold">3. Envío y entrega</h3>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="order-shipping-method" className="text-xs">
                    Método de entrega
                  </Label>
                  <Select
                    value={shippingMethod}
                    onValueChange={(v) => {
                      const next = v as OrderShippingMethod;
                      setShippingMethod(next);
                      if (next === "recoger_tienda") {
                        setShippingCostPending(false);
                        setShippingCost("0");
                      }
                    }}
                  >
                    <SelectTrigger id="order-shipping-method">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ORDER_SHIPPING_METHODS.map((m) => (
                        <SelectItem key={m} value={m}>
                          {ORDER_SHIPPING_LABEL[m]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {shippingMethod !== "recoger_tienda" ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="order-shipping-cost" className="text-xs">
                        Costo de envío (MXN)
                      </Label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                        <Switch
                          checked={shippingCostPending}
                          onCheckedChange={(checked) => {
                            setShippingCostPending(checked);
                            if (checked) setShippingCost("0");
                          }}
                        />
                        Pendiente de acordar
                      </label>
                    </div>
                    <Input
                      id="order-shipping-cost"
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={shippingCostPending}
                      value={shippingCostPending ? "0" : shippingCost}
                      onChange={(e) => setShippingCost(e.target.value)}
                      placeholder="0.00"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      {shippingCostPending
                        ? "El envío quedará marcado como pendiente y el total será provisional."
                        : (Number.parseFloat(shippingCost) || 0) === 0
                          ? "Envío gratis ($0.00 MXN)."
                          : "El costo de envío se suma al total del cliente."}
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center rounded-md border border-border bg-surface px-3 text-xs text-muted-foreground">
                    Recoger en tienda: costo de envío $0.00 MXN.
                  </div>
                )}

                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="order-shipping-address" className="text-xs">
                    Dirección de entrega (opcional según método)
                  </Label>
                  <Input
                    id="order-shipping-address"
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    placeholder="Calle, número exterior/interior, colonia, ciudad y estado"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-shipping-cp" className="text-xs">
                    Código postal (5 dígitos{shippingMethod === "paqueteria" ? " *" : ", opcional"})
                  </Label>
                  <Input
                    id="order-shipping-cp"
                    value={shippingPostalCode}
                    maxLength={5}
                    inputMode="numeric"
                    onChange={(e) =>
                      setShippingPostalCode(e.target.value.replace(/\D/g, "").slice(0, 5))
                    }
                    placeholder="Ej. 01000"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-shipping-ref" className="text-xs">
                    Referencias de entrega (opcional)
                  </Label>
                  <Input
                    id="order-shipping-ref"
                    value={shippingReferences}
                    onChange={(e) => setShippingReferences(e.target.value)}
                    placeholder="Entre calles, color de fachada, horario..."
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-shipping-carrier" className="text-xs">
                    Paquetería / Mensajería (opcional)
                  </Label>
                  <Input
                    id="order-shipping-carrier"
                    value={shippingCarrier}
                    onChange={(e) => setShippingCarrier(e.target.value)}
                    placeholder="Ej. Estafeta, FedEx, DHL, Uber Flash"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-tracking-number" className="text-xs">
                    Número de guía (opcional)
                  </Label>
                  <Input
                    id="order-tracking-number"
                    value={trackingNumber}
                    onChange={(e) => setTrackingNumber(e.target.value)}
                    placeholder="Puedes agregarlo después al enviar"
                  />
                </div>
              </div>
            </section>

            {/* SECCIÓN D: Forma de pago y observaciones */}
            <section className="space-y-3 rounded-lg border border-border bg-background/40 p-4">
              <h3 className="text-sm font-semibold">4. Forma de pago y observaciones</h3>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="order-payment-method" className="text-xs">
                    Forma de pago
                  </Label>
                  <Select
                    value={paymentMethod}
                    onValueChange={(v) => {
                      const nextMethod = v as OrderPaymentMethod;
                      setPaymentMethod(nextMethod);
                      setPaymentChannel(defaultPaymentChannelForMethod(nextMethod));
                    }}
                  >
                    <SelectTrigger id="order-payment-method">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["convenir", "efectivo", "transferencia"] as const).map((pm) => (
                        <SelectItem key={pm} value={pm}>
                          {ORDER_PAYMENT_METHOD_LABELS[pm]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-payment-ref" className="text-xs">
                    Referencia / folio de pago (opcional)
                  </Label>
                  <Input
                    id="order-payment-ref"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    placeholder="Ej. Folio SPEI o recibo de caja"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-discount-amount" className="text-xs">
                    Descuento administrativo general (MXN)
                  </Label>
                  <Input
                    id="order-discount-amount"
                    type="number"
                    min={0}
                    step="0.01"
                    value={discountAmount}
                    onChange={(e) => setDiscountAmount(e.target.value)}
                    placeholder="0.00"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-discount-reason" className="text-xs">
                    Motivo del descuento {(Number.parseFloat(discountAmount) || 0) > 0 ? "*" : "(si aplica)"}
                  </Label>
                  <Input
                    id="order-discount-reason"
                    value={discountReason}
                    onChange={(e) => setDiscountReason(e.target.value)}
                    placeholder="Ej. Ajuste por compra de paquete / cliente frecuente"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-notes" className="text-xs">
                    Observaciones del pedido (visibles al cliente si tiene cuenta)
                  </Label>
                  <Textarea
                    id="order-notes"
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Indicaciones generales de entrega o pedido"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="order-admin-notes" className="text-xs">
                    Notas internas (exclusivas de administración)
                  </Label>
                  <Textarea
                    id="order-admin-notes"
                    rows={2}
                    value={adminNotes}
                    onChange={(e) => setAdminNotes(e.target.value)}
                    placeholder="Notas internas de seguimiento, proveedor o cobranza"
                  />
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-[11px] text-muted-foreground">
                <ShieldAlert
                  className={`mt-0.5 size-4 shrink-0 ${hasCardDataWarning ? "text-destructive" : "text-muted-foreground"}`}
                />
                <span className={hasCardDataWarning ? "font-medium text-destructive" : undefined}>
                  Por seguridad, nunca captures números completos de tarjeta bancaria ni códigos
                  CVV/CVC en referencias ni notas.
                </span>
              </div>
            </section>

            {/* SECCIÓN E: Resumen financiero y desglose interno admin */}
            <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">5. Resumen de importes</h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isEditing && editClassification?.isPurelyOperational ? (
                    <Badge variant="secondary" className="text-[11px]">
                      Edición operativa · tarifas históricas preservadas
                    </Badge>
                  ) : null}
                  {financialPreview.data?.isTotalProvisional ? (
                    <Badge variant="outline">Total provisional (envío pendiente)</Badge>
                  ) : null}
                </div>
              </div>

              {financialPreview.error ? (
                <p className="text-xs text-destructive">{financialPreview.error}</p>
              ) : financialPreview.data ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5 text-xs">
                    <p className="font-semibold text-foreground">Importes del pedido (cliente)</p>
                    <div className="flex justify-between tabular-nums">
                      <span className="text-muted-foreground">Subtotal:</span>
                      <span>{formatMXN(financialPreview.data.subtotal)}</span>
                    </div>
                    {financialPreview.data.discountAmount > 0 ? (
                      <div className="flex justify-between font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                        <span>Descuento administrativo:</span>
                        <span>{formatAdminDeductionMoney(financialPreview.data.discountAmount)}</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between tabular-nums">
                      <span className="text-muted-foreground">Envío:</span>
                      <span>
                        {financialPreview.data.shippingCostPending
                          ? "Pendiente de acordar"
                          : financialPreview.data.shippingCost === 0
                            ? "Gratis ($0.00)"
                            : formatMXN(financialPreview.data.shippingCost)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-border pt-2 text-sm font-bold tabular-nums text-foreground">
                      <span>
                        {financialPreview.data.isTotalProvisional
                          ? "Total provisional:"
                          : "Total al cliente:"}
                      </span>
                      <span>{formatMXN(financialPreview.data.total)}</span>
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-md border border-border bg-background/60 p-3 text-xs">
                    <p className="font-semibold text-foreground">
                      Estimación interna (solo administración)
                    </p>
                    {isEditing && financialImpact ? (
                      (() => {
                        const absPres = getCommissionAbsorptionPresentation({
                          mode: financialImpact.after.commissionAbsorptionMode,
                          merchantPct: financialImpact.after.merchantAbsorptionPct,
                          customerPct: financialImpact.after.customerAbsorptionPct,
                        });
                        return (
                          <>
                            <div className="flex justify-between tabular-nums text-muted-foreground">
                              <span>Origen de tarifas:</span>
                              <span className="font-medium text-foreground">
                                {editClassification?.isPurelyOperational
                                  ? "Históricas congeladas (sin recálculo)"
                                  : ratePolicyUi.explicitSelection === "keep_historical"
                                    ? "Históricas congeladas"
                                    : ratePolicyUi.explicitSelection === "use_current"
                                      ? "Tarifas vigentes actuales"
                                      : "Pendiente de elegir política de tarifas"}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums text-muted-foreground">
                              <span>Política de absorción aplicada:</span>
                              <span className="font-medium text-foreground">
                                {absPres.codeLabel} · {COMMISSION_ABSORPTION_MODE_LABELS[
                                  financialImpact.after.commissionAbsorptionMode
                                ]}{" "}
                                (PC {financialImpact.after.merchantAbsorptionPct}% / Cli{" "}
                                {financialImpact.after.customerAbsorptionPct}%)
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums text-muted-foreground">
                              <span>
                                Comisión estimada con IVA (
                                {formatExactPercent(financialImpact.after.internalCommissionPct)}
                                {financialImpact.after.fixedFeeMxn > 0
                                  ? ` + ${formatMXN(financialImpact.after.fixedFeeMxn)} fija`
                                  : ""}
                                ):
                              </span>
                              <span>
                                {formatAdminDeductionMoney(
                                  financialImpact.after.internalCommissionAmount,
                                )}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums text-[11px] text-muted-foreground">
                              <span>Absorbida PC Forever / Cliente:</span>
                              <span>
                                {formatMXN(financialImpact.after.merchantAbsorbedCommissionAmount)} /{" "}
                                {formatMXN(financialImpact.after.customerAbsorbedCommissionAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between border-t border-border pt-1.5 font-semibold tabular-nums text-foreground">
                              <span>Neto estimado PCForeverMX:</span>
                              <span
                                className={
                                  financialImpact.after.estimatedNetAmount < 0
                                    ? "text-destructive"
                                    : undefined
                                }
                              >
                                {formatMXN(financialImpact.after.estimatedNetAmount)}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {editClassification?.isPurelyOperational
                                ? "Los cambios operativos (contacto, dirección, guía o notas) conservan intactos costos, comisiones históricas y snapshots."
                                : absPres.publicPolicyNote}
                            </p>
                          </>
                        );
                      })()
                    ) : financialPreview.data.internalCommission ? (
                      (() => {
                        const absPres = getCommissionAbsorptionPresentation({
                          mode: financialPreview.data.commissionAbsorptionMode,
                          merchantPct: financialPreview.data.merchantAbsorptionPct,
                          customerPct: financialPreview.data.customerAbsorptionPct,
                        });
                        return (
                          <>
                            <div className="flex justify-between tabular-nums text-muted-foreground">
                              <span>Política de absorción aplicada:</span>
                              <span className="font-medium text-foreground">
                                {absPres.codeLabel} · {COMMISSION_ABSORPTION_MODE_LABELS[
                                  financialPreview.data.commissionAbsorptionMode
                                ]}{" "}
                                (PC {financialPreview.data.merchantAbsorptionPct}% / Cli{" "}
                                {financialPreview.data.customerAbsorptionPct}%)
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums text-muted-foreground">
                              <span>
                                Comisión estimada con IVA (
                                {formatExactPercent(financialPreview.data.internalCommissionPct)}
                                {financialPreview.data.internalCommission.fixedFeeAmount > 0
                                  ? ` + ${formatMXN(financialPreview.data.internalCommission.fixedFeeAmount)} fija`
                                  : ""}
                                ):
                              </span>
                              <span>
                                {formatAdminDeductionMoney(
                                  financialPreview.data.internalCommissionAmount,
                                )}
                              </span>
                            </div>
                            <div className="flex justify-between tabular-nums text-[11px] text-muted-foreground">
                              <span>Absorbida PC Forever / Cliente:</span>
                              <span>
                                {formatMXN(financialPreview.data.merchantAbsorbedCommissionAmount)} /{" "}
                                {formatMXN(financialPreview.data.customerAbsorbedCommissionAmount)}
                              </span>
                            </div>
                            <div className="flex justify-between border-t border-border pt-1.5 font-semibold tabular-nums text-foreground">
                              <span>Neto estimado PCForeverMX:</span>
                              <span
                                className={
                                  financialPreview.data.internalCommission.commissionExceedsSale
                                    ? "text-destructive"
                                    : undefined
                                }
                              >
                                {formatMXN(financialPreview.data.estimatedNetAmount)}
                              </span>
                            </div>
                            {financialPreview.data.internalCommission.commissionExceedsSale ? (
                              <p role="alert" className="text-[11px] font-medium text-destructive">
                                Aviso: la comisión total (incluyendo cuota fija + IVA) supera el importe
                                cobrado al cliente y genera un neto negativo.
                              </p>
                            ) : null}
                            <p className="text-[11px] text-muted-foreground">
                              {absPres.publicPolicyNote}
                            </p>
                          </>
                        );
                      })()
                    ) : isEditing &&
                      editingOrder?.accounting === null &&
                      editClassification?.isPurelyOperational ? (
                      <>
                        <div className="flex justify-between gap-2 text-muted-foreground">
                          <span>Comisión estimada:</span>
                          <span className="text-right font-medium">
                            {LEGACY_COMMISSION_UNAVAILABLE_LABEL}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2 border-t border-border pt-1.5 font-semibold text-foreground">
                          <span>Neto estimado PCForeverMX:</span>
                          <span className="text-right">{LEGACY_NET_UNAVAILABLE_LABEL}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex justify-between tabular-nums text-muted-foreground">
                          <span>Comisión estimada:</span>
                          <span>$0.00</span>
                        </div>
                        <div className="flex justify-between border-t border-border pt-1.5 font-semibold tabular-nums text-foreground">
                          <span>Neto estimado PCForeverMX:</span>
                          <span>{formatMXN(financialPreview.data.estimatedNetAmount)}</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Agrega artículos para ver el resumen de importes.
                </p>
              )}
            </section>

            {isEditing && requiresFinancialConfirmation && financialImpact ? (
              <section
                role="region"
                aria-label="Confirmación de impacto financiero y tarifas"
                className="space-y-3 rounded-lg border border-sky-300 bg-sky-50 p-3.5 text-xs text-sky-950 dark:border-sky-500/40 dark:bg-sky-950/40 dark:text-sky-100"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-sky-700 dark:text-sky-300"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        Cambio comercial o financiero detectado · revisa el impacto antes de guardar
                      </p>
                      <p>
                        El historial contable anterior se conservará íntegro en el libro privado
                        append-only y se registrará una nueva versión con tu motivo e identidad.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {editClassification?.categories.map((cat) => (
                      <Badge key={cat} variant="outline" className="text-[10px]">
                        {cat === "operational"
                          ? "Operativo"
                          : cat === "commercial"
                            ? "Comercial"
                            : "Financiero"}
                      </Badge>
                    ))}
                  </div>
                </div>

                {/* Selector explícito de política de tarifas (jamás sustitución silenciosa) */}
                <div className="space-y-2 rounded-md border border-sky-300 bg-background p-3 text-foreground dark:border-sky-500/40 dark:bg-background/80">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold">Política de tarifas de comisión</p>
                    {ratePolicyUi.requiresExplicitCurrentSelection ? (
                      <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
                        Decisión explícita requerida
                      </span>
                    ) : null}
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="Política de tarifas de comisión"
                    className="grid gap-2 sm:grid-cols-2"
                  >
                    <Button
                      type="button"
                      role="radio"
                      aria-checked={ratePolicyUi.explicitSelection === "keep_historical"}
                      size="sm"
                      variant={
                        ratePolicyUi.explicitSelection === "keep_historical" ? "default" : "outline"
                      }
                      className="h-auto justify-start px-3 py-2 text-left text-xs"
                      disabled={!ratePolicyUi.canKeepHistorical}
                      onClick={() => setCommissionRatePolicy("keep_historical")}
                    >
                      <span className="flex flex-col gap-0.5">
                        <span className="font-semibold">Conservar tarifas históricas</span>
                        <span className="text-[10px] opacity-85">
                          Recalcula únicamente con las tasas congeladas originales del pedido.
                        </span>
                      </span>
                    </Button>
                    <Button
                      type="button"
                      role="radio"
                      aria-checked={ratePolicyUi.explicitSelection === "use_current"}
                      size="sm"
                      variant={
                        ratePolicyUi.explicitSelection === "use_current" ? "default" : "outline"
                      }
                      className="h-auto justify-start px-3 py-2 text-left text-xs"
                      onClick={() => setCommissionRatePolicy("use_current")}
                    >
                      <span className="flex flex-col gap-0.5">
                        <span className="font-semibold">Aplicar tarifas vigentes actuales</span>
                        <span className="text-[10px] opacity-85">
                          Usa las tasas configuradas hoy en el panel (bajo Modo A vigente).
                        </span>
                      </span>
                    </Button>
                  </div>
                  {ratePolicyUi.decisionMessage ? (
                    <p
                      role="alert"
                      className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
                    >
                      {ratePolicyUi.decisionMessage}
                    </p>
                  ) : null}
                </div>

                {/* Comparativa económica Antes -> Después */}
                <div className="grid gap-2 rounded-md border border-sky-300 bg-background p-3 text-foreground dark:border-sky-500/40 dark:bg-background/80 sm:grid-cols-2">
                  <div className="space-y-1 text-[11px]">
                    <p className="font-semibold text-muted-foreground">Antes (histórico vigente)</p>
                    <div className="flex justify-between tabular-nums">
                      <span>Total cliente:</span>
                      <span className="font-medium">{formatMXN(financialImpact.before.total)}</span>
                    </div>
                    <div className="flex justify-between tabular-nums">
                      <span>Comisión ({formatExactPercent(financialImpact.before.internalCommissionPct)}):</span>
                      <span>
                        {formatAdminDeductionMoney(financialImpact.before.internalCommissionAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between tabular-nums">
                      <span>Absorción:</span>
                      <span>
                        PC {financialImpact.before.merchantAbsorptionPct}% / Cli{" "}
                        {financialImpact.before.customerAbsorptionPct}%
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-border pt-1 font-semibold tabular-nums">
                      <span>Neto estimado:</span>
                      <span>{formatMXN(financialImpact.before.estimatedNetAmount)}</span>
                    </div>
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <p className="font-semibold text-foreground">Después (nueva versión)</p>
                    <div className="flex justify-between tabular-nums">
                      <span>Total cliente:</span>
                      <span className="font-semibold">
                        {formatMXN(financialImpact.after.total)}{" "}
                        {financialImpact.deltas.totalDelta !== 0
                          ? `(${formatAdminSignedMoneyOrUnavailable(financialImpact.deltas.totalDelta)})`
                          : ""}
                      </span>
                    </div>
                    <div className="flex justify-between tabular-nums">
                      <span>Comisión ({formatExactPercent(financialImpact.after.internalCommissionPct)}):</span>
                      <span>
                        {formatAdminDeductionMoney(financialImpact.after.internalCommissionAmount)}{" "}
                        {financialImpact.deltas.commissionDelta !== 0
                          ? `(${formatAdminSignedMoneyOrUnavailable(financialImpact.deltas.commissionDelta)})`
                          : ""}
                      </span>
                    </div>
                    <div className="flex justify-between tabular-nums">
                      <span>Absorción:</span>
                      <span>
                        PC {financialImpact.after.merchantAbsorptionPct}% / Cli{" "}
                        {financialImpact.after.customerAbsorptionPct}%
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-border pt-1 font-semibold tabular-nums">
                      <span>Neto estimado:</span>
                      <span>
                        {formatMXN(financialImpact.after.estimatedNetAmount)}{" "}
                        {financialImpact.deltas.estimatedNetDelta !== 0
                          ? `(${financialImpact.deltas.estimatedNetDelta > 0 ? "+" : ""}${formatMXN(financialImpact.deltas.estimatedNetDelta)})`
                          : ""}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Motivo obligatorio y confirmación expresa */}
                <div className="space-y-1.5 rounded-md border border-sky-300 bg-background px-3 py-2.5 text-foreground dark:border-sky-500/40 dark:bg-background/80">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor="financial-order-change-reason"
                      className="text-xs font-medium text-foreground"
                    >
                      Motivo del cambio financiero o de tarifas *
                    </Label>
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {financialChangeReason.trim().length}/{MAX_FINANCIAL_CHANGE_REASON_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    id="financial-order-change-reason"
                    rows={2}
                    maxLength={MAX_FINANCIAL_CHANGE_REASON_LENGTH}
                    value={financialChangeReason}
                    onChange={(e) => setFinancialChangeReason(e.target.value)}
                    placeholder="Ej. Ajuste acordado con el cliente en descuento o costo de envío"
                    className="text-xs"
                    aria-required="true"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Obligatorio (mínimo {MIN_FINANCIAL_CHANGE_REASON_LENGTH} caracteres). Se guardará
                    en el libro contable inmutable junto con el comparativo Antes/Después.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-sky-300 bg-background px-3 py-2 text-foreground dark:border-sky-500/40 dark:bg-background/80">
                  <Label
                    htmlFor="confirm-financial-order-change"
                    className="cursor-pointer text-xs font-medium text-foreground"
                  >
                    Confirmo expresamente el impacto económico y autorizo registrar esta nueva versión contable
                  </Label>
                  <Switch
                    id="confirm-financial-order-change"
                    checked={confirmFinancialChange}
                    onCheckedChange={setConfirmFinancialChange}
                  />
                </div>
              </section>
            ) : null}

            {legacyOrTransitionBlockMessage ? (
              <section
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <ShieldAlert
                  className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Operación bloqueada para proteger el historial financiero
                  </p>
                  <p>{legacyOrTransitionBlockMessage}</p>
                </div>
              </section>
            ) : null}

            {isAssemblyActionBlockedByMigration08 ? (
              <section
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <AlertTriangle
                  className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <p className="font-medium">{assemblyBlockedMessage}</p>
              </section>
            ) : isEditing && hasCommercialAssemblyChange && !legacyOrTransitionBlockMessage ? (
              <section
                role="alert"
                className="space-y-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Cambio comercial detectado en líneas de ensamble
                    </p>
                    <p>
                      Modificar, sustituir, convertir o retirar ensambles en un pedido pendiente
                      generará una nueva versión histórica inmutable sin sobrescribir ni destruir
                      las versiones anteriores. Las ediciones meramente operativas (teléfono,
                      dirección, entrega o notas) conservan intacto el historial sin requerir esta
                      confirmación.
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5 rounded-md border border-amber-300 bg-background px-3 py-2.5 text-foreground dark:border-amber-500/40 dark:bg-background/80">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor="commercial-assembly-change-reason"
                      className="text-xs font-medium text-foreground"
                    >
                      Motivo del cambio comercial *
                    </Label>
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {commercialAssemblyChangeReason.trim().length}/
                      {MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    id="commercial-assembly-change-reason"
                    rows={2}
                    maxLength={MAX_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH}
                    value={commercialAssemblyChangeReason}
                    onChange={(e) => setCommercialAssemblyChangeReason(e.target.value)}
                    placeholder="Ej. Cliente solicitó cambiar cotización por actualización de GPU / ajuste de precio acordado por WhatsApp"
                    className="text-xs"
                    aria-required="true"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Obligatorio (mínimo {MIN_COMMERCIAL_ASSEMBLY_CHANGE_REASON_LENGTH} caracteres).
                    Quedará registrado de forma permanente junto con la nueva versión histórica y tu
                    identidad administrativa.
                  </p>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-md border border-amber-300 bg-background px-3 py-2 text-foreground dark:border-amber-500/40 dark:bg-background/80">
                  <Label
                    htmlFor="confirm-commercial-assembly-change"
                    className="cursor-pointer text-xs font-medium text-foreground"
                  >
                    Confirmo expresamente modificar las líneas de ensamble de este pedido pendiente
                  </Label>
                  <Switch
                    id="confirm-commercial-assembly-change"
                    checked={confirmCommercialAssemblyChange}
                    onCheckedChange={setConfirmCommercialAssemblyChange}
                  />
                </div>
              </section>
            ) : null}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleRequestClose(false)}
            disabled={saveMutation.isPending}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={
              saveMutation.isPending ||
              optionsQuery.isLoading ||
              optionsQuery.isError ||
              !financingConfig ||
              items.length === 0 ||
              hasCardDataWarning ||
              isAssemblyActionBlockedByMigration08 ||
              Boolean(legacyOrTransitionBlockMessage) ||
              historicalRatesBlocked ||
              ratePolicyUi.requiresExplicitCurrentSelection ||
              (isEditing &&
                hasCommercialAssemblyChange &&
                (!confirmCommercialAssemblyChange || !commercialChangeReasonCheck.valid)) ||
              (isEditing &&
                requiresFinancialConfirmation &&
                (!confirmFinancialChange || !financialChangeReasonCheck.valid))
            }
          >
            {saveMutation.isPending ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" />
            ) : null}
            {isEditing ? "Guardar cambios del pedido" : "Registrar pedido pendiente"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={discardConfirmOpen} onOpenChange={setDiscardConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Descartar los cambios sin guardar?</AlertDialogTitle>
          <AlertDialogDescription>
            Tienes modificaciones pendientes en este pedido. Si cierras ahora, se perderán los
            cambios no guardados.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Seguir editando</AlertDialogCancel>
          <AlertDialogAction
            className={buttonVariants({ variant: "destructive" })}
            onClick={() => {
              setDiscardConfirmOpen(false);
              onOpenChange(false);
            }}
          >
            Descartar cambios
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
