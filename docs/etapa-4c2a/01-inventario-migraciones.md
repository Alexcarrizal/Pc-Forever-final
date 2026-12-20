# Inventario Completo de Migraciones SQL — PCForeverMX (Etapa 4C.2.A)

> **Alcance**: Auditoría de solo lectura de las **26 migraciones** presentes en `supabase/migrations/`.  
> **Estado**: Ninguna migración ha sido modificada ni ejecutada contra Supabase real.  
> **Hallazgo principal**: Las 26 migraciones pueden servir de base, pero **NO son ejecutables directamente sin correcciones previas en una base de datos nueva**, debido a: (1) columnas, tablas, funciones y buckets faltantes en `supabase/migrations/` que sí utiliza la aplicación (`src/integrations/supabase/types.ts`), (2) un error bloqueante en la migración 24 (`site_settings.msi_enabled_months` no existe aún), (3) datos comerciales/demo sembrados en las migraciones 1 y 11, y (4) pérdida de `GRANT USAGE ON SCHEMA private TO authenticated` en las migraciones 25 y 26.

---

## 1. Resumen ejecutivo de compatibilidad con base de datos nueva

| Aspecto evaluado                                      | Resultado                            | Detalle clave                                                                                                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Total de archivos en `supabase/migrations/`           | **26 archivos**                      | Del `20260805173142` al `20261207000000`.                                                                                                                                                                                      |
| Referencias a `auth.users` o UUIDs de tienda anterior | **Ninguna**                          | Ninguna migración inserta usuarios, perfiles ni UUIDs fijos de la tienda anterior.                                                                                                                                             |
| Productos o datos comerciales sembrados               | **Sí (Bloqueante para BD limpia)**   | Migración 1 inserta **8 productos demo** (y 12 categorías + 12 marcas); Migración 11 inserta **9 servicios**.                                                                                                                  |
| Extensiones requeridas                                | **`pgcrypto` (`gen_random_uuid()`)** | Activa por defecto en esquemas estándar de Supabase (`pgcrypto` / PostgreSQL 13+); ninguna migración ejecuta `CREATE EXTENSION`.                                                                                               |
| Esquema completo vs código fuente                     | **Incompleto (Faltantes críticos)**  | Faltan en migraciones: `site_settings.msi_enabled_months`, `products.free_shipping`, `assembly_quotes`, campos USD/manuales en `pricing_settings` y `product_pricing`, 5 funciones/triggers de precios y 3 buckets de Storage. |
| Permisos y RLS para BD nueva                          | **Requiere ajuste puntual**          | Migraciones 25 y 26 revocan `USAGE ON SCHEMA private` a `authenticated`, bloqueando la evaluación RLS de `private.has_role(...)`; Migración 12 no otorga `INSERT, UPDATE` en `site_settings` a `authenticated`.                |

---

## 2. Inventario detallado de las 26 migraciones (en orden cronológico)

### 1. `20260805173142_8622e93d-aa7a-419b-8f6f-e9c5447a3ae5.sql`

- **Orden**: `01 / 26`
- **Objetivo**: Crear el catálogo base (`categories`, `brands`, `products`), función `update_updated_at_column()` y siembra inicial.
- **Tablas creadas**: `public.categories`, `public.brands`, `public.products`.
- **Funciones RPC / Triggers**: Función `public.update_updated_at_column()`; triggers `update_categories_updated_at`, `update_brands_updated_at`, `update_products_updated_at` (`BEFORE UPDATE`).
- **Índices**: `products_category_idx`, `products_brand_idx`, `products_price_idx` (+ PKs y `UNIQUE(slug)`).
- **Políticas RLS**:
  - `categories`: `"Categorias visibles para todos"` (`FOR SELECT USING (true)`).
  - `brands`: `"Marcas visibles para todos"` (`FOR SELECT USING (true)`).
  - `products`: `"Productos activos visibles para todos"` (`FOR SELECT USING (is_active = true)`).
- **Extensiones / Dependencias**: `gen_random_uuid()` (nativa PG 13+ o `pgcrypto`). Sin dependencias previas.
- **Datos iniciales insertados**: 12 categorías base (`computadoras`..`servicios`), 12 marcas (`hp`..`yeyian`) y **8 productos demo/comerciales completos** (`pc-gamer-forge-rtx4070`, `laptop-asus-rog-strix-g16`, etc.).
- **Conflictos y compatibilidad BD nueva**:
  - **Conflicto comercial**: Inserta 8 productos de demostración/tienda anterior, contrario a iniciar sin productos.
  - Nota: la migración 22 referencia slugs `'accesorios'`, `'monitores'`, `'impresoras'`, `'laptops'`, `'gamer'` que provienen de estas categorías (aunque `'tarjetas-de-video'` y `'gamer'` no coinciden literalmente porque aquí el slug es `'gaming'`).

