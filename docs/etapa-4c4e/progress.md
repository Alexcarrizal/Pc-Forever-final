# Progreso — Etapa 4C.4.E (Correcciones Derivadas de la Auditoría Independiente)

**Proyecto:** PCForeverMX  
**Fecha de inicio:** 2026-12-09  
**Fecha de cierre:** 2026-12-09  
**Estado:** **COMPLETADA — EN ESPERA DE AUTORIZACIÓN EXPRESA PARA ETAPA 5**

---

## Estado inicial vs estado final

| Métrica | Estado inicial (fin 4C.4.D) | Estado final (fin 4C.4.E) |
|---|---:|---:|
| Pruebas aprobadas (`bun test`) | 174 | **187** (+13 regresiones 4C.4.E) |
| Pruebas fallidas | 0 | **0** |
| Archivos de pruebas | 27 | **28** |
| Errores TypeScript (`npx tsc --noEmit`) | 0 | **0** |
| Errores de código ESLint | 0 | **0** |
| Advertencias ESLint (preexistentes) | 7 | **7** |
| Vulnerabilidades conocidas (`bun audit`, 501 paquetes) | 0 | **0** |
| Migraciones SQL canónicas activas | 6 (0 ejecutadas) | **6 (0 ejecutadas)** |
| Tablas públicas con RLS | 17 | **17** |
| Rutas huérfanas en `src/routeTree.gen.ts` | 3 (en ZIP exportado) | **0 (en disco y en snapshot persistido)** |

---

## Registro de bloques completados

| Bloque | Alcance | Estado | Resumen de cierre |
|---|---|---|---|
| Bloque 0 | Control de avance (`docs/etapa-4c4e/progress.md`) y diagnóstico integral | **Completado** | Inspección completa de código, SQL, bundles y entorno en vivo (`127.0.0.1:3000`). |
| Bloque 1 (H01) | Árbol de rutas `src/routeTree.gen.ts` y persistencia en exportación ZIP | **Completado** | Regenerado con Vite/TanStack Start (13 rutas activas, 0 referencias a `pago`, `clip-webhook` ni `video.$name`) y persistido explícitamente en el snapshot de AI Studio. |
| Bloque 2 (H02) | Precios diferenciados heredados (`card_price`, `card_fee`, `transfer_price`, `transfer_enabled`, `transfer_discount`) | **Completado** | Eliminado recargo automático por `card_fee` en Migración 02 y `pricing.functions.ts`; deshabilitado precio diferenciado por transferencia en UI pública y admin; mayoreo, precios base y márgenes intactos. |
| Bloque 3 (H03) | Validación estricta de financiamiento (frontend, servidor y SQL) + ventas históricas vs nueva oferta | **Completado** | Validador `IMMUTABLE` `private.is_valid_payment_channel_rates` en Migración 02; prohibido IVA por canal y fallback silencioso a 0% en MSI; alineado redondeo a centavos en 2 pasos; marcada pérdida/neto negativo y habilitada conciliación de neto negativo; distinguido `is_historical_sale` en SQL, servidor y UI. |
| Bloque 4 (H04) | Límites defensivos del catálogo (`src/lib/catalog-batch.ts` y consumidores) | **Completado** | Expuesto `ceilingLimit` y `truncatedAtCeiling` desde `listProducts` con `console.warn` en servidor y aviso visible `role="status"` en `/catalogo`; documentada limitación de pruebas de carga reales. |
| Bloque 5 | Diagnóstico de los 5 errores de ejecución | **Completado** | Documentados uno por uno los 5 errores observados tras 4C.4.D (variable `APP_PUBLIC_URL`, 3 imports obsoletos en snapshot de `routeTree.gen.ts`, y deriva de esquema en la instancia Supabase anterior en vista previa). |
| Bloque 6 | Pruebas de regresión, checksums SHA-256 y documentación | **Completado** | Creado `src/lib/audit-4c4e-regressions.test.ts` (13 pruebas); actualizados `05-verificacion-posterior.sql`, `03-orden-instalacion.md`, `01-inventario-sql-definitivo.md` y `11-plan-pruebas-reales.md`. |
| Bloque 7 | Verificaciones finales e informe definitivo | **Completado** | `bun test`, `tsc`, `eslint`, `bun audit`, `compile_applet`, `lint_applet`, auditoría de bundles y `docs/etapa-4c4e/informe-final.md`. |

---

## Archivos afectados en Etapa 4C.4.E

### Código fuente y pruebas
- `src/routeTree.gen.ts` (regenerado y persistido en snapshot)
- `src/routes/carrito.tsx`
- `src/routes/producto.$slug.tsx`
- `src/routes/catalogo.tsx`
- `src/components/admin/PricingPanel.tsx`
- `src/components/admin/PricingSection.tsx`
- `src/components/admin/ManualOrderDialog.tsx`
- `src/components/admin/OrdersPanel.tsx`
- `src/lib/pricing.functions.ts`
- `src/lib/financing.ts`
- `src/lib/financing.server.ts`
- `src/lib/financing.functions.ts`
- `src/lib/orders.shared.ts`
- `src/lib/orders-admin.shared.ts`
- `src/lib/orders.functions.ts`
- `src/lib/catalog-batch.ts`
- `src/lib/catalog.functions.ts`
- `src/lib/audit-4c4e-regressions.test.ts` *(nuevo)*

### Migraciones canónicas (NO ejecutadas) y documentación
- `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql`
- `supabase/migrations/20261208000300_manual_orders.sql`
- `docs/etapa-4c3c/05-verificacion-posterior.sql`
- `docs/etapa-4c3c/03-orden-instalacion.md`
- `docs/etapa-4c3c/01-inventario-sql-definitivo.md`
- `docs/etapa-4c4c/11-plan-pruebas-reales.md`
- `docs/etapa-4c4e/progress.md`
- `docs/etapa-4c4e/informe-final.md`

---

## Bloqueos y punto exacto de reanudación

- **Bloqueos técnicos de código:** Ninguno.
- **Restricciones respetadas:** 0 migraciones SQL ejecutadas, 0 escrituras en bases de datos, 0 credenciales inventadas o expuestas, 0 cambios a precios base/márgenes/mayoreo ni a `docs/archive/`.
- **Punto exacto de reanudación:** Detenido al cierre de la Etapa 4C.4.E. Siguiente paso: esperar autorización expresa del propietario para iniciar la **Etapa 5** (instalación limpia del paquete canónico en el nuevo proyecto Supabase y ejecución del plan de pruebas reales `docs/etapa-4c4c/11-plan-pruebas-reales.md`).
