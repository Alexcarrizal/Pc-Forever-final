# 02 — Reglas de Inventario y Restauración Exacta (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A
- **Fuente normativa de código:** `supabase/migrations/20261208000300_manual_orders.sql` y `src/lib/orders-admin.shared.ts`

---

## 1. Principio rector

> **Crear un pedido en estado `pending` NUNCA modifica el stock del catálogo.**  
> **El inventario únicamente cambia dentro de la transacción atómica al confirmar manualmente el pago (`pending → paid`) y, cuando corresponde, al cancelar un pedido pagado elegible (`paid → cancelled`).**

Esto protege el inventario contra cotizaciones o apartados informales por WhatsApp que no llegan a pagarse, y evita desfases entre el stock físico real y los pedidos sin cobro confirmado.

---

## 2. Comportamiento al confirmar pago (`confirm_manual_order_payment_atomic`)

Cuando el administrador confirma manualmente el pago de un pedido `pending`, PostgreSQL adquiere bloqueo exclusivo sobre el pedido (`FOR UPDATE`) y sobre todos los productos distintos presentes en las líneas del pedido en orden determinístico (`ORDER BY oi.product_id ASC FOR UPDATE`).

Posteriormente evalúa cada línea de `public.order_items`:

| Tipo de línea | `inventory_mode` actual del producto | Acción sobre `products.stock` | Movimiento en `order_inventory_movements` | Caso de error / bloqueo |
|---|---|---|---|---|
| `product` | `tracked` (stock real) | Descuenta `qty` (`stock_after = stock_before - qty`) | `sale_deduction` con `stock_before` y `stock_after` | Si `stock < qty` o el producto ya no existe, aborta con `EXCEPTION` y ejecuta **rollback atómico total** (no descuenta ningún otro artículo del mismo pedido) |
| `product` | `backorder` (sobre pedido) | **Sin cambio** (nunca genera stock negativo ni cambia `inventory_mode`) | `backorder_sourcing` con `stock_before = stock_after` y `order_items.requires_sourcing = true` | Si el producto fue eliminado antes de confirmar, aborta con rollback |
| `product` | `untracked` (disponibilidad manual) | **Sin cambio** | Ningún movimiento de stock | Si el producto fue eliminado antes de confirmar, aborta con rollback |
| `service` | N/A | **Sin cambio** | Ninguno | N/A |
| `assembly` | N/A | **Sin cambio** (no descuenta componentes automáticamente) | Ninguno | N/A |
| `manual` | N/A | **Sin cambio** | Ninguno | N/A |

### Consolidación de líneas duplicadas del mismo producto

Si un pedido incluye el mismo `product_id` en más de una línea, el RPC valida primero la **suma total requerida por `product_id`** contra el stock bloqueado del producto antes de aplicar cualquier descuento, previniendo sobreventa parcial.

---

## 3. Comportamiento al cancelar (`cancel_manual_order_atomic`)

### 3.1 Cancelación desde `pending` (`pending → cancelled`)
- Como el pedido nunca descontó stock, **no se suma inventario** ni se crean movimientos de restauración.
- El pedido pasa a `cancelled`, se registra `cancelled_at`, `cancelled_by`, `cancellation_reason` (en `order_admin_accounting`) y el evento en `order_events`.

### 3.2 Cancelación desde `paid` (`paid → cancelled`)
- **Fuente única de verdad:** La restauración **nunca** se calcula leyendo el `inventory_mode` actual ni los `order_items` en bruto. Se deriva exclusivamente de los registros `movement_type = 'sale_deduction'` en `public.order_inventory_movements` asociados al pedido que aún no tengan un movimiento inverso (`cancellation_restoration`) apuntando a ellos mediante `reversed_movement_id`.
- **Bloqueo determinístico:** Bloquea los productos implicados en orden `ORDER BY product_id ASC FOR UPDATE`.
- **Cambio posterior de `inventory_mode`:** Si un producto era `tracked` al confirmarse el pago (generó `sale_deduction`), y después el administrador cambió su modo a `backorder` o `untracked`, al cancelar el pedido `paid` **sí se restauran exactamente las unidades deducidas**, porque existió una deducción real registrada.
- **Productos `backorder` o `untracked` al momento del pago:** Como nunca generaron `sale_deduction`, no se les suma ninguna unidad al cancelar.
- **Producto eliminado del catálogo:** Si un producto con `sale_deduction` pendiente de restaurar fue eliminado (`product_id IS NULL` o fila inexistente en `public.products`), la cancelación automática se **bloquea de forma explícita** con un error claro para que el administrador resuelva la discrepancia antes de perder trazabilidad.
- **Doble cancelación / reintentos:** El índice único parcial `order_inventory_movements_reversed_uidx` sobre `reversed_movement_id WHERE reversed_movement_id IS NOT NULL` garantiza a nivel de base de datos que una misma deducción jamás pueda restaurarse dos veces.

### 3.3 Cancelación desde `shipped` o `delivered`
- **Bloqueada por completo** tanto en la máquina de estados (`src/lib/order-state.ts`) como en el RPC de PostgreSQL. Una devolución post-envío requiere manejo administrativo separado y nunca una cancelación automática.

---

## 4. Aviso obligatorio de reembolso manual

PCForeverMX no cuenta con pagos directos ni reembolsos automáticos. Al cancelar un pedido `paid`:
- El diálogo de confirmación muestra un aviso destacado indicando que **cancelar el pedido restaura únicamente el inventario deducido y NO realiza ningún reembolso bancario ni de enlace de pago automáticamente**.
- Cualquier devolución de dinero al cliente debe gestionarse manualmente fuera del sistema y documentarse en las notas/motivo de cancelación.

---

## 5. Vistas previas en la interfaz administrativa

Antes de ejecutar las operaciones críticas, `src/lib/orders-admin.shared.ts` construye resúmenes exactos en pantalla:
- **`buildPaymentConfirmationPreview`**: Muestra por cada artículo si descontará stock (con stock actual → stock resultante), si se marcará para surtido sobre pedido (`backorder`), si no mueve inventario (`untracked`/servicio/ensamble/manual), o si existe **faltante bloqueante** que impide confirmar.
- **`buildCancellationPreview`**: Muestra si el pedido es `pending` (sin impacto en inventario) o `paid`, listando cada movimiento `sale_deduction` elegible a restaurar o alertando si algún producto original fue eliminado del catálogo.
