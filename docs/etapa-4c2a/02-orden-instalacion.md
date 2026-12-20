# Orden de Instalación y Brechas a Corregir — PCForeverMX (Etapa 4C.2.A)

> **Estado**: Documento de preparación previa. **No ejecutar ninguna migración todavía.**  
> **Principio rector**: No modificar las migraciones existentes sin autorización expresa; ejecutar únicamente siguiendo una secuencia validada tras aprobar las correcciones de brechas para base de datos nueva.

---

## 1. Orden cronológico exacto de las 26 migraciones existentes

El orden obligatorio por marca de tiempo (`YYYYMMDDHHMMSS`) y dependencias internas es:

1. `20260805173142_8622e93d-aa7a-419b-8f6f-e9c5447a3ae5.sql` _(⚠️ contiene 8 productos demo; ver sección 2)_
2. `20260805174324_019b2722-0b2a-438a-8495-8945ba5c2cc3.sql`
3. `20260805174341_e42e6e13-db20-4ac6-90d7-1b1a41e009cc.sql`
4. `20260805175630_ea6dd2a8-2734-45c9-bdda-cfe07d357ca7.sql`
5. `20260805180320_165ca849-40b1-4f0c-9dbf-d24570bee99e.sql`
6. `20260805180404_55f23741-f9f3-4d34-9220-948ff05d82b0.sql`
7. `20260805185246_498d5cb9-2fda-4789-9fd8-40ea01df5b9f.sql`
8. `20260805191256_01d39981-d98f-4c18-ba16-98e0806853b9.sql`
9. `20260805215244_412a6b8b-1db1-4c92-977a-90d56f453205.sql`
10. `20260806001013_a8223aec-cd39-4879-9f21-025f5948f81f.sql`
11. `20260806004219_efc99fbf-c2ea-4977-a1fc-9f73feebc752.sql` _(⚠️ inserta 9 servicios plantilla)_
12. `20260806005625_72957eac-2e6e-4b4d-9a5b-aebfb951f275.sql`
13. `20260806222747_f7a7147a-e30d-4336-8f98-b81d78c34d06.sql`
14. `20260806233205_20a3ff50-0b70-4560-a6d4-8533ec3dd716.sql`
15. `20260806233235_04a25041-f23a-477c-a3cf-009bc73e7833.sql`
16. `20260807000223_ab89c164-7473-47ae-b747-19baabf64638.sql`
17. `20260809200135_c4b8f61c-26b6-4e10-b586-56fdefda6e64.sql`
18. `20260809220046_c7ee63f5-d8b9-460e-b0b8-345c36667cf5.sql`
19. `20260820183437_4eeeeba8-b0bc-4a33-90b7-50be5f5ccc23.sql`
20. `20260821171338_8b0b5bc6-b547-4dc5-9176-797571efaaa9.sql`
21. `20260911003351_95b61e32-9d1a-49e5-8fc6-255abb1783b4.sql`
22. `20260929225606_94ad8773-a4ee-42d3-a97a-5f104f4f5dc9.sql`
23. `20260930002231_fea14402-f42a-48e3-ae2f-63709f469939.sql`
24. `20261204000000_clip_msi_config.sql` _(⚠️ falla si no existe `site_settings.msi_enabled_months`)_
25. `20261205000000_clip_checkout_stage3b.sql` _(⚠️ revoca `USAGE ON SCHEMA private` a `authenticated`)_
26. `20261207000000_etapa4c1_recovery_security.sql` _(⚠️ mantiene revocado `USAGE ON SCHEMA private` a `authenticated`)_

---

## 2. Propuesta de migración puente / esquema complementario antes de instalar en producción (requiere autorización en Etapa 4C.2.B)

Debido a que una base de datos completamente nueva de Supabase no hereda cambios históricos realizados fuera de `supabase/migrations/`, **en Etapa 4C.2.B** se recomienda crear (con autorización) dos bloques SQL complementarios en orden controlado sin alterar la lógica comercial:

### Bloque Pre-24 (antes de ejecutar `20261204000000_clip_msi_config.sql`)

1. Crear los 3 buckets en `storage.buckets` (`imagenes-productos`, `videos-productos`, `fichas-tecnicas`) con `public = false` (las imágenes y videos se sirven por `/api/public/img/$name` y `/api/public/video/$name` con validación estricta, y las fichas técnicas son solo admin).
2. Agregar las columnas faltantes que espera el código y la migración `24`:
   - `public.site_settings.msi_enabled_months integer[] NOT NULL DEFAULT ARRAY[3, 6, 9, 12, 18]::integer[]` _(para que la migración `24` amplíe idempotente a 24 MSI sin fallar)_.
   - `public.products.free_shipping boolean NOT NULL DEFAULT false`.
   - `public.pricing_settings.{usd_exchange_rate numeric(10,4), exchange_rate_updated_at timestamptz}`.
   - `public.product_pricing.{cost_currency text NOT NULL DEFAULT 'MXN', cost_amount numeric(12,2), exchange_rate numeric(10,4), add_iva boolean NOT NULL DEFAULT false, margin_manual boolean NOT NULL DEFAULT false, price_manual boolean NOT NULL DEFAULT false, supplier_url text}`.
