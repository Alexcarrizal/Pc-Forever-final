# 02 — Resolución de Vulnerabilidades y Auditoría de Paquetes (Etapa 4C.4.C)

## 1. Estado inicial

Al iniciar la Etapa 4C.4.C, `bun audit` reportaba **1 vulnerabilidad moderada**:

- **Paquete afectado**: `esbuild@0.18.20` (rango vulnerable: `<= 0.24.2`).
- **Advisory**: `GHSA-67mh-4wv8-2f99` (*esbuild enables any website to send any requests to the development server and read the response*).
- **Cadena de dependencia**: `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader` → `@esbuild-kit/core-utils` → `esbuild@0.18.20`.
- **Otras copias de `esbuild` en el grafo**: `0.25.12` y `0.28.2` (vía `vite > tsx > esbuild` y `@tanstack/router-plugin > unplugin > esbuild`), ambas fuera del rango vulnerable (`> 0.24.2`).

## 2. Acción correctiva aplicada

- Se retiró `drizzle-kit` (junto con `drizzle-orm`, `postgres` e `input-otp`) usando exclusivamente `bun remove`, regenerando `bun.lock` de forma nativa.
- No se realizaron actualizaciones masivas ni cambios de versiones mayores en el stack activo (`vite`, `@tanstack/react-start`, `react`, `nitro`, `@supabase/supabase-js`).

## 3. Resultado posterior (`bun audit`)

```text
bun audit v1.4.5 (a7733435c)
No vulnerabilities found (checked 501 packages)
```

- **Críticas**: 0
- **Altas**: 0
- **Moderadas**: 0 (resuelta `GHSA-67mh-4wv8-2f99` al eliminar `esbuild@0.18.20`)
- **Bajas**: 0
- **Paquetes auditados**: 501 (reducción limpia tras retirar la cadena de Drizzle/esbuild-kit e `input-otp`).
