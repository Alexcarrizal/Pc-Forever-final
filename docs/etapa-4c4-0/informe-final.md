# Informe Final — Etapa 4C.4.0: Correcciones, Limpieza Residual y Estabilización de PCForeverMX

- **Proyecto:** PCForeverMX
- **Etapa ejecutada:** 4C.4.0 — Correcciones, limpieza residual y estabilización
- **Estado final:** **COMPLETADA Y VERIFICADA — En espera de autorización expresa del propietario para Etapa 4C.4.A**
- **Fecha de cierre:** 2026-12-08

---

## 1. Resumen ejecutivo

Se completaron los 9 bloques autorizados de la Etapa 4C.4.0 sin ejecutar migraciones SQL, sin modificar ninguna base de datos real, sin alterar precios ni condiciones comerciales, sin modificar dependencias (`package.json` / `bun.lock`) y sin adelantar trabajo de las etapas 4C.4.A, 4C.4.B ni 4C.4.C.

- **Errores de ejecución reportados:** Auditados empíricamente en 10 rutas públicas/privadas, `/_serverFn/*`, proxy de imágenes, `/favicon.png`, proxy nginx y montaje en `<iframe>` cross-origin; **0 errores reproducidos** (documentado honestamente con hipótesis y pasos de diagnóstico si reaparecen).
- **Corrección M2 (`bulkReprice`):** Motor de recálculo masivo reescrito y alineado 1-a-1 con las reglas de negocio y con `private.sync_product_pricing()` en SQL (costo `0`, `price_manual`, `margin_manual`, herencia de categorías de 4 niveles, USD/MXN + IVA 16% y los 6 modos de redondeo).
- **Corrección M3 (`loadConfig` / `getPricingAdmin`):** Eliminado por completo el respaldo silencioso a `DEFAULT_PRICING` ante fallos de lectura; los 6 estados de lectura están diferenciados explícitamente y el panel administrativo bloquea operaciones de guardado/recálculo hasta recuperar la configuración real.
- **Limpieza residual (B1 y B2):** Eliminados definitivamente `/api/public/video/$name` y la columna/campo `datasheet_url` en SQL, `types.ts`, servidor y pruebas de coherencia.
- **Documentación y auditorías (B3, B4, Bloques 8 y 9):** Completados los análisis de categorías iniciales de la migración `06`, variables CSRF, financiamiento manual con tabla comparativa de `$12,000 MXN` y dependencias sin uso con origen exacto de `GHSA-67mh-4wv8-2f99`.
- **Verificación técnica final:** **123 pruebas aprobadas / 0 fallidas en 22 archivos** (+14 pruebas nuevas), **0 errores TypeScript**, **0 errores de código en ESLint** y **compilación de producción exitosa**.

---

## 2. Diagnóstico de los dos errores de ejecución reportados

- **Documento completo:** `docs/etapa-4c4-0/diagnostico-errores.md`
- **Resultado objetivo:** **NO REPRODUCIDOS** en las pruebas controladas del entorno actual.
- **Pruebas ejecutadas:**
  - Navegación automatizada con Chromium headless (CDP) sobre las 10 rutas (`/`, `/catalogo`, `/carrito`, `/servicios`, `/blog`, `/contacto`, `/auth`, `/admin`, `/cuenta`, `/producto/computadora-gamer-prueba`) en `http://localhost:3000`, detrás de nginx en `http://localhost:8080` y embebida en un `<iframe>` cross-origin (`127.0.0.1` → `localhost`).
  - Verificación directa de endpoints `/_serverFn/*` (`getSiteSettings`, `listPublicServices`, `getPublicFinancingOptions`, `getCatalogFilters`, `listProducts`), `/api/public/img/*`, `/favicon.png`, orígenes CSRF y validación de claves Supabase (`sb_publishable_` / `sb_secret_`).
  - **Resultados:** 0 errores de consola, 0 excepciones JS no capturadas, 0 respuestas HTTP `>= 400`, 0 fallos de carga de red.
- **Clasificación y siguientes pasos:** Se clasificaron las 5 posibles familias de origen (A: error real de aplicación, B: CSRF/origen en vista previa, C: fallo temporal de Supabase/red, D: HMR/WebSocket del entorno de vista previa, E: caché o sesión previa del navegador). No se relajó ninguna regla de CSRF ni seguridad. Si el propietario observa nuevamente el aviso en el visor de vista previa, bastará con compartir el texto exacto o captura de consola/red para diagnosticarlo con certeza.

