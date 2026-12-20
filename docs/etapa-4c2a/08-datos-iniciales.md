# Clasificación de Datos Iniciales y Alta Segura del Primer Administrador — PCForeverMX (Etapa 4C.2.A)

> **Principio obligatorio**: La nueva base de datos de PCForeverMX debe iniciar **limpia de productos, clientes, pedidos y usuarios comerciales anteriores**.  
> **Estado**: Solo clasificación y diseño de procedimiento. No ejecutar todavía.

---

## 1. Clasificación de datos identificados en migraciones y código

### A. Datos estructurales indispensables para que la aplicación arranque

1. **Registro singleton `public.site_settings (id = true)`** _(Migración 12)_: Sin esta fila (o sus valores por defecto), las consultas del panel administrativo (`saveSiteSettings`, `savePricingConfig`) requieren `upsert` y la portada/checkout esperan configuración global.
2. **Registro singleton `public.pricing_settings (id = true)`** _(Migración 22 + 24)_: Almacena el modo de redondeo, umbrales, comisiones base, IVA, activación/mínimo MSI y tasas por plazo (`clip_msi_rates`). Su ausencia impediría calcular precios y comisiones consistentes en el servidor.
3. **Buckets en `storage.buckets`** _(faltantes en las 26 migraciones actuales)_: Registros estructurales para `'imagenes-productos'`, `'videos-productos'` y `'fichas-tecnicas'` con `public = false`.
4. **Tipos/Enums estructurales**: `public.app_role` (`'admin'`, `'moderator'`, `'user'`).

### B. Configuraciones iniciales operativas recomendadas

1. **Grupos base en `public.pricing_margins`** _(Migración 22)_: 20 categorías de margen estándar (`Mouse / Teclado`, `RAM`, `SSD`, `Tarjetas de video`, `Otros`, etc.). Son configuraciones comerciales ajustables desde el panel administrativo (`PricingPanel`), sin precios de venta ni productos ligados.
2. **Categorías y marcas base** _(Migración 01, líneas 74–91)_: 12 categorías iniciales (`computadoras`..`servicios`) y 12 marcas (`hp`..`yeyian`). Son taxonómicas y editables; pueden conservarse como catálogo taxonómico inicial o personalizarse antes de publicar productos, **desvinculadas de los 8 productos demo**.
3. **Servicios técnicos base en `public.services`** _(Migración 11)_: 9 servicios técnicos con texto referencial (`Mantenimiento preventivo`, `Cambio de SSD`, etc.). Deben revisarse con el propietario antes de pasar a producción para confirmar precios y descripciones vigentes o dejarlos desactivados (`is_active = false`) hasta validarlos.

### C. Datos comerciales de la tienda anterior / de prueba (NO deben quedar en la nueva tienda)

1. **8 productos sembrados en `public.products`** por `20260805173142_8622e93d-aa7a-419b-8f6f-e9c5447a3ae5.sql` (líneas 93–150):
   - `pc-gamer-forge-rtx4070`
   - `laptop-asus-rog-strix-g16`
   - `monitor-msi-optix-27`
   - `ssd-kingston-nv3-2tb`
   - `laptop-hp-victus-15`
   - `mini-pc-intel-nuc-i5`
   - `teclado-corsair-k70-pro`
   - `router-asus-ax5400`
   - **Acción requerida**: En la instalación de la nueva BD (Etapa 4C.2.B), omitir o eliminar inmediatamente estos 8 registros para arrancar con `0` productos en `public.products`.
2. **Clientes, pedidos, cotizaciones de ensamble, reservas, webhooks, alertas y desafíos OTP**: Ninguna migración inserta registros en `orders`, `profiles`, `user_roles`, `assembly_quotes`, `private.*`. Estas tablas deben iniciar con **0 registros**.
3. **Referencias a usuarios anteriores**: Verificado en las 26 migraciones — **cero UUIDs ni correos hardcodeados**.

### D. Datos ficticios o de demostración en el código de interfaz (referencia estática)

- `src/lib/blog-data.ts`: Contiene 3 artículos informativos estáticos (no residen en base de datos).
- `src/routes/index.tsx` y `src/lib/store-data.ts`: Textos institucionales, reseñas estáticas y datos de contacto de PC Forever (`WHATSAPP_URL`, garantías, horarios) en código fuente; no requieren inserción en Supabase.

---

## 2. Procedimiento seguro para crear posteriormente el primer usuario administrador

> **Reglas estrictas**:
>
> - Prohibido usar contraseñas predeterminadas en scripts SQL o código.
> - Prohibido exponer botones, rutas o políticas RLS que permitan auto-asignarse el rol `admin` desde el navegador.
> - Toda asignación inicial de administrador se realiza directamente desde el **panel privado de Supabase** (Authentication + SQL Editor con privilegios de administrador del proyecto).

### Pasos a seguir en la etapa de instalación (no ejecutar aún)

1. **Crear la cuenta del propietario en Supabase Auth**:
   - En el proyecto nuevo de Supabase → **Authentication → Users → Add user → Create new user** (o enviar invitación por correo **Invite user** para que el propietario defina su propia contraseña fuerte y active MFA/2FA si lo desea).
   - Nunca fijar contraseñas genéricas ni compartir credenciales por chat.
2. **Verificar creación automática del perfil**:
   - Confirmar que el trigger `on_auth_user_created` insertó la fila correspondiente en `public.profiles` con el `id` (`uuid`) recién creado en `auth.users`.
3. **Obtener el UUID exacto por correo en el SQL Editor** (solo verificación previa):
   ```sql
   SELECT id, email, created_at, email_confirmed_at
   FROM auth.users
   WHERE email = 'correo-del-administrador@dominio.com';
   ```
4. **Asignar el rol `admin` de forma explícita y atómica** (cuando se autorice):
   ```sql
   INSERT INTO public.user_roles (user_id, role)
   SELECT id, 'admin'::public.app_role
   FROM auth.users
   WHERE email = 'correo-del-administrador@dominio.com'
   ON CONFLICT (user_id, role) DO NOTHING;
   ```
5. **Validar que no existen otros administradores ni escalación posible**:
   - Confirmar que `SELECT count(*) FROM public.user_roles WHERE role = 'admin';` devuelve exactamente `1`.
   - Iniciar sesión en `/admin` desde el navegador del propietario y verificar que `getMyRoles` devuelve `{ roles: ['admin'], isAdmin: true }`.
   - Confirmar con una segunda cuenta de prueba sin rol que `getMyRoles` devuelve `{ roles: [], isAdmin: false }` y recibe `Forbidden` al intentar abrir cualquier ruta administrativa.