### 2. `20260805174324_019b2722-0b2a-438a-8495-8945ba5c2cc3.sql`

- **Orden**: `02 / 26`
- **Objetivo**: Crear tabla `public.profiles` y aprovisionamiento automático de perfil al registrarse en `auth.users`.
- **Tablas creadas**: `public.profiles` (`FK auth.users(id) ON DELETE CASCADE`).
- **Funciones / Triggers**: `public.handle_new_user()` (`SECURITY DEFINER`, `SET search_path = public`), trigger `on_auth_user_created` en `auth.users`, trigger `update_profiles_updated_at`.
- **Índices**: PK `profiles(id)`.
- **Políticas RLS**: SELECT, INSERT y UPDATE restringidos a `authenticated` con `auth.uid() = id`.
- **Dependencias**: Migración `01` (`update_updated_at_column()`) y esquema `auth.users` de Supabase.
- **Datos iniciales**: Ninguno.
- **Compatibilidad BD nueva**: Total. Nota: en SQL Editor de Supabase, crear triggers sobre `auth.users` funciona con el rol dueño/postgres del panel web.

### 3. `20260805174341_e42e6e13-db20-4ac6-90d7-1b1a41e009cc.sql`

- **Orden**: `03 / 26`
- **Objetivo**: Endurecer ejecución de funciones internas de trigger.
- **Cambios**: `REVOKE EXECUTE` sobre `public.handle_new_user()` y `public.update_updated_at_column()` para `anon, authenticated, PUBLIC`.
- **Dependencias**: Migraciones `01` y `02`.
- **Compatibilidad BD nueva**: Total.

### 4. `20260805175630_ea6dd2a8-2734-45c9-bdda-cfe07d357ca7.sql`

- **Orden**: `04 / 26`
- **Objetivo**: Sistema de roles (`app_role`, `user_roles`), `has_role()`, tabla `banners` y políticas de administración para catálogo.
- **Tablas/Tipos creados**: `ENUM public.app_role ('admin', 'moderator', 'user')`, `public.user_roles`, `public.banners`.
- **Funciones / Triggers**: `public.has_role(uuid, app_role)` (eliminada luego en migración `06`), trigger `update_banners_updated_at`.
- **Índices**: PKs y `UNIQUE(user_id, role)` en `user_roles`.
- **Políticas RLS**:
  - `user_roles`: usuario lee propios roles; admins CRUD completo.
  - `banners`: activos públicos (`is_active = true`); admins CRUD completo.
  - `products`, `categories`, `brands`: admins `FOR ALL`.
- **Dependencias**: Migración `01` y `auth.users`.
- **Datos iniciales**: Ninguno (sin admins hardcodeados).
- **Compatibilidad BD nueva**: Total.

### 5. `20260805180320_165ca849-40b1-4f0c-9dbf-d24570bee99e.sql`

- **Orden**: `05 / 26`
- **Objetivo**: Revocar `EXECUTE` de `public.has_role` a `authenticated, anon, PUBLIC` y dejarlo solo a `service_role`.
- **Dependencias**: Migración `04`.
- **Compatibilidad BD nueva**: Transitoria; se reemplaza de inmediato en migración `06`.

### 6. `20260805180404_55f23741-f9f3-4d34-9220-948ff05d82b0.sql`

- **Orden**: `06 / 26`
- **Objetivo**: Mover `has_role` al esquema `private` y recrear políticas admin apuntando a `private.has_role(...)`, eliminando `public.has_role`.
- **Esquema/Funciones**: Crea esquema `private`, `GRANT USAGE ON SCHEMA private TO authenticated, service_role`, crea `private.has_role(uuid, app_role)` (`SECURITY DEFINER`, `EXECUTE` para `authenticated, service_role`), recrea 11 políticas en `banners`, `brands`, `categories`, `products`, `user_roles`, ejecuta `DROP FUNCTION public.has_role`.
- **Dependencias**: Migraciones `04` y `05`.
- **Compatibilidad BD nueva / Conflicto futuro**: Compatible aquí, pero las migraciones `25` y `26` revocan `USAGE ON SCHEMA private` a `authenticated`, rompiendo el supuesto de esta migración.

