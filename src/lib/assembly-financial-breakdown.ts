import {
  allocateOrderCentsHamilton,
  calculateMarkupOnCostPct,
  calculateSaleMarginPct,
  fromExactCents,
  roundHalfAwayFromZero,
  toExactCents,
} from "@/lib/numeric-precision";
import type {
  OrderAdminAccountingRecord,
  OrderAssemblySnapshotHistoryRecord,
  OrderAssemblySnapshotRecord,
  OrderAssemblySnapshotRecordOrigin,
  OrderLineItemRecord,
} from "@/lib/orders.shared";

export type AssemblyCommissionBasis = "reconciled" | "estimated" | "unavailable";

export type AssemblyFinancialLineBreakdown = {
  orderItemId: string;
  orderItemName: string;
  assemblyQuoteId: string | null;
  hasSnapshot: boolean;
  recordOrigin: OrderAssemblySnapshotRecordOrigin | null;
  evidenceReference: string | null;
  isLegacyNullQuoteId: boolean;
  availabilityMessage: string | null;
  snapshot: OrderAssemblySnapshotRecord | null;
  lineQty: number;
  unitCostWithIva: number | null;
  lineCostWithIva: number | null;
  quotedUnitTotal: number | null;
  agreedUnitPrice: number;
  lineDiscountAmount: number;
  lineAgreedTotal: number;
  /** Porción prorrateada (Hamilton) del descuento global del pedido que corresponde a esta línea. */
  allocatedOrderDiscountAmount: number;
  /** Importe efectivo de la línea tras descontar su porción prorrateada del descuento global. */
  effectiveAgreedAfterOrderDiscount: number;
  grossProfit: number | null;
  /** Margen bruto sobre precio de venta (`(venta - costo) / venta * 100`; `null` si venta = 0). */
  grossMarginPct: number | null;
  /** Porcentaje de ganancia sobre costo (`(venta - costo) / costo * 100`; `null` si costo = 0). */
  markupOnCostPct: number | null;
  isGrossLoss: boolean;
  commissionBasis: AssemblyCommissionBasis;
  allocatedCommissionAmount: number | null;
  commissionAllocationPct: number | null;
  profitAfterCommission: number | null;
  /** Utilidad operativa tras prorrateo del descuento global del pedido y de la comisión de pago. */
  profitAfterOrderDiscountAndCommission: number | null;
  isLossAfterCommission: boolean;
  profitAfterCommissionLabel: string;
  hasOrderLevelDiscount: boolean;
  orderLevelDiscountAmount: number;
};

export type OrderAssemblyBreakdownSummary = {
  lines: AssemblyFinancialLineBreakdown[];
  hasAnyAssemblyLine: boolean;
  hasMultipleOrderItems: boolean;
  commissionBasis: AssemblyCommissionBasis;
  totalOrderCommissionAmount: number | null;
  totalAllocatedAssemblyCommission: number | null;
  totalAssemblyCostWithIva: number | null;
  totalAssemblyAgreedAmount: number;
  totalAllocatedAssemblyOrderDiscount: number;
  totalAssemblyGrossProfit: number | null;
  totalAssemblyGrossMarginPct: number | null;
  totalAssemblyMarkupOnCostPct: number | null;
  totalAssemblyProfitAfterCommission: number | null;
  totalAssemblyProfitAfterDiscountAndCommission: number | null;
  isFinalAccountingNetProfit: false;
  hasOrderLevelDiscount: boolean;
  orderLevelDiscountAmount: number;
};

export const ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL = "Información no disponible";

export const ASSEMBLY_PROFIT_ESTIMATED_LABEL = "Utilidad estimada después de comisión de pago";

export const ASSEMBLY_PROFIT_RECONCILED_LABEL = "Utilidad después de comisión de pago reconciliada";

export const ASSEMBLY_PROFIT_DISCLAIMER =
  "Cálculo operativo sobre costo histórico con IVA y comisión de pago prorrateada por importe de línea. No representa utilidad neta contable final (no descuenta gastos operativos, subsidios de envío ni impuestos adicionales).";

