# Configuración del Financiamiento y Formas de Pago — Etapa 4C.4.D

> **Proyecto:** PCForeverMX
> **Fecha:** 2026-12-08
> **Estado:** Implementado en código y paquete SQL canónico (sin ejecutar en base de datos real).

---

## 1. Separación entre configuración pública y privada

| Capa | Tabla / Módulo | Alcance de acceso | Datos que contiene |
|---|---|---|---|
| **Pública (tienda)** | `public.site_settings` + `src/lib/financing-public.ts` | `anon` / `authenticated` (SELECT explícito por columna) | `msi_enabled_months`, `enabled_payment_methods`, `layaway_enabled`, `layaway_info_text`, descuentos informativos de transferencia/mayoreo |
| **Privada (solo admin)** | `public.pricing_settings` + `src/lib/financing.ts` + `src/lib/financing-defaults.server.ts` | Exclusivamente rol `admin` (RLS + `requireSupabaseAuth` + `assertAdmin`) | `payment_fee`, `payment_fixed_fee`, `payment_fee_iva`, `msi_enabled`, `msi_min_amount`, `msi_rates`, `payment_channel_rates`, `financing_tariff_reference`, `financing_tariff_updated_at` |

**Regla de seguridad:** `src/lib/financing-public.ts` no importa ni contiene tasas porcentuales, comisiones fijas, IVA sobre comisión ni valores por defecto privados. Las funciones públicas (`getPublicFinancingOptions` y `listCatalogProducts`) devuelven exclusivamente `{ enabledMonths, minAmount, msiEnabled, status }`.

---

## 2. Parámetros comerciales vigentes (conservados intactos)

Ninguna tasa inicial fue sobrescrita automáticamente:

| Parámetro | Columna SQL | Valor inicial vigente | Rango validado |
|---|---|---|---|
| Comisión base porcentual | `pricing_settings.payment_fee` | `3.60 %` | `0 %` – `50 %` |
| Comisión fija por operación | `pricing_settings.payment_fixed_fee` | `$0.00 MXN` | `$0.00` – `$9,999.99 MXN` |
| IVA sobre comisión | `pricing_settings.payment_fee_iva` | `16.00 %` | `0 %` – `50 %` |
| Activación global de MSI | `pricing_settings.msi_enabled` | `true` | booleano |
| Monto mínimo para MSI | `pricing_settings.msi_min_amount` | `$500.00 MXN` | `$0.00` – `$9,999,999.99 MXN` |
| Sobretasa 3 MSI | `pricing_settings.msi_rates["3"]` | `4.57 %` | `0 %` – `<100 %` (total con IVA `<100 %`) |
| Sobretasa 6 MSI | `pricing_settings.msi_rates["6"]` | `7.57 %` | idem |
| Sobretasa 9 MSI | `pricing_settings.msi_rates["9"]` | `11.07 %` | idem |
| Sobretasa 12 MSI | `pricing_settings.msi_rates["12"]` | `12.77 %` | idem |
| Sobretasa 18 MSI | `pricing_settings.msi_rates["18"]` | `19.27 %` | idem |
| Sobretasa 24 MSI | `pricing_settings.msi_rates["24"]` | `27.17 %` | idem |
| Tarifas diferenciadas opcionales por canal | `pricing_settings.payment_channel_rates` | `{}` (vacío por defecto) | Solo llaves `terminal_fisica` y/o `enlace_manual` |
| Nota / referencia de tarifa | `pricing_settings.financing_tariff_reference` | `NULL` | Hasta 240 caracteres |
| Fecha de última actualización tarifaria | `pricing_settings.financing_tariff_updated_at` | `NULL` (sellado automático en servidor al guardar) | `timestamptz` |

---

## 3. Tarifas diferenciadas opcionales por canal (`payment_channel_rates`)

El sistema permite (de forma **100 % opcional**) definir tarifas distintas para:

1. `terminal_fisica` — Cobro presencial en terminal física.
2. `enlace_manual` — Cobro remoto mediante enlace de pago manual.

Si `payment_channel_rates` está vacío (`{}`) o un campo del canal no se define, el motor hereda automáticamente las tarifas generales (`payment_fee`, `payment_fixed_fee`, `payment_fee_iva`, `msi_rates`). Nunca se asumen tarifas distintas ni se suman comisiones dobles.

---

## 4. Formas de pago autorizadas (`site_settings.enabled_payment_methods`)

Los 8 medios autorizados por el propietario son configurables desde el panel administrativo:

1. `efectivo` — Efectivo en tienda o entrega presencial.
2. `transferencia` — Transferencia bancaria / SPEI.
3. `tarjeta_debito` — Tarjeta de débito en terminal física (1 exhibición).
4. `tarjeta_credito` — Tarjeta de crédito en terminal física (1 exhibición).
5. `msi` — Meses sin intereses (3, 6, 9, 12, 18 y 24 meses configurables).
6. `enlace_pago` — Enlace de pago manual coordinado por WhatsApp.
7. `apartado` — Apartado informativo coordinado por WhatsApp (sin automatización ni reserva de stock).
8. `convenir` — Por convenir con un asesor.

Restricción en base de datos y servidor: siempre debe permanecer al menos 1 forma de pago activa. Al desactivar una forma de pago, deja de mostrarse en ficha de producto y carrito (y al desactivar `msi`, también se desactiva la exposición pública de MSI).
