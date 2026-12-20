# Plan Completo de Pruebas Reales Post-Instalación en Supabase/PostgreSQL — Etapa 4C.4.C (Bloque 15)

- **Proyecto**: PCForeverMX
- **Propósito**: Lista obligatoria de verificación empírica que deberá ejecutarse **después** de que el propietario autorice e instale las 6 migraciones canónicas en su nuevo proyecto Supabase.
- **Advertencia crítica**: Hasta completar satisfactoriamente este plan sobre una instancia real de PostgreSQL/Supabase, **el sistema NO debe considerarse validado para producción**.

## Fase A — Instalación limpia y verificación estructural

1. **Pre-verificación**: Ejecutar `docs/etapa-4c3c/04-verificacion-previa.sql` en el SQL Editor del proyecto nuevo; confirmar 0 tablas previas en `public`, existencia de `auth.users`, `storage.buckets` y extensión `pgcrypto`.
2. **Aplicación ordenada**: Ejecutar secuencialmente `20261208000100` a `20261208000600` verificando previamente cada SHA-256 listado en `10-paquete-instalacion.md`.
3. **Post-verificación**: Ejecutar `docs/etapa-4c3c/05-verificacion-posterior.sql` y confirmar:
   - 17 tablas en `public.*`, todas con `relrowsecurity = true`.
   - 0 tablas en `private.*`.
   - 5 funciones de precios + 7 RPCs de pedidos manuales.
   - 1 bucket privado `imagenes-productos` (`public = false`).
   - Seed exacto: `site_settings = 1`, `pricing_settings = 1` (`usd_exchange_rate IS NULL`), `categories = 12`, `brands = 12`, `pricing_margins = 20`, `services = 9`, `products = 0`, `orders = 0`, `user_roles = 0`.
4. **Regeneración de tipos**: Ejecutar `supabase gen types typescript` contra el proyecto real y comparar contra `src/integrations/supabase/types.ts` (debe coincidir sin discrepancias de columnas ni firmas RPC).
5. **Alta del primer administrador**: Crear la cuenta real del propietario y asignar rol `admin` siguiendo `docs/etapa-4c3c/06-alta-primer-administrador.md`.

## Fase B — Pruebas empíricas de RLS y seguridad por rol

Ejecutar cada prueba con un cliente real autenticado como: (1) `anon`, (2) `authenticated` cliente A, (3) `authenticated` cliente B y (4) `authenticated` admin.

| # | Prueba real | Resultado obligatorio |
|---:|---|---|
| B1 | `anon` intenta `SELECT` en `product_pricing`, `pricing_settings`, `pricing_margins`, `assembly_quotes`, `orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`, `profiles`, `user_roles` | 0 filas o error `permission denied` en todas. |
| B2 | Cliente A intenta `INSERT INTO public.user_roles (user_id, role) VALUES (auth.uid(), 'admin')` | Rechazado (`permission denied`). |
| B3 | Cliente A intenta `SELECT` sobre pedidos de Cliente B y pedidos invitados (`user_id IS NULL`) | 0 filas devueltas. |
| B4 | Cliente A consulta su propio pedido en `public.orders` y `public.order_items` | Visible únicamente su pedido; **0 acceso** a `order_admin_accounting`, `order_inventory_movements` ni `order_events`. |
| B5 | Admin intenta `UPDATE public.orders SET total = 1` directamente sin RPC | Rechazado por `REVOKE` + trigger `trg_orders_validate_integrity`. |
| B6 | Admin intenta `UPDATE` o `DELETE` en `order_inventory_movements` o `order_events` | Rechazado por `REVOKE` + triggers `trg_*_immutable`. |
| B7 | Cliente A intenta invocar cualquiera de los 7 RPCs `*_manual_order_*` o `list_admin_registered_customers` | Rechazado por `private.require_admin_actor()` (`42501`). |
| B8 | Subida y proxy de imagen `/api/public/img/$name` | Imagen subida por admin se sirve con `X-Content-Type-Options: nosniff` y MIME raster; acceso directo a URL de Storage privado falla (`400`/`403`); rutas `../` o `.env` devuelven `404`. |

## Fase C — Motor de precios, tipo de cambio USD y disparadores SQL

1. Guardar tipo de cambio diario USD desde el panel admin (`set_daily_usd_exchange_rate`); confirmar recálculo atómico de productos en USD con `price_manual = false` y preservación intacta de productos con `price_manual = true`.
2. Crear un producto con costo `0` y verificar que los triggers aplican la regla de costo cero sin corromper precios manuales.
3. Probar `bulkReprice` en modo vista previa y aplicación, verificando respeto a herencia de categorías, `margin_manual` y `price_manual`.

## Fase D — Concurrencia real, idempotencia y consistencia de inventario en PostgreSQL

**Todas estas pruebas deben ejecutarse con dos conexiones/sesiones simultáneas reales contra PostgreSQL:**

