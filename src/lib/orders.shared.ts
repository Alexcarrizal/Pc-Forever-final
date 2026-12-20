import { z } from "zod";

import { FINANCING_MSI_MONTHS, type FinancingMsiMonths } from "@/lib/financing-public";
import { fromCents, toCents } from "@/lib/money";
import {
  isMsiOrderPaymentMethod,
  ORDER_EVENT_TYPES,
  ORDER_INVENTORY_MOVEMENT_TYPES,
  ORDER_ITEM_TYPES,
  ORDER_PAYMENT_CHANNELS,
  ORDER_PAYMENT_METHODS,
  ORDER_SALES_CHANNELS,
  ORDER_STATUS_LABELS,
  type OrderEventType,
  type OrderInventoryMovementType,
  type OrderItemType,
  type OrderPaymentChannel,
  type OrderPaymentMethod,
  type OrderSalesChannel,
} from "@/lib/order-state";
import type { InventoryMode } from "@/lib/product-availability";

/**
 * Módulo compartido seguro para cliente y servidor.
 * NO importa constantes privadas de comisiones ni `@/lib/financing`.
 */

export const ORDER_SHIPPING_METHODS = [
  "recoger_tienda",
  "convenir",
  "uber",
  "paqueteria",
] as const;

export type OrderShippingMethod = (typeof ORDER_SHIPPING_METHODS)[number];

export const ORDER_SHIPPING_LABEL: Record<string, string> = {
  recoger_tienda: "Recoger en tienda",
  convenir: "Entrega o envío por acordar",
  uber: "Uber o DiDi",
  paqueteria: "Paquetería",
};

export const MEXICAN_POSTAL_CODE_REGEX = /^\d{5}$/;

export function isValidPostalCodeText(value: unknown): value is string {
  return typeof value === "string" && MEXICAN_POSTAL_CODE_REGEX.test(value);
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  ...ORDER_STATUS_LABELS,
};

// -----------------------------------------------------------------------------
// Prevención de almacenamiento accidental de números de tarjeta (PAN) o CVV
// -----------------------------------------------------------------------------

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function hasPaymentCardIinPrefix(digits: string): boolean {
  // Visa (4), Mastercard (51-55, 2221-2720), Amex (34, 37), Diners (300-305, 36, 38-39),
  // JCB (3528-3589), Discover/UnionPay/Maestro/Carnet (50, 56-69)
  return /^(?:4\d{12}(?:\d{3})?(?:\d{3})?|5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}|3[47]\d{13}|3(?:0[0-5]|[689]\d)\d{11,16}|35(?:2[89]|[3-8]\d)\d{12,15}|(?:50|5[6-9]|6\d)\d{11,17})$/.test(
    digits,
  );
}

const CARD_CANDIDATE_REGEX = /(?:\d[ -]?){13,19}/g;
const CVV_LABEL_REGEX = /\b(?:cvv|cvc|cvv2|cid|nip\s+de\s+tarjeta|c[oó]digo\s+de\s+seguridad)\b/i;

/**
 * Detecta posibles números de tarjeta bancaria válidos (prefijo IIN de red + algoritmo de Luhn, 13-19 dígitos)
 * o menciones explícitas de CVV/CVC para impedir que se capturen datos bancarios sensibles sin bloquear folios SPEI.
 */
export function containsSensitiveCardData(value?: string | null): boolean {
  if (!value) return false;
  if (CVV_LABEL_REGEX.test(value)) return true;

  const matches = value.match(CARD_CANDIDATE_REGEX);
  if (!matches) return false;

  for (const raw of matches) {
    const digits = raw.replace(/\D/g, "");
    if (
      digits.length >= 13 &&
      digits.length <= 19 &&
      hasPaymentCardIinPrefix(digits) &&
      passesLuhnCheck(digits)
    ) {
      return true;
    }
  }
  return false;
}

function optionalTrimmedString(maxLen: number) {
  return z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      if (v == null) return null;
      const trimmed = v.trim();
      return trimmed.length > 0 ? trimmed : null;
    })
    .refine((v) => v == null || v.length <= maxLen, {
      message: `Máximo ${maxLen} caracteres.`,
    });
}