### 7. `20260805185246_498d5cb9-2fda-4789-9fd8-40ea01df5b9f.sql`

- **Orden**: `07 / 26`
- **Objetivo**: Soporte de subcategorías jerárquicas con validación anti-ciclos.
- **Tablas modificadas**: `public.categories` (`ADD COLUMN parent_id uuid REFERENCES categories(id) ON DELETE SET NULL`).
- **Funciones / Triggers**: `public.validate_category_parent()` y trigger `validate_categories_parent`.
- **Índices**: `idx_categories_parent_id`.
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 8. `20260805191256_01d39981-d98f-4c18-ba16-98e0806853b9.sql`

- **Orden**: `08 / 26`
- **Objetivo**: Añadir especificaciones de componentes de PC armada a `public.products`.
- **Columnas**: `motherboard`, `pc_case`, `power_supply`, `operating_system`, `warranty`.
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 9. `20260805215244_412a6b8b-1db1-4c92-977a-90d56f453205.sql`

- **Orden**: `09 / 26`
- **Objetivo**: Hacer opcional `sku` en `public.products` y normalizar cadenas vacías a `NULL`.
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 10. `20260806001013_a8223aec-cd39-4879-9f21-025f5948f81f.sql`

- **Orden**: `10 / 26`
- **Objetivo**: Agregar galería JSONB a `public.products`.
- **Columnas**: `gallery jsonb NOT NULL DEFAULT '[]'::jsonb`.
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 11. `20260806004219_efc99fbf-c2ea-4977-a1fc-9f73feebc752.sql`

- **Orden**: `11 / 26`
- **Objetivo**: Crear tabla `public.services` para servicios técnicos y su catálogo base.
- **Tablas creadas**: `public.services`.
- **Triggers**: `update_services_updated_at`.
- **Políticas RLS**: Activos visibles para todos; CRUD para admins (`private.has_role`).
- **Datos iniciales insertados**: **9 servicios técnicos** con precios referenciales (`Desde $499`, etc.).
- **Dependencias**: Migraciones `01` y `06`.
- **Compatibilidad BD nueva**: Ejecutable técnicamente; debe revisarse con el propietario si desea conservar los 9 servicios plantilla o iniciar vacía.

### 12. `20260806005625_72957eac-2e6e-4b4d-9a5b-aebfb951f275.sql`

- **Orden**: `12 / 26`
- **Objetivo**: Crear tabla singleton `public.site_settings` para modo mantenimiento.
- **Tablas creadas**: `public.site_settings` (`id boolean PRIMARY KEY DEFAULT true CHECK (id)`).
- **Triggers**: `update_site_settings_updated_at`.
- **Políticas RLS**: Lectura pública; admins INSERT/UPDATE (`private.has_role`).
- **Datos iniciales**: `INSERT INTO public.site_settings (id) VALUES (true)`.
- **Conflictos**:
  - Solo concede `GRANT SELECT ON public.site_settings TO authenticated`, **omitiendo `INSERT, UPDATE`** para `authenticated` (requerido por `saveSiteSettings` y `savePricingConfig`).
  - La columna `msi_enabled_months` no se crea aquí ni en migraciones previas a la `24`.

### 13. `20260806222747_f7a7147a-e30d-4336-8f98-b81d78c34d06.sql`

- **Orden**: `13 / 26`
- **Objetivo**: Agregar `graphics_card` y `extras` a `public.products`.
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 14. `20260806233205_20a3ff50-0b70-4560-a6d4-8533ec3dd716.sql`

- **Orden**: `14 / 26`
- **Objetivo**: Restringir `site_settings` a admins y crear vista `public.site_settings_public`.
- **Cambios**: Revoca a `anon`, crea política `"Admins ven configuracion"` y vista `site_settings_public`.
- **Dependencias**: Migraciones `06` y `12`.
- **Compatibilidad BD nueva**: Transitoria (revertida/reemplazada en migración `15`).

### 15. `20260806233235_04a25041-f23a-477c-a3cf-009bc73e7833.sql`

- **Orden**: `15 / 26`
- **Objetivo**: Eliminar vista `site_settings_public` y otorgar `SELECT` por columna sobre `site_settings` a `anon, authenticated`.
- **Dependencias**: Migración `14`.
- **Compatibilidad BD nueva**: Ejecutable; sobrescrita luego por migración `23`.

