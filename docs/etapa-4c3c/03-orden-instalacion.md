# Orden de Instalación y Verificación de Integridad — PCForeverMX (Etapa 4C.3.C)

> **IMPORTANTE:** Durante la Etapa 4C.3.C **no se ha ejecutado ningún script SQL** ni se ha modificado ninguna base de datos real o local. Este documento define el paquete canónico preparado para cuando el propietario autorice expresamente la instalación en su nuevo proyecto Supabase.

## 1. Justificación de la estructura modular (6 migraciones canónicas)

Se optó por **6 migraciones modulares ordenadas por timestamp** dentro de `supabase/migrations/` (en lugar de un único archivo monolítico o de encadenar parches sobre 26 archivos históricos) por las siguientes razones técnicas:

1. **Compatibilidad nativa con Supabase CLI y SQL Editor:** Cada archivo usa prefijo temporal válido (`20261208000100` a `20261208000600`) y es atómico (`BEGIN; ... COMMIT;`).
2. **Separación clara de responsabilidades y diagnóstico preciso:** Auth/catálogo (`01`), motor de precios/cotizaciones (`02`), pedidos generales (`03`), RLS/privilegios mínimos (`04`), Storage privado (`05`) y datos iniciales autorizados (`06`). Si ocurriera cualquier error en una fase, se identifica de inmediato sin afectar el resto.
3. **Cero dependencias ocultas ni parches retroactivos:** Las columnas `site_settings.msi_enabled_months` (con 24 MSI), `products.free_shipping`, `products.inventory_mode`, `pricing_settings.usd_exchange_rate`, `assembly_quotes` y las 5 columnas renombradas de financiamiento se crean limpiamente desde el primer momento.
4. **Aislamiento total del archivo histórico:** Las 26 migraciones originales y `pcforevermx_schema.sql` fueron movidas intactas a `docs/archive/`, eliminando cualquier riesgo de que Supabase CLI ejecute accidentalmente infraestructura retirada de CLIP, OTP, Resend o productos demo.

---

## 2. Orden estricto de ejecución (para cuando se autorice instalar)

| Paso | Archivo | Modo | Propósito |
|---:|---|---|---|
| 0 | `docs/etapa-4c3c/04-verificacion-previa.sql` | Solo lectura (`SELECT`) | Confirmar que el proyecto nuevo en Supabase está vacío y cumple prerrequisitos (`pgcrypto`, `auth.users`, `storage.buckets`). |
| 1 | `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | Transacción `BEGIN..COMMIT` | Extensión `pgcrypto`, esquema `private`, enum `app_role`, `user_roles`, `profiles`, `categories`, `brands`, `products`, `banners`, `services`, `site_settings` (incluyendo formas de pago públicas y apartado informativo) y triggers base. |
| 2 | `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | Transacción `BEGIN..COMMIT` | `pricing_margins`, `pricing_settings` (tasas de financiamiento, cuota fija, tarifas opcionales por canal y metadatos de referencia), `product_pricing`, `assembly_quotes` + secuencia, las 5 funciones de precios y sus triggers sin recursividad. |
| 3 | `supabase/migrations/20261208000300_manual_orders.sql` | Transacción `BEGIN..COMMIT` | Secuencia `orders_number_seq`, `orders` (30 cols con `payment_channel`), `order_items` (19 cols), `order_admin_accounting` (20 cols con conciliación real), `order_inventory_movements` (16 cols, inmutable), `order_events` (10 cols, inmutable), triggers de integridad y 7 RPCs transaccionales con bloqueo determinista (`FOR UPDATE`) y concurrencia optimista obligatoria (`expected_updated_at`). |
| 4 | `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | Transacción `BEGIN..COMMIT` | RLS en las 17 tablas `public.*`, separación estricta de roles, `REVOKE ALL` + privilegios mínimos por tabla/columna/función (cero escrituras directas sobre tablas de pedidos) y `ALTER DEFAULT PRIVILEGES`. |
| 5 | `supabase/migrations/20261208000500_storage_product_images.sql` | Transacción `BEGIN..COMMIT` | Creación del único bucket privado `imagenes-productos` (`public = false`) y políticas RLS de administrador en `storage.objects`. |
| 6 | `supabase/migrations/20261208000600_authorized_initial_seed.sql` | Transacción `BEGIN..COMMIT` | Seed idempotente (`ON CONFLICT DO NOTHING`): singletons, 12 categorías (sin cláusulas obsoletas), 12 marcas, 20 márgenes, 9 servicios y **0 productos**. |
| 7 | `docs/etapa-4c3c/05-verificacion-posterior.sql` | Solo lectura (`SELECT`) | Validar 17 tablas, 7 RPCs de pedidos, 5 funciones de precios, RLS, privilegios mínimos, Storage, ausencia total de CLIP/OTP y conteos exactos iniciales. |

---

## 3. Hashes SHA-256 de verificación de integridad

Verificar estos hashes antes de ejecutar cada archivo en Supabase (actualizados en Etapa 4C.4.E tras corregir precios diferenciados heredados H02 y endurecer la validación profunda de financiamiento y ventas históricas H03):

| Archivo | SHA-256 |
|---|---|
| `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | `3ec3e07d34d4cd01a9d9bc82d8b3c92f7c8f99c966d0b32a71fef830553055f8` |
| `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | `4c9a0344a4d9f8beafdf8d08a616e827bc19271f5698100ab87cedf856b20bb2` |
| `supabase/migrations/20261208000300_manual_orders.sql` | `a2ec5f8081f2fa3534ea3ad708e90d92323b50528a8eb77e6a1295d882f8472b` |
| `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | `9024f6a6b3640bfa01ce664dae9e83ce6356b7fb5600a0a2e1cc7d6e5508dd9a` |
| `supabase/migrations/20261208000500_storage_product_images.sql` | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` |
| `supabase/migrations/20261208000600_authorized_initial_seed.sql` | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` |
| `docs/etapa-4c3c/04-verificacion-previa.sql` | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` |
| `docs/etapa-4c3c/05-verificacion-posterior.sql` | `4df542a7ba03e29a5e6f2478e8272fa6a0ef846d125287b9f91868cf6002c550` |

---

## 4. Ubicación del archivo histórico (NO ejecutable)

- `docs/archive/supabase-migrations-legacy-26/` — 26 archivos originales preservados sin alteraciones.
- `docs/archive/pcforevermx_schema_legacy.sql` — esquema alterno anterior preservado sin alteraciones.
- `docs/archive/README.md` — advertencia operativa explícita.

---

## 5. Paso posterior recomendado tras instalar en Supabase real

Una vez que la nueva base de datos exista y las 6 migraciones estén aplicadas y verificadas con `05-verificacion-posterior.sql`, se deberá ejecutar `supabase gen types typescript` contra el proyecto real y comparar la salida contra `src/integrations/supabase/types.ts` (generado estáticamente en esta etapa) para confirmar coincidencia exacta antes de habilitar el entorno productivo.