---

## 3. Corrección de recálculo masivo de precios (`M2` — `bulkReprice`)

- **Causa raíz corregida:** `bulkReprice` ignoraba `price_manual`, sobrescribía costos `0` sin forzar precio `$0`, ignoraba `margin_manual` (usando `target_margin` residual), no resolvía herencia de categorías padre (`parent_id`), no convertía costos en `USD` con `usd_exchange_rate` + IVA 16% y no igualaba la lógica de `private.sync_product_pricing()`.
- **Solución implementada:**
  - Nuevo módulo puro compartido `src/lib/pricing-admin.shared.ts` con `normalizeMarginName()`, `resolveCategoryMargin()` (4 niveles con protección contra ciclos, auto-referencias y padres huérfanos) y `computeBulkRepriceChanges()`.
  - `bulkReprice` en `src/lib/pricing.functions.ts` ahora consulta `categories (id, name, parent_id, pricing_margin_id)`, `products (id, name, price, category_id)`, `product_pricing (product_id, cost_price, cost_currency, cost_amount, exchange_rate, add_iva, target_margin, margin_manual, price_manual)` y la tasa diaria `usd_exchange_rate`, verificando `.error` en cada consulta.
  - **Paridad garantizada con SQL (`private.sync_product_pricing`):**
    1. Si el costo del proveedor es `0`, el precio de venta se fuerza a `$0.00` **incluso si `price_manual = true`**.
    2. Si el costo es `> 0` y `price_manual = true`, el precio manual se respeta intacto y no se modifica.
    3. Si `margin_manual = true` y `target_margin` es válido, usa `target_margin`; si `margin_manual = false`, ignora cualquier `target_margin` residual y resuelve el margen por categoría (`pricing_margin_id` → nombre normalizado → padre hasta 4 niveles → `"Otros"` → `30%`).
    4. Calcula costos `MXN` y `USD` (con tasa diaria vigente o tasa de respaldo del producto) e IVA 16% usando `costInMxn()` en centavos exactos, y aplica cualquiera de los 6 modos de redondeo (`none`, `peso`, `five`, `ten`, `99`, `00`) vía `suggestedPrice()`.
    5. Modo `preview` devuelve el listado exacto de cambios sin escribir en BD; modo `apply` actualiza únicamente los productos que realmente cambiaron y valida errores de actualización.

---

## 4. Corrección de carga de configuración de precios (`M3` — `loadConfig` / `getPricingAdmin`)

- **Causa raíz corregida:** Ante errores de conexión, permisos RLS, consultas fallidas o datos inválidos en `pricing_settings` o `site_settings`, `loadConfig` devolvía silenciosamente `DEFAULT_PRICING`, y `getPricingAdmin` ignoraba `cats.error`, poniendo en riesgo la configuración comercial real si el administrador guardaba o recalculaba con valores por defecto falsos.
- **Solución implementada:**
  - `PricingConfigError`, `classifyPricingReadError()`, `parsePricingConfigRows()`, `loadPricingConfigFromClient()` y `loadPricingAdminFromClient()` en `src/lib/pricing-admin.shared.ts`.
  - Distinción explícita de los **6 estados obligatorios**:
    1. Configuración válida.
    2. Fila inexistente (`missing`) en `pricing_settings` o `site_settings`.
    3. Error de conexión o red (`connection`).
    4. Error de permisos / RLS (`permission`: `42501`, `401`, `403`).
    5. Error de consulta SQL (`query`, incluyendo `cats.error` y `margins.error`).
    6. Datos inválidos o corruptos almacenados (`invalid_data`: redondeo inválido, tasas/IVA fuera de rango, `msi_rates` corrupto o suma con IVA `>= 100%`, plazos MSI no soportados).
  - **Interfaz administrativa protegida (`PricingPanel.tsx`, `PricingSection.tsx`, `ProductsPanel.tsx`):**
    - Muestra alerta clara con el mensaje del error y botón **"Reintentar carga"**.
    - Nunca renderiza `DEFAULT_PRICING` como si fuera la configuración real de BD cuando ocurre un fallo.
    - Bloquea guardar configuración, previsualizar/aplicar recálculo masivo y guardar precios de producto mientras la configuración no haya cargado válidamente.
    - Pausa los `useEffect` de recálculo automático en `PricingSection.tsx` si `!data || isError`.