### 16. `20260807000223_ab89c164-7473-47ae-b747-19baabf64638.sql`

- **Orden**: `16 / 26`
- **Objetivo**: Agregar `datasheet_url` a `products` y políticas RLS en `storage.objects` para el bucket `'fichas-tecnicas'`.
- **Dependencias**: Migraciones `01`, `06` y esquema `storage.objects` de Supabase.
- **Conflictos**: Crea políticas de bucket sin crear la fila del bucket `'fichas-tecnicas'` en `storage.buckets`. La política pública `SELECT` es eliminada luego en migración `17`.

### 17. `20260809200135_c4b8f61c-26b6-4e10-b586-56fdefda6e64.sql`

- **Orden**: `17 / 26`
- **Objetivo**: Restringir lectura de `'fichas-tecnicas'` en `storage.objects` únicamente a administradores.
- **Dependencias**: Migraciones `06` y `16`.
- **Compatibilidad BD nueva**: Total (con bucket creado aparte).

### 18. `20260809220046_c7ee63f5-d8b9-460e-b0b8-345c36667cf5.sql`

- **Orden**: `18 / 26`
- **Objetivo**: Crear política RLS `"Admins manage product images"` (`FOR ALL TO authenticated`) en `storage.objects` para `'imagenes-productos'`.
- **Dependencias**: Migración `06` y `storage.objects`.
- **Conflictos**: No crea el bucket `'imagenes-productos'` en `storage.buckets`. El acceso público de lectura pasa por el endpoint servidor `/api/public/img/$name` (`supabaseAdmin`).

### 19. `20260820183437_4eeeeba8-b0bc-4a33-90b7-50be5f5ccc23.sql`

- **Orden**: `19 / 26`
- **Objetivo**: Crear tabla `public.orders` para pedidos, montos y referencias CLIP.
- **Tablas creadas**: `public.orders` (`user_id REFERENCES auth.users(id) ON DELETE SET NULL`).
- **Índices**: PK, `UNIQUE(order_number)`, `orders_user_id_idx`, `orders_clip_checkout_id_idx`.
- **Triggers**: `update_orders_updated_at`.
- **Políticas RLS**: `"Usuarios ven sus propios pedidos"`, `"Admins ven todos los pedidos"`, `"Admins actualizan pedidos"`.
- **Dependencias**: Migraciones `01`, `06` y `auth.users`.
- **Compatibilidad BD nueva**: Total (endurecida en migraciones `24` y `25`).

### 20. `20260821171338_8b0b5bc6-b547-4dc5-9176-797571efaaa9.sql`

- **Orden**: `20 / 26`
- **Objetivo**: Agregar dimensiones logísticas por producto (`weight_kg`, `length_cm`, `width_cm`, `height_cm`).
- **Dependencias**: Migración `01`.
- **Compatibilidad BD nueva**: Total.

### 21. `20260911003351_95b61e32-9d1a-49e5-8fc6-255abb1783b4.sql`

- **Orden**: `21 / 26`
- **Objetivo**: Agregar `video_url` a `products` y política `"Admins manage product videos"` en `storage.objects` para `'videos-productos'`.
- **Dependencias**: Migraciones `01`, `06` y `storage.objects`.
- **Conflictos**: Política sin cláusula explícita `TO authenticated` (aunque `private.has_role(auth.uid(), 'admin')` devuelve `false` para `anon`); falta creación del bucket `'videos-productos'`.

### 22. `20260929225606_94ad8773-a4ee-42d3-a97a-5f104f4f5dc9.sql`

- **Orden**: `22 / 26`
- **Objetivo**: Crear infraestructura privada de costos/márgenes/comisiones (`pricing_margins`, `product_pricing`, `pricing_settings`) y descuentos comerciales en `products` y `site_settings`.
- **Tablas creadas**: `public.pricing_margins`, `public.product_pricing`, `public.pricing_settings`.
- **Columnas añadidas**: `categories.pricing_margin_id`; `products.{transfer_price, card_price, wholesale_price}`; `site_settings.{transfer_enabled, transfer_discount, wholesale_enabled, wholesale_discount, wholesale_min_qty}`.
- **Triggers**: `update_pricing_margins_updated_at`, `update_product_pricing_updated_at`, `update_pricing_settings_updated_at`.
- **Políticas RLS**: Exclusivas para `authenticated` admin en las 3 tablas privadas.
- **Datos iniciales**: 20 grupos de margen (`Mouse / Teclado`..`Otros`) y singleton `pricing_settings (id=true)`.
- **Conflictos / Faltantes**:
  - No incluye columnas USD/manuales usadas por la app (`pricing_settings.{usd_exchange_rate, exchange_rate_updated_at}` ni `product_pricing.{cost_currency, cost_amount, exchange_rate, add_iva, margin_manual, price_manual, supplier_url}`).
  - No incluye la tabla `public.assembly_quotes` ni las funciones/triggers de precios (`set_daily_usd_exchange_rate`, `recalc_product_sale_price`, `round_catalog_price`, `cost_in_mxn`, `category_margins_for`).

