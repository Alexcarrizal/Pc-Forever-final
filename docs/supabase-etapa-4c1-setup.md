# PCForeverMX — Etapa 4C.1: Evaluación de Proveedor de Correo y Compatibilidad con Supabase

> **Estado operativo**: Documentación técnica y preparación controlada.  
> Ninguna migración SQL ha sido ejecutada contra Supabase real, ningún proveedor de correo real ha sido contratado ni activado y los pagos directos con CLIP permanecen desactivados (`CLIP_DIRECT_CHECKOUT_ENABLED=false`, `VITE_CLIP_DIRECT_CHECKOUT_ENABLED=false`).

---

## 1. Evaluación y recomendación del proveedor de correo electrónico (Bloque 6)

### 1.1 Requisitos técnicos y de negocio para PCForeverMX

El flujo de recuperación de pedidos para invitados en `/pago` necesita enviar correos transaccionales con:

1. **Desacoplamiento de `auth.users`**: Los compradores invitados (`orders.user_id IS NULL`) no deben recibir cuentas implícitas ni tokens de sesión en Supabase Auth solo para consultar el estado de un pedido.
2. **Baja latencia y alta entregabilidad en México**: Correos OTP con vigencia de 10 minutos deben llegar en segundos a Gmail, Outlook/Hotmail, Yahoo y dominios corporativos `.mx`.
3. **Autenticación DNS completa**: Soporte nativo para SPF, DKIM y alineación DMARC bajo dominio propio (por ejemplo `pedidos@pcforever.com.mx`).
4. **Cero dependencias pesadas y fail-closed**: Operación por HTTPS estándar (`fetch`), sin secretos en frontend y con bloqueo seguro (`DisabledEmailProvider`) cuando faltan credenciales.
5. **Economía en etapa inicial**: Capa gratuita real o costo mínimo sin contratos forzosos para volumen bajo/medio de recuperación OTP.

### 1.2 Comparativa de alternativas

| Criterio                                             | **Resend** _(Recomendado)_                                 | Postmark                  | Amazon SES                                              | Brevo                                       | Supabase Auth (nativo)                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------- | ------------------------- | ------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Compatibilidad con invitados (`user_id IS NULL`)** | Total (API transaccional pura)                             | Total                     | Total                                                   | Total                                       | **Inadecuado directo**: orientado a usuarios en `auth.users`, no a OTP por pedido anónimo |
| **Integración en Node/TanStack (`fetch`)**           | 1 endpoint REST JSON (`POST /emails`), sin SDK obligatorio | 1 endpoint REST JSON      | Compleja (firma AWS SigV4 o SDK pesado)                 | 1 endpoint REST JSON                        | Limitado a plantillas Auth internas                                                       |
| **Capa gratuita / arranque**                         | 3,000 correos/mes (100/día) sin costo inicial              | 100 correos/mes en prueba | Pago por uso (~$0.10 USD / 1,000) tras salir de sandbox | 300 correos/día (marca promocional/límites) | Solo Auth (~2-4 correos/h sin SMTP propio)                                                |
| **Entregabilidad / Reputación transaccional**        | Muy alta (SPF/DKIM automatizados)                          | Excelente                 | Alta (requiere warm-up y gestión de rebotes)            | Media-alta (mezcla marketing/transaccional) | Depende del SMTP externo configurado                                                      |
| **Curva operativa y DNS**                            | Mínima (asistente claro para `pcforever.com.mx`)           | Baja                      | Alta (IAM, sandbox review, SNS)                         | Baja-media                                  | N/A                                                                                       |

### 1.3 Recomendación oficial

Se recomienda **Resend** como proveedor transaccional principal para PCForeverMX cuando se autorice la activación en etapas posteriores, con **Postmark** como alternativa secundaria de respaldo gracias a su interfaz desacoplada.

**Justificación técnica:**

- La interfaz `EmailProvider` en `src/lib/email-provider.server.ts` desacopla completamente la lógica de negocio (`initiateGuestOrderRecoveryChallenge`) del proveedor concreto.
- `ResendEmailProvider` ya quedó implementado detrás de `EMAIL_PROVIDER=resend` sin instalar paquetes externos ni emitir llamadas reales mientras `EMAIL_PROVIDER=disabled` permanezca activo.
- **No se recomienda usar el correo interno de Supabase Auth** para códigos OTP de pedidos de invitados: el rate limit interno de Supabase Auth es muy restrictivo (sin SMTP personalizado) y acoplaría pedidos sin cuenta con identidades en `auth.users`.

### 1.4 Requisitos previos antes de activar el envío real (etapas futuras)

1. Verificar el dominio de PCForeverMX (`SPF`, `DKIM` y política `DMARC` en DNS).
2. Definir un remitente dedicado sin privilegios administrativos (ej. `PC Forever <notificaciones@pcforever.com.mx>`).
3. Configurar en el servidor (nunca en variables `VITE_*`):
   - `EMAIL_PROVIDER=resend`
   - `EMAIL_FROM=PC Forever <notificaciones@pcforever.com.mx>`
   - `RESEND_API_KEY=<llave_privada_de_servidor>`

