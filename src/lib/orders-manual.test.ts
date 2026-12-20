import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  DEFAULT_MSI_ENABLED,
  DEFAULT_MSI_MIN_AMOUNT,
  FINANCING_MSI_MONTHS,
  type FinancingConfig,
} from "@/lib/financing";
import {
  DEFAULT_MSI_ADDITIONAL_RATES,
  DEFAULT_PAYMENT_BASE_FEE,
  DEFAULT_PAYMENT_FEE_IVA,
} from "@/lib/financing-defaults.server";
import {
  buildCancellationPreview,
  buildPaymentConfirmationPreview,
  calculateAdminOrderFinancials,
  validateMsiSelectionForOrder,
} from "@/lib/orders-admin.shared";
import {
  calculateManualOrderTotals,
  containsSensitiveCardData,
  manualOrderInputSchema,
  type OrderInventoryMovementRecord,
  type OrderLineItemRecord,
} from "@/lib/orders.shared";
import type { InventoryMode } from "@/lib/product-availability";

const ROOT = process.cwd();

const DEFAULT_FINANCING: FinancingConfig = {
  payment_fee: DEFAULT_PAYMENT_BASE_FEE,
  payment_fee_iva: DEFAULT_PAYMENT_FEE_IVA,
  msi_enabled: DEFAULT_MSI_ENABLED,
  msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
  msi_rates: { ...DEFAULT_MSI_ADDITIONAL_RATES },
  msi_enabled_months: [...FINANCING_MSI_MONTHS],
};

// =============================================================================
// 1. PRUEBAS UNITARIAS — VALIDACIÓN, CÁLCULO MONETARIO Y REGLAS DE NEGOCIO
// =============================================================================

