import {
  calculateInternalCommission,
  calculateModalityPricingAndAbsorption,
  FINANCING_MSI_MONTHS,
  resolveEffectiveModalityCommissionRates,
  resolvePublicCommissionableModalityKey,
  type CommissionAbsorptionModalityKey,
  type CommissionAbsorptionMode,
  type FinancingConfig,
  type FinancingMsiMonths,
  type InternalCommissionBreakdown,
  type PaymentCommissionChannel,
} from "@/lib/financing";
import {
  isCommissionableOrderPaymentMethod,
  isMsiOrderPaymentMethod,
  type OrderPaymentChannel,
  type OrderPaymentMethod,
} from "@/lib/order-state";
import {
  calculateManualOrderTotals,
  type ManualOrderTotalsSummary,
  type OrderInventoryMovementRecord,
  type OrderLineItemRecord,
  type OrderShippingMethod,
} from "@/lib/orders.shared";
import type { InventoryMode } from "@/lib/product-availability";

/**
 * Helpers EXCLUSIVOS para servidor y panel administrativo de pedidos.
 * Importa `@/lib/financing` para el cálculo interno de comisiones y neto estimado.
 * Nunca debe importarse desde rutas públicas ni de clientes (`/cuenta`, `/carrito`, etc.).
 */

export type AdminOrderFinancialPreview = ManualOrderTotalsSummary & {
  internalCommission: InternalCommissionBreakdown | null;
  internalCommissionAmount: number;
  internalCommissionPct: number;
  estimatedNetAmount: number;
  modalityKeySnapshot: CommissionAbsorptionModalityKey | null;
  originalAmount: number;
  agreedFinalAmount: number;
  commissionAbsorptionMode: CommissionAbsorptionMode;
  merchantAbsorptionPct: number;
  customerAbsorptionPct: number;
  customerAbsorbedCommissionAmount: number;
  merchantAbsorbedCommissionAmount: number;
};

export function validateMsiSelectionForOrder(input: {
  paymentMethod: OrderPaymentMethod;
  msiMonths: number | null;
  orderTotal: number;
  financingConfig: FinancingConfig;
  isHistoricalSale?: boolean;
  paymentChannel?: OrderPaymentChannel | string | null;
}): { valid: boolean; reason?: string } {
  const isHistorical = Boolean(input.isHistoricalSale);

  // Para nuevas ventas comerciales, validar que la forma de pago esté habilitada en la configuración vigente
  if (
    !isHistorical &&
    Array.isArray(input.financingConfig.enabled_payment_methods) &&
    input.financingConfig.enabled_payment_methods.length > 0 &&
    !(input.financingConfig.enabled_payment_methods as readonly string[]).includes(
      input.paymentMethod,
    )
  ) {
    return {
      valid: false,
      reason:
        "La forma de pago seleccionada está desactivada en la configuración vigente de tienda. Activa el registro de venta manual histórica si capturas una venta previa.",
    };
  }

  if (!isMsiOrderPaymentMethod(input.paymentMethod)) {
    return { valid: true };
  }

  if (
    input.msiMonths == null ||
    !(FINANCING_MSI_MONTHS as readonly number[]).includes(input.msiMonths)
  ) {
    return {
      valid: false,
      reason: "Plazo MSI inválido (permitidos: 3, 6, 9, 12, 18 o 24 meses).",
    };
  }

  if (!isHistorical) {
    if (!input.financingConfig.msi_enabled) {
      return {
        valid: false,
        reason: "Los meses sin intereses están desactivados en la configuración vigente.",
      };
    }

    if (!(input.financingConfig.msi_enabled_months as readonly number[]).includes(input.msiMonths)) {
      return {
        valid: false,
        reason: "El plazo MSI seleccionado no está habilitado en la configuración vigente.",
      };
    }

    if (input.orderTotal < input.financingConfig.msi_min_amount) {
      return {
        valid: false,
        reason: `El total del pedido ($${input.orderTotal.toLocaleString("es-MX")}) es menor al mínimo vigente para MSI ($${input.financingConfig.msi_min_amount.toLocaleString("es-MX")}).`,
      };
    }
  }

  // Tanto ventas nuevas como históricas requieren tasa MSI válida configurada (nunca 0% silencioso)
  const commissionChannel: PaymentCommissionChannel =
    input.paymentChannel === "terminal_fisica" || input.paymentChannel === "enlace_manual"
      ? input.paymentChannel
      : input.paymentMethod === "enlace_pago"
        ? "enlace_manual"
        : "terminal_fisica";

  const msiModalityKey = `msi_${input.msiMonths as FinancingMsiMonths}` as CommissionAbsorptionModalityKey;

  try {
    const resolvedRates = resolveEffectiveModalityCommissionRates({
      modalityKey: msiModalityKey,
      paymentChannel: commissionChannel,
      config: input.financingConfig,
    });
    if (
      !Number.isFinite(resolvedRates.additionalMsiPct) ||
      resolvedRates.additionalMsiPct < 0 ||
      resolvedRates.additionalMsiPct >= 100
    ) {
      return {
        valid: false,
        reason: `La sobretasa MSI configurada para ${input.msiMonths} meses es inválida.`,
      };
    }
  } catch (err) {
    return {
      valid: false,
      reason:
        err instanceof Error
          ? err.message
          : "No existe una sobretasa MSI válida configurada para el plazo seleccionado.",
    };
  }

  return { valid: true };
}