### 23. `20260930002231_fea14402-f42a-48e3-ae2f-63709f469939.sql`

- **Orden**: `23 / 26`
- **Objetivo**: Conceder `GRANT SELECT ON public.site_settings TO anon, authenticated` para que `getSiteSettings` lea también `transfer_*` y `wholesale_*`.
- **Dependencias**: Migraciones `12`, `15` y `22`.
- **Compatibilidad BD nueva**: Total.

### 24. `20261204000000_clip_msi_config.sql`

- **Orden**: `24 / 26`
- **Objetivo**: Configuración dinámica CLIP y 24 MSI en `pricing_settings`, ampliación de `site_settings.msi_enabled_months`, índices únicos parciales e integridad inicial de `orders` (`private.validate_order_integrity()` + `trg_orders_validate_integrity`), y verificación RLS de tablas privadas.
- **Funciones / Triggers**: `private.validate_order_integrity()` y trigger `trg_orders_validate_integrity`.
- **Índices**: `orders_clip_checkout_id_unique_idx`, `orders_clip_payment_id_unique_idx`.
- **Restricciones**: `pricing_settings_clip_*`, `orders_msi_months_valid`, `site_settings_msi_months_valid`.
- **Dependencias**: Migraciones `06`, `12`, `19`, `22`, `23`.
- **Conflictos BLOQUEANTES en BD nueva**:
  1. **Líneas 101–120 (`ALTER TABLE public.site_settings ALTER COLUMN msi_enabled_months ...`)**: La columna `msi_enabled_months` **NO existe** en migraciones 01–23, por lo que esta migración **abortará inmediatamente en una BD nueva** si no se añade antes dicha columna (`integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18, 24]`).
  2. **Línea 826**: Verifica políticas RLS de `'assembly_quotes'`, tabla que no existe en migraciones 01–23 (la consulta contra `pg_policies` no falla por tabla inexistente, pero evidencia que `assembly_quotes` falta en las migraciones).
  3. Nota de evolución: `validate_order_integrity()` y los permisos de `orders` aquí creados son luego reemplazados por versiones endurecidas en la migración `25`.

### 25. `20261205000000_clip_checkout_stage3b.sql`

- **Orden**: `25 / 26`
- **Objetivo**: Infraestructura transaccional de CLIP Checkout v2 (inventario `tracked`/`backorder`/`untracked`, 4 tablas `private.*`, 8 RPCs atómicas exclusivas de `service_role`, trigger `validate_order_integrity()` endurecido y privilegios por columna en `orders`).
- **Tablas creadas**: `private.inventory_reservations`, `private.order_inventory_allocations`, `private.clip_webhook_events`, `private.order_alerts`.
- **Columnas añadidas**: `products.inventory_mode`; 14 columnas en `orders` (`idempotency_key`, `request_fingerprint`, `public_status_token_hash`, `fulfillment_status`, `inventory_deduction_status`, etc.).
- **8 Funciones RPC en `public` (solo `service_role`)**:
  1. `create_clip_order_atomic`
  2. `attach_clip_checkout_atomic`
  3. `release_clip_order_atomic`
  4. `confirm_clip_order_payment_atomic`
  5. `resolve_order_inventory_issue_atomic`
  6. `register_clip_webhook_event_atomic`
  7. `complete_clip_webhook_event_atomic`
  8. `record_order_alert_atomic`
     _(+ auxiliar `private.assert_service_role_caller()`)_.
