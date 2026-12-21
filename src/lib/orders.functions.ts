import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
} from "firebase/firestore";
import { z } from "zod";

import { normalizeTariffReferenceForStorage } from "@/lib/admin-financing-presentation";
import {
  ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE,
  formatArchivedQuoteForbiddenInOrderError,
} from "@/lib/assembly-order-guard";
import {
  buildDefaultCommissionAbsorptionPolicies,
  DEFAULT_MSI_MIN_AMOUNT,
  FINANCING_MSI_MONTHS,
  normalizeCommissionAbsorptionPolicies,
  normalizeMsiRates,
  type FinancingConfig,
  type MsiRatesMap,
} from "@/lib/financing";
import {
  assertFirebaseAdmin,
  assertFirebaseAuth,
  db,
  handleFirestoreError,
  OperationType,
  tsToIso,
} from "@/lib/firebase";
import { fromCents, toCents } from "@/lib/money";
import {
  canAdminTransitionOrder,
  defaultPaymentChannelForMethod,
  isMsiOrderPaymentMethod,
  isOrderStatus,
  type OrderPaymentMethod,
  type OrderStatus,
} from "@/lib/order-state";
import {
  calculateAdminOrderFinancials,
  generateOrderOperationKey,
} from "@/lib/orders-admin.shared";
import { reconstructLegacyAssemblySnapshotSchema } from "@/lib/order-legacy-compatibility";
import {
  cancelManualOrderSchema,
  confirmManualOrderPaymentSchema,
  createManualOrderSchema,
  transitionOrderStatusSchema,
  updateOrderOperationalFieldsSchema,
  updatePendingManualOrderSchema,
  type AdminOrderDetailRecord,
  type AdminOrderSummaryRecord,
  type ManualOrderAssemblyOption,
  type ManualOrderCatalogProduct,
  type ManualOrderFormInput,
  type ManualOrderRpcResult,
  type ManualOrderServiceOption,
  type OrderAccountingHistoryRecord,
  type OrderAdminAccountingRecord,
  type OrderAssemblySnapshotEventRecord,
  type OrderAssemblySnapshotHistoryRecord,
  type OrderAssemblySnapshotRecord,
  type OrderEventRecord,
  type OrderInventoryMovementRecord,
  type OrderLineItemRecord,
  type OrderRecord,
  type RegisteredCustomerOption,
} from "@/lib/orders.shared";
import { resolveInventoryMode, type InventoryMode } from "@/lib/product-availability";
import { getSiteSettings } from "@/lib/site-settings.functions";

const DEFAULT_MSI_RATES: MsiRatesMap = {
  "3": 4.57,
  "6": 7.57,
  "9": 11.07,
  "12": 12.77,
  "18": 19.27,
  "24": 27.17,
};