---

## 2. Arquitectura desacoplada implementada en código

En `src/lib/email-provider.server.ts`:

- `EmailProvider`: contrato único (`sendGuestOrderVerificationEmail`).
- `DisabledEmailProvider`: **activo por defecto** (`EMAIL_PROVIDER=disabled`); retorna `{ ok: false }` de manera fail-closed y nunca realiza solicitudes de red.
- `SimulatedMemoryEmailProvider`: simulador en memoria para desarrollo controlado y pruebas automatizadas (`EMAIL_PROVIDER=memory` permitido solo cuando `NODE_ENV !== "production"`). Incluye `setFailureMode()` para probar tolerancia a fallos de entrega.
- `ResendEmailProvider`: cliente REST con timeout de 8s vía `AbortController`; únicamente se instancia cuando `EMAIL_PROVIDER=resend` y existen `RESEND_API_KEY` + `EMAIL_FROM` en variables del servidor.
- `buildGuestOrderVerificationEmailContent`: genera asunto, texto plano y HTML con escape estricto (`escapeHtml`) y validación de esquema URL (`http:`/`https:`).

---

## 3. Documentación completa de compatibilidad con Supabase (Bloque 7)

### 3.1 Orden exacto de ejecución de las 26 migraciones SQL

Para levantar una base de datos limpia desde cero —o aplicar la Etapa 4C.1 sobre un entorno que ya cuenta con las 25 migraciones previas— se debe respetar estrictamente el orden cronológico en `supabase/migrations/`:

1. `20260805173142_8622e93d-aa7a-419b-8f6f-e9c5447a3ae5.sql`
2. `20260805174324_019b2722-0b2a-438a-8495-8945ba5c2cc3.sql`
3. `20260805174341_e42e6e13-db20-4ac6-90d7-1b1a41e009cc.sql`
4. `20260805175630_ea6dd2a8-2734-45c9-bdda-cfe07d357ca7.sql`
5. `20260805180320_165ca849-40b1-4f0c-9dbf-d24570bee99e.sql`
6. `20260805180404_55f23741-f9f3-4d34-9220-948ff05d82b0.sql`
7. `20260805185246_498d5cb9-2fda-4789-9fd8-40ea01df5b9f.sql`
8. `20260805191256_01d39981-d98f-4c18-ba16-98e0806853b9.sql`
9. `20260805215244_412a6b8b-1db1-4c92-977a-90d56f453205.sql`
10. `20260806001013_a8223aec-cd39-4879-9f21-025f5948f81f.sql`
11. `20260806004219_efc99fbf-c2ea-4977-a1fc-9f73feebc752.sql`
12. `20260806005625_72957eac-2e6e-4b4d-9a5b-aebfb951f275.sql`
13. `20260806222747_f7a7147a-e30d-4336-8f98-b81d78c34d06.sql`
14. `20260806233205_20a3ff50-0b70-4560-a6d4-8533ec3dd716.sql`
15. `20260806233235_04a25041-f23a-477c-a3cf-009bc73e7833.sql`
16. `20260807000223_ab89c164-7473-47ae-b747-19baabf64638.sql`
17. `20260809200135_c4b8f61c-26b6-4e10-b586-56fdefda6e64.sql`
18. `20260809220046_c7ee63f5-d8b9-460e-b0b8-345c36667cf5.sql`
19. `20260820183437_4eeeeba8-b0bc-4a33-90b7-50be5f5ccc23.sql`
20. `20260821171338_8b0b5bc6-b547-4dc5-9176-797571efaaa9.sql`
21. `20260911003351_95b61e32-9d1a-49e5-8fc6-255abb1783b4.sql`
22. `20260929225606_94ad8773-a4ee-42d3-a97a-5f104f4f5dc9.sql`
23. `20260930002231_fea14402-f42a-48e3-ae2f-63709f469939.sql`
24. `20261204000000_clip_msi_config.sql`
25. `20261205000000_clip_checkout_stage3b.sql`
26. **`20261207000000_etapa4c1_recovery_security.sql`** _(Nueva — Etapa 4C.1, sin ejecutar)_

### 3.2 Matriz de dependencias y objetos creados por `20261207000000_etapa4c1_recovery_security.sql`