---

## 5. Eliminación de la ruta obsoleta de videos (`B1`)

- **Archivo eliminado:** `src/routes/api/public/video.$name.ts` (referenciaba al bucket inexistente `videos-productos`).
- **Árbol de rutas regenerado:** `src/routeTree.gen.ts` ya no registra `/api/public/video/$name` (`0` coincidencias de `video` en `routeTree.gen.ts`).
- **Videos externos conservados intactos:** `products.video_url`, `src/lib/video-embed.ts` y `src/lib/video-embed.test.ts` (YouTube, TikTok, Facebook, Instagram y Vimeo) permanecen 100% funcionales.
- **Prueba de regresión agregada:** `src/lib/sql-schema-coherence.test.ts` verifica que `src/routes/api/public/video.$name.ts` no exista.

---

## 6. Limpieza de `datasheet_url` (`B2`)

Se eliminó por completo la columna/campo residual sin uso `datasheet_url` en todas las capas:
- `supabase/migrations/20261208000100_core_auth_and_catalog.sql`: eliminada `datasheet_url text,` de `public.products` (la tabla pasa de 40 a **39 columnas**).
- `src/integrations/supabase/types.ts`: eliminada de `products.Row`, `products.Insert` y `products.Update`.
- `src/lib/admin.shared.ts`: eliminada de `AdminProduct` y `productSchema`.
- `src/lib/admin.functions.ts`: eliminada de `PRODUCT_COLUMNS` y simplificado `saveAdminProduct`.
- `docs/etapa-4c3c/05-verificacion-posterior.sql`: agregada validación `ok_0_datasheet_url_column`.
- `docs/etapa-4c3c/01-inventario-sql-definitivo.md`: actualizado conteo de columnas de `products` (`39`) y nota de retiro definitivo en Etapa 4C.4.0.
- `docs/etapa-4c3c/03-orden-instalacion.md`: actualizados los hashes SHA-256 de la migración `01` y `05-verificacion-posterior.sql`.
- `src/lib/sql-schema-coherence.test.ts`: agregadas aserciones verificando ausencia de `datasheet_url` en el paquete SQL canónico y en `types.ts`.

---

## 7. Revisión de categorías iniciales en migración `06` (`B3`)

- **Verificación histórica realizada:** Se inspeccionaron las migraciones legadas en `docs/archive/supabase-migrations-legacy-26/` (`20260805173142_*.sql` y `20260929225606_*.sql`) y la migración canónica `supabase/migrations/20261208000600_authorized_initial_seed.sql`.
- **Hallazgo comercial verificado:**
  - En la migración `06`, el `UPDATE public.categories` intenta vincular `accesorios`, `monitores`, `impresoras`, `laptops` (que **sí** coinciden con los 12 slugs sembrados) junto con `tarjetas-de-video` (`Tarjetas de video`, 15%) y `gamer` (`Accesorios Gamer`, 30%), que **no** están entre los 12 slugs iniciales (eran subcategorías creadas manualmente en la tienda anterior).
  - **No es seguro sustituir automáticamente:**
    1. `componentes` (*"CPU, GPU, RAM, SSD"*) agrupa 8 grupos de márgenes diferentes (`Tarjetas de video 15%`, `Procesadores 15%`, `Tarjetas madre 18%`, `Fuentes de poder 20%`, `HDD 20%`, `SSD 22%`, `RAM 25%`, `Gabinetes 25%`). Vincular `componentes` a `Tarjetas de video (15%)` aplicaría un margen incorrecto a RAM, SSD, gabinetes y fuentes.
    2. `gaming` (*"Setups de alto FPS"*, originalmente usada para `PC Gamer Forge R7`) es ambigua entre `PC Gamer (20%)` y `Accesorios Gamer (30%)`.