describe("Pedidos manuales (Unitarias): creación, validaciones y cálculos monetarios", () => {
  const SAMPLE_PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
  const SAMPLE_SERVICE_ID = "22222222-2222-4222-8222-222222222222";
  const SAMPLE_QUOTE_ID = "33333333-3333-4333-8333-333333333333";
  const SAMPLE_USER_ID = "44444444-4444-4444-8444-444444444444";

  it("acepta pedido manual para cliente invitado sin correo (nunca genera correo falso)", () => {
    const parsed = manualOrderInputSchema.parse({
      user_id: null,
      customer_name: "Ana García",
      customer_phone: "55 1234 5678",
      customer_email: "",
      sales_channel: "whatsapp",
      shipping_method: "recoger_tienda",
      payment_method: "efectivo",
      msi_months: null,
      discount_amount: 0,
      items: [
        {
          item_type: "product",
          product_id: SAMPLE_PRODUCT_ID,
          name: "SSD 1TB NVMe",
          qty: 2,
          unit_price: 1250,
          discount_amount: 0,
        },
      ],
    });

    assert.equal(parsed.user_id, null);
    assert.equal(parsed.customer_email, null);
    assert.equal(parsed.sales_channel, "whatsapp");
  });

  it("acepta pedido manual vinculado a cliente registrado con servicio, ensamble y concepto manual", () => {
    const parsed = manualOrderInputSchema.parse({
      user_id: SAMPLE_USER_ID,
      customer_name: "Luis Hernández",
      customer_phone: "3312345678",
      customer_email: "LUIS@EXAMPLE.COM",
      sales_channel: "facebook_marketplace",
      shipping_method: "paqueteria",
      shipping_address: "Av. Reforma 100",
      shipping_postal_code: "01000",
      shipping_cost: 199,
      shipping_cost_pending: false,
      payment_method: "msi",
      msi_months: 6,
      discount_amount: 500,
      discount_reason: "Paquete de ensamble",
      items: [
        {
          item_type: "product",
          product_id: SAMPLE_PRODUCT_ID,
          name: "Monitor 27",
          qty: 1,
          unit_price: 4500,
        },
        {
          item_type: "service",
          service_id: SAMPLE_SERVICE_ID,
          name: "Mantenimiento preventivo",
          qty: 1,
          unit_price: 450,
        },
        {
          item_type: "assembly",
          assembly_quote_id: SAMPLE_QUOTE_ID,
          name: "PC Workstation",
          qty: 1,
          unit_price: 22000,
        },
        {
          item_type: "manual",
          name: "Cable DisplayPort adicional",
          qty: 2,
          unit_price: 180,
        },
      ],
    });

    assert.equal(parsed.user_id, SAMPLE_USER_ID);
    assert.equal(parsed.customer_email, "luis@example.com");
    assert.equal(parsed.shipping_postal_code, "01000");
    assert.equal(parsed.items.length, 4);
  });

  it("rechaza pedidos sin nombre, sin teléfono válido, sin artículos o con descuento sin motivo", () => {
    const missingName = manualOrderInputSchema.safeParse({
      customer_name: "A",
      customer_phone: "5512345678",
      items: [{ item_type: "manual", name: "Item", qty: 1, unit_price: 100 }],
    });
    assert.equal(missingName.success, false);

    const shortPhone = manualOrderInputSchema.safeParse({
      customer_name: "Carlos Ruiz",
      customer_phone: "12345",
      items: [{ item_type: "manual", name: "Item", qty: 1, unit_price: 100 }],
    });
    assert.equal(shortPhone.success, false);

    const emptyItems = manualOrderInputSchema.safeParse({
      customer_name: "Carlos Ruiz",
      customer_phone: "5512345678",
      items: [],
    });
    assert.equal(emptyItems.success, false);

    const discountWithoutReason = manualOrderInputSchema.safeParse({
      customer_name: "Carlos Ruiz",
      customer_phone: "5512345678",
      discount_amount: 100,
      discount_reason: "",
      items: [{ item_type: "manual", name: "Item", qty: 1, unit_price: 500 }],
    });
    assert.equal(discountWithoutReason.success, false);

    const paqueteriaWithoutCp = manualOrderInputSchema.safeParse({
      customer_name: "Carlos Ruiz",
      customer_phone: "5512345678",
      shipping_method: "paqueteria",
      items: [{ item_type: "manual", name: "Item", qty: 1, unit_price: 500 }],
    });
    assert.equal(paqueteriaWithoutCp.success, false);
  });

  it("rechaza números de tarjeta bancaria (PAN Luhn) y CVV en referencias o notas", () => {
    // 4111-1111-1111-1111 es un PAN de prueba válido según algoritmo de Luhn
    assert.equal(containsSensitiveCardData("Pago tarjeta 4111 1111 1111 1111"), true);
    assert.equal(containsSensitiveCardData("CVV 123"), true);
    assert.equal(containsSensitiveCardData("Folio SPEI 20261208001234"), false);

    const rejectedRef = manualOrderInputSchema.safeParse({
      customer_name: "Cliente Prueba",
      customer_phone: "5512345678",
      payment_reference: "4111-1111-1111-1111",
      items: [{ item_type: "manual", name: "Servicio", qty: 1, unit_price: 300 }],
    });
    assert.equal(rejectedRef.success, false);
  });

  it("diferencia explícitamente envío gratis ($0) vs envío pendiente (total provisional) y calcula en centavos exactos", () => {
    const freeShipping = calculateManualOrderTotals({
      items: [
        { qty: 3, unit_price: 199.99, discount_amount: 0.02 },
        { qty: 1, unit_price: 100.05 },
      ],
      discount_amount: 10,
      shipping_method: "paqueteria",
      shipping_cost: 0,
      shipping_cost_pending: false,
    });
    assert.equal(freeShipping.subtotal, 700);
    assert.equal(freeShipping.shippingCost, 0);
    assert.equal(freeShipping.shippingCostPending, false);
    assert.equal(freeShipping.isTotalProvisional, false);
    assert.equal(freeShipping.fee, 0);
    assert.equal(freeShipping.total, 690);

    const pendingShipping = calculateManualOrderTotals({
      items: [{ qty: 1, unit_price: 1500 }],
      shipping_method: "uber",
      shipping_cost: 120,
      shipping_cost_pending: true,
    });
    assert.equal(pendingShipping.shippingCost, 0);
    assert.equal(pendingShipping.shippingCostPending, true);
    assert.equal(pendingShipping.isTotalProvisional, true);
    assert.equal(pendingShipping.total, 1500);
  });

  it("rechaza descuento superior al subtotal o importes negativos", () => {
    assert.throws(() =>
      calculateManualOrderTotals({
        items: [{ qty: 1, unit_price: 200 }],
        discount_amount: 250,
        shipping_method: "recoger_tienda",
      }),
    );
  });

  it("calcula comisión interna y neto estimado solo para enlace manual sin cobrar recargo al cliente", () => {
    const msiPreview = calculateAdminOrderFinancials({
      items: [{ qty: 1, unit_price: 10000 }],
      shipping_method: "recoger_tienda",
      payment_method: "msi",
      msi_months: 12,
      financingConfig: DEFAULT_FINANCING,
    });
    assert.equal(msiPreview.fee, 0);
    assert.equal(msiPreview.total, 10000);
    assert.ok(msiPreview.internalCommissionAmount > 0);
    assert.equal(
      Number((msiPreview.estimatedNetAmount + msiPreview.internalCommissionAmount).toFixed(2)),
      10000,
    );

    const transferPreview = calculateAdminOrderFinancials({
      items: [{ qty: 1, unit_price: 10000 }],
      shipping_method: "recoger_tienda",
      payment_method: "transferencia",
      financingConfig: DEFAULT_FINANCING,
    });
    assert.equal(transferPreview.internalCommissionAmount, 0);
    assert.equal(transferPreview.estimatedNetAmount, 10000);

    const belowMinMsi = validateMsiSelectionForOrder({
      paymentMethod: "msi",
      msiMonths: 3,
      orderTotal: 400,
      financingConfig: DEFAULT_FINANCING,
    });
    assert.equal(belowMinMsi.valid, false);

    for (const removedMethod of ["clip", "clip_msi"]) {
      const rejected = manualOrderInputSchema.safeParse({
        customer_name: "Cliente Prueba",
        customer_phone: "5512345678",
        payment_method: removedMethod,
        items: [{ item_type: "manual", name: "Concepto", qty: 1, unit_price: 500 }],
      });
      assert.equal(rejected.success, false);
    }
  });

  it("orders.shared.ts nunca importa tasas internas de @/lib/financing (aislamiento de bundle público)", () => {
    const sharedSource = fs.readFileSync(path.join(ROOT, "src", "lib", "orders.shared.ts"), "utf8");
    assert.equal(sharedSource.includes('"@/lib/financing"'), false);
    assert.equal(sharedSource.includes("DEFAULT_PAYMENT_BASE_FEE"), false);
    assert.equal(sharedSource.includes("DEFAULT_MSI_ADDITIONAL_RATES"), false);
  });
});

