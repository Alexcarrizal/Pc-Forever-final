# Revisión de Dependencias sin Uso y Vulnerabilidad Transitoria — PCForeverMX (Etapa 4C.4.0)

> **Alcance estricto:** Auditoría de solo lectura para preparar la limpieza controlada de la **Etapa 4C.4.C**. **No se desinstaló, instaló ni actualizó ningún paquete ni se modificó `package.json` ni `bun.lock` durante la Etapa 4C.4.0.**

## 1. Resumen de dependencias revisadas

| Paquete | Ubicación en `package.json` | Versión declarada / resuelta | Uso real en `src/` | Impacto de seguridad (`bun audit`) | Propuesta para Etapa 4C.4.C |
|---|---|---|---|---|---|
| `input-otp` | `dependencies` | `^1.4.2` / `1.5.0` | **Sin uso funcional.** Solo importado por el componente huérfano `src/components/ui/input-otp.tsx`, que no tiene ningún importador en todo el proyecto tras retirar OTP de invitados en Etapa 4C.3.A/B. | Ninguna vulnerabilidad reportada. | Eliminar `src/components/ui/input-otp.tsx` y desinstalar `input-otp`. |
| `drizzle-kit` | `devDependencies` | `0.x` / `0.31.11` | **0 imports en `src/`.** Solo referenciado en `drizzle.config.ts` (archivo legado de migraciones Lovable con `LOVABLE_DB_MIGRATION_URL` y `drizzle/schema.ts` vacío). El esquema SQL oficial de PCForeverMX vive en `supabase/migrations/`. | **Causa directa de la única vulnerabilidad de `bun audit`** (`esbuild@0.18.20`, moderada `GHSA-67mh-4wv8-2f99`). | Evaluar con el propietario si Lovable requiere conservar `drizzle.config.ts` / `drizzle/`; si no se usa Drizzle en el flujo de Supabase, desinstalar `drizzle-kit` (elimina `esbuild@0.18.20` al instante). |
| `drizzle-orm` | `devDependencies` | `0.x` / `0.45.4` | **0 imports en `src/`** ni en scripts activos. Aparece además como *optional peer* de `db0@0.3.4` (dependencia de `nitro`), pero `nitro` no requiere `drizzle-orm` instalado. | Ninguna vulnerabilidad reportada. | Desinstalar junto con `drizzle-kit` en Etapa 4C.4.C (verificando `vite build` y tests). |
| `postgres` | `devDependencies` | `^3.4.9` / `3.4.10` | **0 imports en `src/`** ni en scripts activos. Aparece como *optional peer* de `drizzle-orm`. La app se conecta exclusivamente mediante `@supabase/supabase-js`. | Ninguna vulnerabilidad reportada. | Desinstalar junto con `drizzle-kit` y `drizzle-orm` en Etapa 4C.4.C. |
| `esbuild` | Transitoria (no declarada directamente en `package.json`) | `0.18.20`, `0.25.12`, `0.28.2` | No importado por `src/`. Requerido por toolchain de compilación (`vite`, `tsx`, `@tanstack/router-plugin`) y por `drizzle-kit`. | **`esbuild@0.18.20`** afectada por **`GHSA-67mh-4wv8-2f99`** (severidad moderada, afecta `<=0.24.2`). Las copias `0.25.12` y `0.28.2` **no** están afectadas. | Se resuelve automáticamente al retirar `drizzle-kit` en Etapa 4C.4.C. |

---

## 2. Origen exacto de la vulnerabilidad `GHSA-67mh-4wv8-2f99`

Verificado directamente mediante `bun why esbuild` y `bun audit`:

```text
esbuild@0.18.20  (VULNERABLE: <= 0.24.2 -> GHSA-67mh-4wv8-2f99, severidad moderada)
  └─ @esbuild-kit/core-utils@3.3.2 (requiere ~0.18.20)
     └─ @esbuild-kit/esm-loader@2.6.5 (requiere ^3.3.2)
        └─ drizzle-kit@0.31.11 (requiere ^2.5.5)
           └─ dev pc-forever (requiere 0.x)
```

