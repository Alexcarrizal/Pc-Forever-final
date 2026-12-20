/**
 * Utilidades monetarias puras en centavos enteros para rutas públicas y servidor.
 * No importa constantes administrativas ni tasas internas de comisiones.
 */

export const toCents = (v: number) => Math.round(v * 100);
export const fromCents = (c: number) => c / 100;

export const discounted = (price: number, pct: number) =>
  fromCents(Math.round(toCents(price) * (1 - pct / 100)));