- **Índices**: `orders_idempotency_key_unique_idx`, `orders_clip_checkout_id_unique_idx`, `orders_clip_payment_id_unique_idx`, índices parciales de reservas, webhooks y alertas.
- **Dependencias**: Migraciones `01`, `06`, `19`, `24`.
- **Conflicto CRÍTICO detectado**:
  - **Líneas 41–42**: `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated; GRANT USAGE ON SCHEMA private TO service_role;`. Esto revoca `USAGE ON SCHEMA private` previamente otorgado a `authenticated` en la migración `06`, impidiendo que usuarios `authenticated` evalúen políticas RLS con `private.has_role(auth.uid(), 'admin')`.
  - **Línea 2110**: `GRANT UPDATE (status) ON TABLE public.orders TO authenticated;` funciona correctamente porque la firma de `updateOrderStatus` solo modifica `status`.

### 26. `20261207000000_etapa4c1_recovery_security.sql`

- **Orden**: `26 / 26`
- **Objetivo**: Infraestructura persistente de limitador de tasa y verificación OTP por correo para pedidos de invitados.
- **Tablas creadas**: `private.recovery_rate_limits`, `private.guest_order_verification_challenges` (ambas con `ENABLE ROW LEVEL SECURITY` y sin acceso para `PUBLIC, anon, authenticated`).
- **3 Funciones RPC en `public` (solo `service_role`)**:
  1. `check_recovery_rate_limit_atomic`
  2. `create_guest_order_verification_challenge_atomic`
  3. `verify_guest_order_verification_challenge_atomic`
- **Índices**: `recovery_rate_limits_expires_idx`, `guest_order_challenges_order_created_idx`, `guest_order_challenges_lookup_idx`, `guest_order_challenges_expires_idx`.
- **Dependencias**: Migración `25` (`private.assert_service_role_caller()` y `public.orders`).
- **Conflicto heredado**: Repite `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated; GRANT USAGE ON SCHEMA private TO service_role;` (líneas 32–33), manteniendo bloqueado el acceso `USAGE` al esquema `private` para evaluación RLS de `authenticated` mediante `private.has_role(...)`.

---

## 3. Brechas de esquema detectadas respecto al código actual (`types.ts` y app)

Los siguientes objetos son utilizados en producción por el código de PCForeverMX y están tipados en `src/integrations/supabase/types.ts`, pero **no aparecen en ninguno de los 26 archivos de `supabase/migrations/`**:

| Categoría                       | Objeto faltante en `supabase/migrations/`                                                                                                                                                                                                 | Impacto en base de datos nueva                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Columna bloqueante              | `public.site_settings.msi_enabled_months` (`integer[]`)                                                                                                                                                                                   | **Error fatal** al ejecutar la migración `24` (`20261204000000`).                                |
| Columna catálogo                | `public.products.free_shipping` (`boolean NOT NULL DEFAULT false`)                                                                                                                                                                        | Fallan consultas de catálogo, admin, carrito y checkout (`shipping`).                            |
| Columnas precios                | `public.pricing_settings.{usd_exchange_rate, exchange_rate_updated_at}`                                                                                                                                                                   | Falla panel de tipo de cambio, precios y cotizador de ensambles.                                 |
| Columnas costos                 | `public.product_pricing.{cost_currency, cost_amount, exchange_rate, add_iva, margin_manual, price_manual, supplier_url}`                                                                                                                  | Falla carga/guardado de costos en panel admin y ensambles.                                       |
| Tabla completa                  | `public.assembly_quotes` + políticas RLS admin-only + trigger `updated_at`                                                                                                                                                                | Falla el módulo de cotizaciones de ensamble (`src/lib/assembly.functions.ts`).                   |
| Funciones y triggers precios    | `set_daily_usd_exchange_rate(numeric)`, `recalc_product_sale_price(uuid)`, `round_catalog_price(numeric, numeric, text)`, `cost_in_mxn(numeric, text, numeric, boolean)`, `category_margins_for(uuid)` y triggers de recálculo automático | Falla guardado de tipo de cambio diario y no recalcula precios automáticamente al editar costos. |
| Storage Buckets                 | Filas en `storage.buckets` para `imagenes-productos`, `videos-productos`, `fichas-tecnicas`                                                                                                                                               | Fallan subidas de imágenes, videos o fichas técnicas (`Bucket not found`).                       |
| Privilegio DML admin            | `GRANT INSERT, UPDATE ON public.site_settings TO authenticated`                                                                                                                                                                           | Falla actualización de configuración del sitio y MSI desde panel admin.                          |
| Acceso RLS a `private.has_role` | `GRANT USAGE ON SCHEMA private TO authenticated` (revocado por migraciones `25` y `26`)                                                                                                                                                   | Fallan todas las políticas RLS de administrador que llaman `private.has_role(...)`.              |
