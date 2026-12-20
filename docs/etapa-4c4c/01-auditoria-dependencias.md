# 01 — Auditoría de Dependencias (Etapa 4C.4.C)

## 1. Inventario y verificación de dependencias heredadas

Se auditaron las dependencias declaradas en `package.json` y resueltas en `bun.lock` frente a todos los archivos fuente (`src/`), configuraciones (`vite.config.ts`, `tsconfig.json`, `eslint.config.js`) y scripts activos.

### Dependencias retiradas (confirmadas sin uso activo)

| Paquete / Artefacto | Sección / Ubicación | Motivo de retiro | Evidencia verificada |
| --- | --- | --- | --- |
| `drizzle-kit` | `devDependencies` | Herramienta de migración heredada de Lovable; la app usa exclusivamente 6 migraciones SQL canónicas en `supabase/migrations/`. Único origen de `esbuild@0.18.20` vulnerable. | 0 referencias en `src/`; única referencia en `drizzle.config.ts`. |
| `drizzle-orm` | `devDependencies` | ORM no utilizado; todas las consultas se ejecutan mediante `@supabase/supabase-js`. | 0 referencias en `src/` y configuraciones. |
| `postgres` | `devDependencies` | Driver PostgreSQL directo sin uso; opcional solo para `drizzle-orm`. | 0 referencias en `src/` y configuraciones. |
| `drizzle.config.ts` y `drizzle/` | Raíz del proyecto | Configuración heredada apuntando a `LOVABLE_DB_MIGRATION_URL`, `drizzle/schema.ts` vacío y 9 migraciones históricas duplicadas de Lovable (`0000`–`0008`). | Sustituidos íntegramente por las 6 migraciones canónicas en `supabase/migrations/`; archivo histórico oficial permanece intacto en `docs/archive/supabase-migrations-legacy-26/`. |
| `input-otp` | `dependencies` | Paquete de campos OTP retirado tras la cancelación definitiva de pagos directos CLIP/OTP. | 0 consumidores en `src/routes/auth.tsx` y resto de la aplicación; solo importado por el componente huérfano `src/components/ui/input-otp.tsx`. |
| `src/components/ui/input-otp.tsx` | UI huérfana | Componente sin consumidores en ninguna ruta o módulo. | 0 imports en todo el repositorio. |

### Dependencias conservadas y justificadas

| Paquete | Motivo de conservación |
| --- | --- |
| `@supabase/supabase-js` | Cliente principal de autenticación, base de datos y almacenamiento. |
| `@tanstack/react-router`, `@tanstack/react-start`, `@tanstack/router-plugin`, `@tanstack/react-query` | Framework SSR, enrutamiento tipado, funciones de servidor y caché de consultas. |
| `jimp` | Generación pura en JS de imágenes sociales 1200×630 (`src/lib/share-image.server.ts`, sin WASM). |
| `jspdf`, `jspdf-autotable` | Exportación de cotizaciones en `src/lib/quote-pdf.ts` (`QuotePrint.tsx`). |
| `zod` | Validación estricta de entradas en cliente y servidor. |
| `lucide-react`, `@radix-ui/*`, `sonner`, `clsx`, `tailwind-merge`, `class-variance-authority`, `tailwindcss`, `tw-animate-css` | Biblioteca de componentes UI y estilos activos. |
| `react-hook-form`, `recharts`, `vaul`, `cmdk`, `embla-carousel-react`, `react-day-picker`, `date-fns`, `react-resizable-panels`, `@hookform/resolvers`, `vite-tsconfig-paths` | Dependencias base de scaffolding UI/tooling sin vulnerabilidades ni impacto en el bundle de producción (tree-shaken cuando no se importan). Se decidió no hacer limpiezas masivas de componentes shadcn/ui sin riesgo de seguridad. |

## 2. Validación incremental ejecutada

1. **Grupo 1 (`drizzle-kit`, `drizzle-orm`, `postgres`, `drizzle.config.ts`, `drizzle/`)**:
   - Retiro ejecutado mediante `bun remove drizzle-kit drizzle-orm postgres` (regeneración automática de `bun.lock`, sin edición manual).
   - Verificación inmediata: `npx tsc --noEmit` (0 errores), `bun test` (155 pass / 0 fail), `npm run build` (exitoso).
2. **Grupo 2 (`input-otp`, `src/components/ui/input-otp.tsx`)**:
   - Retiro ejecutado mediante `bun remove input-otp`.
   - Verificación inmediata: `npx tsc --noEmit` (0 errores), `bun test` (155 pass / 0 fail), `npm run build` (exitoso).
3. **Archivo histórico preservado**: `docs/archive/supabase-migrations-legacy-26/` permanece 100% intacto.
