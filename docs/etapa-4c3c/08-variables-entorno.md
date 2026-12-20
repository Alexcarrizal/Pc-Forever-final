# Variables de Entorno Requeridas — PCForeverMX (Actualizado Etapa 4C.4.0)

> **Estado actual:** No se han configurado credenciales reales en esta etapa. `.env.example` contiene exclusivamente las 6 variables base requeridas por PCForeverMX (cero variables de CLIP directo, OTP ni Resend). Este documento detalla también las variables adicionales de origen/CSRF leídas por `src/lib/csrf-config.ts` según entorno (desarrollo, vista previa y producción).

## 1. Inventario exacto de variables base de Supabase y origen principal (`.env.example`)

| Variable | Ámbito | Obligatoria | Formato validado por el código | Uso real en la aplicación |
|---|---|---|---|---|
| `VITE_SUPABASE_URL` | Cliente (navegador) y respaldo servidor | Sí | URL HTTPS válida (`https://<ref>.supabase.co`) | Inicialización del cliente público en `src/integrations/supabase/client.ts`. |
| `VITE_SUPABASE_ANON_KEY` | Cliente (navegador) y respaldo servidor | Sí | **Publishable key** (`sb_publishable_...`). Rechaza claves Legacy JWT y bloquea `sb_secret_...`. | Autenticación cliente y consultas RLS públicas/autenticadas (`src/integrations/supabase/client.ts`). |
| `SUPABASE_URL` | Solo servidor | Sí en servidor (toma respaldo de `VITE_SUPABASE_URL`) | URL HTTPS válida (`https://<ref>.supabase.co`) | Consultas SSR/Server Functions (`client.ts` / `client.server.ts`). |
| `SUPABASE_ANON_KEY` | Solo servidor | Sí en servidor (toma respaldo de `VITE_SUPABASE_ANON_KEY`) | **Publishable key** (`sb_publishable_...`). Rechaza claves Legacy JWT y bloquea `sb_secret_...`. | Creación de cliente con sesión del usuario en middleware `requireSupabaseAuth` y loaders de catálogo. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Solo servidor (SECRETO)** | Sí para imágenes privadas y lectura pública controlada de `msi_enabled`/`msi_min_amount` | **Secret key** (`sb_secret_...`). Rechaza `sb_publishable_...` y claves Legacy JWT. | Exclusiva de `src/integrations/supabase/client.server.ts`: sirve imágenes del bucket privado `imagenes-productos` en `/api/public/img/$name` y proyecta únicamente `msi_enabled`/`msi_min_amount` (nunca tasas ni costos) en `financing.functions.ts`. |
| `APP_PUBLIC_URL` | Solo servidor | Sí en producción | URL pública HTTPS exacta del dominio productivo (ej. `https://pcforevermx.com`) | Variable principal recomendada para validación de origen canónico y protección CSRF en `src/lib/csrf-config.ts` / `src/start.ts`. |

---

## 2. Variables de entorno leídas para protección CSRF (`src/lib/csrf-config.ts`)

Además de `APP_PUBLIC_URL` (variable principal declarada en `.env.example`), `resolveAllowedCsrfOrigins()` y `resolveCsrfRuntimeEnvironment()` en `src/lib/csrf-config.ts` leen las siguientes variables del servidor para construir la lista exacta de orígenes confiables (sin comodines `*` ni confianza ciega en cabeceras falsificables):

| Variable | Clasificación | Orden de evaluación y comportamiento | Entornos donde aplica | Formato y restricción |
|---|---|---|---|---|
| `NODE_ENV` | Control de entorno | Evalúa modo de ejecución: `"production"` activa modo estricto de producción; cualquier otro valor evalúa si corresponde `"preview"` o `"development"`. | Todos | `"development"`, `"production"` (u omitida). |
| `APP_PUBLIC_URL` | **Principal recomendada** | Se agrega al conjunto de orígenes exactos permitidos (`Set<string>`). Debe usarse en despliegues propios de producción. | Desarrollo, vista previa y **producción** | URL completa sin `*`. En producción exige `https://` estrictamente; URLs `http://` se descartan. |
| `APP_URL` | Compatibilidad / Plataforma | Se agrega al conjunto de orígenes permitidos junto con `APP_PUBLIC_URL`. En entornos no productivos también se usa para detectar modo `"preview"` si contiene `.run.app` o inicia con `https://`. | Desarrollo, **vista previa (Google AI Studio / Cloud Run)** y producción | URL completa sin `*`. En producción exige `https://`. |
| `PUBLIC_APP_URL` | Compatibilidad / Plataforma | Se agrega al conjunto de orígenes permitidos. También participa en la detección automática de modo `"preview"` cuando `NODE_ENV !== "production"`. | Desarrollo, vista previa y producción | URL completa sin `*`. En producción exige `https://`. |
| `SITE_URL` | Compatibilidad / Hosting | Se agrega al conjunto de orígenes permitidos (útil en plataformas que inyectan `SITE_URL`, p. ej. Netlify/Vercel/Cloud Run). | Desarrollo, vista previa y producción | URL completa sin `*`. En producción exige `https://`. |
| `VITE_PUBLIC_SITE_URL` | Compatibilidad / Frontend | Se agrega al conjunto de orígenes permitidos si existe definida. Nota: al tener prefijo `VITE_` es pública en cliente, por lo que en producción se recomienda priorizar `APP_PUBLIC_URL`. | Desarrollo, vista previa y producción | URL completa sin `*`. En producción exige `https://`. |
| `NG_ALLOWED_HOSTS` | **Solo vista previa / desarrollo (infraestructura)** | Lista separada por comas de hosts literales inyectados por infraestructura (p. ej. contenedor de vista previa Google AI Studio / Cloud Run). Cada host literal (sin `*`, sin `/` ni espacios) se transforma exclusivamente a `https://<host>`. También activa detección de modo `"preview"` si incluye `.run.app`. | **Solo desarrollo y vista previa** (`mode !== "production"`). **Ignorada por completo en producción.** | Hostnames exactos separados por comas (ej. `mi-app.run.app`). |

