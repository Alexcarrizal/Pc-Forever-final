import { z } from "zod";

export const dailyExchangeRateSchema = z.object({
  rate: z.number()
    .positive("El tipo de cambio debe ser mayor a cero")
    .max(1000, "El tipo de cambio no puede superar 1000")
    .refine((rate) => Math.abs(rate * 10000 - Math.round(rate * 10000)) < 0.000001, "Usa máximo cuatro decimales"),
});