### Confirmación de las otras copias de `esbuild` instaladas
- `esbuild@0.28.2` (vía `tsx@4.23.15` ← `vite@8.4.2` y `drizzle-kit@0.31.11`): **NO vulnerable** (`> 0.24.2`).
- `esbuild@0.25.12` (vía `drizzle-kit@0.31.11`, `vite@8.4.2` / `@tanstack/router-plugin` / `unplugin`): **NO vulnerable** (`> 0.24.2`).

### Evaluación de riesgo actual
- **Naturaleza de `GHSA-67mh-4wv8-2f99`:** Permite que un sitio externo envíe peticiones al servidor de desarrollo local de `esbuild` (`serve` mode).
- **Exposición real en producción:** **Nula**, ya que `drizzle-kit` es `devDependency` y no forma parte del bundle de cliente (`.output/public/`) ni del servidor de producción (`.output/server/`).
- **Exposición en desarrollo:** Mínima/nula porque `drizzle-kit` no se ejecuta en `npm run dev` ni en la aplicación, aunque su presencia mantiene 1 alerta moderada en `bun audit`.

---

## 3. Verificación del componente huérfano `src/components/ui/input-otp.tsx`

- **Archivo:** `src/components/ui/input-otp.tsx` (73 líneas, 2,232 bytes).
- **Importación interna:** `import { OTPInput, OTPInputContext } from "input-otp";`.
- **Referencias en todo `src/`:** **0** archivos importan `input-otp.tsx`, `InputOTP`, `InputOTPGroup`, `InputOTPSlot` o `InputOTPSeparator`.
- **Origen histórico:** Plantilla UI de shadcn utilizada durante la fase anterior de verificación OTP por correo para pedidos invitados (eliminada definitivamente en Etapa 4C.3.A/B).

---

## 4. Verificación de artefactos Drizzle en raíz

Se encontraron los siguientes archivos heredados de la etapa original con Lovable:
- `drizzle.config.ts` (apunta a `./drizzle/schema.ts`, salida `./drizzle/migrations`, variable `LOVABLE_DB_MIGRATION_URL`).
- `drizzle/schema.ts` (archivo vacío: `// auto-generated and intentionally left blank, do not edit`).
- `drizzle/migrations/` (9 archivos SQL históricos `0000`–`0008` anteriores a la consolidación de las 6 migraciones canónicas en `supabase/migrations/`).

> **Advertencia de compatibilidad antes de Etapa 4C.4.C:** Debido a que `AGENTS.md` menciona sincronización histórica con Lovable, antes de eliminar `drizzle.config.ts` y `drizzle/` en la Etapa 4C.4.C el propietario debe confirmar si todavía usa el ejecutor de migraciones de Lovable o si todas las migraciones se aplicarán exclusivamente desde `supabase/migrations/` en su nuevo proyecto Supabase.

---

## 5. Propuesta ordenada de mantenimiento para Etapa 4C.4.C

1. Eliminar `src/components/ui/input-otp.tsx` y retirar `input-otp` de `dependencies`.
2. Con confirmación del propietario sobre el desuso de Drizzle/Lovable DB migrations:
   - Retirar `drizzle-kit`, `drizzle-orm` y `postgres` de `devDependencies`.
   - Archivar o eliminar `drizzle.config.ts` y `drizzle/`.
3. Regenerar `bun.lock` limpiamente y ejecutar:
   - `bun audit` → confirmar **0 vulnerabilidades** (desaparición de `esbuild@0.18.20`).
   - `npx tsc --noEmit`, `bun test`, `npm run build` y `npx eslint . --rule 'prettier/prettier: off'`.
4. Verificar que no quede ninguna regresión en Nitro/Vite/TanStack Start (`db0` solo declara `drizzle-orm` como `optional peer`, por lo que su retiro no afecta el build).
