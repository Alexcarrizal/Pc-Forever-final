# Auditoría Estática de Pedidos Manuales e Inventario — Etapa 4C.4.C (Bloque 6)

- **Proyecto**: PCForeverMX
- **Alcance**: `supabase/migrations/20261208000300_manual_orders.sql`, `src/lib/orders.functions.ts`, `src/lib/orders.shared.ts`, `src/lib/orders-admin.shared.ts`, `src/lib/order-state.ts`, `src/components/admin/ManualOrderDialog.tsx` y `src/components/admin/OrdersSection.tsx`.
- **Nota metodológica obligatoria**: Esta revisión es **estática y de pruebas unitarias/simuladas**. Ninguna prueba de concurrencia real en PostgreSQL ha sido ejecutada todavía; la validación empírica de bloqueos, deadlocks y transacciones queda documentada como obligatoria en `11-plan-pruebas-reales.md`.

## 1. Controles verificados en el diseño transaccional

1. **Separación estricta de datos cliente vs administración**:
   - `public.orders` nunca contiene columnas de comisión interna, importe neto estimado, motivo de descuento ni notas privadas del administrador.
   - Toda la contabilidad interna reside en `public.order_admin_accounting` (RLS exclusiva de administradores).
   - `getMyOrders` selecciona explícitamente `ORDER_CUSTOMER_SAFE_COLUMNS` y filtra por `user_id = context.userId` (redundante sobre RLS).
2. **Inmutabilidad y protección contra escrituras directas**:
   - En la migración `04`, el rol `authenticated` tiene **cero** permisos `INSERT`, `UPDATE` o `DELETE` sobre las 5 tablas de pedidos (`orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`).
   - El trigger `trg_orders_validate_integrity` exige la variable de sesión transaccional `pcforever.in_order_rpc = '1'` (salvo `service_role`/`postgres`), valida transiciones de estado y bloquea alteración de líneas/totales/método de pago una vez que `OLD.status <> 'pending'`.
   - `trg_order_inv_mov_immutable` y `trg_order_events_immutable` bloquean `UPDATE` y `DELETE` sobre el libro de inventario y el historial de eventos.
3. **Orden determinista de bloqueos (`FOR UPDATE`) y consistencia de stock**:
   - `confirm_manual_order_payment_atomic` bloquea primero la fila del pedido (`FOR UPDATE`), agrega cantidades por `product_id`, ordena con `ORDER BY oi.product_id ASC` y adquiere `FOR UPDATE` sobre cada producto antes de descontar.
   - Si cualquier producto `tracked` no tiene stock suficiente, lanza excepción (`P0001`) provocando rollback completo de toda la transacción.
   - Productos `backorder` registran `backorder_noted` con `requires_sourcing = true` y nunca generan stock negativo ni pasan a `tracked`.
   - Productos `untracked`, servicios, ensambles y conceptos manuales nunca alteran `products.stock`.
4. **Cancelación y reversión exacta basada en movimientos**:
   - Cancelar en `pending` no modifica inventario.
   - Cancelar en `paid` recorre únicamente `order_inventory_movements` con `movement_type = 'sale_deduction'` sin reversión previa (`ORDER BY m.product_id ASC NULLS FIRST, m.id ASC`), bloquea los productos con `FOR UPDATE` y restaura exactamente la cantidad descontada incluso si `inventory_mode` cambió después del pago.
   - Si el producto original fue eliminado (`product_id IS NULL` o ausente), la cancelación aborta con error explícito para revisión manual.
   - Cancelar `shipped` o `delivered` está bloqueado en trigger y RPC.
   - Índices únicos parciales (`order_inv_mov_unique_deduction_idx`, `order_inv_mov_unique_restoration_idx`, `order_inv_mov_unique_backorder_idx`, `order_events_order_op_unique_idx`) impiden duplicidades a nivel de motor PostgreSQL.
5. **Prevención de datos bancarios sensibles**:
   - `containsSensitiveCardData` bloquea números PAN válidos por IIN + Luhn y referencias explícitas a CVV/CVC en referencias de pago y notas, permitiendo folios SPEI y referencias legítimas.

## 2. Hallazgos sutiles detectados y corregidos en el Bloque 6

| ID | Severidad | Componente | Problema detectado | Corrección aplicada |
| --- | --- | --- | --- | --- |
| **ORD-01** | Medio | `20261208000300_manual_orders.sql` (`update_pending_manual_order_atomic`) + `orders.shared.ts` + `orders.functions.ts` + `ManualOrderDialog.tsx` | Si dos administradores abrían y editaban simultáneamente el mismo pedido en estado `pending`, el segundo guardado sobrescribía silenciosamente los cambios del primero (*lost update*). | Se agregó control de concurrencia optimista opcional mediante `p_payload ->> 'expected_updated_at'` (conservando 100 % compatible la firma del RPC). Si `v_order.updated_at IS DISTINCT FROM v_expected_updated_at`, PostgreSQL aborta con `ERRCODE = '40001'` pidiendo recargar el detalle. `ManualOrderDialog.tsx` envía `editingOrder.updated_at`. |
| **ORD-02** | Medio | `20261208000300_manual_orders.sql` (`create_manual_order_atomic`) | Al detectar una `creation_operation_key` ya existente, devolvía `idempotent: true` con el pedido previo sin validar si `p_payload` coincidía. Una reutilización accidental de clave con un pedido distinto habría devuelto silenciosamente el pedido equivocado. | Se calcula `v_payload_hash := md5(coalesce(p_payload::text, ''))` (en PostgreSQL `jsonb::text` normaliza claves determinísticamente), se guarda en `order_events.metadata.payload_hash` y se verifica al reintentar: si el hash difiere, se lanza excepción explícita (`ERRCODE = '22023'`). |
| **ORD-03** | Bajo | `20261208000300_manual_orders.sql` (`transition_manual_order_status_atomic`) | La verificación idempotente por `(order_id, operation_key, event_type = 'status_changed')` no comparaba `e.to_status` contra `p_to_status`; reutilizar la misma clave para `delivered` después de `shipped` devolvía `idempotent: true` con estado `shipped`. | Se lee `e.to_status` del evento previo y, si difiere de `p_to_status`, se lanza error explícito de conflicto de idempotencia (`ERRCODE = '22023'`). |

## 3. Riesgos residuales que requieren verificación empírica en PostgreSQL real

- Validación real de contención concurrente bajo dos sesiones simultáneas de PostgreSQL (`confirm_manual_order_payment_atomic` compitiendo por stock = 1, `confirm` + `cancel` concurrentes, y dos `update_pending_manual_order_atomic` con el mismo `expected_updated_at`).
- Comprobación en PostgreSQL real de que `pg_advisory_xact_lock` + `UNIQUE(creation_operation_key)` responden correctamente bajo ráfagas concurrentes de doble clic.
- Verificación de que `orders_number_seq` y las zonas horarias (`timestamptz`) operan sin discrepancia de precisión al reenviar `expected_updated_at` desde PostgREST/Supabase JS.