function optionalSafeText(maxLen: number, fieldLabel: string) {
  return optionalTrimmedString(maxLen).refine((v) => !containsSensitiveCardData(v), {
    message: `No ingreses números de tarjeta ni códigos CVV/CVC en ${fieldLabel}.`,
  });
}

export const operationKeySchema = z
  .string()
  .trim()
  .min(6, "Clave de operación inválida.")
  .max(120, "Clave de operación demasiado larga.")
  .regex(/^[a-zA-Z0-9._:-]+$/, "Clave de operación con caracteres no permitidos.");

export const manualOrderItemInputSchema = z
  .object({
    id: z.string().uuid("ID de línea de pedido inválido.").nullable().optional(),
    refresh_assembly_snapshot: z.boolean().optional(),
    item_type: z.enum(ORDER_ITEM_TYPES),
    product_id: z.string().uuid("ID de producto inválido.").nullable().optional(),
    service_id: z.string().uuid("ID de servicio inválido.").nullable().optional(),
    assembly_quote_id: z.string().uuid("ID de cotización de ensamble inválido.").nullable().optional(),
    name: optionalTrimmedString(200),
    sku: optionalTrimmedString(80),
    qty: z
      .number()
      .int("La cantidad debe ser un entero.")
      .min(1, "La cantidad mínima es 1.")
      .max(100, "La cantidad máxima por línea es 100."),
    unit_price: z
      .number()
      .finite("Precio unitario inválido.")
      .min(0, "El precio unitario no puede ser negativo.")
      .max(9_999_999.99, "Precio unitario fuera de rango.")
      .nullable()
      .optional(),
    discount_amount: z
      .number()
      .finite("Descuento de línea inválido.")
      .min(0, "El descuento de línea no puede ser negativo.")
      .max(9_999_999.99)
      .default(0),
    notes: optionalSafeText(300, "notas del artículo"),
  })
  .superRefine((item, ctx) => {
    if (item.item_type === "product") {
      if (!item.product_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["product_id"],
          message: "Selecciona un producto real del catálogo.",
        });
      }
      if (item.unit_price != null && item.unit_price <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "El precio del producto debe ser mayor a $0.",
        });
      }
    } else if (item.item_type === "service") {
      if (!item.service_id && !item.name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["name"],
          message: "Indica el nombre del servicio.",
        });
      }
      if (item.unit_price == null || item.unit_price < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "Indica el precio del servicio.",
        });
      }
    } else if (item.item_type === "assembly") {
      if (!item.assembly_quote_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["assembly_quote_id"],
          message: "Selecciona una cotización de ensamble válida.",
        });
      }
      if (item.unit_price != null && item.unit_price <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "El ensamble requiere un precio mayor a $0.",
        });
      }
    } else {
      if (!item.name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["name"],
          message: "Indica el nombre o descripción del concepto manual.",
        });
      }
      if (item.unit_price == null || item.unit_price < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "Indica el precio del concepto manual.",
        });
      }
    }

    if (item.unit_price != null) {
      const grossCents = toCents(item.unit_price) * item.qty;
      const discountCents = toCents(item.discount_amount ?? 0);
      if (discountCents > grossCents) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discount_amount"],
          message: "El descuento de la línea no puede superar el importe del artículo.",
        });
      }
    }
  });

