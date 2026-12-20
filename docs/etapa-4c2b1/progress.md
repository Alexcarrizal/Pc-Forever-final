# Bitácora de Progreso — Etapa 4C.2.B.1 (PCForeverMX)

- **Estado general**: En progreso
- **Alcance**: Preparación y validación estática de scripts SQL complementarios (`Pre-24` y `Post-26`), consultas de solo lectura, auditoría de seguridad RLS/GRANT, unificación de variables de entorno y pruebas automatizadas (sin ejecución contra ninguna base de datos real).

## Bloques de trabajo

- [x] **Bloque 0 — Revisión de código, migraciones y discrepancias**: Verificadas las 26 migraciones en `supabase/migrations/`, `supabase/pcforevermx_schema.sql`, `src/integrations/supabase/types.ts`, motor de precios (`src/lib/pricing.ts`, `src/lib/pricing.functions.ts`), cotizador (`src/lib/assembly.*`), storage (`/api/public/img/$name.ts`, `ProductsPanel.tsx`) y variables de entorno (`clip.server.ts`, `csrf-config.ts`, `.env.example`).
- [ ] **Bloque 1 — Corrección CSRF/env y scripts SQL (`01-pre-24.sql`, `02-post-26.sql`)**: Alineación de `APP_PUBLIC_URL` en `csrf-config.ts` y redacción completa de `01-pre-24.sql` y `02-post-26.sql`.
- [ ] **Bloque 2 — Guías, verificaciones y auditorías**: Redacción de `03-orden-definitivo-instalacion.md`, `04-verificacion-previa.sql`, `05-verificacion-posterior.sql`, `06-auditoria-permisos-rls.md`, `07-creacion-primer-administrador.md`, `08-estrategia-recuperacion.md`, `09-discrepancias-resueltas.md`.
- [ ] **Bloque 3 — Pruebas automatizadas y validación estática**: Creación de `src/lib/clip-stage4c2b1.test.ts` y ejecución de `tsc`, `bun test`, `eslint` y compilación de producción.
- [ ] **Bloque 4 — Informe final**: Redacción de `10-informe-final.md`, actualización de bitácora y entrega del reporte de 18 puntos.