- **Decisión aplicada conforme a las reglas del Bloque 6:** **NO se modificó ni inventó ninguna relación comercial en la migración `06`.** Los 12 slugs autorizados, 12 marcas, 20 grupos de márgenes, 9 servicios y 0 productos permanecen íntegros.
- **Opciones para autorización expresa del propietario (cuando decida):**
  - **Opción A (conservar tal cual):** Mantener los 12 slugs actuales y dejar que `componentes` y `gaming` hereden `"Otros"` (30%) hasta que el propietario cree subcategorías (p. ej. `tarjetas-de-video`, `ram`, `ssd`, `pc-gamer`, `accesorios-gamer`) o asigne el grupo desde el panel admin.
  - **Opción B (limpiar cláusulas sin coincidencia):** Retirar únicamente las 2 líneas `tarjetas-de-video` y `gamer` del `UPDATE` de la migración `06` para dejar solo los 4 vínculos exactos (`accesorios`, `monitores`, `impresoras`, `laptops`), sin agregar categorías nuevas.
  - **Opción C (definir vínculo explícito por el propietario):** Indicar qué grupo exacto desea asignar a `gaming` (¿`PC Gamer 20%` o `Accesorios Gamer 30%`?) y/o si desea mantener `componentes` sin vínculo único.

---

## 8. Documentación de variables CSRF (`B4`)

- **Documento actualizado:** `docs/etapa-4c3c/08-variables-entorno.md` (Sección 2 completa).
- **Resumen técnico verificado en `src/lib/csrf-config.ts`:**
  - **Variable principal recomendada:** `APP_PUBLIC_URL` (única variable CSRF declarada en `.env.example`, obligatoria con `https://` en producción).
  - **Variables adicionales de compatibilidad leídas y combinadas en `Set<string>`:** `APP_URL`, `PUBLIC_APP_URL`, `SITE_URL`, `VITE_PUBLIC_SITE_URL` (todas las URLs válidas se unen sin sobreescribirse; en producción exigen `https://` y rechazan `*`).
  - **Variable exclusiva de infraestructura en vista previa/desarrollo:** `NG_ALLOWED_HOSTS` (lista CSV de hosts literales sin `*`, convertida exclusivamente a `https://<host>`; **ignorada por completo cuando `NODE_ENV=production`**).
  - **Control de entorno:** `NODE_ENV` distingue `production` vs `preview` (detección por `.run.app` / `https://` en `APP_URL`/`PUBLIC_APP_URL`/`NG_ALLOWED_HOSTS`) vs `development` (habilita loopback `localhost:3000` y `127.0.0.1:3000`).
  - Se documentaron configuraciones concretas para desarrollo local, vista previa en Google AI Studio / Cloud Run y despliegue en producción.

---

## 9. Comportamiento actual de financiamiento manual (Bloque 8)

- **Documento completo:** `docs/etapa-4c4-0/financiamiento-actual.md`
- **Confirmación de integridad comercial:** No se modificó ningún precio, tasa, comisión, plazo ni condición comercial.
- **Síntesis para producto base de `$12,000.00 MXN` (configuración vigente: comisión base `3.60%`, IVA `16%`, MSI `3, 6, 9, 12, 18 y 24` desde `$500 MXN`):**

| Modalidad | Total al cliente | Mensualidad cliente | Comisión total c/IVA (interna) | Comisión interna MXN | Neto estimado PCForeverMX |
|---|---:|---:|---:|---:|---:|
| Contado / Efectivo (`transfer_enabled=false`) | **$12,000.00** | Único | 0.00% | $0.00 | **$12,000.00** |
| Transferencia SPEI (`transfer_enabled=false`) | **$12,000.00** | Único | 0.00% | $0.00 | **$12,000.00** |
| Transferencia / Efectivo *(si se activa 3%)* | **$11,640.00** | Único | 0.00% | $0.00 | **$11,640.00** |
| Enlace manual (1 exhibición) | **$12,000.00** | Único | 4.176% | $501.12 | **$11,498.88** |
| Enlace manual · 3 MSI | **$12,000.00** | **$4,000.00 / mes** | 9.4772% | $1,137.26 | **$10,862.74** |
| Enlace manual · 6 MSI | **$12,000.00** | **$2,000.00 / mes** | 12.9572% | $1,554.86 | **$10,445.14** |
| Enlace manual · 9 MSI | **$12,000.00** | **$1,333.33 / mes** | 17.0172% | $2,042.06 | **$9,957.94** |
| Enlace manual · 12 MSI | **$12,000.00** | **$1,000.00 / mes** | 18.9892% | $2,278.70 | **$9,721.30** |
| Enlace manual · 18 MSI | **$12,000.00** | **$666.67 / mes** | 26.5292% | $3,183.50 | **$8,816.50** |
| Enlace manual · 24 MSI | **$12,000.00** | **$500.00 / mes** | 35.6932% | $4,283.18 | **$7,716.82** |

