# Guía Paso a Paso de Instalación Controlada en Supabase y Google AI Studio — PCForeverMX (Etapa 4C.2.A)

> **IMPORTANTE**: Esta guía es exclusivamente un documento de planeación. **NO ejecutar ningún paso todavía.**  
> La instalación real sobre el nuevo proyecto de Supabase se realizará únicamente cuando el propietario autorice la **Etapa 4C.2.B** y se hayan incorporado las correcciones SQL puente documentadas en `02-orden-instalacion.md`.

---

## 1. Comparativa de métodos de instalación y recomendación oficial

| Criterio                                                                         | **Panel Web de Supabase (SQL Editor) + Bloques Verificados**                                                | **Supabase CLI (`supabase db push`)**                                                                                       |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Control visual para el propietario**                                           | Alto: permite ver línea por línea cada bloque y confirmar éxito antes de pasar al siguiente.                | Medio: aplica todo el directorio `supabase/migrations/` en lote tras `supabase link`.                                       |
| **Registro automático de migraciones (`supabase_migrations.schema_migrations`)** | No lo crea automáticamente el SQL Editor (salvo que se registre o se use verificación por objetos).         | **Sí**: registra automáticamente cada versión aplicada y evita re-ejecutar migraciones ya aplicadas.                        |
| **Manejo de llaves / acceso desde este entorno**                                 | No requiere instalar CLI ni guardar access tokens en AI Studio.                                             | Requiere terminal local con `supabase login`, `POSTGRES_URL` o token de proyecto.                                           |
| **Riesgo de ejecutar contra el proyecto equivocado**                             | Bajo si se valida el `Project Reference` en la URL del panel web.                                           | Medio si existen múltiples proyectos enlazados localmente.                                                                  |
| **Limitaciones**                                                                 | Riesgo humano de omitir o repetir un archivo si no se sigue la lista numerada y la verificación intermedia. | Si una migración antigua falla (`24`), se detiene en el archivo con error y requiere `migration repair` antes de continuar. |

### Recomendación para PCForeverMX

- **Recomendación práctica y más segura**:
  1. Primero, en **Etapa 4C.2.B** (con autorización), resolver en código SQL las brechas detectadas (columna `msi_enabled_months` previa a la migración `24`, objetos faltantes de `types.ts`, buckets de Storage, `GRANT USAGE ON SCHEMA private TO authenticated` y limpieza de los 8 productos demo).
  2. Si el propietario operará directamente desde navegador y Google AI Studio sin terminal local, ejecutar mediante **SQL Editor del Panel Web por bloques controlados**, validando cada bloque con `06-verificacion-solo-lectura.sql`.
  3. Si el propietario dispone de terminal local con Supabase CLI autorizado y desea trazabilidad automática en `supabase_migrations.schema_migrations`, utilizar **`supabase db push`** sobre el proyecto nuevo enlazado (`supabase link --project-ref <NUEVO_REF>`), respaldado previamente por las verificaciones de solo lectura.

---

## 2. Procedimiento detallado paso a paso (Panel Web de Supabase + Google AI Studio)

### Paso 1. Identificar inequívocamente el proyecto nuevo de Supabase

