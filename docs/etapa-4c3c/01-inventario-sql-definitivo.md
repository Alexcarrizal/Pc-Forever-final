# Inventario SQL Definitivo — PCForeverMX (Etapa 4C.3.C)

> **Alcance:** Clasificación completa (`A / B / C / D / E`) de cada objeto SQL de las 26 migraciones históricas, `pcforevermx_schema.sql` y los scripts complementarios de la Etapa 4C.2.B.1 (`01-pre-24.sql` y `02-post-26.sql`), consolidada en el paquete canónico limpio de 6 migraciones en `supabase/migrations/`.
> **Nota de verificación:** Análisis estático completo contra el código fuente y `src/integrations/supabase/types.ts`. No se ha ejecutado SQL contra ninguna base de datos real o local.

## Leyenda de clasificación

- **A — Conservar intacto:** Objeto esencial del negocio general de PCForeverMX; pasa sin cambios estructurales al paquete canónico.
- **B — Conservar con corrección / rescate:** Objeto general rescatado desde `01-pre-24.sql` / `02-post-26.sql` o endurecido (RLS, `search_path`, CHECKs, privilegios).
- **C — Simplificar / renombrar:** Objeto general compartido al que se le retira nomenclatura o campos exclusivos de pagos directos CLIP (`pricing_settings`, `orders`, `validate_order_integrity`).
- **D — Eliminar definitivamente del paquete activo:** Objeto exclusivo de pagos directos CLIP, OTP de invitados, Resend, buckets excluidos o productos demo; archivado fuera de `supabase/migrations/`.
- **E — Compatibilidad documentada sin infraestructura activa:** Categoría histórica de la Etapa 4C.3.C; los dos elementos pasivos previos (`products.datasheet_url` y `/api/public/video/$name`) fueron eliminados definitivamente en la Etapa 4C.4.0.

---

## 1. Extensiones, esquemas y tipos

| Objeto | Tipo | Clasificación | Migración canónica | Notas |
|---|---|---|---|---|
| `pgcrypto` | Extensión | **A** | `01` | Requerida por `gen_random_uuid()`. |
| `public` | Esquema | **A** | `01` | Contiene las 17 tablas activas, 5 funciones de precios y 7 RPCs transaccionales de pedidos manuales (actualizado en Etapa 4C.4.A). |
| `private` | Esquema | **B** | `01`, `04` | **0 tablas** (las 6 tablas CLIP/OTP fueron eliminadas). Aloja solo funciones internas de RLS, precios e integridad de pedidos. |
| `public.app_role` | Enum | **A** | `01` | Valores: `'admin'`, `'moderator'`, `'user'`. |

---

## 2. Tablas (17 activas en `public`, 0 en `private` — actualizado en Etapa 4C.4.A)

