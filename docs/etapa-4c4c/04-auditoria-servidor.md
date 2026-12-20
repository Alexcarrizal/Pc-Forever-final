# Auditoría Integral de Seguridad de Funciones de Servidor — Etapa 4C.4.C (Bloque 5)

- **Proyecto**: PCForeverMX
- **Alcance**: Todos los archivos `src/lib/*.functions.ts`, middleware global (`src/start.ts`), middleware de autenticación (`src/integrations/supabase/auth-middleware.ts`), cabeceras HTTP (`src/lib/security-headers.ts`), protección CSRF (`src/lib/csrf-config.ts`) y rutas de servidor (`src/routes/api/**`).
- **Metodología**: Inspección directa de código fuente y validación estática/unitaria (sin ejecución contra base de datos real).

## 1. Inventario completo de puntos de entrada del servidor

| Módulo / Ruta | Funciones / Handlers | Autenticación | Autorización | Validación de entrada | Cliente Supabase |
| --- | --- | --- | --- | --- | --- |
| `src/lib/admin.functions.ts` | `checkIsAdmin`, `getAdminCatalog`, `updateProductQuick`, `saveProduct`, `deleteProduct`, `saveCategory`, `deleteCategory`, `saveBrand`, `deleteBrand`, `saveBanner`, `deleteBanner`, `saveService`, `deleteService`, `uploadProductImage`, `deleteProductImage` | `requireSupabaseAuth` en todas | `assertAdmin(context)` en todas las lecturas/mutaciones admin (excepto `checkIsAdmin` que solo consulta rol propio) | Zod en todas las mutaciones; magia binaria + tamaño ≤ 5 MB + MIME raster en `uploadProductImage` | JWT del usuario (`context.supabase`, RLS activa); `supabaseAdmin` solo tras `assertAdmin` para storage privado |
| `src/lib/pricing.functions.ts` | `getPricingAdmin`, `saveDailyExchangeRate`, `savePricingConfig`, `saveMargin`, `deleteMargin`, `setCategoryMargin`, `saveProductPricing`, `bulkReprice` | `requireSupabaseAuth` en todas | `assertAdmin(context)` en todas | Zod estricto en todas (incluyendo esquema `http(s)` endurecido en `supplier_url`) | JWT del usuario (`context.supabase`, RLS activa) |
| `src/lib/orders.functions.ts` | `getMyOrders`, `listAdminOrders`, `getAdminOrderDetail`, `getManualOrderFormOptions`, `createManualOrder`, `updatePendingManualOrder`, `confirmManualOrderPayment`, `cancelManualOrder`, `transitionManualOrderStatus`, `updateOrderOperationalFields`, `updateOrderStatus` | `requireSupabaseAuth` en todas | `getMyOrders`: `.eq("user_id", context.userId)` + columnas `ORDER_CUSTOMER_SAFE_COLUMNS`. Resto: `assertAdmin(context)` + RPCs SQL `private.require_admin_actor()` | Zod + anti-PAN/CVV (`containsSensitiveCardData`) + recálculo servidor en centavos enteros | JWT del usuario (`context.supabase`, RLS activa) |
| `src/lib/assembly.functions.ts` | `listAssemblyQuotes`, `getAssemblyQuote`, `saveAssemblyQuote`, `deleteAssemblyQuote` | `requireSupabaseAuth` en todas | `assertAdmin(context)` en todas | Zod (`assemblyQuoteSchema` / UUID) | JWT del usuario (`context.supabase`, RLS activa) |
| `src/lib/site-settings.functions.ts` | `getPublicSiteSettings`, `saveSiteSettings` | Pública (lectura) / `requireSupabaseAuth` (escritura) | `assertAdmin(context)` en `saveSiteSettings` | `siteSettingsSchema` (Zod) | Pública (anon/server) en lectura; JWT usuario en escritura |
| `src/lib/financing.functions.ts` | `getPublicFinancingSummary` | Pública | Solo datos comerciales públicos (`msi_enabled`, `msi_min_amount`, `msi_enabled_months`), **cero tasas internas** | Sin entrada | Cliente lectura servidor (`supabaseServer`), consulta únicamente campos públicos |
| `src/lib/catalog.functions.ts` | `getHomeCatalog`, `getCatalogFilters`, `listProducts`, `getProductDetail` | Pública | Solo `is_active = true` y columnas públicas (`products`, `categories`, `brands`, `banners`) | Zod + sanitización de búsqueda `sanitizeSearch` | Cliente lectura servidor (`supabaseServer`, clave pública / RLS pública) |
| `src/lib/services.functions.ts` | `getPublicServices` | Pública | Solo `is_active = true` | Sin entrada | Cliente lectura servidor (`supabaseServer`) |
| `src/lib/profile.functions.ts` | `getMyProfile`, `updateMyProfile` | `requireSupabaseAuth` | Propio usuario (`eq("id", context.userId)` + RLS) | **Endurecido**: `updateMyProfileSchema` (Zod) | JWT del usuario (`context.supabase`, RLS activa) |
| `src/routes/api/public/img.$name.ts` | `GET /api/public/img/$name` | Pública | Solo nombre de archivo plano `/^[a-zA-Z0-9._-]+$/` (sin `.` inicial ni `..`) del bucket privado `imagenes-productos` | Validación regex de nombre + lista blanca MIME raster (**endurecido**) | `supabaseAdmin.storage` estrictamente de solo lectura al bucket `imagenes-productos` |