1. Ingresar a [Supabase Dashboard](https://supabase.com/dashboard) con la cuenta del propietario.
2. Abrir el **nuevo proyecto** creado para PCForeverMX.
3. Ir a **Project Settings → General** y anotar:
   - **Project Name** (nombre asignado al nuevo proyecto).
   - **Reference ID** (identificador de 20 caracteres, ej. `abcdefghijklmnopqrst`).
   - Verificar que la URL de proyecto (`https://<Reference_ID>.supabase.co`) **es distinta** a la de la tienda anterior.

### Paso 2. Verificar que NO corresponde a la tienda anterior

1. En **Project Settings → General**, comprobar la fecha de creación (`Created at`).
2. Abrir **Authentication → Users** y confirmar que muestra **0 usuarios**.
3. Abrir **Storage → Buckets** y confirmar que muestra **0 buckets** (o ninguno de `imagenes-productos`, `videos-productos`, `fichas-tecnicas`).
4. Abrir **Table Editor** en el esquema `public` y confirmar que **no existen tablas** como `products`, `orders` o `categories`.

### Paso 3. Comprobar vía SQL que la base de datos está vacía

1. En el menú lateral izquierdo, abrir **SQL Editor → New query**.
2. Ejecutar únicamente las consultas del **Bloque A (Tablas y estado vacío)** de `06-verificacion-solo-lectura.sql`.
3. Resultado esperado: `0` tablas en `public`, `0` tablas en `private` (esquema `private` inexistente) y `0` filas en `auth.users`. **Si aparece cualquier tabla o registro previo, DETENERSE inmediatamente.**

### Paso 4. Acceder al SQL Editor y verificar ajustes de API

1. Mantener abierto **SQL Editor** con la pestaña del proyecto nuevo verificada por su `Reference ID` en la barra de direcciones.
2. En **Project Settings → API → Data API → Exposed schemas**, confirmar que contiene únicamente `public` (y `graphql_public` si aplica), **jamás `private`**.

### Paso 5. Ejecutar las migraciones en el orden exacto (cuando se autorice Etapa 4C.2.B)

> **Nota**: No ejecutar las migraciones crudas actuales sin haber aplicado antes las correcciones puente autorizadas de `02-orden-instalacion.md`.

1. Abrir un archivo a la vez siguiendo la lista numerada `01` a `26` de `02-orden-instalacion.md` (más el bloque puente Pre-24 y Post-26 autorizados en Etapa 4C.2.B).
2. Copiar el contenido íntegro de cada archivo al SQL Editor (sin seleccionar fragmentos parciales).
3. Agrupar la ejecución en **4 tramos controlados**:
   - **Tramo 1 (Catálogo, perfiles, roles y esquema `private`)**: Migraciones `01` a `10`.
   - **Tramo 2 (Servicios, configuración de sitio, Storage RLS y pedidos base)**: Migraciones `11` a `23`.
   - **Tramo 3 (Brecha Pre-24 + CLIP MSI + Etapa 3B + Etapa 4C.1)**: Bloque Pre-24 autorizado → `24` → `25` → `26`.
   - **Tramo 4 (Endurecimiento Post-26 y limpieza de demo)**: Bloque Post-26 autorizado (restaurar `USAGE ON SCHEMA private TO authenticated`, `GRANT INSERT, UPDATE` en `site_settings`, eliminar los 8 productos demo de la migración `01`).
4. Hacer clic en **Run** y esperar el mensaje `Success. No rows returned` (o confirmación verde sin errores).

### Paso 6. Verificar cada tramo antes de continuar al siguiente

- Al terminar **cada tramo**, ejecutar la sección correspondiente de `06-verificacion-solo-lectura.sql`:
  - Tras Tramo 1: comprobar que existen `categories`, `brands`, `products`, `profiles`, `user_roles`, `banners` y la función `private.has_role`.
  - Tras Tramo 2: comprobar `services`, `site_settings`, `orders`, `pricing_margins`, `product_pricing`, `pricing_settings` y las 4 políticas en `storage.objects`.
  - Tras Tramo 3: comprobar los 3 índices únicos parciales en `orders`, el trigger `trg_orders_validate_integrity`, las 6 tablas en `private.*` y las 11 RPCs `*_atomic` en `public`.
  - Tras Tramo 4: comprobar `USAGE` de `authenticated` en esquema `private`, los 3 buckets en `storage.buckets`, `0` productos en `public.products` y `0` pedidos en `public.orders`.

### Paso 7. Cómo detener la instalación si aparece un error

1. Si PostgreSQL muestra un mensaje rojo (`ERROR: ...`), **NO volver a presionar Run a ciegas ni continuar con el siguiente archivo**.
2. Copiar íntegro:
   - El número/nombre exacto del archivo que falló.
   - El código SQLSTATE y mensaje completo de error.
3. Ejecutar en una nueva pestaña el **Bloque L (Estado e integridad)** de `06-verificacion-solo-lectura.sql` para ver qué alcanzó a aplicarse (las migraciones con `BEGIN; ... COMMIT;` como la `24`, `25` y `26` se revierten limpiamente si fallan; las migraciones antiguas `01`–`23` sin `BEGIN/COMMIT` explícito pueden quedar a medias si contienen varias sentencias).
4. Seguir los pasos de `07-estrategia-recuperacion.md` antes de reintentar.

### Paso 8. Cómo identificar migraciones aplicadas y pendientes

- Si se usó **Supabase CLI**, consultar `SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;`.
- Si se usó **SQL Editor**, la tabla `supabase_migrations.schema_migrations` puede no existir o estar vacía; en ese caso, utilizar `06-verificacion-solo-lectura.sql` (Bloques A–G), que inspecciona directamente tablas, columnas, funciones, triggers e índices en `information_schema` y `pg_catalog` para determinar exactamente qué migración corresponde a cada objeto presente.

### Paso 9. Cómo evitar ejecutar accidentalmente una migración dos veces

1. Mantener un registro en papel o en el checklist de la etapa marcando cada archivo tras confirmar su verificación verde.
2. Tener en cuenta qué archivos **no son idempotentes** por sí mismos:
   - Las migraciones antiguas `01` a `23` contienen sentencias `CREATE TABLE` sin `IF NOT EXISTS` o `INSERT INTO ...` sin `ON CONFLICT DO NOTHING` (`01`, `11`, `12`, `22`); ejecutarlas dos veces lanzará error (`relation already exists` o `duplicate key`) y **no debe forzarse**.
   - Las migraciones `24`, `25` y `26` sí son idempotentes y atómicas (`BEGIN; ... COMMIT;`).
3. Si existe duda de si un archivo ya corrió, verificar primero con `06-verificacion-solo-lectura.sql` antes de volver a ejecutarlo.

### Paso 10. Cómo recuperar la instalación ante una ejecución parcial

- Remitirse íntegramente a `docs/etapa-4c2a/07-estrategia-recuperacion.md`: identificar si la migración fallida tenía `BEGIN/COMMIT`, diagnosticar la causa con consultas de solo lectura, aplicar únicamente las sentencias faltantes o corregir la brecha en una nueva migración de recuperación, y **nunca borrar ni reiniciar la base de datos sin autorización expresa**.

### Paso 11. Cómo configurar posteriormente la conexión con Google AI Studio (Etapa 4C.2.B / posterior)

1. En el proyecto nuevo de Supabase → **Project Settings → API Keys**:
   - Copiar **Project URL** (`https://<ref>.supabase.co`).
   - Copiar la llave **Publishable key** (`sb_publishable_...`) — **NO** usar claves Legacy JWT.
   - Copiar la llave **Secret key** (`sb_secret_...`) en entorno privado sin compartirla en el chat ni exponerla en `VITE_*`.
2. En **Google AI Studio → Secrets / Environment Variables** de la app, configurar:
   - Públicas (`VITE_*`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (`sb_publishable_...`), manteniendo `VITE_CLIP_DIRECT_CHECKOUT_ENABLED=false`.
   - Privadas de servidor: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (`sb_publishable_...`), `SUPABASE_SERVICE_ROLE_KEY` (`sb_secret_...`), `ORDER_STATUS_SIGNING_SECRET` (secreto nuevo ≥ 32 bytes aleatorios), manteniendo `CLIP_DIRECT_CHECKOUT_ENABLED=false` y `EMAIL_PROVIDER=disabled`.
3. Verificar en **Authentication → URL Configuration** de Supabase que el `Site URL` y las `Redirect URLs` correspondan a los orígenes HTTPS autorizados de la tienda / vista previa.

### Paso 12. Cómo crear de forma segura el primer administrador

- Ejecutar exactamente el procedimiento descrito en `docs/etapa-4c2a/08-datos-iniciales.md` (Sección 2): crear usuario vía **Authentication → Users**, verificar fila en `public.profiles`, insertar una sola fila `'admin'` en `public.user_roles` desde el SQL Editor usando su `id` real, y comprobar inicio de sesión en `/admin`.