function generateOrderNumber(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PCF-${y}${m}${d}-${rand}`;
}

async function loadFinancingConfigFirestore(): Promise<FinancingConfig> {
  const [psSnap, site] = await Promise.all([
    getDoc(doc(db, "pricing_settings", "main")),
    getSiteSettings(),
  ]);
  const ps = psSnap.exists() ? psSnap.data() : null;

  const baseConfig: FinancingConfig = {
    payment_fee: 0,
    payment_fixed_fee: 0,
    payment_fee_iva: ps?.["payment_fee_iva"] != null ? Number(ps["payment_fee_iva"]) : 16,
    payment_channel_rates: {},
    financing_tariff_reference: normalizeTariffReferenceForStorage(
      ps?.["financing_tariff_reference"],
    ),
    financing_tariff_updated_at:
      typeof ps?.["financing_tariff_updated_at"] === "string"
        ? ps["financing_tariff_updated_at"]
        : null,
    msi_enabled: false,
    msi_min_amount:
      ps?.["msi_min_amount"] != null ? Number(ps["msi_min_amount"]) : DEFAULT_MSI_MIN_AMOUNT,
    msi_rates: normalizeMsiRates(ps?.["msi_rates"], DEFAULT_MSI_RATES),
    msi_enabled_months: [],
    enabled_payment_methods: ["convenir", "efectivo", "transferencia"],
  };

  return {
    ...baseConfig,
    commission_absorption_policies: normalizeCommissionAbsorptionPolicies(
      ps?.["commission_absorption_policies"],
      {
        ...baseConfig,
        msi_enabled_months: baseConfig.msi_enabled_months ?? [...FINANCING_MSI_MONTHS],
      },
    ) ?? buildDefaultCommissionAbsorptionPolicies({
      ...baseConfig,
      msi_enabled_months: baseConfig.msi_enabled_months ?? [...FINANCING_MSI_MONTHS],
    }),
  };
}

function docToOrderRecord(id: string, data: Record<string, unknown>): OrderRecord {
  return {
    id,
    order_number: String(data["order_number"] ?? ""),
    user_id: typeof data["user_id"] === "string" ? data["user_id"] : null,
    customer_name: String(data["customer_name"] ?? ""),
    customer_email: typeof data["customer_email"] === "string" ? data["customer_email"] : null,
    customer_phone: typeof data["customer_phone"] === "string" ? data["customer_phone"] : null,
    sales_channel: String(data["sales_channel"] ?? "whatsapp"),
    items: Array.isArray(data["items"]) ? (data["items"] as OrderRecord["items"]) : [],
    subtotal: Number(data["subtotal"] ?? 0),
    discount_amount: Number(data["discount_amount"] ?? 0),
    shipping_cost: Number(data["shipping_cost"] ?? 0),
    shipping_cost_pending: Boolean(data["shipping_cost_pending"]),
    fee: Number(data["fee"] ?? 0),
    total: Number(data["total"] ?? 0),
    shipping_method: (data["shipping_method"] ?? "envio_nacional") as OrderRecord["shipping_method"],
    shipping_address:
      typeof data["shipping_address"] === "string" ? data["shipping_address"] : null,
    shipping_postal_code:
      typeof data["shipping_postal_code"] === "string" ? data["shipping_postal_code"] : null,
    shipping_references:
      typeof data["shipping_references"] === "string" ? data["shipping_references"] : null,
    shipping_carrier:
      typeof data["shipping_carrier"] === "string" ? data["shipping_carrier"] : null,
    tracking_number:
      typeof data["tracking_number"] === "string" ? data["tracking_number"] : null,
    payment_method: (data["payment_method"] ?? "convenir") as OrderRecord["payment_method"],
    ...(typeof data["payment_channel"] === "string"
      ? { payment_channel: data["payment_channel"] }
      : {}),
    msi_months: data["msi_months"] == null ? null : Number(data["msi_months"]),
    payment_reference:
      typeof data["payment_reference"] === "string" ? data["payment_reference"] : null,
    payment_confirmed_at:
      typeof data["payment_confirmed_at"] === "string" ? data["payment_confirmed_at"] : null,
    cancelled_at: typeof data["cancelled_at"] === "string" ? data["cancelled_at"] : null,
    status: String(data["status"] ?? "pending") as OrderRecord["status"],
    notes: typeof data["notes"] === "string" ? data["notes"] : null,
    created_at: tsToIso(data["created_at"]),
    updated_at: tsToIso(data["updated_at"]),
  };
}

export async function getMyOrders(): Promise<OrderRecord[]> {
  const user = await assertFirebaseAuth();
  const path = "orders";
  try {
    const snap = await getDocs(
      query(collection(db, path), where("user_id", "==", user.uid), limit(50)),
    );
    return snap.docs
      .map((d) => docToOrderRecord(d.id, d.data()))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAdminOrders(): Promise<AdminOrderSummaryRecord[]> {
  await assertFirebaseAdmin();
  try {
    const [ordersSnap, adminRecsSnap] = await Promise.all([
      getDocs(query(collection(db, "orders"), limit(200))),
      getDocs(query(collection(db, "order_admin_records"), limit(200))),
    ]);

    const adminMap = new Map(adminRecsSnap.docs.map((d) => [d.id, d.data()]));

    return ordersSnap.docs
      .map((d) => {
        const order = docToOrderRecord(d.id, d.data());
        const rec = adminMap.get(d.id);
        const orderItems = Array.isArray(rec?.["order_items"])
          ? (rec["order_items"] as OrderLineItemRecord[])
          : [];
        const itemsCount =
          orderItems.length > 0
            ? orderItems.reduce((sum, i) => sum + Number(i.qty ?? 0), 0)
            : order.items.reduce((sum, i) => sum + Number(i.qty ?? 0), 0);
        const hasBackorder = orderItems.some((i) => Boolean(i.requires_sourcing));
        const accounting = (rec?.["accounting"] ?? null) as OrderAdminAccountingRecord | null;

        return {
          ...order,
          accounting,
          items_count: itemsCount,
          has_backorder_items: hasBackorder,
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "orders");
  }
}

const orderIdInputSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
});

export async function getAdminOrderDetail({
  data,
}: {
  data: unknown;
}): Promise<AdminOrderDetailRecord> {
  await assertFirebaseAdmin();
  const { orderId } = orderIdInputSchema.parse(data);
  const path = `orders/${orderId}`;
  try {
    const [orderSnap, recSnap] = await Promise.all([
      getDoc(doc(db, "orders", orderId)),
      getDoc(doc(db, "order_admin_records", orderId)),
    ]);

    if (!orderSnap.exists()) {
      throw new Error("Pedido no encontrado.");
    }

    const order = docToOrderRecord(orderSnap.id, orderSnap.data());
    const rec = recSnap.exists() ? recSnap.data() : {};
    const orderItems = Array.isArray(rec["order_items"])
      ? (rec["order_items"] as OrderLineItemRecord[])
      : [];

    const productIds = Array.from(
      new Set(orderItems.map((i) => i.product_id).filter((id): id is string => Boolean(id))),
    );
    const currentProductStocks: AdminOrderDetailRecord["current_product_stocks"] = {};
    if (productIds.length > 0) {
      const prodSnaps = await Promise.all(
        productIds.map((pid) => getDoc(doc(db, "products", pid))),
      );
      for (const ps of prodSnaps) {
        if (!ps.exists()) continue;
        const p = ps.data();
        currentProductStocks[ps.id] = {
          id: ps.id,
          name: String(p["name"] ?? ""),
          sku: typeof p["sku"] === "string" ? p["sku"] : null,
          stock: Number(p["stock"] ?? 0),
          inventory_mode: resolveInventoryMode(
            typeof p["inventory_mode"] === "string" ? p["inventory_mode"] : null,
            Number(p["stock"] ?? 0),
          ) as InventoryMode,
        };
      }
    }

    return {
      ...order,
      accounting: (rec["accounting"] ?? null) as OrderAdminAccountingRecord | null,
      accounting_history: Array.isArray(rec["accounting_history"])
        ? (rec["accounting_history"] as OrderAccountingHistoryRecord[])
        : [],
      order_items: orderItems,
      assembly_snapshots: Array.isArray(rec["assembly_snapshots"])
        ? (rec["assembly_snapshots"] as OrderAssemblySnapshotRecord[])
        : [],
      assembly_snapshot_history: Array.isArray(rec["assembly_snapshot_history"])
        ? (rec["assembly_snapshot_history"] as OrderAssemblySnapshotHistoryRecord[])
        : [],
      assembly_snapshot_events: Array.isArray(rec["assembly_snapshot_events"])
        ? (rec["assembly_snapshot_events"] as OrderAssemblySnapshotEventRecord[])
        : [],
      events: Array.isArray(rec["events"]) ? (rec["events"] as OrderEventRecord[]) : [],
      inventory_movements: Array.isArray(rec["inventory_movements"])
        ? (rec["inventory_movements"] as OrderInventoryMovementRecord[])
        : [],
      current_product_stocks: currentProductStocks,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "Pedido no encontrado.") throw error;
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export type ManualOrderFormOptions = {
  products: ManualOrderCatalogProduct[];
  services: ManualOrderServiceOption[];
  assemblies: ManualOrderAssemblyOption[];
  customers: RegisteredCustomerOption[];
  financingConfig: FinancingConfig;
  assemblyOrdersReady: boolean;
  assemblyOrdersBlockedMessage: string | null;
};

export async function getManualOrderFormOptions(): Promise<ManualOrderFormOptions> {
  await assertFirebaseAdmin();
  try {
    const [productsSnap, servicesSnap, quotesSnap, profilesSnap, financingConfig] =
      await Promise.all([
        getDocs(query(collection(db, "products"), limit(500))),
        getDocs(query(collection(db, "services"), where("is_active", "==", true), limit(100))),
        getDocs(query(collection(db, "assembly_quotes"), limit(200))),
        getDocs(query(collection(db, "profiles"), limit(200))),
        loadFinancingConfigFirestore(),
      ]);

    const products: ManualOrderCatalogProduct[] = productsSnap.docs
      .map((d) => {
        const p = d.data();
        return {
          id: d.id,
          slug: String(p["slug"] ?? ""),
          sku: typeof p["sku"] === "string" ? p["sku"] : null,
          name: String(p["name"] ?? ""),
          image_url: typeof p["image_url"] === "string" ? p["image_url"] : null,
          price: Number(p["price"] ?? 0),
          stock: Number(p["stock"] ?? 0),
          inventory_mode: resolveInventoryMode(
            typeof p["inventory_mode"] === "string" ? p["inventory_mode"] : null,
            Number(p["stock"] ?? 0),
          ),
          is_active: Boolean(p["is_active"]),
        };
      })
      .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, "es"));

    const services: ManualOrderServiceOption[] = servicesSnap.docs
      .map((d) => {
        const s = d.data();
        return {
          id: d.id,
          slug: String(s["slug"] ?? ""),
          name: String(s["name"] ?? ""),
          price: String(s["price"] ?? ""),
          description: String(s["description"] ?? ""),
          sort_order: Number(s["sort_order"] ?? 0),
        };
      })
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ id, slug, name, price, description }) => ({ id, slug, name, price, description }));

    const assemblies: ManualOrderAssemblyOption[] = quotesSnap.docs
      .filter((d) => !d.data()["archived_at"])
      .map((d) => {
        const a = d.data();
        return {
          id: d.id,
          folio: String(a["folio"] ?? ""),
          project_name: String(a["project_name"] ?? ""),
          customer_name: String(a["customer_name"] ?? ""),
          total: Number(a["total"] ?? 0),
          created_at: tsToIso(a["created_at"]),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    const customers: RegisteredCustomerOption[] = profilesSnap.docs.map((d) => {
      const c = d.data();
      return {
        id: d.id,
        full_name:
          typeof c["full_name"] === "string" && c["full_name"].trim()
            ? c["full_name"]
            : "Cliente registrado",
        email: typeof c["email"] === "string" ? c["email"] : null,
      };
    });

    return {
      products,
      services,
      assemblies,
      customers,
      financingConfig,
      assemblyOrdersReady: true,
      assemblyOrdersBlockedMessage: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "orders");
  }
}

async function buildOrderArtifacts(
  orderId: string,
  order: ManualOrderFormInput,
  adminUid: string,
  adminName: string | null,
  adminEmail: string | null,
  operationKey: string,
  nowIso: string,
) {
  const financingConfig = await loadFinancingConfigFirestore();

  const resolvedOrderItems: OrderLineItemRecord[] = [];
  const publicItems: OrderRecord["items"] = [];
  const assemblySnapshots: OrderAssemblySnapshotRecord[] = [];

  for (let idx = 0; idx < order.items.length; idx++) {
    const item = order.items[idx]!;
    const itemId = item.id ?? crypto.randomUUID();

    let name = item.name?.trim() || "Artículo";
    let sku = item.sku ?? null;
    let slug: string | null = null;
    let imageUrl: string | null = null;
    let inventoryModeSnapshot: InventoryMode | null = null;
    let requiresSourcing = false;
    let unitPrice = item.unit_price ?? null;

    if (item.item_type === "product" && item.product_id) {
      const pSnap = await getDoc(doc(db, "products", item.product_id));
      if (!pSnap.exists()) {
        throw new Error("Uno de los productos seleccionados ya no existe en el catálogo.");
      }
      const p = pSnap.data();
      name = item.name?.trim() || String(p["name"] ?? name);
      sku = item.sku ?? (typeof p["sku"] === "string" ? p["sku"] : null);
      slug = typeof p["slug"] === "string" ? p["slug"] : null;
      imageUrl = typeof p["image_url"] === "string" ? p["image_url"] : null;
      inventoryModeSnapshot = resolveInventoryMode(
        typeof p["inventory_mode"] === "string" ? p["inventory_mode"] : null,
        Number(p["stock"] ?? 0),
      );
      requiresSourcing = inventoryModeSnapshot === "backorder";
      unitPrice = unitPrice ?? Number(p["price"] ?? 0);
    } else if (item.item_type === "assembly") {
      if (!item.assembly_quote_id) {
        throw new Error(ASSEMBLY_QUOTE_ID_REQUIRED_MESSAGE);
      }
      const qSnap = await getDoc(doc(db, "assembly_quotes", item.assembly_quote_id));
      if (!qSnap.exists()) {
        throw new Error("Una de las cotizaciones de ensamble seleccionadas ya no existe.");
      }
      const q = qSnap.data();
      if (typeof q["archived_at"] === "string" && q["archived_at"]) {
        throw new Error(formatArchivedQuoteForbiddenInOrderError(String(q["folio"] ?? "")));
      }
      name = item.name?.trim() || String(q["project_name"] ?? name);
      unitPrice = unitPrice ?? Number(q["total"] ?? 0);

      const lineDiscount = Number(item.discount_amount ?? 0);
      const lineTotalCents = Math.max(0, toCents(unitPrice) * item.qty - toCents(lineDiscount));
      const unitCost = Number(q["cost_total"] ?? 0);
      const lineCost = fromCents(toCents(unitCost) * item.qty);
      const lineProfit = fromCents(lineTotalCents - toCents(lineCost));
      const lineAgreedTotal = fromCents(lineTotalCents);
      const marginPct =
        lineAgreedTotal > 0 ? Math.round((lineProfit / lineAgreedTotal) * 10000) / 100 : null;

      assemblySnapshots.push({
        id: crypto.randomUUID(),
        schema_version: 6,
        order_id: orderId,
        order_item_id: itemId,
        assembly_quote_id: qSnap.id,
        quote_folio: String(q["folio"] ?? ""),
        quote_project_name: String(q["project_name"] ?? ""),
        quote_customer_name: String(q["customer_name"] ?? ""),
        quote_customer_contact:
          typeof q["customer_contact"] === "string" ? q["customer_contact"] : "",
        quote_validity_days: Number(q["validity_days"] ?? 7),
        quote_notes: typeof q["notes"] === "string" ? q["notes"] : "",
        quote_created_at: tsToIso(q["created_at"]),
        quote_updated_at: tsToIso(q["updated_at"]),
        components: Array.isArray(q["items"])
          ? (q["items"] as OrderAssemblySnapshotRecord["components"])
          : [],
        unit_cost_total_with_iva: unitCost,
        quoted_gain_percent: Number(q["gain_percent"] ?? 0),
        quoted_unit_profit: Number(q["profit_total"] ?? 0),
        quoted_unit_total: Number(q["total"] ?? 0),
        line_qty: item.qty,
        agreed_unit_price: unitPrice,
        line_discount_amount: lineDiscount,
        line_agreed_total: lineAgreedTotal,
        line_cost_total_with_iva: lineCost,
        line_gross_profit: lineProfit,
        line_gross_margin_pct: marginPct,
        captured_by: adminUid,
        captured_by_name: adminName ?? "",
        captured_by_email: adminEmail,
        captured_at: nowIso,
        updated_at: nowIso,
        version_number: 1,
        record_origin: "original",
      });
    }

    if (unitPrice == null || !Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error("Todos los artículos deben tener un precio unitario válido.");
    }

    const lineDiscount = Number(item.discount_amount ?? 0);
    const lineTotal = fromCents(Math.max(0, toCents(unitPrice) * item.qty - toCents(lineDiscount)));

    resolvedOrderItems.push({
      id: itemId,
      order_id: orderId,
      item_type: item.item_type,
      product_id: item.product_id ?? null,
      service_id: item.service_id ?? null,
      assembly_quote_id: item.assembly_quote_id ?? null,
      product_slug: slug,
      sku,
      name,
      image_url: imageUrl,
      inventory_mode_snapshot: inventoryModeSnapshot,
      requires_sourcing: requiresSourcing,
      qty: item.qty,
      unit_price: unitPrice,
      discount_amount: lineDiscount,
      line_total: lineTotal,
      notes: item.notes ?? null,
      sort_order: idx,
      created_at: nowIso,
    });

    publicItems.push({
      slug: slug ?? itemId,
      name,
      price: unitPrice,
      qty: item.qty,
      item_type: item.item_type,
      sku,
      product_id: item.product_id ?? null,
    });
  }

  const resolvedPaymentChannel =
    order.payment_channel ?? defaultPaymentChannelForMethod(order.payment_method);

  const financials = calculateAdminOrderFinancials({
    items: resolvedOrderItems.map((i) => ({
      qty: i.qty,
      unit_price: i.unit_price,
      discount_amount: i.discount_amount,
    })),
    discount_amount: order.discount_amount,
    shipping_method: order.shipping_method,
    shipping_cost: order.shipping_cost,
    shipping_cost_pending: order.shipping_cost_pending,
    payment_method: order.payment_method as OrderPaymentMethod,
    payment_channel: resolvedPaymentChannel,
    msi_months: order.msi_months,
    financingConfig,
  });

  const accounting: OrderAdminAccountingRecord = {
    order_id: orderId,
    discount_reason: order.discount_amount > 0 ? order.discount_reason : null,
    admin_notes: order.admin_notes,
    payment_base_fee_pct: financials.internalCommission?.baseFeePct ?? 0,
    payment_additional_msi_pct: financials.internalCommission?.additionalMsiPct ?? 0,
    payment_fixed_fee_mxn: financingConfig.payment_fixed_fee ?? 0,
    payment_fee_iva_pct: financials.internalCommission?.ivaPct ?? financingConfig.payment_fee_iva,
    payment_channel_snapshot: resolvedPaymentChannel,
    internal_commission_pct: financials.internalCommissionPct,
    internal_commission_amount: financials.internalCommissionAmount,
    estimated_net_amount: financials.estimatedNetAmount,
    actual_commission_amount: null,
    actual_net_amount: null,
    commission_reconciled_at: null,
    created_by: adminUid,
    paid_by: null,
    cancelled_by: null,
    cancellation_reason: null,
    creation_operation_key: operationKey,
    updated_at: nowIso,
    modality_key_snapshot: financials.modalityKeySnapshot,
    original_amount: financials.originalAmount,
    agreed_final_amount: financials.agreedFinalAmount,
    commission_absorption_mode: financials.commissionAbsorptionMode,
    merchant_absorption_pct: financials.merchantAbsorptionPct,
    customer_absorption_pct: financials.customerAbsorptionPct,
    customer_absorbed_commission_amount: financials.customerAbsorbedCommissionAmount,
    merchant_absorbed_commission_amount: financials.merchantAbsorbedCommissionAmount,
  };

  return {
    resolvedOrderItems,
    publicItems,
    assemblySnapshots,
    financials,
    accounting,
    resolvedPaymentChannel,
  };
}

export async function createManualOrder({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = createManualOrderSchema.parse(data);
  const orderId = crypto.randomUUID();
  const orderNumber = generateOrderNumber();
  const nowIso = new Date().toISOString();

  const {
    resolvedOrderItems,
    publicItems,
    assemblySnapshots,
    financials,
    accounting,
    resolvedPaymentChannel,
  } = await buildOrderArtifacts(
    orderId,
    parsed.order,
    admin.uid,
    admin.displayName ?? null,
    admin.email ?? null,
    parsed.operationKey,
    nowIso,
  );

  const initialEvent: OrderEventRecord = {
    id: crypto.randomUUID(),
    order_id: orderId,
    event_type: "created",
    from_status: null,
    to_status: "pending",
    admin_user_id: admin.uid,
    operation_key: parsed.operationKey,
    summary: `Pedido manual ${orderNumber} registrado.`,
    metadata: {},
    created_at: nowIso,
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, "orders", orderId), {
      id: orderId,
      order_number: orderNumber,
      user_id: parsed.order.user_id ?? null,
      customer_name: parsed.order.customer_name,
      customer_email: parsed.order.customer_email ?? null,
      customer_phone: parsed.order.customer_phone ?? null,
      sales_channel: parsed.order.sales_channel,
      items: publicItems,
      subtotal: financials.subtotal,
      discount_amount: financials.discountAmount,
      shipping_cost: financials.shippingCost,
      shipping_cost_pending: parsed.order.shipping_cost_pending,
      fee: 0,
      total: financials.total,
      shipping_method: parsed.order.shipping_method,
      shipping_address: parsed.order.shipping_address ?? null,
      shipping_postal_code: parsed.order.shipping_postal_code ?? null,
      shipping_references: parsed.order.shipping_references ?? null,
      shipping_carrier: parsed.order.shipping_carrier ?? null,
      tracking_number: parsed.order.tracking_number ?? null,
      payment_method: parsed.order.payment_method,
      payment_channel: resolvedPaymentChannel,
      msi_months: isMsiOrderPaymentMethod(parsed.order.payment_method)
        ? parsed.order.msi_months
        : null,
      payment_reference: parsed.order.payment_reference ?? null,
      payment_confirmed_at: null,
      cancelled_at: null,
      status: "pending",
      notes: parsed.order.notes ?? null,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    batch.set(doc(db, "order_admin_records", orderId), {
      order_id: orderId,
      accounting,
      accounting_history: [],
      order_items: resolvedOrderItems,
      assembly_snapshots: assemblySnapshots,
      assembly_snapshot_history: [],
      assembly_snapshot_events: [],
      events: [initialEvent],
      inventory_movements: [],
      operation_keys: [parsed.operationKey],
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    await batch.commit();
    return {
      ok: true,
      idempotent: false,
      order_id: orderId,
      order_number: orderNumber,
      status: "pending",
      total: financials.total,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `orders/${orderId}`);
  }
}

export async function updatePendingManualOrder({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = updatePendingManualOrderSchema.parse(data);
  const orderRef = doc(db, "orders", parsed.orderId);
  const recRef = doc(db, "order_admin_records", parsed.orderId);

  const [orderSnap, recSnap] = await Promise.all([getDoc(orderRef), getDoc(recRef)]);
  if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");

  const existingOrder = docToOrderRecord(orderSnap.id, orderSnap.data());
  if (existingOrder.status !== "pending") {
    throw new Error("Solo se pueden editar pedidos en estado pendiente.");
  }

  const nowIso = new Date().toISOString();
  const opKey = generateOrderOperationKey("edit-pending");
  const {
    resolvedOrderItems,
    publicItems,
    assemblySnapshots,
    financials,
    accounting,
    resolvedPaymentChannel,
  } = await buildOrderArtifacts(
    parsed.orderId,
    parsed.order,
    admin.uid,
    admin.displayName ?? null,
    admin.email ?? null,
    opKey,
    nowIso,
  );

  const existingRec = recSnap.exists() ? recSnap.data() : {};
  const existingEvents = Array.isArray(existingRec["events"])
    ? (existingRec["events"] as OrderEventRecord[])
    : [];

  const updateEvent: OrderEventRecord = {
    id: crypto.randomUUID(),
    order_id: parsed.orderId,
    event_type: "edited",
    from_status: "pending",
    to_status: "pending",
    admin_user_id: admin.uid,
    operation_key: opKey,
    summary: "Pedido pendiente actualizado.",
    metadata: {},
    created_at: nowIso,
  };

  try {
    const batch = writeBatch(db);
    batch.update(orderRef, {
      user_id: parsed.order.user_id ?? null,
      customer_name: parsed.order.customer_name,
      customer_email: parsed.order.customer_email ?? null,
      customer_phone: parsed.order.customer_phone ?? null,
      sales_channel: parsed.order.sales_channel,
      items: publicItems,
      subtotal: financials.subtotal,
      discount_amount: financials.discountAmount,
      shipping_cost: financials.shippingCost,
      shipping_cost_pending: parsed.order.shipping_cost_pending,
      total: financials.total,
      shipping_method: parsed.order.shipping_method,
      shipping_address: parsed.order.shipping_address ?? null,
      shipping_postal_code: parsed.order.shipping_postal_code ?? null,
      shipping_references: parsed.order.shipping_references ?? null,
      shipping_carrier: parsed.order.shipping_carrier ?? null,
      tracking_number: parsed.order.tracking_number ?? null,
      payment_method: parsed.order.payment_method,
      payment_channel: resolvedPaymentChannel,
      msi_months: isMsiOrderPaymentMethod(parsed.order.payment_method)
        ? parsed.order.msi_months
        : null,
      payment_reference: parsed.order.payment_reference ?? null,
      notes: parsed.order.notes ?? null,
      updated_at: serverTimestamp(),
    });

    batch.update(recRef, {
      accounting,
      order_items: resolvedOrderItems,
      assembly_snapshots: assemblySnapshots,
      events: [updateEvent, ...existingEvents].slice(0, 200),
      updated_at: serverTimestamp(),
    });

    await batch.commit();
    return {
      ok: true,
      idempotent: false,
      order_id: parsed.orderId,
      order_number: existingOrder.order_number,
      status: "pending",
      total: financials.total,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${parsed.orderId}`);
  }
}