## 2. Capas transversales verificadas

1. **Protección CSRF (`src/start.ts` + `src/lib/csrf-config.ts`)**:
   - Activa globalmente para todos los métodos que no sean `GET`, `HEAD` u `OPTIONS`.
   - Compara `Origin` (o `Referer` como respaldo) contra el origen del servidor y orígenes permitidos explícitos (`APP_PUBLIC_URL` HTTPS en producción; cero comodines `*`).
2. **Cabeceras de seguridad HTTP (`src/lib/security-headers.ts` + `src/server.ts`)**:
   - CSP sin `unsafe-eval`, `frame-ancestors 'none'`, `object-src 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` restrictivo y HSTS cuando la solicitud es HTTPS.
3. **Autenticación de sesiones (`src/integrations/supabase/auth-middleware.ts`)**:
   - Valida el JWT contra Supabase Auth (`getUser()`) en cada llamada autenticada; jamás confía en cabeceras `x-user-id` ni en cookies sin verificar.
4. **Uso mínimo de `supabaseAdmin`**:
   - Únicamente utilizado en `img.$name.ts` (descarga solo lectura del bucket privado de imágenes), `uploadProductImage` y `deleteProductImage` (ambas precedidas obligatoriamente por `requireSupabaseAuth` + `assertAdmin`).
   - **Cero** operaciones administrativas de base de datos usan `supabaseAdmin`; todas pasan por el JWT del administrador bajo RLS real.

## 3. Hallazgos detectados y corregidos en el Bloque 5

| ID | Severidad | Archivo | Problema detectado | Corrección aplicada |
| --- | --- | --- | --- | --- |
| **SEC-01** | Medio | `src/lib/admin.shared.ts` | `bannerSchema.link_url` no validaba esquema (permitía `javascript:`, `data:` o `//`), `bannerSchema.image_url` aceptaba cualquier esquema `.url()` (incluyendo `javascript:`/`ftp:`) y `imageRef` permitía rutas protocol-relative (`//evil.example`). | Se endureció `imageRef` para bloquear `//` y esquemas no `http(s)`, se creó `safeLinkRef` para enlaces internos/externos seguros y se aplicaron ambos a `bannerSchema`. |
| **SEC-02** | Bajo | `src/lib/pricing.functions.ts` | `saveProductPricing` validaba `supplier_url` con `.url()` sin restringir el protocolo a `http://` o `https://` (a diferencia del constraint SQL `product_pricing_supplier_url_valid`). | Se agregó `.refine((v) => /^https?:\/\//i.test(v))` en el validador Zod del servidor. |
| **SEC-03** | Bajo | `src/lib/profile.functions.ts` | `updateMyProfile` hacía cast de TypeScript sin validación Zod en tiempo de ejecución; un payload malformado podía lanzar `TypeError` no controlado. | Se agregó validación en tiempo de ejecución `updateMyProfileSchema` con Zod (`trim().max(100)`). |
| **SEC-04** | Bajo | `src/routes/api/public/img.$name.ts` | El proxy de imágenes reutilizaba `data.type` de Storage sin lista blanca explícita de tipos MIME raster seguros (riesgo teórico de servir SVG/HTML inline si alguien subiera un archivo manualmente al bucket). | Se agregó `SAFE_IMAGE_MIME_TYPES` (`image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/gif`, respaldo `image/jpeg`) y cabecera explícita `X-Content-Type-Options: nosniff`. |

## 4. Verificación

Todas las correcciones quedaron cubiertas por `src/lib/server-security-hardening.test.ts`.