const manualOrderBaseObjectSchema = z.object({
    user_id: z
      .union([z.string().uuid("ID de cliente registrado inválido."), z.literal("")])
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    customer_name: z
      .string()
      .trim()
      .min(2, "Ingresa el nombre completo del cliente.")
      .max(160, "El nombre del cliente es demasiado largo."),
    customer_phone: z
      .string()
      .trim()
      .max(30, "El teléfono es demasiado largo.")
      .refine((v) => v.replace(/\D/g, "").length >= 8, {
        message: "Ingresa un teléfono válido con al menos 8 dígitos.",
      }),
    customer_email: z
      .string()
      .nullable()
      .optional()
      .transform((v) => {
        if (v == null) return null;
        const clean = v.trim().toLowerCase();
        return clean.length > 0 ? clean : null;
      })
      .refine((v) => v == null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), {
        message: "El correo electrónico opcional no tiene un formato válido.",
      }),
    sales_channel: z.enum(ORDER_SALES_CHANNELS).default("whatsapp"),
    shipping_method: z.enum(ORDER_SHIPPING_METHODS).default("convenir"),
    shipping_address: optionalTrimmedString(400),
    shipping_postal_code: optionalTrimmedString(10),
    shipping_references: optionalTrimmedString(300),
    shipping_carrier: optionalTrimmedString(100),
    tracking_number: optionalTrimmedString(120),
    shipping_cost_pending: z.boolean().default(false),
    shipping_cost: z
      .number()
      .finite("Costo de envío inválido.")
      .min(0, "El costo de envío no puede ser negativo.")
      .max(999_999.99, "Costo de envío fuera de rango.")
      .default(0),
    payment_method: z.enum(ORDER_PAYMENT_METHODS).default("convenir"),
    payment_channel: z.enum(ORDER_PAYMENT_CHANNELS).optional(),
    msi_months: z
      .number()
      .int()
      .nullable()
      .optional()
      .transform((v) => (v == null ? null : v))
      .refine((v) => v == null || (FINANCING_MSI_MONTHS as readonly number[]).includes(v), {
        message: "Plazo MSI inválido (permitidos: 3, 6, 9, 12, 18 o 24).",
      }),
    is_historical_sale: z.boolean().optional().default(false),
    payment_reference: optionalSafeText(160, "la referencia de pago"),
    discount_amount: z
      .number()
      .finite("Descuento administrativo inválido.")
      .min(0, "El descuento administrativo no puede ser negativo.")
      .max(9_999_999.99)
      .default(0),
    discount_reason: optionalTrimmedString(240),
    notes: optionalSafeText(1000, "las notas del pedido"),
    admin_notes: optionalSafeText(2000, "las notas internas"),
});

function applyManualOrderCrossFieldRules(
  data: {
    items: ReadonlyArray<{ qty: number }>;
    shipping_method: OrderShippingMethod;
    shipping_postal_code: string | null;
    discount_amount: number;
    discount_reason: string | null;
    payment_method: OrderPaymentMethod;
    msi_months: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  const totalUnits = data.items.reduce((acc, item) => acc + item.qty, 0);
  if (totalUnits > 500) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["items"],
      message: "El pedido no puede superar 500 unidades totales.",
    });
  }

  if (data.shipping_postal_code != null && !isValidPostalCodeText(data.shipping_postal_code)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shipping_postal_code"],
      message: "El código postal debe tener exactamente 5 dígitos (conservando ceros iniciales).",
    });
  }

  if (data.shipping_method === "paqueteria" && !data.shipping_postal_code) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["shipping_postal_code"],
      message: "Para envío por paquetería el código postal de 5 dígitos es obligatorio.",
    });
  }

  if (data.discount_amount > 0 && !data.discount_reason) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["discount_reason"],
      message: "Debes escribir el motivo del descuento administrativo.",
    });
  }

  if (isMsiOrderPaymentMethod(data.payment_method) && data.msi_months == null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["msi_months"],
      message: "Selecciona el plazo de meses sin intereses.",
    });
  }

  if (!isMsiOrderPaymentMethod(data.payment_method) && data.msi_months != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["msi_months"],
      message: "Sólo las formas de pago a MSI pueden incluir plazo de meses.",
    });
  }
}

export const manualOrderInputSchema = manualOrderBaseObjectSchema
  .extend({
    items: z
      .array(manualOrderItemInputSchema)
      .min(1, "Agrega al menos un artículo o concepto al pedido.")
      .max(100, "Un pedido no puede tener más de 100 líneas."),
  })
  .superRefine(applyManualOrderCrossFieldRules);

export type ManualOrderItemInput = z.infer<typeof manualOrderItemInputSchema>;
export type ManualOrderFormInput = z.infer<typeof manualOrderInputSchema>;

