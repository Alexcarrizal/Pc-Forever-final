# 06 — Pruebas Pendientes en PostgreSQL Real (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A
- **Aviso de transparencia técnica:** Durante la Etapa 4C.4.A **no se ejecutó ninguna migración SQL ni se conectó ninguna instancia real o local de PostgreSQL/Supabase**. Por ello, las pruebas de inventario y concurrencia ejecutadas en esta etapa son **pruebas unitarias, simulación en memoria y verificación estática del SQL**, y **NO sustituyen** la validación empírica sobre PostgreSQL real una vez autorizada la instalación de la base de datos.

---

## 1. Instalación y verificación estructural inicial

1. Ejecutar `docs/etapa-4c3c/04-verificacion-previa.sql` en la nueva instancia Supabase vacía y confirmar estado limpio.
2. Aplicar en orden exacto las 6 migraciones (`20261208000100` a `20261208000600`) verificando que no existan errores ni advertencias de compilación PL/pgSQL.
3. Ejecutar `docs/etapa-4c3c/05-verificacion-posterior.sql` y comprobar:
   - Exactamente 17 tablas en `public` con `rowsecurity = true`.
   - 0 tablas en `private`.
   - 12 RPCs públicos activos (5 de precios + 7 de pedidos manuales).
   - 12 categorías, 12 marcas, 20 grupos de márgenes, 9 servicios, 0 productos, 0 pedidos.
   - Ausencia de las asociaciones obsoletas `tarjetas-de-video` y `gamer`.
4. Ejecutar `supabase gen types typescript` contra la instancia recién instalada y comparar diff contra `src/integrations/supabase/types.ts` para confirmar coincidencia exacta de columnas y firmas RPC.

---

## 2. Pruebas reales de concurrencia y locks (Verificación empírica de M1)

Ejecutar con dos conexiones concurrentes reales (`psql` / sesiones paralelas con JWT de administrador):

1. **Competencia por última unidad (`tracked`, `stock = 1`):**
   - Crear dos pedidos `pending` (Pedido A y Pedido B) solicitando 1 unidad del mismo producto.
   - Ejecutar `confirm_manual_order_payment_atomic` simultáneamente en Sesión 1 y Sesión 2.
   - **Resultado esperado:** Exactamente uno confirma (`paid`, `stock = 0`, 1 movimiento `sale_deduction`) y el otro falla por stock insuficiente con `ROLLBACK` total (`pending`).
2. **Prevención de interbloqueo (deadlock) en orden inverso:**
   - Pedido A contiene `[Producto X, Producto Y]`; Pedido B contiene `[Producto Y, Producto X]`, ambos con stock suficiente.
   - Confirmar A y B en paralelo.
   - **Resultado esperado:** Ningún `ERROR: deadlock detected`; ambos completan limpiamente gracias al bloqueo `ORDER BY p.id ASC FOR UPDATE`.
3. **Doble confirmación simultánea del mismo pedido con mismo `operation_key`:**
   - Lanzar dos llamadas paralelas a `confirm_manual_order_payment_atomic` con el mismo `p_order_id` y mismo `p_operation_key`.
   - **Resultado esperado:** Exactamente 1 descuento de stock; la segunda devuelve `{ ok: true, idempotent: true }`.
4. **Confirmación y cancelación simultáneas del mismo pedido:**
   - Lanzar `confirm_manual_order_payment_atomic` y `cancel_manual_order_atomic` al mismo tiempo sobre un pedido `pending`.
   - **Resultado esperado:** Serialización mediante `FOR UPDATE` sobre `orders`, resultando en un estado final consistente sin stock huérfano ni movimientos duplicados.
5. **Doble creación idempotente:**
   - Lanzar dos llamadas paralelas a `create_manual_order_atomic` con el mismo `p_operation_key`.
   - **Resultado esperado:** Un único registro en `orders` y `order_admin_accounting` gracias a `pg_advisory_xact_lock` y el índice único `creation_operation_key`.

---

## 3. Pruebas reales de rollback atómico e inmutabilidad

1. **Rollback multi-artículo:** Pedido con Producto 1 (`stock = 5`, pide `2`) y Producto 2 (`stock = 1`, pide `3`). Al confirmar pago, verificar que Producto 1 conserva `stock = 5`, el pedido sigue en `pending` y hay `0` filas en `order_inventory_movements`.
2. **Restauración tras cambio de `inventory_mode`:** Confirmar pago de producto `tracked` (`stock: 5 → 3`), cambiar producto a `backorder`, cancelar el pedido `paid` y verificar que `stock` regresa exactamente a `5` mediante `cancellation_restoration` con `reversed_movement_id`.
3. **Bloqueo por producto eliminado:** Confirmar pago de producto `tracked`, eliminar el producto de `products` (si se permite en pruebas), intentar cancelar el pedido `paid` y confirmar que el RPC bloquea la cancelación con error explícito.
4. **Inmutabilidad de auditoría:** Intentar `UPDATE` y `DELETE` directo sobre `order_inventory_movements` y `order_events` y comprobar que el trigger `private.block_immutable_order_audit_mutation()` rechaza ambas operaciones.

---

## 4. Matriz real de RLS y privilegios mínimos

Probar con tres contextos de sesión reales (`anon`, usuario `authenticated` sin rol admin, y usuario `authenticated` con rol `admin`):

1. **`anon`:** Cero lecturas en las 5 tablas de pedidos y rechazo en los 7 RPCs.
2. **Cliente `authenticated` (no admin):**
   - Puede leer únicamente sus propios pedidos en `orders` y `order_items` (`user_id = auth.uid()`).
   - **NO** puede leer pedidos de otros usuarios ni pedidos de invitados (`user_id IS NULL`).
   - **NO** puede leer `order_admin_accounting`, `order_inventory_movements` ni `order_events`.
   - **NO** puede ejecutar `INSERT`, `UPDATE` ni `DELETE` directo en ninguna de las 5 tablas de pedidos.
   - Al invocar cualquiera de los 7 RPCs de pedidos recibe error de autorización desde `private.require_admin_actor()`.
3. **Administrador (`admin`):**
   - Puede leer todas las tablas de pedidos y perfiles.
   - **NO** puede hacer `INSERT`/`UPDATE`/`DELETE` directo desde PostgREST en las 5 tablas de pedidos; sólo muta a través de los 7 RPCs atómicos.