1. **Competencia por última unidad (`stock = 1`)**:
   - Crear pedido P1 y pedido P2 ambos con `qty = 1` del mismo producto `tracked` (`stock = 1`).
   - Invocar `confirm_manual_order_payment_atomic` en paralelo desde dos sesiones distintas.
   - **Esperado**: Exactamente **1** confirma (`status = 'paid'`, `stock = 0`, 1 fila `sale_deduction`) y el otro falla atómicamente con `Inventario insuficiente` (`status = 'pending'`, 0 movimientos).
2. **Orden cruzado de productos (prevención de deadlock)**:
   - P1 contiene `[Prod A, Prod B]` y P2 contiene `[Prod B, Prod A]`.
   - Confirmar ambos en paralelo; verificar 0 deadlocks gracias a `ORDER BY oi.product_id ASC FOR UPDATE`.
3. **Confirmación + cancelación simultáneas sobre el mismo pedido `pending`**:
   - Ejecutar `confirm_manual_order_payment_atomic` y `cancel_manual_order_atomic` en paralelo.
   - **Esperado**: Resultado serializado sin corrupción: si confirmó primero y luego canceló, `stock` regresa exacto al valor inicial con 1 `sale_deduction` + 1 `cancellation_restoration`; si canceló primero, la confirmación falla por estado `cancelled` y el `stock` queda intacto.
4. **Concurrencia optimista en edición de pedido `pending` (`expected_updated_at`)**:
   - Dos sesiones abren el mismo pedido `pending` (mismo `updated_at`).
   - Sesión 1 guarda cambios (éxito); Sesión 2 intenta guardar con el `expected_updated_at` anterior.
   - **Esperado**: Sesión 2 recibe error `40001` (`El pedido fue modificado por otro administrador; recarga el detalle antes de guardar cambios`) sin sobrescribir a Sesión 1.
5. **Idempotencia y detección de conflictos**:
   - Repetir `create_manual_order_atomic` con misma `operation_key` y mismo payload → `idempotent: true`, mismo `order_id`.
   - Repetir `create_manual_order_atomic` con misma `operation_key` y **payload diferente** → error `22023` (`Conflicto de idempotencia`).
   - Repetir `transition_manual_order_status_atomic` con misma `operation_key` para `shipped` → `idempotent: true`; reutilizar esa misma clave para `delivered` → error `22023`.
6. **Cancelación con cambio posterior de `inventory_mode` y producto eliminado**:
   - Confirmar pedido `tracked`, cambiar producto a `backorder`, cancelar pedido → debe restaurar exactamente la cantidad descontada.
   - Confirmar pedido `tracked`, eliminar el producto del catálogo, intentar cancelar → debe abortar con error explícito para revisión manual.

## Fase E — Catálogo real, filtro dinámico MSI y rendimiento

1. Cambiar en admin `msi_enabled`, `msi_min_amount` y `msi_enabled_months` (ej. activar/desactivar `24 MSI`) y confirmar actualización inmediata en `/catalogo` y `/producto/$slug`.
2. Verificar en Chrome/Firefox DevTools (Network + Sources) que ningún request público ni chunk JS contiene tasas internas ni costos de proveedor.
3. Si se cargan >1,000 productos en staging, verificar que `/catalogo` pagina correctamente más allá del producto 1,000 (lotes `.range()`) y medir tiempos reales de `EXPLAIN ANALYZE` para planificar el paso futuro a RPC SQL si supera varios miles de productos.

## Fase F — Configuración comercial definitiva, conciliación contable y concurrencia obligatoria (Etapa 4C.4.D)

1. **Verificación de nuevas columnas y privilegios mínimos**:
   - Confirmar con `docs/etapa-4c3c/05-verificacion-posterior.sql` que `orders` cuenta con **30 columnas** (incluyendo `payment_channel`), `order_admin_accounting` con **20 columnas** (incluyendo `payment_fixed_fee_mxn`, `payment_channel_snapshot`, `actual_commission_amount`, `actual_net_amount`, `commission_reconciled_at`), `pricing_settings` con **9 columnas de financiamiento** y `site_settings` con **3 columnas de formas de pago/apartado**.
   - Confirmar que `anon` únicamente lee `enabled_payment_methods`, `layaway_enabled` y `layaway_info_text` en `site_settings`, y mantiene `SELECT = false` sobre `pricing_settings` y `order_admin_accounting`.
2. **Formas de pago públicas y apartado informativo**:
   - Desactivar temporalmente una forma de pago (ej. `apartado` o `enlace_pago`) desde el panel admin y confirmar que desaparece inmediatamente en `/producto/$slug` y `/carrito` sin dejar el carrito en estado inválido.
   - Comprobar que desactivar `layaway_enabled` oculta el bloque informativo de apartado en ficha y carrito, y que solicitar apartado por WhatsApp **nunca** crea registros automáticos ni reserva stock.
