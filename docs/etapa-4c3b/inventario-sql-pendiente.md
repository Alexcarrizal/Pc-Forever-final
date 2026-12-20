# Inventario SQL Pendiente para la Etapa 4C.3.C (PCForeverMX)

> **Estado en la Etapa 4C.3.B:** Documentación exclusivamente de inventario. **No se ejecutó ningún script SQL, no se modificaron las 26 migraciones originales en `supabase/migrations/`, ni `supabase/pcforevermx_schema.sql`, ni `docs/etapa-4c2b1/`, ni `src/integrations/supabase/types.ts`, ni ninguna base de datos real.**

Este documento sirve como especificación exacta de entrada para la **Etapa 4C.3.C**, cuyo objetivo será construir el paquete SQL limpio para la nueva base de datos Supabase de PCForeverMX (sin infraestructura de pagos directos CLIP, sin OTP de invitados y sin datos de demostración) y regenerar `src/integrations/supabase/types.ts`.

---

## 1. Objetos SQL exclusivos de pagos directos CLIP y recuperación OTP (A ELIMINAR / OMITIR en esquema limpio 4C.3.C)

### 1.1 Tablas privadas exclusivas (6 tablas en esquema `private`)
1. `private.inventory_reservations` (`20261205000000_clip_checkout_stage3b.sql`) — Reservas transaccionales temporales de checkout directo.
2. `private.order_inventory_allocations` (`20261205000000_clip_checkout_stage3b.sql`) — Desglose de descuentos de stock ligados al webhook CLIP.
3. `private.clip_webhook_events` (`20261205000000_clip_checkout_stage3b.sql`) — Deduplicación y lease de eventos webhook CLIP.
4. `private.order_alerts` (`20261205000000_clip_checkout_stage3b.sql`) — Alertas operativas de sobreventa/conciliación CLIP.
5. `private.recovery_rate_limits` (`20261207000000_etapa4c1_recovery_security.sql`) — Limitador persistente de intentos OTP de invitados.
6. `private.guest_order_verification_challenges` (`20261207000000_etapa4c1_recovery_security.sql`) — Retos OTP / códigos de verificación de correo para pedidos de invitados.

### 1.2 Funciones RPC atómicas y helpers exclusivos (11 funciones)
Desde `20261205000000_clip_checkout_stage3b.sql`:
1. `public.create_clip_order_atomic`
2. `public.attach_clip_checkout_atomic`
3. `public.release_clip_order_atomic`
4. `public.confirm_clip_order_payment_atomic`
5. `public.resolve_order_inventory_issue_atomic`
6. `public.register_clip_webhook_event_atomic`
7. `public.complete_clip_webhook_event_atomic`
8. `public.record_order_alert_atomic`
9. `private.assert_service_role_caller` (revisar en 4C.3.C si se conserva como utilidad general o se retira al quedar sin RPCs consumidoras)

Desde `20261207000000_etapa4c1_recovery_security.sql`:
10. `public.check_recovery_rate_limit_atomic`
11. `public.create_guest_order_verification_challenge_atomic`
12. `public.verify_guest_order_verification_challenge_atomic`

*(Total: 11 RPCs públicos exclusivos + 1 helper interno en `private`.)*

### 1.3 Columnas exclusivas de pagos directos en `public.orders` (17 columnas)
Origen `20260820183437_4eeeeba8-b0bc-4a33-90b7-50be5f5ccc23.sql` (3 columnas):
1. `clip_checkout_id`
2. `clip_payment_id`
3. `clip_payload`

Origen `20261205000000_clip_checkout_stage3b.sql` (14 columnas):
4. `idempotency_key`
5. `request_fingerprint`
6. `public_status_token_hash`
7. `clip_checkout_url`
8. `clip_expires_at`
9. `clip_receipt_no`
10. `clip_installments_applied`
11. `internal_clip_commission_cents`
12. `internal_clip_net_cents`
13. `paid_at` *(evaluar en 4C.3.C si conservar opcionalmente para historial de confirmación manual o retirar)*
14. `stock_deducted_at`
15. `inventory_alert`
16. `fulfillment_status`
17. `inventory_deduction_status`

