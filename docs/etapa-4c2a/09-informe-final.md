# Informe Final — Etapa 4C.2.A: Preparación de la Nueva Base de Datos Supabase de PCForeverMX

- **Fecha**: 2026-12-07
- **Estado de la etapa**: **Completada al 100 % en modo diagnóstico y planificación** (sin ejecutar migraciones ni alterar bases de datos)
- **Base de código auditada**: Cierre de Etapa 4C.1 (176/176 pruebas automatizadas)

---

## 1. Estado actual de la base de código y preparación general

El proyecto PCForeverMX mantiene íntegra la base de código aprobada al cierre de la Etapa 4C.1. Durante la Etapa 4C.2.A **no se modificó código fuente de la aplicación ni archivos en `supabase/migrations/`**, **no se ejecutaron migraciones SQL** y **no se conectó ni modificó ninguna base de datos real**.

Toda la lógica de aplicación (catálogo, carrito, reservas, checkout CLIP v2, recuperación OTP de invitados, limitador de tasa y panel administrativo) está implementada en el repositorio, pero la auditoría integral detectó **brechas críticas entre el esquema esperado por la aplicación (`src/integrations/supabase/types.ts` y funciones del servidor) y las 26 migraciones SQL existentes** que impedirían instalar una base de datos completamente nueva en limpio si se ejecutaran sin correcciones previas.

---

## 2. Inventario resumido de las 26 migraciones existentes

Se auditaron los 26 archivos de `supabase/migrations/` en orden cronológico (`01` a `26`):

- **Migraciones `01` a `18` (`20260805*` – `20260809*`)**: Esquema base (`products`, `categories`, `brands`, `site_settings`, `services`, `profiles`, `user_roles`, esquema `private`, función `private.has_role`), políticas RLS iniciales, vistas seguras y políticas de `storage.objects` para `imagenes-productos`, `videos-productos` y `fichas-tecnicas` (sin crear los registros en `storage.buckets`). La migración `01` incluye además `INSERT` de 12 categorías, 12 marcas y **8 productos demo**. La migración `11` inserta **9 servicios plantilla**.
- **Migraciones `19` a `23` (`20260820*` – `20260930*`)**: Tablas de pedidos (`orders`), auditoría admin (`admin_audit_logs`), ajustes de almacenamiento, `pricing_settings` y `pricing_margins` (20 grupos), y políticas de seguridad en perfiles/pedidos.
- **Migración `24` (`20261204000000_clip_msi_config.sql`)**: Agrega `clip_msi_enabled`, `clip_msi_min_amount`, `clip_msi_rates` a `pricing_settings` y ejecuta `ALTER TABLE public.site_settings ALTER COLUMN msi_enabled_months ...` (bloqueador si la columna no existe antes).
- **Migración `25` (`20261205000000_clip_checkout_stage3b.sql`, 2,208 líneas)**: Agrega soporte completo de CLIP Checkout v2, `inventory_mode`, `inventory_reservations`, `order_inventory_allocations`, tablas `private.*`, 8 RPCs `SECURITY DEFINER`, protección `private.assert_service_role_caller()` y auditoría/webhooks. **Efecto colateral**: ejecuta `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated`.
- **Migración `26` (`20261207000000_etapa4c1_recovery_security.sql`, 481 líneas)**: Agrega `private.rate_limit_buckets`, `private.guest_order_recovery_challenges`, `private.email_delivery_logs`, 4 RPCs de limitador/OTP y mantiene `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated`.

Detalle completo línea por línea en `docs/etapa-4c2a/01-inventario-migraciones.md`.

---

## 3. Orden recomendado de instalación

El orden cronológico estricto de los 26 archivos es `01` a `26`, **pero en una base de datos nueva NO deben ejecutarse de corrido en su estado actual**. La secuencia controlada propuesta para **Etapa 4C.2.B** (cuando se autorice) es:

1. **Migraciones `01` a `23`** en orden cronológico exacto.
2. **Bloque SQL Pre-24 (remediación previa a CLIP MSI)**: crear buckets en `storage.buckets`, añadir `site_settings.msi_enabled_months`, `products.free_shipping`, columnas USD/manuales en `pricing_settings` y `product_pricing`, crear tabla `public.assembly_quotes` con su RLS, y crear las 5 funciones/triggers de cálculo automático de precios.
3. **Migraciones `24`, `25` y `26`** en ese orden exacto.
4. **Bloque SQL Post-26 (cierre de permisos y limpieza)**: restaurar `GRANT USAGE ON SCHEMA private TO authenticated` (manteniendo revocado el acceso a las 6 tablas privadas y a `assert_service_role_caller`), otorgar `GRANT INSERT, UPDATE ON public.site_settings TO authenticated` (bajo RLS admin) y eliminar los 8 productos demo de la migración `01` para arrancar con `0` productos.

Detalle completo en `docs/etapa-4c2a/02-orden-instalacion.md`.

---

## 4. Evaluación de compatibilidad de las 26 migraciones en una base de datos completamente nueva

**Veredicto**: **NO compatibles de forma directa sin remediación previa** (requieren los bloques Pre-24 y Post-26 en Etapa 4C.2.B).

Motivos principales:

1. **Error fatal inmediato en migración `24`**: `site_settings.msi_enabled_months` no se crea en las migraciones `01`–`23`, provocando error PostgreSQL `42703` en `ALTER TABLE`.
2. **Bloqueo de políticas RLS administrativas tras migraciones `25` y `26`**: al revocar `USAGE ON SCHEMA private` al rol `authenticated`, todas las políticas RLS que evalúan `private.has_role(auth.uid(), 'admin')` fallan con `permission denied for schema private` para usuarios autenticados en el panel `/admin`.
3. **Objetos faltantes aplicados fuera de migraciones en la BD anterior**: `assembly_quotes`, `products.free_shipping`, columnas USD/manuales en `pricing_settings` y `product_pricing`, 5 funciones/triggers de precios y los 3 registros en `storage.buckets`.
4. **Permiso faltante en `site_settings`**: `INSERT`/`UPDATE` para `authenticated` (aunque exista la política RLS admin).

---

## 5. Archivos de documentación y planificación creados en Etapa 4C.2.A

Se crearon exactamente 10 archivos en `docs/etapa-4c2a/`:

1. `docs/etapa-4c2a/01-inventario-migraciones.md` — Inventario completo y detallado de las 26 migraciones.
2. `docs/etapa-4c2a/02-orden-instalacion.md` — Orden cronológico exacto, bloques Pre-24/Post-26 y dependencias.
3. `docs/etapa-4c2a/03-variables-entorno.md` — Inventario de variables, compatibilidad `sb_publishable_*`/`sb_secret_*` y separación dev/preview/prod.
4. `docs/etapa-4c2a/04-auditoria-seguridad.md` — Auditoría de seguridad estática y verificaciones SQL en vivo pendientes.
5. `docs/etapa-4c2a/05-guia-supabase-paso-a-paso.md` — Guía de 12 pasos (Dashboard + AI Studio + comparativa Supabase CLI).
6. `docs/etapa-4c2a/06-verificacion-solo-lectura.sql` — Batería de consultas `SELECT` estrictamente de solo lectura (Bloques A–L).
7. `docs/etapa-4c2a/07-estrategia-recuperacion.md` — Estrategia de recuperación segura ante fallos sin resets destructivos automáticos.
8. `docs/etapa-4c2a/08-datos-iniciales.md` — Clasificación A/B/C/D de datos y procedimiento seguro para el primer admin.
9. `docs/etapa-4c2a/09-informe-final.md` — Este informe ejecutivo final.
10. `docs/etapa-4c2a/progress.md` — Bitácora de avance de bloques.

---

## 6. Problemas o inconsistencias detectadas entre migraciones y código