### 2.1 Comportamiento de combinación y prioridad

- **Unión de orígenes exactos (sin sobreescritura destructiva):** Las cinco variables de URL (`APP_PUBLIC_URL`, `APP_URL`, `PUBLIC_APP_URL`, `SITE_URL`, `VITE_PUBLIC_SITE_URL`) se evalúan en ese orden y **todas las URLs válidas se agregan al mismo `Set<string>`** de orígenes exactos (`parsed.origin`). Si se configuran `APP_PUBLIC_URL=https://pcforevermx.com` y `SITE_URL=https://www.pcforevermx.com`, ambos orígenes HTTPS exactos quedan autorizados.
- **Origen de la petición (`request.url`):**
  - En `development` y `preview`: se incluye el origen exacto de `request.url` más `http://localhost:3000`, `http://127.0.0.1:3000` (y el puerto loopback real si `request.url` usa otro puerto local).
  - En `production`: `request.url` solo se incluye si ya viene por `https://`. Detrás de proxy inverso TLS (donde el servidor interno escucha por `http://127.0.0.1:3000`), el origen válido proviene **exclusivamente** de las variables explícitas de servidor (`APP_PUBLIC_URL`, etc.) con esquema `https://`.
- **Restricciones estrictas de seguridad:**
  - **Cero comodines:** Cualquier valor con `*` es rechazado (`parseExactOrigin` y `parseExactHttpsOriginFromHost` devuelven `null`).
  - **Sin confianza en cabeceras falsificables:** `src/start.ts` valida el origen contra la lista resuelta del servidor y no confía automáticamente en `Host`, `X-Forwarded-Host` ni `Origin` arbitrarios.
  - **Aislamiento de producción:** En `NODE_ENV=production`, no se habilita `localhost`, `127.0.0.1`, `http://` ni `NG_ALLOWED_HOSTS`.

### 2.2 Configuración recomendada por entorno

1. **Desarrollo local:**
   - `NODE_ENV=development` (automático con `npm run dev`).
   - `http://localhost:3000` y `http://127.0.0.1:3000` quedan autorizados automáticamente.
   - Opcionalmente definir `APP_PUBLIC_URL=http://localhost:3000`.
2. **Vista previa en Google AI Studio / Cloud Run:**
   - `NODE_ENV` distinto de `"production"`.
   - La plataforma inyecta automáticamente `APP_URL` y/o `NG_ALLOWED_HOSTS` con el dominio `*.run.app` exacto; `resolveCsrfRuntimeEnvironment()` detecta modo `"preview"` y habilita únicamente el origen HTTPS literal de la vista previa (además de loopback local para el servidor interno).
   - No se requiere desactivar CSRF ni abrir orígenes comodín.
3. **Producción (dominio propio de PCForeverMX):**
   - `NODE_ENV=production`
   - `APP_PUBLIC_URL=https://pcforevermx.com` (obligatoria; si también se opera con `www`, configurar adicionalmente `SITE_URL=https://www.pcforevermx.com` o redirigir `www` -> apex en el proxy/CDN).
   - Verificar que no queden URLs `http://` en variables CSRF; `NG_ALLOWED_HOSTS` será ignorada automáticamente.

---

## 3. Reglas de validación de claves Supabase implementadas en el código

Verificadas directamente en `src/integrations/supabase/client.ts`, `src/integrations/supabase/client.server.ts` y `src/integrations/supabase/client.test.ts`:

1. **Adopción exclusiva de nuevas API Keys de Supabase:**
   - Cliente público (`VITE_SUPABASE_ANON_KEY` / `SUPABASE_ANON_KEY`): exige prefijo `sb_publishable_`. Si recibe `sb_secret_` lanza error explícito de configuración insegura; si recibe una clave Legacy JWT la rechaza.
   - Cliente administrador de servidor (`SUPABASE_SERVICE_ROLE_KEY`): exige prefijo `sb_secret_` y valida `typeof window === "undefined"`.
2. **Encabezado `Authorization` seguro para claves opacas:**
   - `createSupabaseFetch` elimina `Authorization: Bearer sb_publishable_...` / `sb_secret_...` (claves opacas enviadas solo en `apikey`), preservando íntegro el JWT real de sesión del usuario autenticado.
3. **Aislamiento de secretos:**
   - Ninguna variable privada lleva prefijo `VITE_`.
   - Nunca almacenar claves reales en el repositorio ni compartirlas en el chat.

---

## 4. Variables eliminadas definitivamente (NO configurar)

Ninguna de las siguientes familias existe ya en `.env.example` ni en el código fuente:
- Variables de pagos directos CLIP (`CLIP_API_KEY`, `CLIP_API_SECRET`, `CLIP_WEBHOOK_SECRET`, `CLIP_DIRECT_CHECKOUT_ENABLED`, `VITE_CLIP_DIRECT_CHECKOUT_ENABLED`, etc.).
- Variables de proveedor de correo Resend (`RESEND_API_KEY`, `EMAIL_FROM`, etc.).
- Variables de OTP o recuperación de invitados.
