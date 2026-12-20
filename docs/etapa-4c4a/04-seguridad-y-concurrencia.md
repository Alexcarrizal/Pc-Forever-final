# 04 — Seguridad Transaccional, Concurrencia y Resolución de M1 (Etapa 4C.4.A)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A
- **Hallazgo de auditoría resuelto a nivel de diseño y código:** **M1** (concurrencia, doble descuento, sobreventa por última unidad, interbloqueos y mutación directa sin control transaccional)

---

## 1. Resolución integral del hallazgo M1

Antes de la Etapa 4C.4.A, la actualización de estado de pedidos realizaba una escritura directa `supabase.from("orders").update(...)` desde el servidor sin bloqueo de filas, sin control de inventario, sin idempotencia y sin bitácora inmutable.

En la Etapa 4C.4.A se reemplazó completamente ese flujo por una arquitectura transaccional PostgreSQL con cinco mecanismos coordinados:

### 1.1 Bloqueo exclusivo y orden determinístico anti-deadlock
- `confirm_manual_order_payment_atomic` adquiere `SELECT ... FROM public.orders WHERE id = p_order_id FOR UPDATE` antes de leer el estado.
- A continuación bloquea todas las filas involucradas de `public.products` en orden estrictamente determinístico:
  ```sql
  SELECT p.id, p.name, p.sku, p.stock, p.inventory_mode
  FROM public.products p
  WHERE p.id IN (
    SELECT DISTINCT oi.product_id
    FROM public.order_items oi
    WHERE oi.order_id = p_order_id
      AND oi.item_type = 'product'
      AND oi.product_id IS NOT NULL
  )
  ORDER BY p.id ASC
  FOR UPDATE;
  ```
- `cancel_manual_order_atomic` aplica exactamente el mismo criterio (`FOR UPDATE` sobre `orders` y luego `ORDER BY product_id ASC FOR UPDATE` sobre `products`).
- **Efecto:** Si dos administradores confirman o cancelan simultáneamente pedidos que comparten los mismos productos en distinto orden de captura, ambos procesos adquieren los candados en el mismo orden ascendente de UUID, eliminando la condición clásica de interbloqueo (deadlock).

### 1.2 Idempotencia mediante `operation_key` y candado consultivo
- Toda operación crítica recibe un `operation_key` estable generado por acción del usuario (reutilizado en reintentos de red o doble clic):
  - Creación (`create_manual_order_atomic`): adquiere `pg_advisory_xact_lock(hashtext('manual_order_create:' || p_operation_key))` y verifica el índice único `order_admin_accounting_creation_op_uidx (creation_operation_key)`. Si la clave ya existe, retorna `{ ok: true, idempotent: true, ... }` sin duplicar el pedido.
  - Confirmación de pago (`confirm_manual_order_payment_atomic`): verifica si ya existe el evento `payment_confirmed` con el mismo `(order_id, operation_key)` y además protege los movimientos con el índice único parcial `order_inventory_movements_op_item_uidx (order_id, order_item_id, movement_type, operation_key)`.
  - Cancelación (`cancel_manual_order_atomic`): verifica el evento `cancelled` con el mismo `(order_id, operation_key)` y protege la restauración con el índice único parcial `order_inventory_movements_reversed_uidx (reversed_movement_id) WHERE reversed_movement_id IS NOT NULL`.
  - Transición logística (`transition_manual_order_status_atomic`): verifica idempotencia por `(order_id, event_type, operation_key)`.

### 1.3 Protección contra sobreventa por última unidad
- Si dos pedidos `pending` solicitan la última unidad de un producto `tracked` y ambos intentan confirmarse simultáneamente:
  1. El primer proceso bloquea la fila del producto, verifica `stock (1) >= qty (1)`, descuenta a `0`, registra `sale_deduction` y hace `COMMIT`.
  2. El segundo proceso espera al candado, lee el valor actualizado `stock = 0`, falla la validación `stock < qty`, lanza `EXCEPTION` y ejecuta `ROLLBACK` atómico completo.