1. **Bloqueador fatal**: `public.site_settings.msi_enabled_months` referenciada en la migración `24` sin haber sido creada previamente.
2. **Regresión de permisos RLS**: `REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated` en migraciones `25` y `26` bloquea `private.has_role(auth.uid(), 'admin')` dentro de políticas RLS para usuarios `authenticated`.
3. **Tabla faltante**: `public.assembly_quotes` existe en `src/integrations/supabase/types.ts` y `src/lib/assembly.functions.ts`, pero en ninguna migración.
4. **Columnas faltantes**: `products.free_shipping`, `pricing_settings.{usd_exchange_rate, exchange_rate_updated_at}` y 7 columnas en `product_pricing` (`cost_currency`, `cost_amount`, `exchange_rate`, `add_iva`, `margin_manual`, `price_manual`, `supplier_url`).
5. **RPCs y triggers faltantes**: `set_daily_usd_exchange_rate`, `recalc_product_sale_price`, `round_catalog_price`, `cost_in_mxn`, `category_margins_for` y triggers de recálculo automático en `product_pricing`.
6. **Buckets faltantes**: `imagenes-productos`, `videos-productos` y `fichas-tecnicas` en `storage.buckets` (`public = false`).
7. **Permiso faltante**: `GRANT INSERT, UPDATE ON public.site_settings TO authenticated`.
8. **Datos demo heredados**: la migración `01` inserta 8 productos demo y la `11` inserta 9 servicios plantilla.

---

## 7. Ajustes necesarios antes de ejecutar la instalación real

Antes de ejecutar cualquier SQL contra el proyecto nuevo de Supabase en Etapa 4C.2.B, se deberá autorizar la creación y validación de:

- Un archivo SQL **Pre-24** que cree los 3 buckets, las columnas faltantes (`msi_enabled_months`, `free_shipping`, USD/manuales), la tabla `assembly_quotes` y las 5 funciones/triggers de precios.
- Un archivo SQL **Post-26** que restaure `GRANT USAGE ON SCHEMA private TO authenticated` (dejando intacto el bloqueo a tablas `private.*` y a `assert_service_role_caller`), añada `GRANT INSERT, UPDATE ON public.site_settings TO authenticated`, y limpie los 8 productos demo de la migración `01` (dejando `0` productos en la nueva tienda).
- Validación de los servicios plantilla de la migración `11` (conservar ajustados o desactivar con `is_active = false`).

---

## 8. Variables de entorno requeridas

- **Públicas (navegador / cliente Supabase)**:
  - `VITE_SUPABASE_URL` (`https://<project-ref>.supabase.co`)
  - `VITE_SUPABASE_ANON_KEY` (únicamente nueva clave opaca **`sb_publishable_...`**; las claves Legacy `eyJ...` son rechazadas)
  - `VITE_CLIP_DIRECT_CHECKOUT_ENABLED=false`
- **Privadas (solo servidor / nunca navegador)**:
  - `SUPABASE_URL`
  - `SUPABASE_ANON_KEY` (`sb_publishable_...`)
  - `SUPABASE_SERVICE_ROLE_KEY` (únicamente nueva clave opaca **`sb_secret_...`**)
  - `ORDER_STATUS_SIGNING_SECRET` (secreto aleatorio independiente de mínimo 32 bytes; obligatorio en producción)
  - `CLIP_DIRECT_CHECKOUT_ENABLED=false`, `CLIP_ENVIRONMENT=sandbox`
  - `EMAIL_PROVIDER=disabled` (`EMAIL_FROM` y `RESEND_API_KEY` vacíos mientras siga desactivado)
  - `APP_PUBLIC_URL`, `CLIP_CHECKOUT_TTL_MINUTES=60`, `TRUST_PROXY=false`, `TRUSTED_PROXY_HOPS=1`, `GUEST_RECOVERY_CODE_TTL_MINUTES=10`, `GUEST_RECOVERY_RESEND_COOLDOWN_SECONDS=60`
  - Variables CLIP (`CLIP_SANDBOX_*`, `CLIP_API_KEY`, `CLIP_SECRET_KEY`, `CLIP_WEBHOOK_SECRET`) permanecen vacías en esta etapa.

Detalle completo en `docs/etapa-4c2a/03-variables-entorno.md`.

---

## 9. Resultados de pruebas y verificaciones de código