// =============================================================================
// 2. PRUEBAS DE INTEGRACIÓN SIMULADAS EN MEMORIA — INVENTARIO Y CONCURRENCIA
//    NOTA: Simulan fielmente el contrato de los RPCs PostgreSQL de la migración 03.
//    NO sustituyen la verificación empírica en PostgreSQL real (ver 06-pruebas-postgresql-pendientes.md).
// =============================================================================

type SimProduct = {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  stock: number;
  inventory_mode: InventoryMode;
};

type SimOrder = {
  id: string;
  order_number: string;
  user_id: string | null;
  status: "pending" | "paid" | "shipped" | "delivered" | "cancelled";
  creation_operation_key: string;
  items: {
    id: string;
    item_type: "product" | "service" | "assembly" | "manual";
    product_id: string | null;
    name: string;
    sku: string | null;
    qty: number;
    unit_price: number;
    inventory_mode_snapshot: InventoryMode | null;
    requires_sourcing: boolean;
  }[];
};

type SimMovement = OrderInventoryMovementRecord;
type SimEvent = {
  order_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  operation_key: string | null;
  admin_user_id: string;
};

/**
 * Motor transaccional simulado en memoria con snapshot/rollback y bloqueos deterministas
 * (espejo del contrato SQL de `20261208000300_manual_orders.sql`).
 */
class SimulatedOrderEngine {
  products = new Map<string, SimProduct>();
  orders = new Map<string, SimOrder>();
  movements: SimMovement[] = [];
  events: SimEvent[] = [];
  private seq = 1;
  private txChain: Promise<unknown> = Promise.resolve();

  private runSerializedTx<T>(fn: () => T): Promise<T> {
    const next = this.txChain.then(() => {
      // Snapshot profundo para rollback atómico ante cualquier excepción
      const snapProducts = structuredClone(this.products);
      const snapOrders = structuredClone(this.orders);
      const snapMovements = structuredClone(this.movements);
      const snapEvents = structuredClone(this.events);
      const snapSeq = this.seq;
      try {
        return fn();
      } catch (err) {
        this.products = snapProducts;
        this.orders = snapOrders;
        this.movements = snapMovements;
        this.events = snapEvents;
        this.seq = snapSeq;
        throw err;
      }
    });
    this.txChain = next.catch(() => undefined);
    return next;
  }