| Objeto                                                    | Tipo                   | Esquema   | Dependencias                                                                                           | Propósito y acceso                                                                                                                                                                   |
| --------------------------------------------------------- | ---------------------- | --------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `private.recovery_rate_limits`                            | Tabla                  | `private` | Esquema `private` (`20261205000000`)                                                                   | Cubetas persistentes de límite de tasa (`bucket_key`, `attempt_count`, `window_expires_at`, `updated_at`). Solo `service_role`.                                                      |
| `private.guest_order_verification_challenges`             | Tabla                  | `private` | `public.orders(id)` (`ON DELETE CASCADE`)                                                              | Desafíos OTP/enlace de un solo uso con `email_hash` y `code_hash` (nunca códigos/correos en claro). Solo `service_role`.                                                             |
| `public.check_recovery_rate_limit_atomic`                 | RPC `SECURITY DEFINER` | `public`  | `private.assert_service_role_caller()`, `private.recovery_rate_limits`                                 | Verifica y actualiza hasta 12 cubetas en orden determinista con `FOR UPDATE` y purga acotada de filas expiradas. Solo `service_role`.                                                |
| `public.create_guest_order_verification_challenge_atomic` | RPC `SECURITY DEFINER` | `public`  | `private.assert_service_role_caller()`, `public.orders`, `private.guest_order_verification_challenges` | Bloquea pedido (`FOR UPDATE`), verifica `user_id IS NULL`, aplica cooldown y límite de reenvíos en 60 min, invalida códigos anteriores e inserta nuevo desafío. Solo `service_role`. |
| `public.verify_guest_order_verification_challenge_atomic` | RPC `SECURITY DEFINER` | `public`  | `private.assert_service_role_caller()`, `private.guest_order_verification_challenges`                  | Bloquea desafío activo (`FOR UPDATE`), valida vigencia e intentos (`max_attempts`), invalida al agotar intentos y marca `consumed_at` atómicamente (uso único). Solo `service_role`. |

### 3.3 Garantías de seguridad en PostgreSQL / Supabase

- **Aislamiento de esquema `private`**: No está expuesto en PostgREST (`exposed schemas`), y además la migración ejecuta `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.
- **Anti-escalamiento `search_path`**: Las tres funciones usan `SECURITY DEFINER` con `SET search_path = public, private, pg_temp`.
- **Verificación de invocador**: Todas inician con `PERFORM private.assert_service_role_caller();` y revocan `EXECUTE` a `PUBLIC`, `anon` y `authenticated`.
- **Transacción atómica e idempotente**: Envuelta en `BEGIN; ... COMMIT;` con `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION` y comprobación explícita de la dependencia `private.assert_service_role_caller()`.
- **Tipos TypeScript sincronizados**: `src/integrations/supabase/types.ts` ya incluye las firmas exactas de los tres nuevos RPCs bajo `Database["public"]["Functions"]`.

### 3.4 Variables de entorno documentadas en `.env.example`

- `ORDER_STATUS_SIGNING_SECRET=` _(obligatorio en producción; independiente de CLIP y Supabase; usado para derivar claves HMAC tanto de tokens de recuperación como de hashes `code_hash`)_
- `TRUST_PROXY=false` / `TRUSTED_PROXY_HOPS=1`
- `EMAIL_PROVIDER=disabled` _(por defecto fail-closed; nunca envía correos sin configuración explícita)_
- `EMAIL_FROM=`
- `RESEND_API_KEY=` _(solo en entorno de servidor, jamás con prefijo `VITE_`)_
- `GUEST_RECOVERY_CODE_TTL_MINUTES=10` _(clamped en servidor entre 5 y 15 minutos)_
- `GUEST_RECOVERY_RESEND_COOLDOWN_SECONDS=60` _(clamped en servidor entre 15 y 300 segundos)_

### 3.5 Procedimiento futuro de aplicación y verificación (cuando se autorice)

1. **Aplicación controlada**: Ejecutar `20261207000000_etapa4c1_recovery_security.sql` mediante Supabase CLI (`supabase db push`) o SQL Editor después de confirmar que las 25 migraciones anteriores ya están aplicadas.
2. **Consultas de verificación en solo lectura post-migración**:

```sql
-- 1. Confirmar tablas privadas
SELECT schemaname, tablename
FROM pg_tables
WHERE schemaname = 'private'
  AND tablename IN ('recovery_rate_limits', 'guest_order_verification_challenges');

-- 2. Confirmar que anon y authenticated NO tienen privilegios sobre las tablas ni RPCs
SELECT grantee, table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'private'
  AND table_name IN ('recovery_rate_limits', 'guest_order_verification_challenges')
ORDER BY grantee, privilege_type;

SELECT routine_name, grantee, privilege_type
FROM information_schema.role_routine_grants
WHERE routine_schema = 'public'
  AND routine_name IN (
    'check_recovery_rate_limit_atomic',
    'create_guest_order_verification_challenge_atomic',
    'verify_guest_order_verification_challenge_atomic'
  )
ORDER BY routine_name, grantee;
```

### 3.6 Script de reversión (rollback) en caso necesario

```sql
BEGIN;

DROP FUNCTION IF EXISTS public.verify_guest_order_verification_challenge_atomic(
  text, text, text, timestamptz
);
DROP FUNCTION IF EXISTS public.create_guest_order_verification_challenge_atomic(
  uuid, text, text, text, integer, integer, integer, integer, timestamptz
);
DROP FUNCTION IF EXISTS public.check_recovery_rate_limit_atomic(jsonb, timestamptz);

DROP TABLE IF EXISTS private.guest_order_verification_challenges;
DROP TABLE IF EXISTS private.recovery_rate_limits;

COMMIT;
```