export const validateOrderPaymentForOrder = validateMsiSelectionForOrder;

/**
 * Calcula los totales al cliente (sin recargos, `fee = 0`) y el desglose interno
 * de comisión estimada + neto PCForeverMX visible exclusivamente al administrador.
 */
export function calculateAdminOrderFinancials(input: {
  items: { qty: number; unit_price: number; discount_amount?: number }[];
  discount_amount?: number;
  shipping_method: OrderShippingMethod;
  shipping_cost?: number;
  shipping_cost_pending?: boolean;
  payment_method: OrderPaymentMethod;
  payment_channel?: OrderPaymentChannel | string | null;
  msi_months?: number | null;
  financingConfig: FinancingConfig;
}): AdminOrderFinancialPreview {
  const totals = calculateManualOrderTotals({
    items: input.items,
    discount_amount: input.discount_amount ?? 0,
    shipping_method: input.shipping_method,
    shipping_cost: input.shipping_cost ?? 0,
    shipping_cost_pending: input.shipping_cost_pending ?? false,
  });

  if (isCommissionableOrderPaymentMethod(input.payment_method)) {
    const commissionChannel: PaymentCommissionChannel =
      input.payment_channel === "terminal_fisica" || input.payment_channel === "enlace_manual"
        ? input.payment_channel
        : input.payment_method === "enlace_pago"
          ? "enlace_manual"
          : "terminal_fisica";

    const msiMonths = isMsiOrderPaymentMethod(input.payment_method)
      ? (input.msi_months ?? null)
      : null;

    const resolvedModalityKey: CommissionAbsorptionModalityKey =
      msiMonths != null && (FINANCING_MSI_MONTHS as readonly number[]).includes(msiMonths)
        ? (`msi_${msiMonths as FinancingMsiMonths}` as CommissionAbsorptionModalityKey)
        : (resolvePublicCommissionableModalityKey(input.payment_method, null) ??
          (commissionChannel === "enlace_manual" ? "enlace_pago" : "tarjeta_credito"));

    const resolvedRates = resolveEffectiveModalityCommissionRates({
      modalityKey: resolvedModalityKey,
      paymentChannel: commissionChannel,
      config: input.financingConfig,
    });

    const msiRatesForCalc =
      resolvedRates.source === "modality_policy"
        ? {
            "3": 0,
            "6": 0,
            "9": 0,
            "12": 0,
            "18": 0,
            "24": 0,
            ...(msiMonths != null ? { [String(msiMonths)]: resolvedRates.additionalMsiPct } : {}),
          }
        : input.financingConfig.msi_rates;

    const internalCommission = calculateInternalCommission({
      saleAmount: totals.total,
      msiMonths,
      payment_fee: resolvedRates.baseFeePct,
      payment_fixed_fee: resolvedRates.fixedFeeMxn,
      payment_fee_iva: resolvedRates.ivaPct,
      msi_rates: msiRatesForCalc,
      payment_channel: resolvedRates.channel,
    });

    const absorptionEval = calculateModalityPricingAndAbsorption({
      originalPublicPriceMxn: totals.total,
      modalityKey: resolvedModalityKey,
      policy: resolvedRates.policy,
      // En pedidos públicos/manuales siempre aplica el candado normativo/contractual
      evaluationContext: "public",
    });

    return {
      ...totals,
      internalCommission,
      internalCommissionAmount: absorptionEval.totalCommissionMxn,
      internalCommissionPct: absorptionEval.totalWithIvaPct,
      estimatedNetAmount: absorptionEval.netReceivedMxn,
      modalityKeySnapshot: resolvedModalityKey,
      originalAmount: totals.total,
      agreedFinalAmount: absorptionEval.finalModalityPriceMxn,
      commissionAbsorptionMode: absorptionEval.effectiveMode,
      merchantAbsorptionPct: absorptionEval.effectiveMerchantSharePct,
      customerAbsorptionPct: absorptionEval.effectiveCustomerSharePct,
      customerAbsorbedCommissionAmount: absorptionEval.customerAbsorbedCommissionMxn,
      merchantAbsorbedCommissionAmount: absorptionEval.merchantAbsorbedCommissionMxn,
    };
  }

  return {
    ...totals,
    internalCommission: null,
    internalCommissionAmount: 0,
    internalCommissionPct: 0,
    estimatedNetAmount: totals.total,
    modalityKeySnapshot: null,
    originalAmount: totals.total,
    agreedFinalAmount: totals.total,
    commissionAbsorptionMode: "pc_forever_100",
    merchantAbsorptionPct: 100,
    customerAbsorptionPct: 0,
    customerAbsorbedCommissionAmount: 0,
    merchantAbsorbedCommissionAmount: 0,
  };
}