| Tabla | Esquema | Columnas | Clasificación | Migración canónica | Estado / Detalle |
|---|---|---:|---|---|---|
| `categories` | `public` | 8 | **B** | `01`, `02`, `04`, `06` | Incluye `parent_id` y `pricing_margin_id` (FK a `pricing_margins`). |
| `brands` | `public` | 5 | **A** | `01`, `04`, `06` | Catálogo público de marcas. |
| `products` | `public` | 39 | **B** | `01`, `02`, `04` | Incluye `free_shipping`, `inventory_mode` (`tracked`/`backorder`/`untracked`, default `'backorder'`), `sku` nullable, `transfer_price`, `card_price`, `wholesale_price`, `gallery`, `video_url`, dimensiones y CHECKs rescatados de `01-pre-24.sql`. La columna sin uso `datasheet_url` fue eliminada en Etapa 4C.4.0. |
| `banners` | `public` | 12 | **A** | `01`, `04` | Banners promocionales del sitio. |
| `services` | `public` | 9 | **A** | `01`, `04`, `06` | Catálogo de servicios técnicos. |
| `site_settings` | `public` | 11 | **B** | `01`, `04`, `06` | Singleton (`id = true`). Incluye `msi_enabled_months` con soporte para **24 MSI** (`ARRAY[3,6,9,12,18,24]`) y permisos explícitos por columna. |
| `profiles` | `public` | 5 | **A** | `01`, `04` | Perfil de usuario autenticado sincronizado vía `handle_new_user()`. |
| `user_roles` | `public` | 4 | **A** | `01`, `04` | Roles RBAC (`admin`, `moderator`, `user`). |
| `orders` | `public` | 29 | **B** | `03`, `04` | **Ampliada en 4C.4.A:** conserva 5 estados (`pending`, `paid`, `shipped`, `delivered`, `cancelled`), correo opcional, teléfono obligatorio, origen de venta, envío pendiente vs gratis, CP 5 dígitos, referencias, paquetería/guía y referencia de pago; 0 columnas de pagos directos CLIP. |
| `order_items` | `public` | 19 | **B** | `03`, `04` | **Nueva (4C.4.A):** copia histórica normalizada de líneas (`product`, `service`, `assembly`, `manual`) con snapshot de precio, SKU y modo de inventario. |
| `order_admin_accounting` | `public` | 15 | **B** | `03`, `04` | **Nueva (4C.4.A):** estrictamente solo-admin; aísla comisiones internas, neto estimado, motivo de descuento, notas internas, clave de operación de creación y actores. |
| `order_inventory_movements` | `public` | 16 | **B** | `03`, `04` | **Nueva (4C.4.A):** libro inmutable append-only de descuentos (`sale_deduction`), restauraciones (`cancellation_restoration`) y registros sobre pedido (`backorder_noted`) con índices únicos parciales. |
| `order_events` | `public` | 10 | **B** | `03`, `04` | **Nueva (4C.4.A):** bitácora inmutable append-only de creación, edición, confirmación de pago, transiciones y cancelaciones. |
| `pricing_margins` | `public` | 7 | **B** | `02`, `04`, `06` | Privada (solo admin). 20 grupos de márgenes iniciales + CHECKs. |
| `pricing_settings` | `public` | 16 | **C** | `02`, `04`, `06` | Privada singleton (solo admin). 5 columnas de financiamiento renombradas: `payment_fee`, `payment_fee_iva`, `msi_enabled`, `msi_min_amount`, `msi_rates`. Incluye `usd_exchange_rate` (inicia `NULL`) y `exchange_rate_updated_at`. |
| `product_pricing` | `public` | 15 | **B** | `02`, `04` | Privada (solo admin). Costos de proveedor, moneda `MXN`/`USD`, IVA, banderas manuales y `supplier_url`. |
| `assembly_quotes` | `public` | 15 | **B** | `02`, `04` | Privada (solo admin). Rescatada de `01-pre-24.sql` junto con la secuencia `assembly_quotes_folio_seq`. |
| `inventory_reservations` | `private` | — | **D** | *Eliminada* | Exclusiva de checkout directo CLIP (mig. 25). |
| `order_inventory_allocations` | `private` | — | **D** | *Eliminada* | Exclusiva de checkout directo CLIP (mig. 25). |
| `clip_webhook_events` | `private` | — | **D** | *Eliminada* | Exclusiva de webhooks CLIP (mig. 25). |
| `order_alerts` | `private` | — | **D** | *Eliminada* | Exclusiva de alertas de pagos directos CLIP (mig. 25). |
| `recovery_rate_limits` | `private` | — | **D** | *Eliminada* | Exclusiva de limitador OTP/recuperación (mig. 26). |
| `guest_order_verification_challenges` | `private` | — | **D** | *Eliminada* | Exclusiva de verificación OTP de invitados (mig. 26). |

> **Evolución consolidada (4C.3.C → 4C.4.A):** Tras retirar las 6 tablas privadas CLIP/OTP en 4C.3.C (13 tablas `public.*`) e incorporar en 4C.4.A las 4 tablas específicas de pedidos manuales, inventario transaccional y auditoría (`order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`), el paquete canónico queda con **17 tablas `public.*`**, **0 tablas `private.*`**, **5 funciones públicas de precios** y **7 RPCs transaccionales de pedidos manuales**.

---

## 3. Funciones y RPCs