3. Crear tabla `public.assembly_quotes` con RLS exclusivo de administrador (`private.has_role(auth.uid(), 'admin')`), permisos para `authenticated, service_role` y trigger `update_updated_at_column()`.
4. Crear las 5 funciones de precios/tipo de cambio y los triggers automáticos esperados por el código (`category_margins_for`, `cost_in_mxn`, `round_catalog_price`, `recalc_product_sale_price`, `set_daily_usd_exchange_rate`, y trigger de recálculo automático al cambiar costo o costo cero).

### Bloque Post-26 (inmediatamente después de `20261207000000_etapa4c1_recovery_security.sql`)

1. **Restaurar evaluación RLS para administradores**:
   - `GRANT USAGE ON SCHEMA private TO authenticated;` (manteniendo `REVOKE ALL` sobre las 6 tablas dentro de `private.*` y `REVOKE EXECUTE` sobre `private.assert_service_role_caller()`, dejando `EXECUTE` únicamente en `private.has_role(uuid, public.app_role)` para `authenticated, service_role`).
2. **Permisos de escritura en `site_settings` para admins autenticados**:
   - `GRANT INSERT, UPDATE ON public.site_settings TO authenticated;` (controlado estrictamente por las políticas RLS `private.has_role(auth.uid(), 'admin')`).
3. **Limpieza de datos demo de la migración 01 (para garantizar tienda nueva vacía de productos)**:
   - Decidir con autorización en Etapa 4C.2.B entre:
     - _(Opción A — recomendada para historial limpio)_: ejecutar la migración `01` completa en orden y luego ejecutar un bloque controlado que elimine los 8 productos demo insertados por la migración `01` (`DELETE FROM public.products WHERE slug IN (...)`) antes de abrir la tienda, evaluando también si conservar o vaciar categorías/marcas base y los 9 servicios de plantilla.
     - _(Opción B)_: crear una migración inicial consolidada/filtrada sin el bloque `INSERT INTO public.products` (conservando idéntica estructura y nombres). La Opción A es preferible si se desea trazabilidad 1:1 con los 26 archivos originales sin editarlos.

---

## 3. Dependencias entre módulos funcionales de PCForeverMX

| Funcionalidad                                                                                     | Estado en las 26 migraciones                | Dependencias / Pendientes                                                                                        |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Catálogo base (`products`, `categories`, `brands`)                                                | Parcialmente completo                       | Falta `products.free_shipping`; migración `01` siembra 8 productos demo.                                         |
| Inventario y reservas (`inventory_mode`, `inventory_reservations`, `order_inventory_allocations`) | **Completo** (Migración `25`)               | Requiere ejecución previa de `01` y `19`.                                                                        |
| Precios, costos privados, tipo de cambio USD y márgenes                                           | Incompleto en migraciones                   | Faltan columnas USD/manuales y 5 RPCs/triggers en `supabase/migrations/`.                                        |
| Cotizador de ensambles (`assembly_quotes`)                                                        | **Falta en migraciones**                    | Tabla y políticas RLS solo existen en `types.ts` y app; faltan en SQL.                                           |
| Configuración tienda y promociones (`site_settings`)                                              | Parcialmente completo                       | Falta columna inicial `msi_enabled_months` (previa a migración `24`) y `GRANT INSERT, UPDATE` a `authenticated`. |
| Servicios técnicos (`services`)                                                                   | **Completo** (Migración `11`)               | Contiene 9 servicios iniciales (definir si se conservan como plantilla).                                         |
| Blog                                                                                              | **No usa base de datos**                    | Contenido estático en `src/lib/blog-data.ts` (no requiere tabla).                                                |
| Usuarios, perfiles y roles (`profiles`, `user_roles`, `private.has_role`)                         | Completo, con bloqueo post-`25`             | Migraciones `25` y `26` revocan `USAGE ON SCHEMA private` a `authenticated`.                                     |
| Pedidos, idempotencia, CLIP v2 y webhooks                                                         | **Completo** (Migraciones `19`, `24`, `25`) | Depende de corregir `site_settings.msi_enabled_months` antes de la `24`.                                         |
| Recuperación segura OTP y rate limiter persistente                                                | **Completo** (Migración `26`)               | Depende de la `25` (`private.assert_service_role_caller()`).                                                     |
| Almacenamiento de imágenes/videos/fichas                                                          | Incompleto en migraciones                   | Políticas creadas en `16`, `17`, `18`, `21`, pero faltan los 3 registros en `storage.buckets`.                   |