export type PaymentConfirmationPreviewItem = {
  productId: string;
  name: string;
  sku: string | null;
  qtyRequired: number;
  currentStock: number;
  stockAfter: number;
  sufficient: boolean;
};

export type PaymentConfirmationPreview = {
  canConfirm: boolean;
  blockingReasons: string[];
  trackedDeductions: PaymentConfirmationPreviewItem[];
  backorderItems: { name: string; sku: string | null; qty: number }[];
  nonInventoryItems: { name: string; itemType: string; qty: number }[];
};

/**
 * Construye una vista previa informativa antes de confirmar un pago manualmente.
 * La validación autoritativa y el bloqueo atómico siempre ocurren dentro de PostgreSQL.
 */
export function buildPaymentConfirmationPreview(
  orderItems: Pick<
    OrderLineItemRecord,
    "item_type" | "product_id" | "name" | "sku" | "qty" | "inventory_mode_snapshot"
  >[],
  currentProductStocks: Record<
    string,
    { id: string; name: string; sku: string | null; stock: number; inventory_mode: InventoryMode }
  >,
): PaymentConfirmationPreview {
  const trackedAgg = new Map<string, { qty: number; fallbackName: string; fallbackSku: string | null }>();
  const backorderItems: { name: string; sku: string | null; qty: number }[] = [];
  const nonInventoryItems: { name: string; itemType: string; qty: number }[] = [];
  const blockingReasons: string[] = [];

  for (const line of orderItems) {
    if (line.item_type !== "product") {
      nonInventoryItems.push({ name: line.name, itemType: line.item_type, qty: line.qty });
      continue;
    }

    if (!line.product_id) {
      blockingReasons.push(`El producto "${line.name}" no tiene un vínculo válido al catálogo.`);
      continue;
    }

    const current = currentProductStocks[line.product_id];
    if (!current) {
      blockingReasons.push(`El producto "${line.name}" ya no existe en el catálogo actual.`);
      continue;
    }

    if (current.inventory_mode === "tracked") {
      const prev = trackedAgg.get(line.product_id);
      trackedAgg.set(line.product_id, {
        qty: (prev?.qty ?? 0) + line.qty,
        fallbackName: current.name,
        fallbackSku: current.sku ?? line.sku,
      });
    } else if (current.inventory_mode === "backorder") {
      backorderItems.push({ name: current.name, sku: current.sku ?? line.sku, qty: line.qty });
    } else {
      nonInventoryItems.push({ name: current.name, itemType: "untracked", qty: line.qty });
    }
  }

  const trackedDeductions: PaymentConfirmationPreviewItem[] = [];
  for (const [productId, agg] of trackedAgg.entries()) {
    const current = currentProductStocks[productId];
    if (!current) continue;
    const stockAfter = current.stock - agg.qty;
    const sufficient = stockAfter >= 0;
    if (!sufficient) {
      blockingReasons.push(
        `Inventario insuficiente para "${current.name}": disponibles ${current.stock}, requeridos ${agg.qty}.`,
      );
    }
    trackedDeductions.push({
      productId,
      name: current.name,
      sku: agg.fallbackSku,
      qtyRequired: agg.qty,
      currentStock: current.stock,
      stockAfter,
      sufficient,
    });
  }

  return {
    canConfirm: blockingReasons.length === 0 && orderItems.length > 0,
    blockingReasons,
    trackedDeductions,
    backorderItems,
    nonInventoryItems,
  };
}