export const createManualOrderSchema = z.object({
  order: manualOrderInputSchema,
  operationKey: operationKeySchema,
});

export const pendingOrderUpdateItemInputSchema = z
  .object({
    id: z.string().uuid("ID de línea de pedido inválido.").nullable().optional(),
    refresh_assembly_snapshot: z.boolean().optional(),
    item_type: z.enum(ORDER_ITEM_TYPES),
    product_id: z.string().uuid("ID de producto inválido.").nullable().optional(),
    service_id: z.string().uuid("ID de servicio inválido.").nullable().optional(),
    assembly_quote_id: z.string().uuid("ID de cotización de ensamble inválido.").nullable().optional(),
    name: optionalTrimmedString(200),
    sku: optionalTrimmedString(80),
    qty: z
      .number()
      .int("La cantidad debe ser un entero.")
      .min(1, "La cantidad mínima es 1.")
      .max(100, "La cantidad máxima por línea es 100."),
    unit_price: z
      .number()
      .finite("Precio unitario inválido.")
      .min(0, "El precio unitario no puede ser negativo.")
      .max(9_999_999.99, "Precio unitario fuera de rango.")
      .nullable()
      .optional(),
    discount_amount: z
      .number()
      .finite("Descuento de línea inválido.")
      .min(0, "El descuento de línea no puede ser negativo.")
      .max(9_999_999.99)
      .default(0),
    notes: optionalSafeText(300, "notas del artículo"),
  })
  .superRefine((item, ctx) => {
    if (item.item_type === "product") {
      if (!item.product_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["product_id"],
          message: "Selecciona un producto real del catálogo.",
        });
      }
      if (item.unit_price != null && item.unit_price <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "El precio del producto debe ser mayor a $0.",
        });
      }
    } else if (item.item_type === "service") {
      if (!item.service_id && !item.name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["name"],
          message: "Indica el nombre del servicio.",
        });
      }
      if (item.unit_price == null || item.unit_price < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "Indica el precio del servicio.",
        });
      }
    } else if (item.item_type === "assembly") {
      // En ediciones de pedidos pendientes históricos se permite transportar `assembly_quote_id = null`
      // únicamente para líneas heredadas existentes (`id != null`); el servidor y SQL validan que sea
      // una línea heredada intacta sin modificación comercial. Toda línea nueva exige `assembly_quote_id`.
      if (!item.assembly_quote_id && !item.id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["assembly_quote_id"],
          message: "Selecciona una cotización de ensamble válida.",
        });
      }
      if (item.unit_price != null && item.unit_price <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "El ensamble requiere un precio mayor a $0.",
        });
      }
    } else {
      if (!item.name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["name"],
          message: "Indica el nombre o descripción del concepto manual.",
        });
      }
      if (item.unit_price == null || item.unit_price < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_price"],
          message: "Indica el precio del concepto manual.",
        });
      }
    }

    if (item.unit_price != null) {
      const grossCents = toCents(item.unit_price) * item.qty;
      const discountCents = toCents(item.discount_amount ?? 0);
      if (discountCents > grossCents) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discount_amount"],
          message: "El descuento de la línea no puede superar el importe del artículo.",
        });
      }
    }
  });

export const pendingOrderUpdateInputSchema = manualOrderBaseObjectSchema
  .extend({
    items: z
      .array(pendingOrderUpdateItemInputSchema)
      .min(1, "Agrega al menos un artículo, servicio, ensamble o concepto al pedido.")
      .max(100, "Un pedido no puede superar las 100 líneas."),
  })
  .superRefine(applyManualOrderCrossFieldRules);

export type PendingOrderUpdateFormInput = z.infer<typeof pendingOrderUpdateInputSchema>;

export const COMMISSION_RATE_POLICIES = ["keep_historical", "use_current"] as const;
export type CommissionRatePolicy = (typeof COMMISSION_RATE_POLICIES)[number];