- **Regla verificada:** El cliente **no** recibe recargo por tarjeta ni MSI en fichas, catálogo, carrito ni mensajes de WhatsApp; todas las comisiones son exclusivamente contabilidad interna administrativa (y la cifra de referencia `card_price` / `priceWithFee` = `$12,448.13` con `3.6%` solo aparece en el panel privado de administración).

---

## 10. Revisión de dependencias sin uso y vulnerabilidad transitoria (Bloque 9)

- **Documento completo:** `docs/etapa-4c4-0/dependencias-pendientes.md`
- **No se modificó `package.json` ni `bun.lock`.**
- **Hallazgos verificados:**
  - `input-otp` (`dependencies`, `1.5.0`): solo importado por el componente huérfano `src/components/ui/input-otp.tsx` (0 usos en el resto del proyecto).
  - `drizzle-kit` (`devDependencies`, `0.31.11`): 0 usos en `src/`; solo referenciado por `drizzle.config.ts` legado de Lovable. **Es el único origen directo de `esbuild@0.18.20`**, causante de la vulnerabilidad moderada **`GHSA-67mh-4wv8-2f99`** (`drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader@2.6.5` → `@esbuild-kit/core-utils@3.3.2` → `esbuild@0.18.20`). Las otras copias de `esbuild` (`0.25.12` y `0.28.2`, usadas por `vite`/`tsx`) **no** son vulnerables.
  - `drizzle-orm` (`devDependencies`, `0.45.4`) y `postgres` (`devDependencies`, `3.4.10`): 0 usos en `src/`; solo *optional peers* no requeridos por `nitro`/`db0`.
- **Propuesta lista para Etapa 4C.4.C:** Retirar `src/components/ui/input-otp.tsx` + `input-otp`, y (previa confirmación del propietario sobre el desuso de `drizzle.config.ts` / `drizzle/` de Lovable) retirar `drizzle-kit`, `drizzle-orm` y `postgres`, llevando `bun audit` a **0 vulnerabilidades**.

---

## 11. Archivos creados

1. `docs/etapa-4c4-0/progress.md`
2. `docs/etapa-4c4-0/diagnostico-errores.md`
3. `docs/etapa-4c4-0/financiamiento-actual.md`
4. `docs/etapa-4c4-0/dependencias-pendientes.md`
5. `docs/etapa-4c4-0/informe-final.md`
6. `src/lib/pricing-admin.shared.ts`
7. `src/lib/pricing-bulk.test.ts`
8. `src/lib/pricing-config-load.test.ts`

---

## 12. Archivos modificados

1. `src/lib/pricing.functions.ts`
2. `src/components/admin/PricingPanel.tsx`
3. `src/components/admin/PricingSection.tsx`
4. `src/components/admin/ProductsPanel.tsx`
5. `src/integrations/supabase/types.ts`
6. `src/lib/admin.shared.ts`
7. `src/lib/admin.functions.ts`
8. `src/lib/sql-schema-coherence.test.ts`
9. `src/routeTree.gen.ts` *(regenerado automáticamente al compilar sin `/api/public/video/$name`)*
10. `supabase/migrations/20261208000100_core_auth_and_catalog.sql`
11. `docs/etapa-4c3c/01-inventario-sql-definitivo.md`
12. `docs/etapa-4c3c/03-orden-instalacion.md`
13. `docs/etapa-4c3c/05-verificacion-posterior.sql`
14. `docs/etapa-4c3c/08-variables-entorno.md`

---

## 13. Archivos eliminados

1. `src/routes/api/public/video.$name.ts`

---

## 14. Pruebas nuevas agregadas