/**
 * Distribuye un importe entero en centavos proporcionalmente según los pesos
 * positivos de cada línea usando el método del resto mayor (Hamilton) con
 * desempate determinista por `sort_order` y `id`.
 *
 * Garantiza que la suma de las asignaciones sea exactamente igual a `totalCents`
 * y que jamás se descuente la comisión completa ni el descuento global completo a cada ensamble.
 */
export function allocateCentsProportionally(
  totalCents: number,
  items: ReadonlyArray<{ id: string; sort_order: number; weightCents: number }>,
): Map<string, number> {
  return allocateOrderCentsHamilton(totalCents, items);
}

function roundTo4Decimals(value: number): number {
  return roundHalfAwayFromZero(value, 4);
}

function resolveOrderCommissionBasis(accounting: OrderAdminAccountingRecord | null): {
  basis: AssemblyCommissionBasis;
  commissionCents: number | null;
} {
  if (!accounting) {
    return { basis: "unavailable", commissionCents: null };
  }

  if (
    accounting.actual_commission_amount != null &&
    Number.isFinite(Number(accounting.actual_commission_amount))
  ) {
    return {
      basis: "reconciled",
      commissionCents: Math.max(0, toExactCents(Number(accounting.actual_commission_amount))),
    };
  }

  const rawEstimated =
    accounting.merchant_absorbed_commission_amount ?? accounting.internal_commission_amount;
  if (rawEstimated != null && Number.isFinite(Number(rawEstimated))) {
    return {
      basis: "estimated",
      commissionCents: Math.max(0, toExactCents(Number(rawEstimated))),
    };
  }

  return { basis: "unavailable", commissionCents: null };
}

/**
 * Construye el desglose histórico financiero exclusivamente administrativo
 * para todas las líneas de tipo `assembly` de un pedido.
 */