### Conservadas / Rescatadas (`public` — 15 funciones; 5 de precios + 7 RPCs de pedidos + 3 de trigger)
| Función | Esquema | Clasificación | Propósito |
|---|---|---|---|
| `cost_in_mxn(numeric, text, numeric, boolean)` | `public` | **B** | Conversión exacta a MXN en centavos enteros con IVA opcional (16%). |
| `round_catalog_price(numeric, numeric, text)` | `public` | **B** | Cálculo de precio de venta y redondeo (`none`, `peso`, `five`, `ten`, `99`, `00`). |
| `category_margins_for(uuid)` | `public` | **B** | Resolución jerárquica de márgenes hasta 4 niveles (`Otros` / 30% respaldo). |
| `recalc_product_sale_price(uuid)` | `public` | **B** | RPC protegido (admin/service) que recalcula precio derivado de un producto. |
| `set_daily_usd_exchange_rate(numeric)` | `public` | **B** | RPC invocado por la app para actualizar tipo de cambio diario USD/MXN y costos USD atómicamente. |
| `list_admin_registered_customers()` | `public` | **B** | RPC admin para listar clientes registrados verificados (`auth.users` + `profiles`). |
| `create_manual_order_atomic(jsonb, text)` | `public` | **B** | Crea pedido manual en `pending` con idempotencia por `operation_key` sin descontar stock. |
| `update_pending_manual_order_atomic(uuid, jsonb)` | `public` | **B** | Edita datos, artículos e importes únicamente mientras el pedido está en `pending`. |
| `confirm_manual_order_payment_atomic(uuid, text, text, text)` | `public` | **B** | Confirma pago (`pending -> paid`) con bloqueo `FOR UPDATE` por `product_id ASC`, descuento atómico de stock `tracked` y registro de `backorder`. |
| `cancel_manual_order_atomic(uuid, text, text)` | `public` | **B** | Cancela pedidos `pending` o `paid`, restaurando únicamente movimientos `sale_deduction` sin reembolso automático. |
| `transition_manual_order_status_atomic(uuid, text, text, text, text, text)` | `public` | **B** | Transiciona `paid -> shipped|delivered` y `shipped -> delivered` con registro en `order_events`. |
| `update_order_operational_fields_atomic(uuid, text, text, text, text, text)` | `public` | **B** | Actualiza guía, paquetería, referencia y notas sin alterar importes ni inventario. |
| `update_updated_at_column()` | `public` | **A** | Trigger común de marca `updated_at`. |
| `handle_new_user()` | `public` | **A** | `SECURITY DEFINER`, `SET search_path = public, pg_temp`; crea fila en `public.profiles`. |
| `validate_category_parent()` | `public` | **A** | Trigger anti-ciclos en jerarquía de `public.categories`. |

### Conservadas / Simplificadas (`private` — 17 funciones internas, 0 tablas)
| Función | Clasificación | Propósito |
|---|---|---|
| `private.has_role(uuid, public.app_role)` | **A** | `SECURITY DEFINER`, `SET search_path = public, pg_temp`; base de todas las políticas RLS admin. |
| `private.is_admin_or_service()` | **B** | Verificador interno para funciones de precios. |
| `private.is_valid_payment_channel_rates(jsonb, numeric, numeric, jsonb)` | **B** | Validador puro `IMMUTABLE` (Etapa 4C.4.E) para el `CHECK` de `pricing_settings.payment_channel_rates`: valida canales permitidos, rechaza IVA por canal y verifica totales con IVA `< 100%`. |
| `private.sync_product_pricing(uuid, boolean)` | **B** | Motor atómico de sincronización de precios con guarda anti-recursividad `pcforever.in_pricing_sync`. Mantiene precio público uniforme (`card_price = price`, `transfer_price = NULL` con `transfer_enabled = false`). |
| `private.before_product_pricing_normalize()` | **B** | Normalización de costos MXN/USD/IVA y costo 0 antes de escribir en `product_pricing`. |
| `private.after_product_pricing_recalc()` | **B** | Recalcula precios derivados al cambiar costo/margen en `product_pricing`. |
| `private.before_products_price_guard()` | **B** | Protege regla de costo 0, impide recargos heredados en `card_price` y mantiene `transfer_price = NULL` cuando `transfer_enabled = false`. |
| `private.after_products_sync()` | **B** | Sincroniza precios al cambiar `price` o `category_id` en `products`. |
| `private.after_pricing_settings_sync()` | **B** | Propaga cambios de tipo de cambio USD, redondeo, `min_margin` o `wholesale_mode` (sin propagar recargos por `card_fee`). |
| `private.after_pricing_margins_sync()` | **B** | Propaga cambios en grupos de márgenes a productos sin margen manual. |
| `private.after_categories_margin_sync()` | **B** | Propaga cambios de asignación de margen o padre en `categories`. |
| `private.after_site_settings_sync()` | **B** | Propaga cambios de `transfer_enabled`, `transfer_discount` y `wholesale_discount` a productos activos. |
| `private.block_immutable_order_audit_mutation()` | **B** | Bloquea `UPDATE` y `DELETE` sobre `order_inventory_movements` y `order_events`. |
| `private.validate_order_integrity()` | **B** | Exige contexto RPC autorizado, máquina de estados vigente (incluyendo `paid -> cancelled`), inmutabilidad tras confirmación y cuadre exacto de totales. |
| `private.require_admin_actor()` | **B** | Verifica `auth.uid()` + `private.has_role(auth.uid(), 'admin')` dentro de cada RPC de pedidos. |
| `private.compute_order_internal_commission(...)` | **B** | Calcula comisión interna y neto estimado (2 pasos redondeo a centavos) sin fallback silencioso a 0% ante tasas MSI faltantes y sin IVA por canal. |
| `private.validate_and_prepare_order_lines(jsonb)` | **B** | Valida y normaliza líneas de catálogo, servicio, ensamble y manual en centavos enteros. |

