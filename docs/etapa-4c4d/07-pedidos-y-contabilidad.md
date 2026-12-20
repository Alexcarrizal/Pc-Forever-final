# Etapa 4C.4.D — Pedidos Manuales, Contabilidad Interna y Control de Concurrencia

**Proyecto:** PCForeverMX  
**Bloques cubiertos:** Bloques 12 y 13  
**Estado:** Implementado a nivel de código y SQL canónico (sin ejecución contra base de datos real)

---

## 1. Catálogo ampliado de formas de pago y canal de cobro (`payment_channel`)

Para reflejar con precisión la operación comercial de PCForeverMX sin mezclar formas de pago ni duplicar comisiones:

- **Formas de pago comerciales activas (`ACTIVE_ORDER_PAYMENT_METHODS`):**
  1. `efectivo` — Efectivo en tienda (comisión 0 %).
  2. `transferencia` — Transferencia bancaria SPEI (comisión 0 %).
  3. `tarjeta_debito` — Tarjeta de débito (1 exhibición, comisión aplicable una sola vez).
  4. `tarjeta_credito` — Tarjeta de crédito (1 exhibición, comisión aplicable una sola vez).
  5. `msi` — Meses sin intereses (plazos configurables 3, 6, 9, 12, 18 y 24, comisión aplicable una sola vez).
  6. `enlace_pago` — Enlace de pago manual (1 exhibición, comisión aplicable una sola vez).
  7. `apartado` — Apartado manual acordado (informativo/manual, comisión 0 % salvo cobro con tarjeta/enlace posterior).
  8. `convenir` — Pago por acordar (comisión 0 %).
- **Compatibilidad histórica controlada:** los identificadores `clip` y `clip_msi` permanecen válidos únicamente para lectura/edición de registros históricos heredados en SQL y validación, sin ofrecerse como nuevas opciones de captura en el formulario de creación.
- **Canal de cobro real (`orders.payment_channel`):**
  - Valores permitidos: `mostrador`, `terminal_fisica`, `enlace_manual`, `transferencia_bancaria`, `whatsapp`, `otro`, `convenir`.
  - Se preselecciona automáticamente desde `defaultPaymentChannelForMethod(payment_method)` y puede ser ajustado manualmente por el administrador (por ejemplo, MSI cobrado en `terminal_fisica` vs `enlace_manual`).
  - Se protege en el trigger `validate_order_integrity()` para que no pueda alterarse una vez confirmado el pago (`status <> 'pending'`).

---

## 2. Garantía de cero doble comisión y fórmula aditiva

- Tanto en `calculateAdminOrderFinancials` (`src/lib/orders-admin.shared.ts`) como en `private.compute_order_internal_commission(p_total, p_payment_method, p_msi_months, p_payment_channel)` (`supabase/migrations/20261208000300_manual_orders.sql`), la comisión interna se calcula **una sola vez** por pedido.
- Cuando existen tarifas opcionales configuradas en `pricing_settings.payment_channel_rates` para `terminal_fisica` o `enlace_manual`, se aplican las tasas efectivas del canal seleccionado; de lo contrario se usa la tarifa general vigente (`payment_fee`, `payment_fixed_fee`, `payment_fee_iva`, `msi_rates`).
- Fórmula exacta en dos pasos (redondeo a 2 decimales / centavos enteros):
  1. `subtotal_comision = round(total * (tasa_base + tasa_msi) / 100 + cuota_fija_mxn, 2)`
  2. `iva_comision = round(subtotal_comision * tasa_iva / 100, 2)`
  3. `comision_total = subtotal_comision + iva_comision`
  4. `neto_estimado = max(0, total - comision_total)`
- El cliente **jamás** paga recargos (`orders.fee = 0` en todo momento).

---

## 3. Preservación histórica y conciliación contable real (estimado vs real confirmado)

- Al crear o editar un pedido en estado `pending`, se persiste en `public.order_admin_accounting` la instantánea completa de las tasas usadas:
  - `payment_base_fee_pct`, `payment_additional_msi_pct`, `payment_fixed_fee_mxn`, `payment_fee_iva_pct`, `payment_channel_snapshot`, `internal_commission_pct`, `internal_commission_amount`, `estimated_net_amount`.
- Cambiar posteriormente las tarifas en `pricing_settings` **nunca** altera el historial contable de pedidos ya registrados.
- Una vez que el pedido sale del estado `pending` (`paid`, `shipped`, `delivered` o `cancelled`), el administrador puede registrar la **conciliación real confirmada** desde «Editar guía / notas» en `OrdersPanel.tsx` mediante `update_order_operational_fields_atomic`:
  - `actual_commission_amount`: comisión real cobrada por el proveedor.
  - `actual_net_amount`: importe neto real depositado.
  - `commission_reconciled_at`: marca temporal de conciliación.
- Reglas estrictas validadas en PostgreSQL:
  - Bloqueado mientras el pedido siga en `pending` (`ERRCODE = '22023'`).
  - Ambos valores deben estar entre `0` y `orders.total`.
  - Si el administrador captura sólo uno, el complemento se calcula automáticamente contra `orders.total`.
  - Si captura ambos, la suma debe coincidir con `orders.total` (tolerancia máxima `0.01`).
  - **Nunca** modifica `orders.total`, `orders.subtotal` ni el inventario.

---

## 4. Cancelaciones y no devolución automática de comisiones

- Tanto `buildCancellationPreview` (`src/lib/orders-admin.shared.ts`) como el diálogo de cancelación en `OrdersPanel.tsx` advierten explícitamente que cancelar un pedido:
  - No realiza reembolsos automáticos de dinero ni revierte cargos en pasarelas.
  - No devuelve automáticamente comisiones ya cobradas por proveedores de terminal o enlace manual.
  - Cualquier reembolso o aclaración con el proveedor debe gestionarse manualmente fuera del sistema.

---

## 5. Control de concurrencia optimista obligatorio (`expected_updated_at`) — Bloque 13

Se fortaleció el control de concurrencia optimista para impedir sobrescrituras silenciosas entre dos administradores editando el mismo pedido:

1. **Edición de pedidos pendientes (`update_pending_manual_order_atomic` y `updatePendingManualOrderSchema`):**
   - `expectedUpdatedAt` pasó de ser opcional a **obligatorio** tanto en Zod (`src/lib/orders.shared.ts`) como en PostgreSQL (`supabase/migrations/20261208000300_manual_orders.sql`).
   - Si falta `expected_updated_at`, PostgreSQL rechaza la operación con `ERRCODE = '22023'`.
   - Si el registro ya fue modificado por otra sesión (`v_order.updated_at IS DISTINCT FROM v_expected_updated_at`), PostgreSQL rechaza la operación con `ERRCODE = '40001'` bajo bloqueo `FOR UPDATE`.
2. **Edición de campos operativos y conciliación real (`update_order_operational_fields_atomic` y `updateOrderOperationalFieldsSchema`):**
   - Nuevo parámetro obligatorio `p_expected_updated_at timestamptz` en PostgreSQL y `expectedUpdatedAt` obligatorio en Zod.
   - Mismo contrato de rechazo (`22023` si es nulo, `40001` si hubo modificación concurrente).
3. **Interfaz administrativa (`ManualOrderDialog.tsx` y `OrdersPanel.tsx`):**
   - Ambos formularios exigen `updated_at` vigente del detalle cargado y muestran el mensaje de recarga en caso de conflicto concurrente.
4. **Honestidad de verificación:** La prueba real de concurrencia multi-sesión contra PostgreSQL queda registrada como pendiente obligatoria en `10-pruebas-reales-pendientes.md` hasta que se instale Supabase.
