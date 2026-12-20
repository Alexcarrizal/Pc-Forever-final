# Procedimiento Seguro de Alta del Primer Administrador — PCForeverMX (Etapa 4C.3.C)

> **Nota de seguridad:** No se ha creado ningún usuario, no se ha solicitado ni almacenado ninguna contraseña y no se incluye ninguna cuenta fija en las migraciones SQL. Este procedimiento se ejecuta únicamente cuando el propietario autorice e instale la nueva base de datos en Supabase.

## 1. Requisitos previos

1. Haber ejecutado en orden las 6 migraciones canónicas (`20261208000100` a `20261208000600`).
2. Haber ejecutado `docs/etapa-4c3c/05-verificacion-posterior.sql` y confirmado que todas las banderas de validación devuelven `true`.
3. Usar un correo electrónico corporativo o exclusivo del propietario con contraseña robusta y única (recomendado gestor de contraseñas y autenticación de dos factores en la cuenta de Supabase).

---

## 2. Paso 1 — Crear la cuenta en Supabase Auth

En **Supabase Dashboard -> Authentication -> Users -> Add user -> Create new user**:

1. Ingresar el correo del propietario.
2. Definir una contraseña robusta directamente en el panel de Supabase (nunca compartirla en chat, código fuente ni archivos del repositorio).
3. Marcar **Auto Confirm User** (o confirmar el correo mediante el enlace oficial de verificación).
4. Al crearse el usuario en `auth.users`, el trigger `on_auth_user_created` creará automáticamente su perfil base en `public.profiles` con **cero roles administrativos**.

---

## 3. Paso 2 — Asignar el rol `admin` de forma controlada (SQL Editor)

En **Supabase Dashboard -> SQL Editor** (ejecutando con rol privilegiado del panel, nunca desde el navegador):

```sql
-- Reemplazar <CORREO_DEL_PROPIETARIO> por el correo exacto creado en Supabase Auth
INSERT INTO public.user_roles (user_id, role)
SELECT u.id, 'admin'::public.app_role
FROM auth.users u
WHERE lower(u.email) = lower('<CORREO_DEL_PROPIETARIO>')
  AND u.email_confirmed_at IS NOT NULL
ON CONFLICT (user_id, role) DO NOTHING;
```

> **Protecciones integradas:**
> - Exige que el correo esté confirmado (`email_confirmed_at IS NOT NULL`).
> - Es idempotente (`ON CONFLICT DO NOTHING`).
> - No utiliza contraseñas en SQL ni altera otros usuarios.

---

## 4. Paso 3 — Verificación de solo lectura

Confirmar que exactamente el usuario esperado posee el rol `admin` y que `private.has_role` devuelve `true`:

```sql
SELECT
  u.id,
  u.email,
  u.email_confirmed_at,
  ur.role,
  private.has_role(u.id, 'admin'::public.app_role) AS verified_admin
FROM auth.users u
JOIN public.user_roles ur ON ur.user_id = u.id
WHERE ur.role = 'admin'::public.app_role;
```

---

## 5. Paso 4 — Verificación funcional en la aplicación

1. Iniciar sesión en `/admin` (o pantalla de acceso de PCForeverMX) con la cuenta recién creada.
2. Confirmar que el panel administrativo carga las secciones: Catálogo (0 productos iniciales), Categorías (12), Marcas (12), Precios y márgenes (20 grupos, tipo de cambio USD pendiente de captura diaria), Servicios (9) y Pedidos (0).
3. Verificar con una segunda cuenta de prueba (sin registro en `public.user_roles`) que:
   - No puede acceder al panel `/admin`.
   - No puede leer `pricing_settings`, `product_pricing`, `pricing_margins`, `assembly_quotes` ni pedidos ajenos.
   - No puede insertarse un registro propio en `public.user_roles` (bloqueado por RLS).

---

## 6. Buenas prácticas operativas

- Nunca compartir la `SUPABASE_SERVICE_ROLE_KEY` (`sb_secret_...`) ni credenciales de acceso en el chat, commits o variables `VITE_*`.
- Mantener la cantidad de cuentas con rol `admin` al mínimo indispensable.
- Para revocar un administrador en el futuro, eliminar únicamente su fila en `public.user_roles` (`DELETE FROM public.user_roles WHERE user_id = '<UUID>' AND role = 'admin';`).