- **`src/lib/pricing-bulk.test.ts` (8 pruebas):**
  1. Costo de proveedor `0` (MXN y USD) fuerza precio `$0.00` incluso si `price_manual = true`.
  2. Respeta `price_manual = true` cuando el costo es `> 0`.
  3. Usa `target_margin` cuando `margin_manual = true` e ignora `target_margin` residual cuando `margin_manual = false`.
  4. Resuelve herencia jerárquica de categorías hasta 4 niveles (`pricing_margin_id`, nombre normalizado, padre, abuelo, bisabuelo, respaldo `"Otros"` / 30%, protección contra ciclos y padres huérfanos).
  5. Calcula costos `USD` con tipo de cambio diario vigente y con IVA 16% (y omite de forma segura productos USD sin tipo de cambio).
  6. Calcula costos `MXN` con y sin IVA 16% usando aritmética exacta en centavos.
  7. Aplica los 6 modos de redondeo (`none`, `peso`, `five`, `ten`, `99`, `00`) y omite productos sin cambio efectivo.
  8. Garantiza paridad de `preview` vs `apply` (sin escritura en preview, sin sobre-escrituras innecesarias).
- **`src/lib/pricing-config-load.test.ts` (7 pruebas):**
  1. Estado 1: configuración válida completa (`loadPricingConfigFromClient`).
  2. Estado 2: fila inexistente (`missing`) en `pricing_settings` y en `site_settings`.
  3. Estado 3: error de conexión/red (`connection`) sin devolver jamás `DEFAULT_PRICING`.
  4. Estado 4: error de permisos RLS (`permission` / `42501` / `403`).
  5. Estado 5: error de consulta SQL (`query`) en `pricing_settings`, `site_settings` y regresión explícita de `cats.error` en `getPricingAdmin`.
  6. Estado 6: datos inválidos o corruptos almacenados (`invalid_data`: redondeo inválido, tasas con IVA `>= 100%`, plazos MSI no soportados).
  7. Exposición correcta de `categoryParents` en `loadPricingAdminFromClient` cuando todas las lecturas son válidas.
- **Refuerzo adicional en `src/lib/sql-schema-coherence.test.ts`:** Verificación de ausencia de `datasheet_url` en SQL y `types.ts`, y ausencia física de `src/routes/api/public/video.$name.ts`.

---

## 15. Resultados de verificaciones técnicas

| Verificación | Comando | Resultado exacto |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errores** (exit code 0) |
| Pruebas automatizadas | `bun test` | **123 aprobadas, 0 fallidas en 22 archivos** (895 ms) |
| Compilación de producción | `npm run build` (`compile_applet`) | **Exitosa** (cliente + servidor SSR Nitro) |
| ESLint (reglas de código) | `npx eslint . --rule 'prettier/prettier: off'` | **0 errores, 12 warnings** (solo `react-refresh/only-export-components` preexistentes) |
| ESLint (con Prettier) | `npm run lint` (`lint_applet`) | 658 errores de formato Prettier preexistentes + 12 warnings (fuera de alcance / B7) |
| Auditoría de dependencias | `bun audit` | **1 vulnerabilidad moderada** (`esbuild@0.18.20` vía `drizzle-kit`, documentada para Etapa 4C.4.C) |
| Árbol de rutas | Inspección de `src/routeTree.gen.ts` | **0 rutas `/api/public/video`** |
| Residuos en código y SQL | `grep` en `src/` y `supabase/migrations/` | **0 referencias activas** a `videos-productos`, `fichas-tecnicas`, `datasheet_url`, CLIP directo, OTP o Resend |
| Auditoría de bundles | `grep` en `.output/public/` y `.output/server/` | **0 referencias** a `videos-productos`, `fichas-tecnicas`, `datasheet_url`, secretos reales, CLIP directo, OTP o Resend |

---

## 16. Hashes SHA-256 actualizados del paquete SQL