export const updatePendingManualOrderSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
  order: pendingOrderUpdateInputSchema,
  expectedUpdatedAt: z
    .string({ message: "Falta la versión vigente del pedido (expectedUpdatedAt)." })
    .datetime({
      offset: true,
      message: "La marca de tiempo de concurrencia (expectedUpdatedAt) es obligatoria.",
    }),
  confirmCommercialAssemblyChange: z.boolean().optional(),
  commercialAssemblyChangeReason: optionalSafeText(
    400,
    "el motivo del cambio comercial en ensambles",
  ),
  commissionRatePolicy: z.enum(COMMISSION_RATE_POLICIES).optional(),
  confirmFinancialChange: z.boolean().optional(),
  financialChangeReason: optionalSafeText(
    400,
    "el motivo del cambio financiero o de tarifas",
  ),
});

export const confirmManualOrderPaymentSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
  operationKey: operationKeySchema,
  paymentReference: optionalSafeText(160, "la referencia de pago"),
  adminNotes: optionalSafeText(1000, "las notas internas"),
});

export const cancelManualOrderSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
  operationKey: operationKeySchema,
  reason: optionalSafeText(400, "el motivo de cancelación"),
});

export const transitionOrderStatusSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
  toStatus: z.enum(["shipped", "delivered"]),
  operationKey: operationKeySchema,
  shippingCarrier: optionalTrimmedString(100),
  trackingNumber: optionalTrimmedString(120),
  notes: optionalSafeText(500, "las notas operativas"),
});

export const updateOrderOperationalFieldsSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido."),
  expectedUpdatedAt: z
    .string({ message: "Falta la versión vigente del pedido (expectedUpdatedAt)." })
    .datetime({
      offset: true,
      message: "La marca de tiempo de concurrencia (expectedUpdatedAt) es obligatoria.",
    }),
  shippingCarrier: optionalTrimmedString(100),
  trackingNumber: optionalTrimmedString(120),
  paymentReference: optionalSafeText(160, "la referencia de pago"),
  notes: optionalSafeText(1000, "las notas del pedido"),
  adminNotes: optionalSafeText(2000, "las notas internas"),
  actualCommissionAmount: z
    .number()
    .finite("La comisión real confirmada debe ser un número válido.")
    .min(0, "La comisión real confirmada no puede ser negativa.")
    .max(9_999_999.99, "Comisión real fuera de rango.")
    .nullable()
    .optional(),
  actualNetAmount: z
    .number()
    .finite("El neto real confirmado debe ser un número válido.")
    .min(-9_999_999.99, "Neto real fuera de rango.")
    .max(9_999_999.99, "Neto real fuera de rango.")
    .nullable()
    .optional(),
});

// -----------------------------------------------------------------------------
// Cálculo monetario puro en centavos enteros (sin recargos al cliente)
// -----------------------------------------------------------------------------

export type CalculatedOrderLine = {
  qty: number;
  unitPrice: number;
  discountAmount: number;
  lineGross: number;
  lineTotal: number;
};

export type ManualOrderTotalsSummary = {
  lines: CalculatedOrderLine[];
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  shippingCostPending: boolean;
  /** Política vigente: PCForeverMX no agrega recargos al cliente (`fee = 0`). */
  fee: 0;
  total: number;
  isTotalProvisional: boolean;
};