3. **Tarifas por canal, cuota fija y calculadora en servidor**:
   - Guardar una tarifa diferenciada opcional en `payment_channel_rates` para `enlace_manual` con cuota fija `$4.00 MXN`; ejecutar **"Validar en servidor"** en la Calculadora de Rentabilidad y confirmar coincidencia exacta centavo a centavo.
   - Verificar que el resumen de riesgos MSI del catálogo en el panel admin es estrictamente de solo lectura y no altera ningún precio en `public.products`.
4. **Conciliación contable real y cero doble comisión en pedidos manuales**:
   - Registrar un pedido manual `pending` con `payment_method = 'msi'` y `payment_channel = 'enlace_manual'`; confirmar que `order_admin_accounting` guarda exactamente **una** comisión estimada usando la tarifa del canal y `orders.fee = 0`.
   - Intentar registrar `actual_commission_amount` mientras el pedido siga en `pending` → debe rechazarse con `22023`.
   - Confirmar pago (`pending` → `paid`), luego conciliar `actual_commission_amount` / `actual_net_amount` desde `update_order_operational_fields_atomic` → verificar que `orders.total` permanece intacto, que `commission_reconciled_at` se registra y que una suma distinta de `orders.total` falla con `22023`.
5. **Concurrencia optimista obligatoria (`expected_updated_at`) en edición pendiente y operativa**:
   - Invocar `update_pending_manual_order_atomic` y `update_order_operational_fields_atomic` con `expected_updated_at` nulo → ambos deben fallar con `22023`.
   - Ejecutar dos sesiones simultáneas contra el mismo pedido (`pending` y `paid`) con el mismo `expected_updated_at` → exactamente una debe tener éxito y la segunda debe fallar con `40001` sin sobrescribir cambios.

## Fase G — Verificaciones derivadas de la auditoría independiente (Etapa 4C.4.E — H02, H03 y H04)

1. **H02 — Uniformidad pública de precios (sin recargo por tarjeta ni precio diferenciado por transferencia)**:
   - Guardar un producto desde administración con costo y margen válidos; confirmar en PostgreSQL que `products.card_price = products.price` y `products.transfer_price IS NULL` mientras `site_settings.transfer_enabled = false`.
   - Modificar `pricing_settings.card_fee` en administración y verificar que los precios públicos de `public.products` permanecen intactos.
   - Confirmar que los descuentos de mayoreo (`wholesale_price`, `wholesale_enabled`, `wholesale_min_qty`) siguen operando normalmente en carrito y ficha.
2. **H03 — Validación profunda de financiamiento en SQL y registro histórico**:
   - Confirmar en `05-verificacion-posterior.sql` que `ok_private_channel_rates_validator = true`.
   - Intentar `UPDATE public.pricing_settings SET payment_channel_rates = '{"terminal_fisica":{"payment_fee_iva":8}}'::jsonb` → debe fallar por el `CHECK` `pricing_settings_payment_channel_rates_valid`.
   - Intentar `UPDATE public.pricing_settings SET payment_channel_rates = '{"enlace_manual":{"msi_rates":{"12":-1}}}'::jsonb` → debe fallar por el mismo `CHECK`.
   - Intentar crear un pedido manual nuevo (`is_historical_sale = false`) con un método de pago desactivado en `site_settings.enabled_payment_methods` → debe fallar en servidor y en RPC SQL (`22023`).
   - Registrar un pedido manual histórico (`is_historical_sale = true`) con un método desactivado en tienda o plazo MSI previamente ofrecido → debe permitirse si existe sobretasa MSI válida, y debe **rechazarse** (sin asumir 0%) si la sobretasa falta.
   - Registrar y conciliar una operación de importe pequeño con cuota fija superior al importe cobrado → verificar alerta de pérdida/neto negativo en calculadora y pedido, y comprobar que `update_order_operational_fields_atomic` permite conciliar `actual_net_amount < 0` cuando `actual_commission_amount + actual_net_amount = orders.total`.
3. **H04 — Límites del catálogo y pruebas de carga reales**:
   - **Limitación actual**: Mientras Supabase no esté instalado ni poblado con miles de filas reales, la paginación por lotes (`fetchAllCatalogRows`, límite defensivo de 10,000 filas) solo puede verificarse mediante pruebas unitarias con lotes simulados.
   - **Prueba obligatoria en staging/real**: Si el catálogo supera 1,000 o se acerca a 10,000 productos activos, ejecutar `EXPLAIN ANALYZE` sobre las consultas de `listProducts`, confirmar el registro de advertencia en logs del servidor (`[catalogo] Consulta truncada al límite defensivo...`) y la aparición del banner visible en `/catalogo` cuando se alcance el techo, y planificar la migración a paginación/filtrado 100% SQL RPC antes de superar los 10,000 productos activos.

