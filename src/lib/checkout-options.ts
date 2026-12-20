import {
  FINANCING_MSI_MONTHS,
  normalizeMsiEnabledMonths,
  type FinancingMsiMonths,
  type PublicPaymentMethodKey,
} from "@/lib/financing-public";

export type ShippingMethod = "recoger_tienda" | "convenir" | "uber" | "paqueteria";
export type PaymentMethod = PublicPaymentMethodKey;

export const SHIPPING_OPTIONS: { id: ShippingMethod; label: string; hint: string }[] = [
  {
    id: "recoger_tienda",
    label: "Recoger en tienda",
    hint: "Recoge tu compra directamente en PC Forever · Envío gratis ($0.00 MXN)",
  },
  {
    id: "convenir",
    label: "Entrega o envío por acordar",
    hint: "Coordinamos tu entrega por WhatsApp · Costo pendiente de confirmación",
  },
  {
    id: "uber",
    label: "Uber o DiDi",
    hint: "Envío local en zona metropolitana · Sujeto a cotización o envío gratis",
  },
  {
    id: "paqueteria",
    label: "Paquetería",
    hint: "Envío nacional · Requiere código postal (sujeto a cotización o envío gratis)",
  },
];

export const PAYMENT_OPTIONS: { id: PaymentMethod; label: string; hint: string }[] = [
  { id: "convenir", label: "A convenir", hint: "Lo definimos directamente por WhatsApp" },
  {
    id: "efectivo",
    label: "Efectivo",
    hint: "Pago en tienda o entrega presencial, sin recargos",
  },
  {
    id: "transferencia",
    label: "Transferencia bancaria / SPEI",
    hint: "Pago directo por transferencia, sin recargos",
  },
];

/** Plazos MSI soportados por PC Forever (fuente única en `src/lib/financing-public.ts`). */
export const MSI_MONTHS = FINANCING_MSI_MONTHS;
export type MsiMonths = FinancingMsiMonths;

/** Normaliza y ordena los plazos MSI habilitados contra los 6 plazos permitidos (3 a 24 MSI). */
export const normalizeEnabledMsiMonths = normalizeMsiEnabledMonths;