export function calculateManualOrderTotals(input: {
  items: { qty: number; unit_price: number; discount_amount?: number }[];
  discount_amount?: number;
  shipping_method: OrderShippingMethod;
  shipping_cost?: number;
  shipping_cost_pending?: boolean;
}): ManualOrderTotalsSummary {
  let subtotalCents = 0;
  const lines: CalculatedOrderLine[] = input.items.map((item) => {
    const qty = Math.max(1, Math.trunc(item.qty));
    const unitCents = toCents(item.unit_price);
    const grossCents = unitCents * qty;
    const discCents = toCents(item.discount_amount ?? 0);
    if (unitCents < 0 || discCents < 0 || discCents > grossCents) {
      throw new Error("Los importes o descuentos de una línea del pedido son inválidos.");
    }
    const totalCents = grossCents - discCents;
    subtotalCents += totalCents;
    return {
      qty,
      unitPrice: fromCents(unitCents),
      discountAmount: fromCents(discCents),
      lineGross: fromCents(grossCents),
      lineTotal: fromCents(totalCents),
    };
  });

  const discountCents = toCents(input.discount_amount ?? 0);
  if (discountCents < 0) {
    throw new Error("El descuento administrativo no puede ser negativo.");
  }
  if (discountCents > subtotalCents) {
    throw new Error("El descuento administrativo no puede superar el subtotal del pedido.");
  }

  const shippingPending = Boolean(input.shipping_cost_pending) && input.shipping_method !== "recoger_tienda";
  const shippingCents =
    shippingPending || input.shipping_method === "recoger_tienda"
      ? 0
      : toCents(input.shipping_cost ?? 0);

  if (shippingCents < 0) {
    throw new Error("El costo de envío no puede ser negativo.");
  }

  const totalCents = subtotalCents - discountCents + shippingCents;
  if (totalCents < 0) {
    throw new Error("El total del pedido no puede ser negativo.");
  }

  return {
    lines,
    subtotal: fromCents(subtotalCents),
    discountAmount: fromCents(discountCents),
    shippingCost: fromCents(shippingCents),
    shippingCostPending: shippingPending,
    fee: 0,
    total: fromCents(totalCents),
    isTotalProvisional: shippingPending,
  };
}

// -----------------------------------------------------------------------------
// Tipos de registros persistidos (separación cliente vs administración)
// -----------------------------------------------------------------------------

export type OrderItemSummary = {
  slug: string;
  name: string;
  qty: number;
  price: number;
  item_type?: OrderItemType;
  sku?: string | null;
  product_id?: string | null;
};

/** Registro visible para el cliente propietario (nunca incluye comisiones ni notas privadas). */
export type OrderRecord = {
  id: string;
  order_number: string;
  user_id?: string | null;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  sales_channel?: OrderSalesChannel | string;
  items: OrderItemSummary[];
  subtotal: number;
  discount_amount?: number;
  shipping_cost?: number;
  shipping_cost_pending?: boolean;
  fee: number;
  total: number;
  shipping_method: string;
  shipping_address: string | null;
  shipping_postal_code?: string | null;
  shipping_references?: string | null;
  shipping_carrier?: string | null;
  tracking_number?: string | null;
  payment_method: OrderPaymentMethod | string;
  payment_channel?: OrderPaymentChannel | string;
  msi_months: FinancingMsiMonths | number | null;
  payment_reference?: string | null;
  payment_confirmed_at?: string | null;
  cancelled_at?: string | null;
  status: string;
  notes?: string | null;
  created_at: string;
  updated_at?: string;
};

export type OrderLineItemRecord = {
  id: string;
  order_id: string;
  item_type: OrderItemType;
  product_id: string | null;
  service_id: string | null;
  assembly_quote_id: string | null;
  product_slug: string | null;
  sku: string | null;
  name: string;
  image_url: string | null;
  inventory_mode_snapshot: InventoryMode | null;
  requires_sourcing: boolean;
  qty: number;
  unit_price: number;
  discount_amount: number;
  line_total: number;
  notes: string | null;
  sort_order: number;
  created_at: string;
};

export type OrderAdminAccountingRecord = {
  order_id: string;
  discount_reason: string | null;
  admin_notes: string | null;
  payment_base_fee_pct: number;
  payment_additional_msi_pct: number;
  payment_fixed_fee_mxn?: number;
  payment_fee_iva_pct: number;
  payment_channel_snapshot?: string | null;
  modality_key_snapshot?: string | null;
  original_amount?: number | null;
  agreed_final_amount?: number | null;
  commission_absorption_mode?: "pc_forever_100" | "customer_100" | "shared" | string;
  merchant_absorption_pct?: number;
  customer_absorption_pct?: number;
  customer_absorbed_commission_amount?: number;
  merchant_absorbed_commission_amount?: number;
  internal_commission_pct: number;
  internal_commission_amount: number;
  estimated_net_amount: number;
  actual_commission_amount?: number | null;
  actual_net_amount?: number | null;
  commission_reconciled_at?: string | null;
  created_by: string | null;
  paid_by: string | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  creation_operation_key: string;
  updated_at: string;
};

