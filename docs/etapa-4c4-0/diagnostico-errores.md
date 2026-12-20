# Diagnóstico de los dos errores de ejecución — Etapa 4C.4.0 (Bloque 1)

**Fecha:** 2026-12-08  
**Referencia:** Indicador `"2 errors running the code"` reportado al cierre de la Etapa 4C.3.D (auditoría estrictamente de solo lectura).

---

## 1. Resumen ejecutivo

- **Estado de reproducción:** **NO REPRODUCIDOS** en el servidor de desarrollo local (`http://localhost:3000`), detrás del proxy interno (`http://localhost:8080` / nginx) ni dentro de un `<iframe>` cross-origin ejecutado en Chromium headless.
- **Errores de código confirmados:** **0**.
- **Bloqueo crítico:** **Ninguno** (se puede continuar con los Bloques 2 a 9 de la Etapa 4C.4.0).
- **Acción sobre seguridad:** No se modificó ni relajó CSRF, RLS, autenticación, CSP ni ninguna cabecera de seguridad.

---

## 2. Pruebas y verificaciones ejecutadas

### A. Compilación, tipos, pruebas y linter
- `npx tsc --noEmit`: **0 errores**.
- `vite build`: **compilación exitosa**.
- `bun test`: **109 pruebas aprobadas, 0 fallidas** (20 archivos).
- `eslint` (código): **0 errores** (12 advertencias preexistentes de `react-refresh/only-export-components`).

### B. Entorno y configuración de Supabase / CSRF del proceso Vite activo
- `NODE_ENV`: `development`.
- Modo CSRF resuelto (`resolveCsrfRuntimeEnvironment`): `preview`.
- `APP_URL`: `https://ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app`.
- `NG_ALLOWED_HOSTS`: `ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app`.
- Orígenes permitidos calculados por `resolveAllowedCsrfOrigins`:
  - `http://localhost:3000`
  - `http://127.0.0.1:3000`
  - `https://ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app`
- Formato de claves Supabase en el entorno de vista previa (sin exponer valores):
  - `VITE_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PUBLISHABLE_KEY`: formato válido `sb_publishable_`.
  - `SUPABASE_SERVICE_ROLE_KEY`: formato válido `sb_secret_`.

### C. Navegación real en Chromium headless (CDP)
Se auditaron `Runtime.consoleAPICalled` (`error`), `Runtime.exceptionThrown`, `Network.responseReceived` (`status >= 400`) y `Network.loadingFailed`:

1. **Acceso directo (`http://localhost:3000`) — 10 rutas probadas:**
   - `/`: **0 errores** (`getSiteSettings` 200, `listPublicServices` 200).
   - `/catalogo`: **0 errores** (`getSiteSettings` 200, `getCatalogFilters` 200, `listProducts` 200).
   - `/carrito`: **0 errores**.
   - `/servicios`: **0 errores**.
   - `/blog`: **0 errores**.
   - `/contacto`: **0 errores**.
   - `/auth`: **0 errores**.
   - `/admin`: **0 errores** (redirige correctamente a `/auth` sin sesión).
   - `/cuenta`: **0 errores** (redirige correctamente a `/auth` sin sesión).
   - `/producto/computadora-gamer-prueba`: **0 errores** (imagen `/api/public/img/...` responde HTTP `200`).
   - `/favicon.png`: HTTP `200`.

2. **Acceso detrás de nginx (`http://localhost:8080`) — rutas `/`, `/catalogo`, `/carrito`:**
   - **0 errores** de consola, **0 excepciones**, **0 respuestas HTTP >= 400**, **0 fallos de red**.
   - Cabeceras de seguridad presentes (`CSP`, `HSTS`, `X-Content-Type-Options`, `COOP`, `CORP`, `Referrer-Policy`, `Permissions-Policy`) junto con `Content-Security-Policy: frame-ancestors ...` inyectada por el entorno de vista previa.

3. **Acceso embebido dentro de `<iframe>` cross-origin (`http://127.0.0.1:4568` → `http://localhost:3099` → `http://localhost:3000`):**
   - Las 2 llamadas `/_serverFn/*` de la portada (`getSiteSettings` y `listPublicServices`) enviaron `Sec-Fetch-Site: same-origin` y respondieron **HTTP 200**.
   - **0 respuestas HTTP >= 400**.

4. **Verificación de endpoints `/_serverFn/*` y comportamiento CSRF (`src/start.ts` + `@tanstack/react-start`):**
   - Con `Sec-Fetch-Site: same-origin` (local, `ais-dev-...run.app` y `ais-pre-...run.app`): **HTTP 200** con payload serializado válido.
   - Con `Sec-Fetch-Site: cross-site`: **HTTP 403 Forbidden** (comportamiento esperado y seguro de `createCsrfMiddleware`).

5. **Registros del servidor (`/var/log/nginx/error.log`):**
   - `error.log`: 0 bytes (sin errores registrados).

---

## 3. Clasificación e hipótesis técnicas (sin asumir inocuidad)

Dado que el proyecto no reproduce ningún error en ejecución local ni detrás del proxy interno, las posibles causas del aviso `"2 errors running the code"` en la interfaz de vista previa de Google AI Studio se acotan a:

| Categoría | Evaluación | Detalle |
|---|---|---|
| **A. Falta de configuración de Supabase** | Descartada en el entorno actual | Las variables `SUPABASE_URL`, `sb_publishable_` y `sb_secret_` están presentes y respondieron correctamente en `/`, `/catalogo` y `/api/public/img/*`. |
| **B. Base de datos no instalada** | Parcialmente descartada en el preview actual | El preview actual consulta un entorno de pruebas existente (`computadora-gamer-prueba`), aunque `getPublicFinancingOptions()` devolvió `msiEnabled: false, enabledMonths: []` sin arrojar error HTTP ni excepción. |
| **C. Restricciones del entorno de Google AI Studio** | **Hipótesis principal (no confirmada sin log del navegador del usuario)** | En Google AI Studio el HMR está deshabilitado (`DISABLE_HMR` / proxy Cloud Run) y el cliente dev de Vite (`/@vite/client`) intenta establecer WebSocket (`[vite] connecting...`), o bien el recargador de vista previa capturó 2 fallos transitorios durante `vite build` / recarga de sesión en la pestaña del usuario. |
| **D. Errores reales de programación** | Descartada en las 10 rutas probadas | 0 excepciones JS, 0 errores React/hidratación, 0 errores de compilación/importaciones. |
| **E. Problemas de configuración CSRF** | Descartada en navegador estándar; posible solo si un navegador/extensión envía `Sec-Fetch-Site: cross-site` | Si en el navegador del propietario un bloqueador o política de privacidad altera `Sec-Fetch-Site` a `cross-site` en las 2 llamadas iniciales (`getSiteSettings` y `listPublicServices`), `createCsrfMiddleware` respondería `403` exactamente en 2 solicitudes. No debe desactivarse CSRF sin evidencia exacta. |

---

## 4. Evidencia adicional solicitada al propietario

Para confirmar al 100 % el origen exacto del contador `"2 errors running the code"` si vuelve a aparecer en el panel de vista previa de Google AI Studio, se solicita compartir cualquiera de los siguientes datos:
1. Hacer clic en el indicador `"2 errors running the code"` en Google AI Studio y copiar el texto exacto de ambos mensajes (o captura de pantalla).
2. Indicar en qué ruta exacta ocurrió (por ejemplo `/`, `/catalogo`, `/carrito`, `/admin`) y si había sesión iniciada o pestaña abierta en segundo plano.