| Archivo | SHA-256 | Estado |
|---|---|---|
| `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | `ad80183e55c1ae180dfc0825de92f01a8d67d55e5aca78c03cbe71d825a0e2f5` | Actualizado (retiro `datasheet_url`) |
| `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | `b997bdbe1b5ce785894b033ff63ac8f7f04d1f81191f0ba7427d976af1ad53ce` | Sin cambios |
| `supabase/migrations/20261208000300_manual_orders.sql` | `80794ed0483258f25b64458edb0477014e26ee69176bce798f593bb969165e10` | Sin cambios |
| `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | `c2d0616f9d4a828b58b9dd931f2ddd7271fad02f6dd96fc4e5352b9e4368ca0f` | Sin cambios |
| `supabase/migrations/20261208000500_storage_product_images.sql` | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` | Sin cambios |
| `supabase/migrations/20261208000600_authorized_initial_seed.sql` | `fe367625c4edea5b1170adfb59da6bcd7779dcc27997a8f964100feea913b7ce` | Sin cambios |
| `docs/etapa-4c3c/04-verificacion-previa.sql` | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` | Sin cambios |
| `docs/etapa-4c3c/05-verificacion-posterior.sql` | `650640dba27ff42fb03a0814430bbe9776b5ac15b799224b660552ac703f99c5` | Actualizado (`ok_0_datasheet_url_column`) |

---

## 17. Confirmación de ausencia de ejecución SQL

- **Confirmado:** No se ejecutó ninguna migración ni consulta SQL contra ninguna base de datos real, de pruebas o local.
- Las 6 migraciones canónicas en `supabase/migrations/` permanecen exclusivamente como archivos fuente listos para cuando el propietario autorice la instalación en su nuevo proyecto Supabase.
- `docs/archive/` (26 migraciones legadas + `pcforevermx_schema_legacy.sql`) permanece 100% intacto.

---

## 18. Confirmación de integridad comercial y visual

- **Precios, márgenes, redondeo, comisiones manuales y tasas MSI:** Intactos (`0` cambios comerciales).
- **Diseño visual público de PCForeverMX:** Intacto (`0` cambios en portada, catálogo, ficha de producto, carrito ni identidad visual).
- **Formas de pago manuales y carrito:** Intactos y funcionales.

---

## 19. Puntos reservados sin tocar para etapas siguientes

- **M1 (concurrencia en estados/creación manual de pedidos):** Reservado íntegro para **Etapa 4C.4.A**.
- **M4 (coherencia de filtro de disponibilidad en catálogo + filtro MSI):** Reservado íntegro para **Etapa 4C.4.B**.
- **M5 / B5 (limpieza de `input-otp`, `drizzle-kit`, `drizzle-orm`, `postgres` y `GHSA-67mh-4wv8-2f99`):** Documentado y reservado íntegro para **Etapa 4C.4.C**.
- **B6 (regeneración real de `src/integrations/supabase/types.ts` vía CLI):** Reservado para la etapa de instalación real de Supabase.
- **B7 (limpieza global de formato Prettier / warnings de `react-refresh`):** Reservado para mantenimiento posterior.

---

## 20. Decisiones pendientes del propietario

1. **Bloque 6 (B3 — Migración `06`, slugs `tarjetas-de-video` y `gamer`):** Indicar si prefiere Opción A (conservar sin cambios), Opción B (retirar las 2 líneas sin coincidencia del `UPDATE`) u Opción C (indicar vínculo explícito para `gaming` / `componentes`).
2. **Bloque 1 (Errores de ejecución en vista previa):** En caso de que los 2 avisos sigan apareciendo en el visor de Google AI Studio del propietario, compartir el texto literal o captura para verificar si corresponden a HMR/red de vista previa o a otro factor local.
3. **Bloque 9 (Etapa 4C.4.C — `drizzle.config.ts` / `drizzle/`):** Confirmar si ya no se utilizará el flujo de migraciones Drizzle de Lovable para autorizar el retiro de `drizzle-kit`, `drizzle-orm` y `postgres` en la Etapa 4C.4.C.

---

## 21. Veredicto técnico de la Etapa 4C.4.0

**APROBADA Y CERRADA A NIVEL DE CÓDIGO Y DOCUMENTACIÓN.**  
Todos los objetivos autorizados de la Etapa 4C.4.0 (Bloques 0 a 9 y verificaciones técnicas de la Sección 14) se cumplieron sin regresiones, pasando de 109 a **123 pruebas aprobadas (0 fallidas)**, con **0 errores TypeScript**, **0 errores de código ESLint** y **compilación de producción exitosa**.

---

## 22. Próximo paso recomendado (detenido hasta autorización)

Se **detiene la ejecución** conforme a las instrucciones de cierre. El siguiente paso recomendado es iniciar la **Etapa 4C.4.A (Creación manual de pedidos y concurrencia M1)** únicamente cuando el propietario otorgue su autorización expresa.