  createOrder(
    adminId: string,
    opKey: string,
    input: {
      user_id?: string | null;
      items: {
        item_type: "product" | "service" | "assembly" | "manual";
        product_id?: string | null;
        name: string;
        qty: number;
        unit_price: number;
      }[];
    },
  ) {
    return this.runSerializedTx(() => {
      const existing = Array.from(this.orders.values()).find(
        (o) => o.creation_operation_key === opKey,
      );
      if (existing) {
        return { ok: true, idempotent: true, order_id: existing.id, order_number: existing.order_number };
      }

      const id = `ord-${this.seq}`;
      const orderNumber = `PCF-2026-${String(this.seq).padStart(6, "0")}`;
      this.seq += 1;

      const orderItems = input.items.map((item, idx) => {
        const prod = item.product_id ? this.products.get(item.product_id) : undefined;
        if (item.item_type === "product" && !prod) {
          throw new Error("Producto inexistente");
        }
        return {
          id: `${id}-item-${idx + 1}`,
          item_type: item.item_type,
          product_id: item.product_id ?? null,
          name: prod?.name ?? item.name,
          sku: prod?.sku ?? null,
          qty: item.qty,
          unit_price: item.unit_price,
          inventory_mode_snapshot: prod?.inventory_mode ?? null,
          requires_sourcing: prod?.inventory_mode === "backorder",
        };
      });

      this.orders.set(id, {
        id,
        order_number: orderNumber,
        user_id: input.user_id ?? null,
        status: "pending",
        creation_operation_key: opKey,
        items: orderItems,
      });

      this.events.push({
        order_id: id,
        event_type: "created",
        from_status: null,
        to_status: "pending",
        operation_key: opKey,
        admin_user_id: adminId,
      });

      return { ok: true, idempotent: false, order_id: id, order_number: orderNumber };
    });
  }

  confirmPayment(adminId: string, orderId: string, opKey: string) {
    return this.runSerializedTx(() => {
      const order = this.orders.get(orderId);
      if (!order) throw new Error("Pedido no encontrado");

      const alreadyWithKey = this.events.find(
        (e) => e.order_id === orderId && e.operation_key === opKey && e.event_type === "payment_confirmed",
      );
      if (alreadyWithKey) {
        return { ok: true, idempotent: true, status: order.status };
      }

      if (order.status !== "pending") {
        throw new Error(`No se puede confirmar pago desde estado ${order.status}`);
      }

      // Fase 1: agregar cantidades por product_id ordenado (determinista) y verificar stock
      const reqByProd = new Map<string, number>();
      for (const line of order.items) {
        if (line.item_type === "product" && line.product_id) {
          reqByProd.set(line.product_id, (reqByProd.get(line.product_id) ?? 0) + line.qty);
        }
      }
      const sortedProdIds = Array.from(reqByProd.keys()).sort();
      for (const pid of sortedProdIds) {
        const prod = this.products.get(pid);
        if (!prod) throw new Error("Producto ya no existe");
        const needed = reqByProd.get(pid)!;
        if (prod.inventory_mode === "tracked" && prod.stock < needed) {
          throw new Error(`Inventario insuficiente para ${prod.name}`);
        }
      }

      // Fase 2: descontar línea por línea
      for (const line of order.items) {
        if (line.item_type !== "product" || !line.product_id) continue;
        const prod = this.products.get(line.product_id)!;
        if (prod.inventory_mode === "tracked") {
          const dup = this.movements.find(
            (m) => m.order_id === orderId && m.order_item_id === line.id && m.movement_type === "sale_deduction",
          );
          if (dup) throw new Error("Descuento duplicado bloqueado por índice único");
          const before = prod.stock;
          const after = before - line.qty;
          if (after < 0) throw new Error("Stock negativo bloqueado");
          prod.stock = after;
          line.inventory_mode_snapshot = "tracked";
          line.requires_sourcing = false;
          this.movements.push({
            id: `mov-${this.movements.length + 1}`,
            order_id: orderId,
            order_item_id: line.id,
            product_id: prod.id,
            product_name_snapshot: prod.name,
            product_sku_snapshot: prod.sku,
            movement_type: "sale_deduction",
            quantity: line.qty,
            stock_before: before,
            stock_after: after,
            inventory_mode_at_movement: "tracked",
            admin_user_id: adminId,
            operation_key: opKey,
            reversed_movement_id: null,
            notes: null,
            created_at: new Date().toISOString(),
          });
        } else if (prod.inventory_mode === "backorder") {
          line.inventory_mode_snapshot = "backorder";
          line.requires_sourcing = true;
          this.movements.push({
            id: `mov-${this.movements.length + 1}`,
            order_id: orderId,
            order_item_id: line.id,
            product_id: prod.id,
            product_name_snapshot: prod.name,
            product_sku_snapshot: prod.sku,
            movement_type: "backorder_noted",
            quantity: line.qty,
            stock_before: null,
            stock_after: null,
            inventory_mode_at_movement: "backorder",
            admin_user_id: adminId,
            operation_key: opKey,
            reversed_movement_id: null,
            notes: "Sobre pedido",
            created_at: new Date().toISOString(),
          });
        }
      }

      order.status = "paid";
      this.events.push({
        order_id: orderId,
        event_type: "payment_confirmed",
        from_status: "pending",
        to_status: "paid",
        operation_key: opKey,
        admin_user_id: adminId,
      });

      return { ok: true, idempotent: false, status: "paid" };
    });
  }

