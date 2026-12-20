/**
 * Máquina de estados y catálogos operativos para pedidos manuales de PCForeverMX.
 *
 * Conserva los cinco estados vigentes en la base de datos (`pending`, `paid`,
 * `shipped`, `delivered`, `cancelled`), las 8 formas de pago comerciales
 * autorizadas y el canal de cobro real (`payment_channel`).
 *
 * Transiciones administrativas autorizadas (coherentes 1-a-1 con SQL):
 * - `pending` -> `paid` (confirmación manual de pago con descuento atómico de inventario)
 * - `pending` -> `cancelled` (cancelación sin impacto en inventario)
 * - `paid` -> `cancelled` (cancelación elegible previa a envío/entrega; restaura inventario descontado sin reembolso automático ni devolución automática de comisiones)
 * - `paid` -> `shipped` (envío con paquetería/guía opcional)
 * - `paid` -> `delivered` (entrega directa en local o acordada)
 * - `shipped` -> `delivered` (entrega confirmada)
 * - `shipped` -> `cancelled` BLOQUEADA en el flujo ordinario (requiere comprobación física de devolución)
 * - `delivered` / `cancelled` -> cualquier otro estado BLOQUEADA (estados finales)
 */

export const ORDER_STATUSES = [
  "pending",
  "paid",
  "shipped",
  "delivered",
  "cancelled",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** 8 formas de pago comerciales autorizadas para nuevos pedidos manuales. */
export const ACTIVE_ORDER_PAYMENT_METHODS = [
  "efectivo",
  "transferencia",
  "tarjeta_debito",
  "tarjeta_credito",
  "msi",
  "enlace_pago",
  "apartado",
  "convenir",
] as const;

export type ActiveOrderPaymentMethod = (typeof ACTIVE_ORDER_PAYMENT_METHODS)[number];

/** Catálogo completo de formas de pago aceptadas en validación (8 vigentes). */
export const ORDER_PAYMENT_METHODS = [...ACTIVE_ORDER_PAYMENT_METHODS] as const;

export type OrderPaymentMethod = (typeof ORDER_PAYMENT_METHODS)[number];

export const ORDER_PAYMENT_CHANNELS = [
  "mostrador",
  "terminal_fisica",
  "enlace_manual",
  "transferencia_bancaria",
  "whatsapp",
  "otro",
  "convenir",
] as const;

export type OrderPaymentChannel = (typeof ORDER_PAYMENT_CHANNELS)[number];

export const ORDER_SALES_CHANNELS = [
  "whatsapp",
  "facebook_marketplace",
  "local",
  "web",
  "otro",
] as const;

export type OrderSalesChannel = (typeof ORDER_SALES_CHANNELS)[number];

export const ORDER_ITEM_TYPES = ["product", "service", "assembly", "manual"] as const;

export type OrderItemType = (typeof ORDER_ITEM_TYPES)[number];

export const ORDER_INVENTORY_MOVEMENT_TYPES = [
  "sale_deduction",
  "cancellation_restoration",
  "backorder_noted",
] as const;

export type OrderInventoryMovementType = (typeof ORDER_INVENTORY_MOVEMENT_TYPES)[number];

export const ORDER_EVENT_TYPES = [
  "created",
  "edited",
  "payment_confirmed",
  "status_changed",
  "cancelled",
  "operational_updated",
] as const;

export type OrderEventType = (typeof ORDER_EVENT_TYPES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: "Pendiente",
  paid: "Pagado / Confirmado",
  shipped: "Enviado",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

export const ORDER_PAYMENT_METHOD_LABELS: Record<OrderPaymentMethod, string> = {
  efectivo: "Efectivo en tienda",
  transferencia: "Transferencia bancaria (SPEI)",
  tarjeta_debito: "Tarjeta de débito",
  tarjeta_credito: "Tarjeta de crédito (1 exhibición)",
  msi: "Meses sin intereses (MSI)",
  enlace_pago: "Enlace de pago manual",
  apartado: "Apartado manual (acordado)",
  convenir: "Pago por acordar",
};

export const ORDER_PAYMENT_CHANNEL_LABELS: Record<OrderPaymentChannel, string> = {
  mostrador: "Mostrador / efectivo en tienda",
  terminal_fisica: "Terminal física en tienda",
  enlace_manual: "Enlace de pago manual",
  transferencia_bancaria: "Transferencia bancaria (SPEI)",
  whatsapp: "Coordinado por WhatsApp",
  otro: "Otro canal de cobro",
  convenir: "Canal por acordar",
};

export function isMsiOrderPaymentMethod(method: string): boolean {
  return method === "msi";
}

export function isCommissionableOrderPaymentMethod(method: string): boolean {
  return (
    method === "tarjeta_debito" ||
    method === "tarjeta_credito" ||
    method === "msi" ||
    method === "enlace_pago"
  );
}

export function defaultPaymentChannelForMethod(method: string): OrderPaymentChannel {
  if (method === "enlace_pago") return "enlace_manual";
  if (method === "tarjeta_debito" || method === "tarjeta_credito" || method === "msi") {
    return "terminal_fisica";
  }
  if (method === "transferencia") return "transferencia_bancaria";
  if (method === "efectivo") return "mostrador";
  if (method === "apartado") return "whatsapp";
  return "convenir";
}

export const ORDER_SALES_CHANNEL_LABELS: Record<OrderSalesChannel, string> = {
  whatsapp: "WhatsApp",
  facebook_marketplace: "Facebook Marketplace",
  local: "Local físico",
  web: "Tienda web",
  otro: "Otro canal",
};

export const ORDER_ITEM_TYPE_LABELS: Record<OrderItemType, string> = {
  product: "Catálogo",
  service: "Servicio",
  assembly: "Ensamble",
  manual: "Concepto manual",
};

export const ORDER_INVENTORY_MOVEMENT_LABELS: Record<OrderInventoryMovementType, string> = {
  sale_deduction: "Descuento por pago confirmado",
  cancellation_restoration: "Restauración por cancelación",
  backorder_noted: "Sobre pedido (abastecimiento)",
};

export const ORDER_EVENT_LABELS: Record<OrderEventType, string> = {
  created: "Pedido creado",
  edited: "Pedido pendiente editado",
  payment_confirmed: "Pago confirmado",
  status_changed: "Cambio de estado",
  cancelled: "Pedido cancelado",
  operational_updated: "Datos operativos actualizados",
};

export function isOrderStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}

export function isPendingEditableStatus(status: string): boolean {
  return status === "pending";
}

export function isPaidOrFulfilledStatus(status: string): boolean {
  return status === "paid" || status === "shipped" || status === "delivered";
}

export function canCancelOrderStatus(status: string): boolean {
  return status === "pending" || status === "paid";
}

/**
 * Determina si una transición administrativa manual de estado de pedido es válida.
 */
export function canAdminTransitionOrder(input: {
  from: OrderStatus;
  to: OrderStatus;
}): { allowed: boolean; reason?: string } {
  const { from, to } = input;
  if (from === to) return { allowed: true };

  if (from === "delivered") {
    return {
      allowed: false,
      reason: "Un pedido ya entregado no puede cambiar de estado en el flujo ordinario.",
    };
  }

  if (from === "cancelled") {
    return {
      allowed: false,
      reason: "Un pedido cancelado no puede reactivarse ni cambiar de estado automáticamente.",
    };
  }

  if (to === "pending") {
    return {
      allowed: false,
      reason: "No se permite regresar un pedido al estado pendiente.",
    };
  }

  if (to === "paid") {
    return from === "pending"
      ? { allowed: true }
      : {
          allowed: false,
          reason: "Sólo se puede confirmar el pago de un pedido en estado pendiente.",
        };
  }

  if (to === "cancelled") {
    if (from === "pending" || from === "paid") {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason:
        "Los pedidos ya enviados o entregados no pueden cancelarse en el flujo ordinario sin un procedimiento de devolución física autorizado.",
    };
  }

  if (to === "shipped") {
    return from === "paid"
      ? { allowed: true }
      : {
          allowed: false,
          reason: "Sólo se puede marcar como enviado un pedido cuyo pago haya sido confirmado.",
        };
  }

  if (to === "delivered") {
    return from === "paid" || from === "shipped"
      ? { allowed: true }
      : {
          allowed: false,
          reason: "Sólo se puede marcar como entregado un pedido previamente pagado o enviado.",
        };
  }

  return {
    allowed: false,
    reason: `Estado ${to} no permitido para actualización manual.`,
  };
}
