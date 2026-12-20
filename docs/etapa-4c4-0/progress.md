# Bitácora de Progreso — Etapa 4C.4.0 (Correcciones, Limpieza Residual y Estabilización)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.0 — Correcciones, limpieza residual y estabilización
- **Estado general:** **COMPLETADA (100%) — En espera de autorización expresa del propietario para Etapa 4C.4.A**
- **Migraciones SQL ejecutadas:** **0** (ninguna base de datos real o local modificada)
- **Dependencias instaladas/desinstaladas/actualizadas:** **0** (reservado para Etapa 4C.4.C)
- **Cambios comerciales (precios, márgenes, comisiones, MSI):** **0**

---

## Estado por bloque

| Bloque | Descripción | Estado | Evidencia / Entregables |
|---|---|---|---|
| **Bloque 0** | Bitácora viva de progreso | **Completado** | `docs/etapa-4c4-0/progress.md` |
| **Bloque 1** | Diagnóstico empírico de los dos errores de ejecución reportados | **Completado** | `docs/etapa-4c4-0/diagnostico-errores.md` — 10 rutas, `/_serverFn/*`, `/api/public/img/*`, `/favicon.png`, nginx e `<iframe>` cross-origin verificados con **0 errores reproducibles**; documentado honestamente como *no reproducidos* con solicitud de captura/texto si reaparecen. |
| **Bloque 2 (M2)** | Corrección completa de `bulkReprice` en `src/lib/pricing.functions.ts` + motor compartido | **Completado** | `src/lib/pricing-admin.shared.ts`, `src/lib/pricing.functions.ts`, `src/lib/pricing-bulk.test.ts` (8 pruebas nuevas cubriendo los 11 casos obligatorios: costo 0, `price_manual`, `margin_manual`, margen por categoría + herencia 4 niveles, ciclos/huérfanos, USD + IVA 16%, MXN + IVA, 6 modos de redondeo, `apply` vs `preview`). |
| **Bloque 3 (M3)** | Manejo explícito de errores en `loadConfig` y `getPricingAdmin` sin respaldo silencioso a `DEFAULT_PRICING` | **Completado** | `src/lib/pricing-admin.shared.ts`, `src/lib/pricing.functions.ts`, `src/components/admin/PricingPanel.tsx`, `src/components/admin/PricingSection.tsx`, `src/components/admin/ProductsPanel.tsx`, `src/lib/pricing-config-load.test.ts` (7 pruebas nuevas cubriendo los 6 estados: válida, inexistente, conexión, permisos, consulta SQL / `cats.error`, datos corruptos). |
| **Bloque 4 (B1)** | Eliminación definitiva de ruta obsoleta `/api/public/video/$name` | **Completado** | Eliminado `src/routes/api/public/video.$name.ts`; regenerado `src/routeTree.gen.ts` sin ruta de video; `video-embed.test.ts` conservado; aserción negativa agregada en `sql-schema-coherence.test.ts`. |
| **Bloque 5 (B2)** | Limpieza total de `datasheet_url` en SQL, tipos y servidor | **Completado** | Eliminado de `supabase/migrations/20261208000100_core_auth_and_catalog.sql` (`products` pasa de 40 a 39 columnas), `src/integrations/supabase/types.ts`, `src/lib/admin.shared.ts`, `src/lib/admin.functions.ts`; actualizado `05-verificacion-posterior.sql` (`ok_0_datasheet_url_column`), `01-inventario-sql-definitivo.md` y hashes SHA-256 en `03-orden-instalacion.md`. |
| **Bloque 6 (B3)** | Revisión histórica de slugs `tarjetas-de-video` y `gamer` en migración `06` | **Completado (sin sustitución automática)** | Inspección de migraciones legadas confirmó ambigüedad comercial (`componentes` abarca 8 grupos de márgenes distintos; `gaming` no es unívoco entre `PC Gamer` 20% y `Accesorios Gamer` 30%). Se conservó intacta la migración `06` sin inventar relaciones comerciales y se documentaron opciones concretas para decisión del propietario. |
| **Bloque 7 (B4)** | Documentación completa de variables CSRF | **Completado** | Actualizado `docs/etapa-4c3c/08-variables-entorno.md` con tabla completa (`APP_PUBLIC_URL`, `APP_URL`, `PUBLIC_APP_URL`, `SITE_URL`, `VITE_PUBLIC_SITE_URL`, `NG_ALLOWED_HOSTS`, `NODE_ENV`), combinación en `Set`, reglas dev/preview/producción y guías para Google AI Studio y producción. |
| **Bloque 8** | Revisión documental de financiamiento manual y tabla comparativa `$12,000 MXN` | **Completado** | `docs/etapa-4c4-0/financiamiento-actual.md` — fórmulas exactas verificadas en código y tabla completa de `$12,000 MXN` (Contado, Transferencia, Enlace 1 exhibición y 3/6/9/12/18/24 MSI). |
| **Bloque 9** | Auditoría documental de dependencias sin uso y `GHSA-67mh-4wv8-2f99` | **Completado** | `docs/etapa-4c4-0/dependencias-pendientes.md` — trazado exacto `drizzle-kit -> @esbuild-kit/esm-loader -> @esbuild-kit/core-utils -> esbuild@0.18.20`, análisis de `input-otp` / `src/components/ui/input-otp.tsx`, `drizzle-orm`, `postgres`, `drizzle.config.ts` y plan para Etapa 4C.4.C. |
| **Verificaciones finales** | Compilación, TypeScript, pruebas, ESLint, auditoría de rutas y bundles | **Completado** | `npx tsc --noEmit`: 0 errores; `bun test`: **123/123 aprobadas (22 archivos)**; `npm run build`: exitoso; `eslint` código: **0 errores** (12 warnings preexistentes); 0 residuos en `src/`, `routeTree.gen.ts` y `.output/`. |
| **Informe final** | Informe estructurado de 22 puntos | **Completado** | `docs/etapa-4c4-0/informe-final.md` |