  cancelOrder(adminId: string, orderId: string, opKey: string) {
    return this.runSerializedTx(() => {
      const order = this.orders.get(orderId);
      if (!order) throw new Error("Pedido no encontrado");

      const alreadyWithKey = this.events.find(
        (e) => e.order_id === orderId && e.operation_key === opKey && e.event_type === "cancelled",
      );
      if (alreadyWithKey) {
        return { ok: true, idempotent: true, status: order.status };
      }

      if (order.status === "cancelled") throw new Error("El pedido ya fue cancelado");
      if (order.status === "shipped" || order.status === "delivered") {
        throw new Error("No se puede cancelar un pedido enviado o entregado");
      }

      if (order.status === "paid") {
        const reversed = new Set(
          this.movements
            .filter((m) => m.movement_type === "cancellation_restoration" && m.reversed_movement_id)
            .map((m) => m.reversed_movement_id!),
        );
        const deductions = this.movements.filter(
          (m) => m.order_id === orderId && m.movement_type === "sale_deduction" && !reversed.has(m.id),
        );

        for (const ded of deductions) {
          if (!ded.product_id) throw new Error("Producto original eliminado; requiere revisión manual");
          const prod = this.products.get(ded.product_id);
          if (!prod) throw new Error("Producto original eliminado; requiere revisión manual");
          const before = prod.stock;
          const after = before + ded.quantity;
          prod.stock = after;
          this.movements.push({
            id: `mov-${this.movements.length + 1}`,
            order_id: orderId,
            order_item_id: ded.order_item_id,
            product_id: prod.id,
            product_name_snapshot: ded.product_name_snapshot,
            product_sku_snapshot: ded.product_sku_snapshot,
            movement_type: "cancellation_restoration",
            quantity: ded.quantity,
            stock_before: before,
            stock_after: after,
            inventory_mode_at_movement: prod.inventory_mode,
            admin_user_id: adminId,
            operation_key: opKey,
            reversed_movement_id: ded.id,
            notes: "Restauración exacta por cancelación",
            created_at: new Date().toISOString(),
          });
        }
      }

      const prevStatus = order.status;
      order.status = "cancelled";
      this.events.push({
        order_id: orderId,
        event_type: "cancelled",
        from_status: prevStatus,
        to_status: "cancelled",
        operation_key: opKey,
        admin_user_id: adminId,
      });

      return { ok: true, idempotent: false, status: "cancelled" };
    });
  }
}