### 1.4 Rollback atómico multi-artículo
- Si un pedido contiene 3 productos y el tercero no tiene stock suficiente, toda la transacción del RPC se revierte automáticamente; los productos 1 y 2 mantienen intacto su stock y no se inserta ningún movimiento ni evento parcial.

### 1.5 Eliminación de escrituras directas sobre tablas de pedidos
- En `20261208000400_rls_and_least_privilege.sql`, las 5 tablas de pedidos (`orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`) tienen **cero políticas `INSERT`, `UPDATE` o `DELETE`** para `authenticated` y `anon`.
- En `src/lib/orders.functions.ts`, el 100 % de las escrituras pasan por los RPCs atómicos.

---

## 2. Seguridad de acceso, privilegios mínimos y hardening

1. **Verificación de rol administrador en doble capa:**
   - Capa servidor (TanStack Start): `requireSupabaseAuth` + `await assertAdmin(context)` en las 10 funciones administrativas de `src/lib/orders.functions.ts`.
   - Capa base de datos (PostgreSQL): cada uno de los 7 RPCs `SECURITY DEFINER` ejecuta `private.require_admin_actor()` al inicio (verificando `auth.uid()` y pertenencia en `public.user_roles` con rol `'admin'`), además de fijar `SET search_path = public, private, pg_catalog, pg_temp`.
   - `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated` seguido de `GRANT EXECUTE ... TO authenticated` mínimo únicamente sobre las funciones públicas autorizadas.

2. **Aislamiento de datos sensibles y bundle público:**
   - `public.order_admin_accounting` tiene RLS exclusivo de administradores.
   - `public.orders` y `public.order_items` exigen `user_id IS NOT NULL AND auth.uid() = user_id` para clientes propietarios, impidiendo que un usuario autenticado lea pedidos de invitados (`user_id IS NULL`).
   - `src/lib/orders.shared.ts` no importa `@/lib/financing` ni ninguna constante de comisión; la matemática interna vive aislada en `src/lib/orders-admin.shared.ts`.
   - `getMyOrders` consulta únicamente campos seguros para el cliente.

3. **Prevención de almacenamiento accidental de tarjetas bancarias (PAN / CVV):**
   - `containsSensitiveCardData()` en `src/lib/orders.shared.ts` detecta números de tarjeta bancarios (prefijos IIN de Visa, Mastercard, Amex, Diners, JCB, Discover/Carnet/Maestro de 13–19 dígitos validados por algoritmo de Luhn) y menciones explícitas de `CVV`/`CVC`/`CVV2`/`CID`/`NIP de tarjeta` en referencias de pago y notas, sin generar falsos positivos en folios SPEI legítimos.
   - La interfaz administrativa muestra además un aviso explícito recordando nunca capturar números de tarjeta ni códigos CVV.

4. **Protección de identidad de clientes:**
   - Nunca se crean correos falsos para invitados.
   - Nunca se crean cuentas de autenticación desde el registro de pedidos.
   - Nunca se realiza vinculación automática por coincidencia de correo o teléfono.

5. **Protección CSRF intacta:**
   - No se modificó ni relajó `src/start.ts` ni `src/lib/csrf-config.ts`. Todas las funciones de servidor `/_serverFn/*` conservan la validación CSRF vigente.

---

## 3. Alcance honesto de verificación

- **Verificado automáticamente en esta etapa:** Pruebas unitarias, pruebas de integración simuladas en memoria (doble confirmación, competencia por última unidad, confirm+cancel simultáneos, doble creación, rollback multi-artículo) y pruebas estáticas de coherencia SQL sobre las migraciones.
- **Pendiente de verificación real en PostgreSQL:** La ejecución concurrente real de sesiones simultáneas sobre el motor PostgreSQL/Supabase, el cumplimiento efectivo de RLS bajo JWTs reales y la comprobación empírica de triggers y locks se documentan paso a paso en `docs/etapa-4c4a/06-pruebas-postgresql-pendientes.md` para ejecutarse cuando el propietario autorice la instalación de la base de datos.