export function buildOrderAssemblyFinancialBreakdown(input: {
  orderItems: readonly OrderLineItemRecord[];
  snapshots: readonly OrderAssemblySnapshotRecord[];
  snapshotHistory?: readonly OrderAssemblySnapshotHistoryRecord[] | undefined;
  accounting: OrderAdminAccountingRecord | null;
  orderDiscountAmount?: number | null;
}): OrderAssemblyBreakdownSummary {
  const assemblyItems = input.orderItems
    .filter((item) => item.item_type === "assembly")
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));

  const snapshotByItemId = new Map<string, OrderAssemblySnapshotRecord>();
  for (const snap of input.snapshots) {
    snapshotByItemId.set(snap.order_item_id, snap);
  }

  // Para líneas históricas con `assembly_quote_id = null` que fueron reconstruidas
  // únicamente en `order_assembly_snapshot_history`, proyectamos su versión reconstruida
  // más reciente conservando explícitamente `record_origin = "reconstructed"` y su evidencia.
  if (input.snapshotHistory && input.snapshotHistory.length > 0) {
    const latestHistoryByLineId = new Map<string, OrderAssemblySnapshotHistoryRecord>();
    for (const hist of input.snapshotHistory) {
      const prev = latestHistoryByLineId.get(hist.line_identity_id);
      if (!prev || hist.version_number > prev.version_number) {
        latestHistoryByLineId.set(hist.line_identity_id, hist);
      }
    }
    for (const [lineId, hist] of latestHistoryByLineId.entries()) {
      if (snapshotByItemId.has(lineId)) continue;
      if (hist.record_origin !== "reconstructed") continue;
      snapshotByItemId.set(lineId, {
        id: hist.id,
        order_id: hist.order_id,
        order_item_id: lineId,
        assembly_quote_id: hist.assembly_quote_id ?? "",
        current_version_id: hist.id,
        version_number: hist.version_number,
        record_origin: "reconstructed",
        evidence_reference: hist.evidence_reference ?? null,
        schema_version: hist.schema_version,
        quote_folio: hist.quote_folio,
        quote_project_name: hist.quote_project_name,
        quote_customer_name: hist.quote_customer_name,
        quote_customer_contact: hist.quote_customer_contact,
        quote_validity_days: hist.quote_validity_days,
        quote_notes: hist.quote_notes,
        quote_created_at: hist.quote_created_at,
        quote_updated_at: hist.quote_updated_at,
        components: hist.components,
        unit_cost_total_with_iva: hist.unit_cost_total_with_iva,
        quoted_gain_percent: hist.quoted_gain_percent,
        quoted_unit_profit: hist.quoted_unit_profit,
        quoted_unit_total: hist.quoted_unit_total,
        line_qty: hist.line_qty,
        agreed_unit_price: hist.agreed_unit_price,
        line_discount_amount: hist.line_discount_amount,
        line_agreed_total: hist.line_agreed_total,
        line_cost_total_with_iva: hist.line_cost_total_with_iva,
        line_gross_profit: hist.line_gross_profit,
        line_gross_margin_pct: hist.line_gross_margin_pct,
        captured_by: hist.captured_by,
        captured_by_name: hist.captured_by_name,
        captured_by_email: hist.captured_by_email,
        captured_at: hist.captured_at,
        updated_at: hist.captured_at,
      });
    }
  }

  const orderDiscountCents = Math.max(0, toExactCents(Number(input.orderDiscountAmount ?? 0)));
  const hasOrderLevelDiscount = orderDiscountCents > 0;
  const orderLevelDiscountAmount = fromExactCents(orderDiscountCents);

  const { basis: commissionBasis, commissionCents: totalOrderCommissionCents } =
    resolveOrderCommissionBasis(input.accounting);

  const weightedOrderItems = input.orderItems.map((item) => ({
    id: item.id,
    sort_order: item.sort_order,
    weightCents: Math.max(0, toExactCents(Number(item.line_total ?? 0))),
  }));
  const totalPositiveItemsWeightCents = weightedOrderItems.reduce(
    (sum, item) => sum + item.weightCents,
    0,
  );

  // Prorrateo exacto centavo a centavo (Hamilton) del descuento global del pedido
  // y de la comisión del pedido (jamás se duplican importes en cada línea).
  const cappedOrderDiscountCents = Math.min(orderDiscountCents, totalPositiveItemsWeightCents);
  const allocatedOrderDiscountByItemId =
    cappedOrderDiscountCents > 0
      ? allocateOrderCentsHamilton(cappedOrderDiscountCents, weightedOrderItems)
      : new Map<string, number>();

  const allocatedByItemId =
    totalOrderCommissionCents !== null
      ? allocateOrderCentsHamilton(totalOrderCommissionCents, weightedOrderItems)
      : new Map<string, number>();

  const profitLabel =
    commissionBasis === "reconciled"
      ? ASSEMBLY_PROFIT_RECONCILED_LABEL
      : ASSEMBLY_PROFIT_ESTIMATED_LABEL;

  let allHaveSnapshots = assemblyItems.length > 0;
  let totalAssemblyCostCents = 0;
  let totalAssemblyAgreedCents = 0;
  let totalAssemblyGrossProfitCents = 0;
  let totalAllocatedAssemblyOrderDiscountCents = 0;
  let totalAllocatedAssemblyCommissionCents = 0;
  let allHaveCommissionAllocation = assemblyItems.length > 0 && totalOrderCommissionCents !== null;

  const lines: AssemblyFinancialLineBreakdown[] = assemblyItems.map((item) => {
    const snapshot = snapshotByItemId.get(item.id) ?? null;
    const isLegacyNullQuoteId = !item.assembly_quote_id || item.assembly_quote_id.trim().length === 0;
    const agreedUnitPrice = Number(item.unit_price ?? 0);
    const lineDiscountAmount = Number(item.discount_amount ?? 0);
    const lineAgreedTotal = Number(item.line_total ?? 0);
    const lineAgreedCents = toExactCents(lineAgreedTotal);
    totalAssemblyAgreedCents += lineAgreedCents;

    const itemAllocatedOrderDiscountCents = allocatedOrderDiscountByItemId.get(item.id) ?? 0;
    totalAllocatedAssemblyOrderDiscountCents += itemAllocatedOrderDiscountCents;

    const itemAllocatedCommissionCents =
      totalOrderCommissionCents === null
        ? null
        : totalOrderCommissionCents === 0
          ? 0
          : totalPositiveItemsWeightCents > 0
            ? (allocatedByItemId.get(item.id) ?? 0)
            : null;

    if (itemAllocatedCommissionCents === null) {
      allHaveCommissionAllocation = false;
    } else {
      totalAllocatedAssemblyCommissionCents += itemAllocatedCommissionCents;
    }

    const commissionAllocationPct =
      itemAllocatedCommissionCents !== null &&
      totalPositiveItemsWeightCents > 0 &&
      lineAgreedCents > 0
        ? roundTo4Decimals((lineAgreedCents / totalPositiveItemsWeightCents) * 100)
        : itemAllocatedCommissionCents === 0
          ? 0
          : null;

    if (!snapshot) {
      allHaveSnapshots = false;
      const effectiveAgreedCents = Math.max(0, lineAgreedCents - itemAllocatedOrderDiscountCents);
      return {
        orderItemId: item.id,
        orderItemName: item.name,
        assemblyQuoteId: item.assembly_quote_id,
        hasSnapshot: false,
        recordOrigin: null,
        evidenceReference: null,
        isLegacyNullQuoteId,
        availabilityMessage: ASSEMBLY_SNAPSHOT_UNAVAILABLE_LABEL,
        snapshot: null,
        lineQty: item.qty,
        unitCostWithIva: null,
        lineCostWithIva: null,
        quotedUnitTotal: null,
        agreedUnitPrice,
        lineDiscountAmount,
        lineAgreedTotal,
        allocatedOrderDiscountAmount: fromExactCents(itemAllocatedOrderDiscountCents),
        effectiveAgreedAfterOrderDiscount: fromExactCents(effectiveAgreedCents),
        grossProfit: null,
        grossMarginPct: null,
        markupOnCostPct: null,
        isGrossLoss: false,
        commissionBasis: itemAllocatedCommissionCents !== null ? commissionBasis : "unavailable",
        allocatedCommissionAmount:
          itemAllocatedCommissionCents !== null
            ? fromExactCents(itemAllocatedCommissionCents)
            : null,
        commissionAllocationPct,
        profitAfterCommission: null,
        profitAfterOrderDiscountAndCommission: null,
        isLossAfterCommission: false,
        profitAfterCommissionLabel: profitLabel,
        hasOrderLevelDiscount,
        orderLevelDiscountAmount,
      };
    }

    const unitCostCents = toExactCents(Number(snapshot.unit_cost_total_with_iva));
    const lineCostCents = toExactCents(Number(snapshot.line_cost_total_with_iva));
    const snapshotAgreedCents = toExactCents(Number(snapshot.line_agreed_total));
    const grossProfitCents = snapshotAgreedCents - lineCostCents;
    const grossProfit = fromExactCents(grossProfitCents);
    const snapshotAgreedNum = fromExactCents(snapshotAgreedCents);
    const lineCostNum = fromExactCents(lineCostCents);
    const grossMarginPct = calculateSaleMarginPct(snapshotAgreedNum, lineCostNum, 4);
    const markupOnCostPct = calculateMarkupOnCostPct(snapshotAgreedNum, lineCostNum, 4);

    totalAssemblyCostCents += lineCostCents;
    totalAssemblyGrossProfitCents += grossProfitCents;

    const effectiveAgreedCents = Math.max(0, snapshotAgreedCents - itemAllocatedOrderDiscountCents);
    const profitAfterCommissionCents =
      itemAllocatedCommissionCents !== null
        ? grossProfitCents - itemAllocatedCommissionCents
        : null;
    const profitAfterOrderDiscountAndCommissionCents =
      itemAllocatedCommissionCents !== null
        ? grossProfitCents - itemAllocatedOrderDiscountCents - itemAllocatedCommissionCents
        : null;

    return {
      orderItemId: item.id,
      orderItemName: item.name,
      assemblyQuoteId: snapshot.assembly_quote_id || item.assembly_quote_id,
      hasSnapshot: true,
      recordOrigin: snapshot.record_origin ?? "original",
      evidenceReference: snapshot.evidence_reference ?? null,
      isLegacyNullQuoteId,
      availabilityMessage: null,
      snapshot,
      lineQty: snapshot.line_qty,
      unitCostWithIva: fromExactCents(unitCostCents),
      lineCostWithIva: lineCostNum,
      quotedUnitTotal: Number(snapshot.quoted_unit_total),
      agreedUnitPrice: Number(snapshot.agreed_unit_price),
      lineDiscountAmount: Number(snapshot.line_discount_amount),
      lineAgreedTotal: snapshotAgreedNum,
      allocatedOrderDiscountAmount: fromExactCents(itemAllocatedOrderDiscountCents),
      effectiveAgreedAfterOrderDiscount: fromExactCents(effectiveAgreedCents),
      grossProfit,
      grossMarginPct,
      markupOnCostPct,
      isGrossLoss: grossProfitCents < 0,
      commissionBasis: itemAllocatedCommissionCents !== null ? commissionBasis : "unavailable",
      allocatedCommissionAmount:
        itemAllocatedCommissionCents !== null ? fromExactCents(itemAllocatedCommissionCents) : null,
      commissionAllocationPct,
      profitAfterCommission:
        profitAfterCommissionCents !== null ? fromExactCents(profitAfterCommissionCents) : null,
      profitAfterOrderDiscountAndCommission:
        profitAfterOrderDiscountAndCommissionCents !== null
          ? fromExactCents(profitAfterOrderDiscountAndCommissionCents)
          : null,
      isLossAfterCommission:
        profitAfterCommissionCents !== null ? profitAfterCommissionCents < 0 : false,
      profitAfterCommissionLabel: profitLabel,
      hasOrderLevelDiscount,
      orderLevelDiscountAmount,
    };
  });

  const totalAssemblyCostWithIva = allHaveSnapshots ? fromExactCents(totalAssemblyCostCents) : null;
  const totalAssemblyAgreedAmount = fromExactCents(totalAssemblyAgreedCents);
  const totalAssemblyGrossProfit = allHaveSnapshots
    ? fromExactCents(totalAssemblyGrossProfitCents)
    : null;
  const totalAssemblyGrossMarginPct =
    allHaveSnapshots && totalAssemblyCostWithIva !== null
      ? calculateSaleMarginPct(totalAssemblyAgreedAmount, totalAssemblyCostWithIva, 4)
      : null;
  const totalAssemblyMarkupOnCostPct =
    allHaveSnapshots && totalAssemblyCostWithIva !== null
      ? calculateMarkupOnCostPct(totalAssemblyAgreedAmount, totalAssemblyCostWithIva, 4)
      : null;
  const totalAllocatedAssemblyCommission = allHaveCommissionAllocation
    ? fromExactCents(totalAllocatedAssemblyCommissionCents)
    : null;
  const totalAssemblyProfitAfterCommission =
    allHaveSnapshots && allHaveCommissionAllocation
      ? fromExactCents(totalAssemblyGrossProfitCents - totalAllocatedAssemblyCommissionCents)
      : null;
  const totalAssemblyProfitAfterDiscountAndCommission =
    allHaveSnapshots && allHaveCommissionAllocation
      ? fromExactCents(
          totalAssemblyGrossProfitCents -
            totalAllocatedAssemblyOrderDiscountCents -
            totalAllocatedAssemblyCommissionCents,
        )
      : null;

  return {
    lines,
    hasAnyAssemblyLine: assemblyItems.length > 0,
    hasMultipleOrderItems: input.orderItems.length > 1,
    commissionBasis,
    totalOrderCommissionAmount:
      totalOrderCommissionCents !== null ? fromExactCents(totalOrderCommissionCents) : null,
    totalAllocatedAssemblyCommission,
    totalAssemblyCostWithIva,
    totalAssemblyAgreedAmount,
    totalAllocatedAssemblyOrderDiscount: fromExactCents(totalAllocatedAssemblyOrderDiscountCents),
    totalAssemblyGrossProfit,
    totalAssemblyGrossMarginPct,
    totalAssemblyMarkupOnCostPct,
    totalAssemblyProfitAfterCommission,
    totalAssemblyProfitAfterDiscountAndCommission,
    isFinalAccountingNetProfit: false,
    hasOrderLevelDiscount,
    orderLevelDiscountAmount,
  };
}