### 1.4 Índices exclusivos de pagos directos y OTP (15 índices)
En `public.orders`:
- `orders_clip_checkout_id_idx` (`20260820183437`)
- `orders_clip_checkout_id_unique_idx` (`20261204000000` / `20261205000000`)
- `orders_clip_payment_id_unique_idx` (`20261204000000` / `20261205000000`)
- `orders_idempotency_key_unique_idx` (`20261205000000`)

En tablas privadas de `20261205000000`:
- `inventory_reservations_active_product_idx`
- `inventory_reservations_active_order_idx`
- `inventory_reservations_active_expires_idx`
- `order_inventory_allocations_order_idx`
- `clip_webhook_events_checkout_idx`
- `order_alerts_order_idx`
- `order_alerts_unresolved_idx`
- `order_alerts_open_dedupe_unique_idx`

En tablas privadas de `20261207000000`:
- `recovery_rate_limits_expires_idx`
- `guest_order_challenges_order_created_idx`
- `guest_order_challenges_lookup_idx`
- `guest_order_challenges_expires_idx`

### 1.5 Restricciones CHECK y triggers en `public.orders` a depurar en Etapa 4C.3.C
- **Restricción `orders_status_valid`:** Reducir de 11 estados a únicamente los **5 estados generales**: `'pending'`, `'paid'`, `'shipped'`, `'delivered'`, `'cancelled'` (eliminar `'payment_created'`, `'clip_uncertain'`, `'rejected'`, `'clip_error'`, `'failed'`, `'expired'`).
- **Restricciones CHECK exclusivas de CLIP a retirar:**
  - `orders_fulfillment_status_valid`
  - `orders_inventory_deduction_status_valid`
  - `orders_clip_installments_applied_valid`
  - `orders_internal_clip_commission_non_negative`
  - `orders_internal_clip_net_non_negative`
- **Trigger `trg_orders_validate_integrity` y función `private.validate_order_integrity()`:** Simplificar en la Etapa 4C.3.C para validar únicamente montos no negativos, `shipping_method`, `payment_method`, `msi_months` y transiciones manuales válidas entre los 5 estados generales, eliminando validaciones sobre `clip_*`, `fulfillment_status` e `inventory_deduction_status`.

---

## 2. Objetos SQL compartidos y esenciales (CONSERVAR OBLIGATORIAMENTE)

### 2.1 Financiamiento manual, comisiones y MSI
- **En `public.pricing_settings`:**
  - `clip_fee` (`numeric(10,6)`) — Comisión base manual (actualmente `3.600000`).
  - `clip_fee_iva` (`numeric(10,6)`) — IVA sobre comisión (actualmente `16.000000`).
  - `clip_msi_enabled` (`boolean`) — Activación de cálculo informativo de MSI.
  - `clip_msi_min_amount` (`numeric(12,2)`) — Monto mínimo para MSI (actualmente `500.00`).
  - `clip_msi_rates` (`jsonb`) — Sobretasas exactas por plazo (`3`, `6`, `9`, `12`, `18`, `24` MSI).
  - Restricciones CHECK asociadas de rango válido y RLS administrativo (`pricing_settings_admin_all`).
  - *Nota para 4C.3.C:* Evaluar si renombrar estas columnas a nombres neutrales (`financing_*`) de forma coordinada con el código o conservar sus nombres actuales si el propietario decide minimizar cambios de esquema.
- **En `public.site_settings`:**
  - `msi_enabled_months` (`integer[]`, incluyendo soporte de 24 MSI) y `site_settings_msi_months_valid`.
  - `transfer_enabled`, `transfer_discount`, `wholesale_enabled`, `wholesale_discount`, `wholesale_min_qty`.

