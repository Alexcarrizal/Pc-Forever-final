# Verificación de Rutas, Entorno y Bundles Compilados — Etapa 4C.4.C (Bloques 12 y 13)

- **Proyecto**: PCForeverMX
- **Artefactos inspeccionados**: `.output/public/assets/*.js` (storefront + panel admin) y `.output/server/_ssr/*.mjs` generados con `npm run build` tras todos los cambios de la Etapa 4C.4.C.

## 1. Inventario de rutas y comportamiento del entorno (Bloque 12)

| Ruta | Tipo | Comportamiento sin Supabase conectado | Comportamiento esperado tras instalar Supabase |
| --- | --- | --- | --- |
| `/` (`index.tsx`) | Pública | Renderiza contenido estático comercial y muestra estado explícito de catálogo no disponible (sin inventar productos). | Carga categorías, 12 destacados y 4 ofertas mediante consultas acotadas ligeras. |
| `/catalogo` (`catalogo.tsx`) | Pública | Muestra estado vacío/reintento seguro sin pantalla en blanco ni falsos plazos MSI. | Carga filtros, paginación por lotes hasta 10,000 filas, filtro dinámico MSI y disponibilidad real. |
| `/producto/$slug` (`producto.$slug.tsx`) | Pública | Devuelve no encontrado / estado seguro. | Ficha completa con `PRODUCT_COLUMNS`, disponibilidad real, MSI elegible y 3 relacionados. |
| `/carrito` (`carrito.tsx`) | Pública | Carrito local funcional (sin checkout directo CLIP; aviso de pedido manual vía WhatsApp/contacto). | Valida stock/disponibilidad/envío gratis en servidor (`getProductsCartMeta`). |
| `/servicios`, `/contacto`, `/blog`, `/blog/$slug` | Públicas | Renderizan contenido estático / degradación limpia para servicios. | Servicios activos desde `public.services`. |
| `/auth` (`auth.tsx`) | Autenticación | Renderiza formulario correo/contraseña y Google OAuth (sin OTP). | Autentica vía Supabase Auth (`sb_publishable_`). |
| `/_authenticated/mi-cuenta` y `/_authenticated/mis-pedidos` | Cliente autenticado | Protegidas por sesión; redirigen a `/auth` si no hay sesión. | Muestra perfil propio y pedidos propios (`ORDER_CUSTOMER_SAFE_COLUMNS`, sin comisiones ni notas admin). |
| `/_authenticated/admin` | Panel administrativo | Protegida por sesión + `checkIsAdmin`; lazy-loaded en `admin-*.js`. | Gestión completa de catálogo, precios/márgenes, financiamiento manual, ensambles y pedidos manuales. |
| `/api/public/img/$name` | API servidor | Devuelve `404` si no hay credenciales admin configuradas. | Proxy solo lectura del bucket privado `imagenes-productos` con lista blanca MIME raster y `nosniff`. |
| `/pago` | **Eliminada** | No existe (retirada definitivamente en Etapa 4C.3.A). | N/A. |

## 2. Auditoría de bundles compilados (Bloque 13)

### Chunks principales generados en `.output/public/assets/`

| Chunk | Tamaño (sin gzip) | Rol / Observación |
| --- | ---: | --- |
| `index-CpT-sTIX.js` | 1.1 MB | Runtime React + TanStack Router/Query + Radix/Tailwind base + cliente Supabase público. |
| `jspdf.es.min-CfVeY0Ha.js` | 390 KB | Carga diferida exclusivamente al descargar PDF de cotizaciones de ensamble en `/admin`. |
| `admin-BgekY9IP.js` | 302 KB | Panel administrativo separado (lazy-loaded). **Sin constantes ni tasas privadas de financiamiento.** |
| `html2canvas-CGXsDCg-.js` | 195 KB | Dependencia diferida de generación PDF de cotizaciones en `/admin`. |
| `catalogo-BCbf551r.js` | 40 KB | Ruta pública `/catalogo` con filtros dinámicos MSI y disponibilidad. |
| `carrito-CI36g9c4.js` | 27 KB | Carrito manual público. |
| `producto._slug-Btw0rtjQ.js` | 20 KB | Ficha de producto pública. |
| `orders.functions-t4aUfHpC.js` | 14 KB | Stubs cliente de TanStack Start (solo nombres de funciones RPC y validadores de formulario, cero lógica SQL/DB). |
| `servicios-Db4opSho.js` | 8.5 KB | Ruta pública `/servicios`. |

### Escaneo forense de fugas en `.output/public/` (storefront + admin)

| Patrón auditado | En chunks públicos (storefront) | En `admin-*.js` | En `.output/server/_ssr/` | Veredicto |
| --- | --- | --- | --- | --- |
| `DEFAULT_PAYMENT_BASE_FEE` / `DEFAULT_MSI_ADDITIONAL_RATES` / `DEFAULT_PRICING` / `FALLBACK_FINANCING_CONFIG` | **0** | **0** | Aislado en `financing-defaults.server-*.mjs` (1.6 KB) y `pricing-admin.server-*.mjs` (11 KB) | **APROBADO** |
| Tasas literales (`4.57`, `7.57`, `11.07`, `12.77`, `19.27`, `27.17`) | **0** | **0** | Solo en `.output/server/_ssr/financing-defaults.server-*.mjs` | **APROBADO** |
| `CLIP_API_KEY`, `CLIP_WEBHOOK_SECRET`, `RESEND_API_KEY` | **0** | **0** | **0** | **APROBADO** |
| `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | **0** | **0** | Solo referencias `process.env` en servidor | **APROBADO** |
| `product_pricing`, `pricing_margins`, `order_admin_accounting` | **0** | **0** | Solo en handlers autenticados de servidor | **APROBADO** |
| `cost_price`, `internal_commission`, `estimated_net_amount` | **0** | Solo claves de interfaz UI admin (sin valores literales ni consultas directas) | Solo en handlers autenticados de servidor | **APROBADO** |
| Cadena `sb_secret_` | Solo texto educativo de validación defensiva (`nunca uses una Secret key (sb_secret_) como clave pública`) | N/A | Validación de clave en servidor | **APROBADO** |

## 3. Conclusión de bundles

- **Cero secretos, cero tasas de comisión por defecto, cero credenciales y cero restos CLIP/Resend/Drizzle** en los bundles descargables por el navegador.
- El panel administrativo y las librerías pesadas de PDF (`jspdf`, `html2canvas`) permanecen aislados en chunks lazy-loaded que el cliente público nunca descarga al navegar la tienda.