export type OrderInventoryMovementRecord = {
  id: string;
  order_id: string;
  order_item_id: string;
  product_id: string | null;
  product_name_snapshot: string;
  product_sku_snapshot: string | null;
  movement_type: OrderInventoryMovementType;
  quantity: number;
  stock_before: number | null;
  stock_after: number | null;
  inventory_mode_at_movement: InventoryMode;
  admin_user_id: string;
  operation_key: string;
  reversed_movement_id: string | null;
  notes: string | null;
  created_at: string;
};

export type OrderEventMetadata = Record<string, string | number | boolean | null>;

export type OrderEventRecord = {
  id: string;
  order_id: string;
  event_type: OrderEventType;
  from_status: string | null;
  to_status: string | null;
  admin_user_id: string;
  operation_key: string | null;
  summary: string;
  metadata: OrderEventMetadata;
  created_at: string;
};

export type ManualOrderRpcResult = {
  ok: boolean;
  idempotent?: boolean;
  order_id: string;
  order_number: string;
  status: string;
  total?: number;
  payment_confirmed_at?: string | null;
  cancelled_at?: string | null;
  deducted_lines?: number;
  backorder_lines?: number;
  restored_movements?: number;
  restored_units?: number;
  actual_commission_amount?: number | null;
  actual_net_amount?: number | null;
};

export type AdminOrderSummaryRecord = OrderRecord & {
  accounting: OrderAdminAccountingRecord | null;
  items_count: number;
  has_backorder_items: boolean;
};

export type OrderAssemblySnapshotComponent = {
  key: string;
  slot: string;
  product_id: string | null;
  name: string;
  sku: string | null;
  quantity: number;
  unit_cost: number;
  line_cost: number;
};

export type OrderAssemblySnapshotRecordOrigin = "original" | "reconstructed";

export type OrderAssemblySnapshotHistoryEventType =
  | "created"
  | "commercial_updated"
  | "quote_substituted"
  | "snapshot_refreshed"
  | "reconstructed";

export type OrderAssemblySnapshotEventType =
  | OrderAssemblySnapshotHistoryEventType
  | "line_removed"
  | "line_converted";

/** Puntero vigente de snapshot privado de ensamble (1:1 por línea activa; exclusivamente administración). */
export type OrderAssemblySnapshotRecord = {
  id: string;
  schema_version: number;
  order_id: string;
  order_item_id: string;
  assembly_quote_id: string;
  current_version_id?: string;
  version_number?: number;
  record_origin?: OrderAssemblySnapshotRecordOrigin;
  evidence_reference?: string | null;
  change_reason?: string;
  quote_folio: string;
  quote_project_name: string;
  quote_customer_name: string;
  quote_customer_contact: string;
  quote_validity_days: number;
  quote_notes: string;
  quote_created_at: string;
  quote_updated_at: string;
  components: OrderAssemblySnapshotComponent[];
  unit_cost_total_with_iva: number;
  quoted_gain_percent: number;
  quoted_unit_profit: number;
  quoted_unit_total: number;
  line_qty: number;
  agreed_unit_price: number;
  line_discount_amount: number;
  line_agreed_total: number;
  line_cost_total_with_iva: number;
  line_gross_profit: number;
  line_gross_margin_pct: number | null;
  captured_by: string;
  captured_by_name?: string;
  captured_by_email?: string | null;
  captured_at: string;
  updated_at: string;
};