### 2.2 Productos, inventario y envíos
- **En `public.products`:**
  - `inventory_mode` (`text NOT NULL DEFAULT 'backorder'` con `CHECK (inventory_mode IN ('tracked', 'backorder', 'untracked'))`) — Modelo explícito de disponibilidad usado por el catálogo y el panel administrativo (**CONSERVAR**).
  - `free_shipping` (`boolean`) — Lógica de envío gratuito (**CONSERVAR**).
  - `stock`, `price`, `transfer_price`, `card_price`, `wholesale_price`, `is_active`, triggers de cálculo de precios y costos privados en `public.product_pricing`.

### 2.3 Tabla general `public.orders` (columnas y seguridad a conservar)
- **Columnas generales:** `id`, `order_number`, `user_id`, `customer_name`, `customer_email`, `customer_phone`, `items`, `subtotal`, `fee`, `total`, `shipping_method` (`CHECK` con los 4 métodos: `'recoger_tienda'`, `'convenir'`, `'uber'`, `'paqueteria'`), `shipping_address`, `payment_method` (`'convenir'`, `'transferencia'`, `'efectivo'`, `'clip'`, `'clip_msi'`), `msi_months`, `status`, `notes`, `created_at`, `updated_at`.
- **Índices y triggers generales:** `orders_user_id_idx`, `update_orders_updated_at`.
- **Seguridad RLS y privilegios mínimos:**
  - RLS habilitado en `public.orders`.
  - Políticas: `"Usuarios ven sus propios pedidos"`, `"Admins ven todos los pedidos"`, `"Admins actualizan pedidos"`.
  - Privilegios mínimos para `authenticated`: `SELECT` explícito en columnas generales y `UPDATE (status)` exclusivamente; ningún permiso para `anon`.

### 2.4 Seguridad, roles, precios, cotizador y catálogo general
- `private.has_role`, `public.user_roles`, `public.profiles`, `public.categories`, `public.brands`, `public.pricing_margins`, `public.product_pricing`, `public.assembly_quotes`, `public.assembly_services`, `public.set_daily_usd_exchange_rate`, `public.recalc_product_sale_price`, `public.round_catalog_price`, y triggers de precios/costos.

---

## 3. Entradas pendientes de limpieza en `src/integrations/supabase/types.ts` (Etapa 4C.3.C)

Al regenerar o actualizar `src/integrations/supabase/types.ts` tras aplicar el esquema limpio en la Etapa 4C.3.C, deberán retirarse:
- Las 17 columnas exclusivas de CLIP/surtido en `Tables.orders` (`Row`, `Insert`, `Update`).
- Las 11 firmas RPC exclusivas en `Functions`:
  - `attach_clip_checkout_atomic`
  - `check_recovery_rate_limit_atomic`
  - `complete_clip_webhook_event_atomic`
  - `confirm_clip_order_payment_atomic`
  - `create_clip_order_atomic`
  - `create_guest_order_verification_challenge_atomic`
  - `record_order_alert_atomic`
  - `register_clip_webhook_event_atomic`
  - `release_clip_order_atomic`
  - `resolve_order_inventory_issue_atomic`
  - `verify_guest_order_verification_challenge_atomic`
- Mantener coherentes las firmas de `pricing_settings`, `site_settings`, `products.inventory_mode`, `recalc_product_sale_price`, `round_catalog_price`, `set_daily_usd_exchange_rate` y demás tablas/funciones generales.

---

## 4. Configuración inicial autorizada para la nueva base de datos Supabase (Referencia para Etapa 4C.3.C)

Conforme a las decisiones previas del propietario:
- **Conservar en semilla inicial:** 12 categorías base, 12 marcas base, 20 grupos de márgenes, 9 servicios plantilla de ensamble y configuraciones estructurales (financiamiento manual, MSI, comisiones, redondeo, tipo de cambio base y ajustes de sitio).
- **Excluir completamente de la semilla inicial:** los 8 productos de demostración y cualquier otro producto ficticio, clientes de demostración, pedidos de demostración, ventas de demostración y usuarios/datos comerciales de la tienda anterior. El catálogo iniciará con **0 productos**.
