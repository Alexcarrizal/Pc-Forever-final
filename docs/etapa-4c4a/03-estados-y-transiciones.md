# 03 — Estados, Transiciones e Inmutabilidad de Pedidos (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A
- **Fuente normativa de código:** `src/lib/order-state.ts` y `supabase/migrations/20261208000300_manual_orders.sql`

---

## 1. Catálogo oficial de estados

| Estado (`status`) | Etiqueta en UI | Naturaleza | ¿Descontó stock? | ¿Editable comercialmente? |
|---|---|---|---|---|
| `pending` | Pendiente de pago | Inicial | No | **Sí** (cliente, líneas, envío, pago, descuentos, notas) |
| `paid` | Pagado | Confirmado | Sí (para líneas `tracked`) | **No** (sólo campos operativos) |
| `shipped` | Enviado | Logístico | Sí (mantiene deducción) | **No** (sólo campos operativos) |
| `delivered` | Entregado | **Final** | Sí (mantiene deducción) | **No** (sólo campos operativos) |
| `cancelled` | Cancelado | **Final** | No (o restaurado si venía de `paid`) | **No** (sólo notas internas/referencia) |

---

## 2. Matriz oficial de transiciones

| Estado origen | Destinos permitidos | Destinos explícitamente bloqueados | RPC responsable |
|---|---|---|---|
| `pending` | `paid`, `cancelled` | `shipped`, `delivered`, `pending` | `confirm_manual_order_payment_atomic` / `cancel_manual_order_atomic` |
| `paid` | `shipped`, `delivered`, `cancelled` | `pending`, `paid` | `transition_manual_order_status_atomic` / `cancel_manual_order_atomic` |
| `shipped` | `delivered` | `pending`, `paid`, `cancelled`, `shipped` | `transition_manual_order_status_atomic` |
| `delivered` | *(ninguno — estado final)* | Todos | Bloqueado en TS y SQL |
| `cancelled` | *(ninguno — estado final)* | Todos | Bloqueado en TS y SQL |

### Nota sobre `paid → delivered`
Se mantiene habilitada la transición directa `paid → delivered` para compras recogidas en tienda (`recoger_tienda`) o entregas locales directas donde no existe guía de paquetería intermedia.

### Nota sobre `paid → cancelled`
Se habilitó explícitamente `paid → cancelled` únicamente mediante `cancel_manual_order_atomic`, que exige motivo/confirmación administrativa, restaura de forma exacta los movimientos `sale_deduction` vigentes y alerta que no existe reembolso automático.

---

## 3. Reglas de edición e inmutabilidad

1. **Edición completa permitida únicamente en `pending` (`update_pending_manual_order_atomic`):**
   - Mientras el pedido esté en `pending`, el administrador puede abrir el diálogo de edición y modificar artículos, cantidades, descuentos, método de envío, código postal, forma de pago, plazo MSI, datos del cliente y vinculación a cliente registrado.
   - Al guardar, el RPC recalcula totales e importes internos en PostgreSQL, reemplaza `order_items`, actualiza `orders` y `order_admin_accounting`, y registra un evento `updated` en `order_events`.

2. **Inmutabilidad comercial a partir de `paid`:**
   - Una vez confirmado el pago (`paid`, `shipped`, `delivered` o `cancelled`), los artículos, cantidades, precios, descuentos, forma de pago y totales quedan congelados.
   - Cualquier intento de invocar `update_pending_manual_order_atomic` sobre un pedido cuyo estado no sea `pending` es rechazado inmediatamente por PostgreSQL.

3. **Edición controlada de campos operativos (`update_order_operational_fields_atomic`):**
   - Permite actualizar sin alterar totales ni inventario: `shipping_carrier`, `tracking_number`, `payment_reference`, `notes` y `admin_notes`.
   - Cada cambio registra un evento `operational_fields_updated` en `order_events` con el identificador del administrador que realizó el ajuste.

4. **Prohibición de eliminación ordinaria:**
   - No existe botón ni función de servidor para borrar pedidos.
   - RLS no otorga permiso `DELETE` sobre `orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements` ni `order_events`.
   - Adicionalmente, el trigger `private.block_immutable_order_audit_mutation()` bloquea cualquier `UPDATE` o `DELETE` sobre `order_inventory_movements` y `order_events` incluso para roles privilegiados dentro de la aplicación.

---

## 4. Historial de eventos (`public.order_events`)

Cada acción relevante sobre un pedido escribe un registro inmutable en `order_events`:

- `created`: Creación inicial del pedido manual (canal, total, número de líneas).
- `updated`: Modificación de un pedido mientras permanecía en `pending`.
- `payment_confirmed`: Confirmación manual de pago (referencia, conteo de líneas deducidas y sobre pedido).
- `cancelled`: Cancelación desde `pending` o `paid` (motivo, unidades y movimientos restaurados).
- `status_changed`: Avance logístico (`paid → shipped`, `paid → delivered`, `shipped → delivered`).
- `operational_fields_updated`: Actualización de paquetería, guía, referencia o notas.