/** Versión histórica estrictamente inmutable (append-only) de un snapshot financiero de ensamble. */
export type OrderAssemblySnapshotHistoryRecord = {
  id: string;
  schema_version: number;
  order_id: string;
  line_identity_id: string;
  assembly_quote_id: string | null;
  version_number: number;
  previous_version_id: string | null;
  event_type: OrderAssemblySnapshotHistoryEventType;
  record_origin?: OrderAssemblySnapshotRecordOrigin;
  evidence_reference?: string | null;
  change_reason: string;
  quote_folio: string;
  quote_project_name: string;
  quote_customer_name: string;
  quote_customer_contact: string;
  quote_validity_days: number;
  quote_notes: string;
  quote_created_at: string;
  quote_updated_at: string;
  components: OrderAssemblySnapshotComponent[];
  unit_cost_total_with_iva: number;
  quoted_gain_percent: number;
  quoted_unit_profit: number;
  quoted_unit_total: number;
  line_qty: number;
  agreed_unit_price: number;
  line_discount_amount: number;
  line_agreed_total: number;
  line_cost_total_with_iva: number;
  line_gross_profit: number;
  line_gross_margin_pct: number | null;
  captured_by: string;
  captured_by_name: string;
  captured_by_email: string | null;
  captured_at: string;
};

/** Evento append-only del ciclo de vida de snapshots de ensambles (incluyendo retiro y conversión). */
export type OrderAssemblySnapshotEventRecord = {
  id: string;
  order_id: string;
  line_identity_id: string;
  event_type: OrderAssemblySnapshotEventType;
  from_version_id: string | null;
  to_version_id: string | null;
  from_assembly_quote_id: string | null;
  to_assembly_quote_id: string | null;
  from_item_type: string | null;
  to_item_type: string | null;
  reason: string;
  actor_user_id: string;
  actor_name: string;
  actor_email: string | null;
  metadata: OrderEventMetadata;
  created_at: string;
};

export type OrderAccountingHistoryEventType =
  | "created"
  | "commercial_updated"
  | "financial_updated"
  | "commercial_and_financial_updated"
  | "reconciled";

export type OrderAccountingRatePolicyApplied =
  | "initial_snapshot"
  | "keep_historical"
  | "use_current"
  | "reconciliation_only";

/** Registro privado estrictamente inmutable (append-only) de cambios financieros/contables por pedido. */
export type OrderAccountingHistoryRecord = {
  id: string;
  order_id: string;
  version_number: number;
  previous_version_id: string | null;
  event_type: OrderAccountingHistoryEventType;
  change_categories: string[];
  rate_policy_applied: OrderAccountingRatePolicyApplied;
  reason: string;
  previous_snapshot: OrderEventMetadata | null;
  new_snapshot: OrderEventMetadata;
  delta_summary: OrderEventMetadata;
  actor_user_id: string;
  actor_name: string;
  actor_email: string | null;
  created_at: string;
};

export type AdminOrderDetailRecord = OrderRecord & {
  accounting: OrderAdminAccountingRecord | null;
  accounting_history?: OrderAccountingHistoryRecord[];
  order_items: OrderLineItemRecord[];
  assembly_snapshots: OrderAssemblySnapshotRecord[];
  assembly_snapshot_history?: OrderAssemblySnapshotHistoryRecord[];
  assembly_snapshot_events?: OrderAssemblySnapshotEventRecord[];
  events: OrderEventRecord[];
  inventory_movements: OrderInventoryMovementRecord[];
  /** Mapa actualizado `product_id -> { stock, inventory_mode, name }` para vista previa antes de confirmar pago. */
  current_product_stocks: Record<
    string,
    { id: string; name: string; sku: string | null; stock: number; inventory_mode: InventoryMode }
  >;
};

export type ManualOrderCatalogProduct = {
  id: string;
  slug: string;
  sku: string | null;
  name: string;
  image_url: string | null;
  price: number;
  stock: number;
  inventory_mode: InventoryMode;
  is_active: boolean;
};

export type ManualOrderServiceOption = {
  id: string;
  slug: string;
  name: string;
  price: string;
  description: string;
};

export type ManualOrderAssemblyOption = {
  id: string;
  folio: string;
  project_name: string;
  customer_name: string;
  total: number;
  created_at: string;
};

export type RegisteredCustomerOption = {
  id: string;
  full_name: string;
  email: string | null;
};

export const ORDER_EVENT_TYPE_LIST = ORDER_EVENT_TYPES;
export const ORDER_INVENTORY_MOVEMENT_TYPE_LIST = ORDER_INVENTORY_MOVEMENT_TYPES;