export async function confirmManualOrderPayment({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = confirmManualOrderPaymentSchema.parse(data);
  const nowIso = new Date().toISOString();

  try {
    return await runTransaction(db, async (tx) => {
      const orderRef = doc(db, "orders", parsed.orderId);
      const recRef = doc(db, "order_admin_records", parsed.orderId);
      const [orderSnap, recSnap] = await Promise.all([tx.get(orderRef), tx.get(recRef)]);

      if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");
      const order = docToOrderRecord(orderSnap.id, orderSnap.data());
      const rec = recSnap.exists() ? recSnap.data() : {};
      const opKeys = Array.isArray(rec["operation_keys"]) ? (rec["operation_keys"] as string[]) : [];

      if (opKeys.includes(parsed.operationKey)) {
        return {
          ok: true,
          idempotent: true,
          order_id: order.id,
          order_number: order.order_number,
          status: order.status,
          total: order.total,
        };
      }

      if (order.status !== "pending") {
        throw new Error(`El pedido no está pendiente (estado actual: ${order.status}).`);
      }

      const orderItems = Array.isArray(rec["order_items"])
        ? (rec["order_items"] as OrderLineItemRecord[])
        : [];
      const movements = Array.isArray(rec["inventory_movements"])
        ? [...(rec["inventory_movements"] as OrderInventoryMovementRecord[])]
        : [];

      const productStockUpdates: Array<{ ref: ReturnType<typeof doc>; nextStock: number }> = [];

      for (const item of orderItems) {
        if (item.item_type !== "product" || !item.product_id) continue;
        const prodRef = doc(db, "products", item.product_id);
        const prodSnap = await tx.get(prodRef);
        if (!prodSnap.exists()) continue;
        const p = prodSnap.data();
        const mode = resolveInventoryMode(
          typeof p["inventory_mode"] === "string" ? p["inventory_mode"] : null,
          Number(p["stock"] ?? 0),
        );
        if (mode === "tracked") {
          const stockBefore = Number(p["stock"] ?? 0);
          if (stockBefore < item.qty) {
            throw new Error(
              `Stock insuficiente para "${item.name}" (disponible: ${stockBefore}, requerido: ${item.qty}).`,
            );
          }
          const stockAfter = stockBefore - item.qty;
          productStockUpdates.push({ ref: prodRef, nextStock: stockAfter });
          movements.unshift({
            id: crypto.randomUUID(),
            order_id: order.id,
            order_item_id: item.id,
            product_id: item.product_id,
            product_name_snapshot: item.name,
            product_sku_snapshot: item.sku,
            movement_type: "sale_deduction",
            quantity: item.qty,
            stock_before: stockBefore,
            stock_after: stockAfter,
            inventory_mode_at_movement: "tracked",
            admin_user_id: admin.uid,
            operation_key: parsed.operationKey,
            reversed_movement_id: null,
            notes: `Descuento al confirmar pago de ${order.order_number}`,
            created_at: nowIso,
          });
        }
      }

      for (const upd of productStockUpdates) {
        tx.update(upd.ref, { stock: upd.nextStock, updated_at: serverTimestamp() });
      }

      tx.update(orderRef, {
        status: "paid",
        payment_confirmed_at: nowIso,
        ...(parsed.paymentReference ? { payment_reference: parsed.paymentReference } : {}),
        updated_at: serverTimestamp(),
      });

      const prevAcc = (rec["accounting"] ?? {}) as Record<string, unknown>;
      const events = Array.isArray(rec["events"]) ? [...(rec["events"] as OrderEventRecord[])] : [];
      events.unshift({
        id: crypto.randomUUID(),
        order_id: order.id,
        event_type: "payment_confirmed",
        from_status: "pending",
        to_status: "paid",
        admin_user_id: admin.uid,
        operation_key: parsed.operationKey,
        summary: "Pago confirmado manualmente.",
        metadata: {},
        created_at: nowIso,
      });

      tx.update(recRef, {
        accounting: {
          ...prevAcc,
          paid_by: admin.uid,
          ...(parsed.adminNotes ? { admin_notes: parsed.adminNotes } : {}),
          updated_at: nowIso,
        },
        events: events.slice(0, 200),
        inventory_movements: movements.slice(0, 200),
        operation_keys: [...opKeys, parsed.operationKey].slice(-200),
        updated_at: serverTimestamp(),
      });

      return {
        ok: true,
        idempotent: false,
        order_id: order.id,
        order_number: order.order_number,
        status: "paid",
        total: order.total,
      };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("Stock insuficiente") ||
        error.message.includes("no encontrado") ||
        error.message.includes("no está pendiente"))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `orders/${parsed.orderId}`);
  }
}

export async function cancelManualOrder({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = cancelManualOrderSchema.parse(data);
  const nowIso = new Date().toISOString();

  try {
    return await runTransaction(db, async (tx) => {
      const orderRef = doc(db, "orders", parsed.orderId);
      const recRef = doc(db, "order_admin_records", parsed.orderId);
      const [orderSnap, recSnap] = await Promise.all([tx.get(orderRef), tx.get(recRef)]);

      if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");
      const order = docToOrderRecord(orderSnap.id, orderSnap.data());
      const rec = recSnap.exists() ? recSnap.data() : {};
      const opKeys = Array.isArray(rec["operation_keys"]) ? (rec["operation_keys"] as string[]) : [];

      if (opKeys.includes(parsed.operationKey)) {
        return {
          ok: true,
          idempotent: true,
          order_id: order.id,
          order_number: order.order_number,
          status: order.status,
          total: order.total,
        };
      }

      const prevStatus = order.status;
      if (prevStatus === "cancelled") {
        return {
          ok: true,
          idempotent: true,
          order_id: order.id,
          order_number: order.order_number,
          status: "cancelled",
          total: order.total,
        };
      }

      const movements = Array.isArray(rec["inventory_movements"])
        ? [...(rec["inventory_movements"] as OrderInventoryMovementRecord[])]
        : [];

      const deductions = movements.filter((m) => m.movement_type === "sale_deduction");
      const restockUpdates: Array<{ ref: ReturnType<typeof doc>; nextStock: number }> = [];

      if (prevStatus !== "pending" && deductions.length > 0) {
        for (const ded of deductions) {
          if (!ded.product_id) continue;
          const prodRef = doc(db, "products", ded.product_id);
          const prodSnap = await tx.get(prodRef);
          if (!prodSnap.exists()) continue;
          const stockBefore = Number(prodSnap.data()["stock"] ?? 0);
          const stockAfter = stockBefore + ded.quantity;
          restockUpdates.push({ ref: prodRef, nextStock: stockAfter });
          movements.unshift({
            id: crypto.randomUUID(),
            order_id: order.id,
            order_item_id: ded.order_item_id,
            product_id: ded.product_id,
            product_name_snapshot: ded.product_name_snapshot,
            product_sku_snapshot: ded.product_sku_snapshot,
            movement_type: "cancellation_restoration",
            quantity: ded.quantity,
            stock_before: stockBefore,
            stock_after: stockAfter,
            inventory_mode_at_movement: "tracked",
            admin_user_id: admin.uid,
            operation_key: parsed.operationKey,
            reversed_movement_id: ded.id,
            notes: parsed.reason ?? `Reposición por cancelación de ${order.order_number}`,
            created_at: nowIso,
          });
        }
      }

      for (const upd of restockUpdates) {
        tx.update(upd.ref, { stock: upd.nextStock, updated_at: serverTimestamp() });
      }

      tx.update(orderRef, {
        status: "cancelled",
        cancelled_at: nowIso,
        updated_at: serverTimestamp(),
      });

      const prevAcc = (rec["accounting"] ?? {}) as Record<string, unknown>;
      const events = Array.isArray(rec["events"]) ? [...(rec["events"] as OrderEventRecord[])] : [];
      events.unshift({
        id: crypto.randomUUID(),
        order_id: order.id,
        event_type: "cancelled",
        from_status: prevStatus,
        to_status: "cancelled",
        admin_user_id: admin.uid,
        operation_key: parsed.operationKey,
        summary: parsed.reason || "Pedido cancelado.",
        metadata: {},
        created_at: nowIso,
      });

      tx.update(recRef, {
        accounting: {
          ...prevAcc,
          cancelled_by: admin.uid,
          cancellation_reason: parsed.reason ?? null,
          updated_at: nowIso,
        },
        events: events.slice(0, 200),
        inventory_movements: movements.slice(0, 200),
        operation_keys: [...opKeys, parsed.operationKey].slice(-200),
        updated_at: serverTimestamp(),
      });

      return {
        ok: true,
        idempotent: false,
        order_id: order.id,
        order_number: order.order_number,
        status: "cancelled",
        total: order.total,
      };
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("no encontrado")) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${parsed.orderId}`);
  }
}

export async function transitionManualOrderStatus({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = transitionOrderStatusSchema.parse(data);
  const nowIso = new Date().toISOString();

  const orderRef = doc(db, "orders", parsed.orderId);
  const recRef = doc(db, "order_admin_records", parsed.orderId);
  const [orderSnap, recSnap] = await Promise.all([getDoc(orderRef), getDoc(recRef)]);
  if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");

  const order = docToOrderRecord(orderSnap.id, orderSnap.data());
  const check = canAdminTransitionOrder({
    from: order.status as OrderStatus,
    to: parsed.toStatus as OrderStatus,
  });
  if (!check.allowed) {
    throw new Error(check.reason ?? "Transición de estado no permitida.");
  }

  const rec = recSnap.exists() ? recSnap.data() : {};
  const events = Array.isArray(rec["events"]) ? [...(rec["events"] as OrderEventRecord[])] : [];
  events.unshift({
    id: crypto.randomUUID(),
    order_id: order.id,
    event_type: "status_changed",
    from_status: order.status,
    to_status: parsed.toStatus,
    admin_user_id: admin.uid,
    operation_key: parsed.operationKey,
    summary: `Estado actualizado a ${parsed.toStatus}.`,
    metadata: {},
    created_at: nowIso,
  });

  try {
    const batch = writeBatch(db);
    batch.update(orderRef, {
      status: parsed.toStatus,
      ...(parsed.shippingCarrier !== undefined
        ? { shipping_carrier: parsed.shippingCarrier }
        : {}),
      ...(parsed.trackingNumber !== undefined ? { tracking_number: parsed.trackingNumber } : {}),
      ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
      updated_at: serverTimestamp(),
    });
    batch.update(recRef, {
      events: events.slice(0, 200),
      updated_at: serverTimestamp(),
    });
    await batch.commit();
    return {
      ok: true,
      idempotent: false,
      order_id: order.id,
      order_number: order.order_number,
      status: parsed.toStatus,
      total: order.total,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${parsed.orderId}`);
  }
}

export async function updateOrderOperationalFields({
  data,
}: {
  data: unknown;
}): Promise<ManualOrderRpcResult> {
  const admin = await assertFirebaseAdmin();
  const parsed = updateOrderOperationalFieldsSchema.parse(data);
  const nowIso = new Date().toISOString();

  const orderRef = doc(db, "orders", parsed.orderId);
  const recRef = doc(db, "order_admin_records", parsed.orderId);
  const [orderSnap, recSnap] = await Promise.all([getDoc(orderRef), getDoc(recRef)]);
  if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");

  const order = docToOrderRecord(orderSnap.id, orderSnap.data());
  const rec = recSnap.exists() ? recSnap.data() : {};
  const prevAcc = (rec["accounting"] ?? {}) as Record<string, unknown>;
  const events = Array.isArray(rec["events"]) ? [...(rec["events"] as OrderEventRecord[])] : [];
  events.unshift({
    id: crypto.randomUUID(),
    order_id: order.id,
    event_type: "operational_updated",
    from_status: order.status,
    to_status: order.status,
    admin_user_id: admin.uid,
    operation_key: null,
    summary: "Datos operativos del pedido actualizados.",
    metadata: {},
    created_at: nowIso,
  });

  try {
    const batch = writeBatch(db);
    batch.update(orderRef, {
      shipping_carrier: parsed.shippingCarrier ?? null,
      tracking_number: parsed.trackingNumber ?? null,
      payment_reference: parsed.paymentReference ?? null,
      notes: parsed.notes ?? null,
      updated_at: serverTimestamp(),
    });
    batch.update(recRef, {
      accounting: {
        ...prevAcc,
        admin_notes: parsed.adminNotes ?? null,
        ...(parsed.actualCommissionAmount !== undefined
          ? { actual_commission_amount: parsed.actualCommissionAmount }
          : {}),
        ...(parsed.actualNetAmount !== undefined
          ? { actual_net_amount: parsed.actualNetAmount }
          : {}),
        ...(parsed.actualCommissionAmount != null || parsed.actualNetAmount != null
          ? { commission_reconciled_at: nowIso }
          : {}),
        updated_at: nowIso,
      },
      events: events.slice(0, 200),
      updated_at: serverTimestamp(),
    });
    await batch.commit();
    return {
      ok: true,
      idempotent: false,
      order_id: order.id,
      order_number: order.order_number,
      status: order.status,
      total: order.total,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${parsed.orderId}`);
  }
}

export async function reconstructLegacyAssemblySnapshot({ data }: { data: unknown }) {
  const admin = await assertFirebaseAdmin();
  const parsed = reconstructLegacyAssemblySnapshotSchema.parse(data);
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, "orders", parsed.orderId);
  const recRef = doc(db, "order_admin_records", parsed.orderId);
  const [orderSnap, recSnap] = await Promise.all([getDoc(orderRef), getDoc(recRef)]);
  if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");

  const order = docToOrderRecord(orderSnap.id, orderSnap.data());
  const rec = recSnap.exists() ? recSnap.data() : {};
  const historyVersionId = crypto.randomUUID();
  const unitCostTotal = parsed.components.reduce(
    (sum, c) => sum + Number(c.unit_cost) * Number(c.quantity),
    0,
  );

  const nextSnapshot: OrderAssemblySnapshotRecord = {
    id: crypto.randomUUID(),
    schema_version: 6,
    order_id: order.id,
    order_item_id: parsed.orderItemId,
    assembly_quote_id: "",
    quote_folio: parsed.quoteFolio ?? "RECONSTRUIDO",
    quote_project_name: parsed.quoteProjectName ?? "Ensamble histórico",
    quote_customer_name: parsed.quoteCustomerName ?? order.customer_name,
    quote_customer_contact: "",
    quote_validity_days: 7,
    quote_notes: parsed.quoteNotes ?? "",
    quote_created_at: nowIso,
    quote_updated_at: nowIso,
    components: parsed.components as unknown as OrderAssemblySnapshotRecord["components"],
    unit_cost_total_with_iva: unitCostTotal,
    quoted_gain_percent: parsed.quotedGainPercent ?? 0,
    quoted_unit_profit: Math.max(0, (parsed.quotedUnitTotal ?? unitCostTotal) - unitCostTotal),
    quoted_unit_total: parsed.quotedUnitTotal ?? unitCostTotal,
    line_qty: 1,
    agreed_unit_price: parsed.quotedUnitTotal ?? unitCostTotal,
    line_discount_amount: 0,
    line_agreed_total: parsed.quotedUnitTotal ?? unitCostTotal,
    line_cost_total_with_iva: unitCostTotal,
    line_gross_profit: Math.max(0, (parsed.quotedUnitTotal ?? unitCostTotal) - unitCostTotal),
    line_gross_margin_pct: null,
    captured_by: admin.uid,
    captured_by_name: admin.displayName ?? "",
    captured_by_email: admin.email ?? null,
    captured_at: nowIso,
    updated_at: nowIso,
    current_version_id: historyVersionId,
    version_number: 1,
    record_origin: "reconstructed",
    evidence_reference: parsed.evidenceReference,
    change_reason: parsed.reason,
  };

  const existingSnaps = Array.isArray(rec["assembly_snapshots"])
    ? (rec["assembly_snapshots"] as OrderAssemblySnapshotRecord[])
    : [];

  try {
    const batch = writeBatch(db);
    batch.update(recRef, {
      assembly_snapshots: [...existingSnaps, nextSnapshot].slice(0, 50),
      updated_at: serverTimestamp(),
    });
    await batch.commit();
    return {
      ok: true,
      idempotent: false,
      order_id: order.id,
      order_number: order.order_number,
      order_item_id: parsed.orderItemId,
      history_version_id: historyVersionId,
      record_origin: "reconstructed" as const,
      is_original_snapshot: false as const,
      evidence_reference: parsed.evidenceReference,
      status: order.status,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `order_admin_records/${parsed.orderId}`);
  }
}

const updateOrderStatusSchema = z.object({
  id: z.string().uuid("ID de pedido inválido."),
  status: z.enum(["paid", "cancelled", "shipped", "delivered"], {
    message: "Estado no permitido para actualización manual.",
  }),
  operationKey: z.string().trim().min(6).max(120).optional(),
  reason: z.string().trim().max(400).nullable().optional(),
  shippingCarrier: z.string().trim().max(100).nullable().optional(),
  trackingNumber: z.string().trim().max(120).nullable().optional(),
});

export async function updateOrderStatus({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = updateOrderStatusSchema.parse(data);
  const orderSnap = await getDoc(doc(db, "orders", parsed.id));
  if (!orderSnap.exists()) throw new Error("Pedido no encontrado.");

  const currentStatus = String(orderSnap.data()["status"] ?? "");
  if (isOrderStatus(currentStatus)) {
    const check = canAdminTransitionOrder({
      from: currentStatus,
      to: parsed.status as OrderStatus,
    });
    if (!check.allowed) {
      throw new Error(check.reason ?? "Transición de estado no permitida.");
    }
  } else {
    throw new Error(
      `El pedido tiene un estado histórico no editable manualmente (${currentStatus}).`,
    );
  }

  const opKey = parsed.operationKey ?? generateOrderOperationKey(`status-${parsed.status}`);
  if (parsed.status === "paid") {
    await confirmManualOrderPayment({
      data: { orderId: parsed.id, operationKey: opKey },
    });
    return { ok: true };
  }
  if (parsed.status === "cancelled") {
    await cancelManualOrder({
      data: { orderId: parsed.id, operationKey: opKey, reason: parsed.reason ?? null },
    });
    return { ok: true };
  }
  await transitionManualOrderStatus({
    data: {
      orderId: parsed.id,
      toStatus: parsed.status,
      operationKey: opKey,
      shippingCarrier: parsed.shippingCarrier ?? null,
      trackingNumber: parsed.trackingNumber ?? null,
    },
  });
  return { ok: true };
}