export type CancellationPreview = {
  allowed: boolean;
  blockingReason?: string;
  willRestoreInventory: boolean;
  restorations: {
    movementId: string;
    productId: string | null;
    productName: string;
    sku: string | null;
    quantity: number;
    productMissing: boolean;
  }[];
  noAutomaticRefundNotice: string;
};

/**
 * Construye una vista previa informativa de cancelación con base exclusiva en los
 * movimientos `sale_deduction` aún no revertidos del pedido.
 */
export function buildCancellationPreview(
  orderStatus: string,
  movements: OrderInventoryMovementRecord[],
): CancellationPreview {
  const noAutomaticRefundNotice =
    "Esta cancelación NO realiza devoluciones automáticas de dinero, reembolsos en pasarelas ni devolución automática de comisiones de cobro; cualquier reembolso o ajuste con el proveedor debe gestionarse manualmente fuera del sistema.";

  if (orderStatus !== "pending" && orderStatus !== "paid") {
    return {
      allowed: false,
      blockingReason:
        orderStatus === "cancelled"
          ? "Este pedido ya se encuentra cancelado."
          : "Los pedidos ya enviados o entregados no pueden cancelarse en el flujo ordinario sin comprobar devolución física.",
      willRestoreInventory: false,
      restorations: [],
      noAutomaticRefundNotice,
    };
  }

  if (orderStatus === "pending") {
    return {
      allowed: true,
      willRestoreInventory: false,
      restorations: [],
      noAutomaticRefundNotice,
    };
  }

  const reversedIds = new Set(
    movements
      .filter((m) => m.movement_type === "cancellation_restoration" && m.reversed_movement_id)
      .map((m) => m.reversed_movement_id as string),
  );

  const restorations = movements
    .filter((m) => m.movement_type === "sale_deduction" && !reversedIds.has(m.id))
    .map((m) => ({
      movementId: m.id,
      productId: m.product_id,
      productName: m.product_name_snapshot,
      sku: m.product_sku_snapshot,
      quantity: m.quantity,
      productMissing: !m.product_id,
    }));

  const missing = restorations.find((r) => r.productMissing);
  if (missing) {
    return {
      allowed: false,
      blockingReason: `El producto "${missing.productName}" fue eliminado del catálogo; requiere revisión manual antes de cancelar.`,
      willRestoreInventory: true,
      restorations,
      noAutomaticRefundNotice,
    };
  }

  return {
    allowed: true,
    willRestoreInventory: restorations.length > 0,
    restorations,
    noAutomaticRefundNotice,
  };
}

export function generateOrderOperationKey(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "op";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${cleanPrefix}:${crypto.randomUUID()}`;
  }
  return `${cleanPrefix}:${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