### Eliminadas definitivamente (**D** — 12 funciones)
- Las 8 RPCs de checkout/webhooks CLIP de mig. 25, las 3 RPCs de OTP/rate-limit de mig. 26 y `private.assert_service_role_caller()` (ver catálogo completo en `02-objetos-eliminados.md`).

---

## 4. Storage (buckets y políticas)

| Bucket | Clasificación | Configuración | Notas |
|---|---|---|---|
| `imagenes-productos` | **B** | `public = false`, 10 MB, MIME de imagen | Único bucket creado (`05`). Servido por `/api/public/img/$name` vía `supabaseAdmin`. |
| `videos-productos` | **D** | *No creado* | Videos se gestionan por enlace externo (`products.video_url`). La ruta obsoleta `/api/public/video/$name` fue eliminada en Etapa 4C.4.0. |
| `fichas-tecnicas` | **D** | *No creado* | Retirado sin uso activo; la columna `products.datasheet_url` también fue eliminada en Etapa 4C.4.0. |

---

## 5. Vistas, secuencias e índices

- **Vistas (`public.Views`):** 0.
- **Secuencias:** `public.assembly_quotes_folio_seq` (**B**), `public.orders_number_seq` (**B**).
- **Índices activos:** `user_roles_user_id_idx`, `idx_categories_parent_id`, `products_category_idx`, `products_brand_idx`, `products_price_idx`, `product_pricing_currency_idx`, `assembly_quotes_total_created_idx`, `orders_user_id_idx`, `orders_status_idx`, `orders_sales_channel_idx`, `orders_payment_method_idx`, `orders_shipping_method_idx`, `orders_created_at_idx`, `order_items_order_id_idx`, `order_items_product_id_idx`, `order_inv_mov_order_id_idx`, `order_inv_mov_product_id_idx`, `order_inv_mov_unique_deduction_idx`, `order_inv_mov_unique_restoration_idx`, `order_inv_mov_unique_backorder_idx`, `order_events_order_id_idx`, `order_events_order_op_unique_idx` (además de PKs y `UNIQUE`s).
- **Índices eliminados (D):** `orders_clip_checkout_id_idx`, `orders_clip_checkout_id_unique_idx`, `orders_clip_payment_id_unique_idx`, `orders_idempotency_key_unique_idx`, `orders_checkout_attempt_id_unique_idx`, e índices de las 6 tablas privadas eliminadas.

---

## 6. Datos iniciales (Seed autorizado — Migración `06`)

- **Conservados (A):** 12 categorías, 12 marcas, 20 grupos de márgenes (+ vínculo inicial de categorías), 9 servicios plantilla, 1 fila singleton `site_settings` (incluyendo 24 MSI), 1 fila singleton `pricing_settings` (`usd_exchange_rate = NULL`, tasas y comisiones comerciales vigentes).
- **Eliminados (D):** 8 productos demo de la migración 01, cualquier cliente, pedido, venta, cotización o usuario previo.