- **TypeScript (`npx tsc --noEmit`)**: **0 errores**.
- **Pruebas automatizadas (`bun test`)**: **176 pruebas aprobadas, 0 fallidas** en 24 archivos (`1089 ms`).
- **ESLint funcional (`npx eslint . --rule 'prettier/prettier: off'`)**: **0 errores**, 12 advertencias preexistentes (`react-refresh/only-export-components`).
- **Compilación de producción (`compile_applet` / `vite build`)**: **Exitosa** (client + SSR).
- **Linter completo (`lint_applet` / `npm run lint`)**: reporta los **706 errores preexistentes de `prettier/prettier`** en 73 archivos históricos sin tocar y las 12 advertencias previas (0 errores en la documentación nueva tras formato Prettier y 0 errores de lógica/TS).
- **Auditoría de dependencias (`bun audit`)**: 1 vulnerabilidad moderada preexistente (`esbuild <= 0.24.2` transitiva en la dependencia de desarrollo `drizzle-kit > esbuild@0.18.20`; `vite` utiliza `esbuild@0.25.12` y `0.28.2`).

---

## 10. Riesgos o puntos pendientes antes de pasar a Etapa 4C.2.B

1. **No ejecutar las 26 migraciones en crudo**: fallarán en la migración `24` y romperán RLS admin en las `25`–`26`.
2. **Definición comercial de catálogos iniciales**: confirmar si se conservan las 12 categorías, 12 marcas, 20 grupos de margen y 9 servicios plantilla (y bajo qué estado `is_active`) tras eliminar los 8 productos demo.
3. **Verificación de claves opacas de Supabase**: asegurar que en el proyecto nuevo se copien `sb_publishable_...` y `sb_secret_...` desde _Settings → API Keys_, nunca claves Legacy JWT.
4. **Configuración posterior de Auth**: una vez creada la BD en 4C.2.B, revisar en el panel de Supabase las URLs de redirección permitidas, la expiración de sesiones y la creación segura del primer usuario `admin` desde Dashboard/SQL Editor sin contraseñas predeterminadas.

---

## 11. Instrucciones exactas para el propietario sobre qué preparar en Supabase (sin ejecutar todavía)

Cuando decida avanzar a la siguiente etapa, únicamente debe tener listo en su cuenta de Supabase (sin ejecutar SQL aún):

1. Crear un **proyecto completamente nuevo y vacío** en Supabase (región recomendada cercana a México/US-South, p. ej. `us-east-1` o `us-west-1` según disponibilidad de su organización).
2. Ubicar (sin pegar en el chat) la sección **Settings → API Keys** y verificar que estén habilitadas las nuevas claves opacas **`sb_publishable_...`** y **`sb_secret_...`**, así como la URL `https://<project-ref>.supabase.co`.
3. Definir qué correo utilizará como **primer administrador** del panel `/admin` (se dará de alta de forma segura directamente en _Authentication → Users_ cuando corresponda).
4. Decidir si desea conservar como base editable las 12 categorías, 12 marcas, 20 grupos de márgenes y 9 servicios plantilla, manteniendo **0 productos** al arrancar.

---

## 12. Confirmación explícita de estado intacto y protecciones activas

- Se confirma explícitamente que **no se ejecutó ninguna migración SQL** ni se modificó ninguna base de datos real.
- Se confirma explícitamente que **no se importaron productos, clientes, pedidos ni usuarios de la tienda anterior**.
- Se confirma que los archivos originales en `supabase/migrations/` permanecen **100 % intactos**.
- Se confirma que en `.env.example` y en el código fuente permanecen activos los bloqueos de seguridad:
  - `CLIP_DIRECT_CHECKOUT_ENABLED=false`
  - `VITE_CLIP_DIRECT_CHECKOUT_ENABLED=false`
  - `CLIP_ENVIRONMENT=sandbox`
  - `EMAIL_PROVIDER=disabled`

---

## 13. Veredicto de preparación para Etapa 4C.2.B

**LISTO PARA SOLICITAR AUTORIZACIÓN DE ETAPA 4C.2.B** _(con remediación previa obligatoria)_.

La documentación, el mapa completo de dependencias, el inventario de brechas, la guía de 12 pasos, la batería de verificación de solo lectura y el plan de recuperación segura están completos. En la Etapa 4C.2.B el primer paso autorizado deberá ser generar y revisar los scripts complementarios **Pre-24** y **Post-26** antes de aplicar la instalación controlada en el nuevo proyecto Supabase.