describe("Pedidos manuales (Integración simulada en memoria): inventario, cancelación y concurrencia", () => {
  const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("pending no descuenta stock; confirmPayment descuenta tracked, marca backorder sin stock negativo e ignora untracked/manual", async () => {
    const engine = new SimulatedOrderEngine();
    engine.products.set("p-tracked", {
      id: "p-tracked",
      name: "RAM 32GB",
      sku: "RAM32",
      price: 1800,
      stock: 5,
      inventory_mode: "tracked",
    });
    engine.products.set("p-backorder", {
      id: "p-backorder",
      name: "GPU RTX",
      sku: "RTX",
      price: 14000,
      stock: 0,
      inventory_mode: "backorder",
    });
    engine.products.set("p-untracked", {
      id: "p-untracked",
      name: "Licencia digital",
      sku: "LIC",
      price: 500,
      stock: 0,
      inventory_mode: "untracked",
    });

    const created = await engine.createOrder(ADMIN_ID, "create-op-1", {
      items: [
        { item_type: "product", product_id: "p-tracked", name: "RAM 32GB", qty: 2, unit_price: 1800 },
        { item_type: "product", product_id: "p-backorder", name: "GPU RTX", qty: 1, unit_price: 14000 },
        { item_type: "product", product_id: "p-untracked", name: "Licencia", qty: 1, unit_price: 500 },
        { item_type: "manual", name: "Armado", qty: 1, unit_price: 600 },
      ],
    });

    // Pending jamás descuenta stock
    assert.equal(engine.products.get("p-tracked")!.stock, 5);
    assert.equal(engine.movements.length, 0);

    // Confirmar pago aplica descuentos atómicamente
    await engine.confirmPayment(ADMIN_ID, created.order_id, "pay-op-1");
    assert.equal(engine.products.get("p-tracked")!.stock, 3);
    assert.equal(engine.products.get("p-backorder")!.stock, 0);
    assert.equal(engine.products.get("p-backorder")!.inventory_mode, "backorder");
    assert.equal(engine.products.get("p-untracked")!.stock, 0);

    const deductions = engine.movements.filter((m) => m.movement_type === "sale_deduction");
    const backorders = engine.movements.filter((m) => m.movement_type === "backorder_noted");
    assert.equal(deductions.length, 1);
    assert.equal(deductions[0]!.stock_before, 5);
    assert.equal(deductions[0]!.stock_after, 3);
    assert.equal(backorders.length, 1);

    // Reintento con misma operation_key es idempotente (no descuenta de nuevo)
    const retry = await engine.confirmPayment(ADMIN_ID, created.order_id, "pay-op-1");
    assert.equal(retry.idempotent, true);
    assert.equal(engine.products.get("p-tracked")!.stock, 3);
  });

  it("rollback atómico completo cuando el segundo producto no tiene inventario suficiente", async () => {
    const engine = new SimulatedOrderEngine();
    engine.products.set("p-a", {
      id: "p-a",
      name: "SSD",
      sku: "SSD",
      price: 1000,
      stock: 4,
      inventory_mode: "tracked",
    });
    engine.products.set("p-b", {
      id: "p-b",
      name: "CPU",
      sku: "CPU",
      price: 5000,
      stock: 1,
      inventory_mode: "tracked",
    });

    const created = await engine.createOrder(ADMIN_ID, "create-rollback", {
      items: [
        { item_type: "product", product_id: "p-a", name: "SSD", qty: 2, unit_price: 1000 },
        { item_type: "product", product_id: "p-b", name: "CPU", qty: 2, unit_price: 5000 },
      ],
    });

    await assert.rejects(() => engine.confirmPayment(ADMIN_ID, created.order_id, "pay-fail"), /Inventario insuficiente/);
    assert.equal(engine.products.get("p-a")!.stock, 4);
    assert.equal(engine.products.get("p-b")!.stock, 1);
    assert.equal(engine.orders.get(created.order_id)!.status, "pending");
    assert.equal(engine.movements.length, 0);
  });

  it("cancelar pending no suma stock; cancelar paid restaura exactamente desde movimientos incluso si cambió inventory_mode", async () => {
    const engine = new SimulatedOrderEngine();
    engine.products.set("p-1", {
      id: "p-1",
      name: "Gabinete",
      sku: "GAB",
      price: 1500,
      stock: 3,
      inventory_mode: "tracked",
    });

    const pendingOrd = await engine.createOrder(ADMIN_ID, "create-pend", {
      items: [{ item_type: "product", product_id: "p-1", name: "Gabinete", qty: 2, unit_price: 1500 }],
    });
    await engine.cancelOrder(ADMIN_ID, pendingOrd.order_id, "cancel-pend-1");
    assert.equal(engine.products.get("p-1")!.stock, 3);

    const paidOrd = await engine.createOrder(ADMIN_ID, "create-paid", {
      items: [{ item_type: "product", product_id: "p-1", name: "Gabinete", qty: 2, unit_price: 1500 }],
    });
    await engine.confirmPayment(ADMIN_ID, paidOrd.order_id, "pay-paid-1");
    assert.equal(engine.products.get("p-1")!.stock, 1);

    // El admin cambia el modo del producto después de pagado; la cancelación aún debe restaurar los 2 descontados
    engine.products.get("p-1")!.inventory_mode = "backorder";
    await engine.cancelOrder(ADMIN_ID, paidOrd.order_id, "cancel-paid-1");
    assert.equal(engine.products.get("p-1")!.stock, 3);

    // Reintento con nueva clave de cancelación falla (cero doble devolución)
    await assert.rejects(() => engine.cancelOrder(ADMIN_ID, paidOrd.order_id, "cancel-paid-2"));
    assert.equal(engine.products.get("p-1")!.stock, 3);
  });

  it("bloquea cancelación si el producto original fue eliminado del catálogo o si el pedido ya fue enviado/entregado", async () => {
    const engine = new SimulatedOrderEngine();
    engine.products.set("p-del", {
      id: "p-del",
      name: "Producto temporal",
      sku: null,
      price: 500,
      stock: 2,
      inventory_mode: "tracked",
    });

    const ord = await engine.createOrder(ADMIN_ID, "create-del", {
      items: [{ item_type: "product", product_id: "p-del", name: "Producto temporal", qty: 1, unit_price: 500 }],
    });
    await engine.confirmPayment(ADMIN_ID, ord.order_id, "pay-del");
    engine.products.delete("p-del");

    await assert.rejects(() => engine.cancelOrder(ADMIN_ID, ord.order_id, "cancel-del"), /eliminado/);
    assert.equal(engine.orders.get(ord.order_id)!.status, "paid");

    // Estado shipped bloqueado
    engine.orders.get(ord.order_id)!.status = "shipped";
    await assert.rejects(() => engine.cancelOrder(ADMIN_ID, ord.order_id, "cancel-shipped"), /enviado o entregado/);
  });

  it("concurrencia simulada: doble confirmación, competencia por última unidad, confirm+cancel simultáneos y doble creación", async () => {
    const engine = new SimulatedOrderEngine();
    engine.products.set("p-last", {
      id: "p-last",
      name: "Monitor Único",
      sku: "MON1",
      price: 6000,
      stock: 1,
      inventory_mode: "tracked",
    });

    // 1) Doble clic en creación con la misma operation_key -> exactamente 1 pedido
    const [c1, c2] = await Promise.all([
      engine.createOrder(ADMIN_ID, "dup-create-key", {
        items: [{ item_type: "product", product_id: "p-last", name: "Monitor Único", qty: 1, unit_price: 6000 }],
      }),
      engine.createOrder(ADMIN_ID, "dup-create-key", {
        items: [{ item_type: "product", product_id: "p-last", name: "Monitor Único", qty: 1, unit_price: 6000 }],
      }),
    ]);
    assert.equal(c1.order_id, c2.order_id);
    assert.equal(engine.orders.size, 1);

    // 2) Segundo pedido compitiendo por la misma última unidad (stock = 1)
    const o2 = await engine.createOrder(ADMIN_ID, "second-order-key", {
      items: [{ item_type: "product", product_id: "p-last", name: "Monitor Único", qty: 1, unit_price: 6000 }],
    });

    const raceResults = await Promise.allSettled([
      engine.confirmPayment(ADMIN_ID, c1.order_id, "race-pay-1"),
      engine.confirmPayment(ADMIN_ID, o2.order_id, "race-pay-2"),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === "fulfilled");
    const rejected = raceResults.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(engine.products.get("p-last")!.stock, 0);

    // 3) Confirmación + cancelación simultáneas sobre un pedido nuevo con stock=2
    engine.products.set("p-pair", {
      id: "p-pair",
      name: "Teclado",
      sku: "TEC",
      price: 1200,
      stock: 2,
      inventory_mode: "tracked",
    });
    const o3 = await engine.createOrder(ADMIN_ID, "pair-order-key", {
      items: [{ item_type: "product", product_id: "p-pair", name: "Teclado", qty: 1, unit_price: 1200 }],
    });
    await Promise.allSettled([
      engine.confirmPayment(ADMIN_ID, o3.order_id, "pair-pay"),
      engine.cancelOrder(ADMIN_ID, o3.order_id, "pair-cancel"),
    ]);
    // Si primero se confirmó (stock 2->1) y luego se canceló (stock 1->2), o si primero se canceló (stock 2) y confirmación falló:
    // En ambos casos el estado final es cancelled y el stock exacto es 2 (cero corrupción).
    assert.equal(engine.orders.get(o3.order_id)!.status, "cancelled");
    assert.equal(engine.products.get("p-pair")!.stock, 2);
  });

  it("construye vistas previas informativas de confirmación y cancelación", () => {
    const items: Pick<
      OrderLineItemRecord,
      "item_type" | "product_id" | "name" | "sku" | "qty" | "inventory_mode_snapshot"
    >[] = [
      {
        item_type: "product",
        product_id: "p1",
        name: "SSD",
        sku: "SSD-1",
        qty: 3,
        inventory_mode_snapshot: "tracked",
      },
      {
        item_type: "product",
        product_id: "p2",
        name: "GPU",
        sku: "GPU-1",
        qty: 1,
        inventory_mode_snapshot: "backorder",
      },
    ];
    const previewBlocked = buildPaymentConfirmationPreview(items, {
      p1: { id: "p1", name: "SSD", sku: "SSD-1", stock: 2, inventory_mode: "tracked" },
      p2: { id: "p2", name: "GPU", sku: "GPU-1", stock: 0, inventory_mode: "backorder" },
    });
    assert.equal(previewBlocked.canConfirm, false);
    assert.equal(previewBlocked.backorderItems.length, 1);

    const cancelPreview = buildCancellationPreview("paid", [
      {
        id: "m1",
        order_id: "o1",
        order_item_id: "i1",
        product_id: "p1",
        product_name_snapshot: "SSD",
        product_sku_snapshot: "SSD-1",
        movement_type: "sale_deduction",
        quantity: 2,
        stock_before: 5,
        stock_after: 3,
        inventory_mode_at_movement: "tracked",
        admin_user_id: ADMIN_ID,
        operation_key: "op-1",
        reversed_movement_id: null,
        notes: null,
        created_at: new Date().toISOString(),
      },
    ]);
    assert.equal(cancelPreview.allowed, true);
    assert.equal(cancelPreview.willRestoreInventory, true);
    assert.equal(cancelPreview.restorations[0]!.quantity, 2);
    assert.ok(cancelPreview.noAutomaticRefundNotice.includes("NO realiza devoluciones automáticas"));
  });
});

// =============================================================================
// 3. PRUEBAS DE SEGURIDAD Y CONTRATO SQL ESTÁTICO
// =============================================================================

describe("Pedidos manuales (Seguridad y SQL estático): RLS, inmutabilidad y cero escalamiento", () => {
  const mig03 = fs.readFileSync(
    path.join(ROOT, "supabase", "migrations", "20261208000300_manual_orders.sql"),
    "utf8",
  );
  const mig04 = fs.readFileSync(
    path.join(ROOT, "supabase", "migrations", "20261208000400_rls_and_least_privilege.sql"),
    "utf8",
  );
  const ordersFn = fs.readFileSync(path.join(ROOT, "src", "lib", "orders.functions.ts"), "utf8");

  it("todos los RPCs transaccionales de pedidos validan private.require_admin_actor() y fijan search_path seguro", () => {
    const rpcBlocks = mig03.split("CREATE OR REPLACE FUNCTION public.").slice(1);
    assert.equal(rpcBlocks.length, 7);
    for (const block of rpcBlocks) {
      assert.ok(block.includes("SECURITY DEFINER"), "Cada RPC público de pedidos debe ser SECURITY DEFINER");
      assert.ok(block.includes("SET search_path ="), "Cada RPC debe fijar search_path explícito");
      assert.ok(block.includes("pg_temp"), "Cada search_path debe incluir pg_temp");
      assert.ok(
        block.includes("private.require_admin_actor()"),
        "Cada RPC público de pedidos debe verificar private.require_admin_actor()",
      );
    }
  });

  it("usa bloqueo FOR UPDATE ordenado por product_id ASC y prohíbe escrituras directas en las 5 tablas de pedidos", () => {
    assert.ok(mig03.includes("ORDER BY oi.product_id ASC"));
    assert.ok(mig03.includes("FOR UPDATE;"));
    assert.ok(mig03.includes("trg_order_inv_mov_immutable"));
    assert.ok(mig03.includes("trg_order_events_immutable"));
    assert.ok(mig03.includes("pcforever.in_order_rpc"));

    // En migración 04, authenticated solo tiene SELECT en las 5 tablas de pedidos
    assert.ok(mig04.includes("GRANT SELECT ON TABLE\n  public.orders,\n  public.order_items,\n  public.order_admin_accounting,\n  public.order_inventory_movements,\n  public.order_events\nTO authenticated;"));
    // Cliente propietario solo ve sus pedidos (user_id IS NOT NULL AND auth.uid() = user_id)
    assert.ok(mig04.includes("USING (user_id IS NOT NULL AND auth.uid() = user_id)"));
    // Ninguna política de tablas privadas de pedidos otorga acceso a anon
    assert.equal(mig04.includes("ON public.order_admin_accounting FOR SELECT TO anon"), false);
    assert.equal(mig04.includes("ON public.orders FOR SELECT TO anon"), false);
  });

  it("getMyOrders nunca consulta contabilidad interna ni notas administrativas", () => {
    const getMyOrdersMatch = ordersFn.match(/export const getMyOrders =[\s\S]*?export const listAdminOrders =/);
    assert.ok(getMyOrdersMatch);
    const body = getMyOrdersMatch[0];
    assert.ok(body.includes("ORDER_CUSTOMER_SAFE_COLUMNS"));
    assert.ok(body.includes('.eq("user_id", context.userId)'));
    assert.equal(body.includes("order_admin_accounting"), false);
    assert.equal(body.includes("internal_commission"), false);
    assert.equal(body.includes("admin_notes"), false);
  });
});
