# Bitácora de Progreso — Etapa 4C.4.A (Creación Manual de Pedidos, Control de Inventario y Seguridad Transaccional)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.A — Creación manual de pedidos, control de inventario y seguridad transaccional (resolución de M1)
- **Estado general:** **Completada (100 %)** — Detenida en espera de autorización explícita para Etapa 4C.4.B
- **Estado final verificado:**
  - **140 pruebas aprobadas / 0 fallidas en 23 archivos** (`bun test`).
  - **0 errores TypeScript** (`npx tsc --noEmit`).
  - **0 errores de código ESLint** (`npx eslint . --rule 'prettier/prettier: off'`; 12 advertencias preexistentes, 0 nuevas).
  - **Compilación de producción exitosa** (`npm run build` / `compile_applet`).
  - **6 migraciones SQL canónicas sin ejecutar** (`supabase/migrations/20261208000100` a `20261208000600`), **17 tablas públicas con RLS**, **0 tablas en `private`**, **12 RPCs públicos** (5 de precios + 7 de pedidos manuales).
  - **26 migraciones históricas intactas** en `docs/archive/supabase-migrations-legacy-26/`.
  - **`package.json` y `bun.lock` intactos** (1 vulnerabilidad moderada heredada de `drizzle-kit > esbuild`, reservada para 4C.4.C).
  - **Aislamiento de bundle verificado:** comisiones internas aisladas exclusivamente en `admin-*.js`; 0 fugas en chunks públicos o `/cuenta`.
- **Restricciones cumplidas al 100 %:** 0 migraciones SQL ejecutadas, 0 cambios a Supabase real/local, 0 cobros/enlaces/reembolsos automáticos, 0 cambios a precios/comisiones/MSI, 0 modificación de dependencias, 0 filtro MSI implementado (reservado para 4C.4.B).

---

## Registro de bloques

| Bloque | Descripción | Estado | Notas / Archivos |
|---|---|---|---|
| **Bloque 0** | Auditoría del estado real y creación de bitácora | **Completado** | Todos los archivos, rutas, tablas y restricciones auditados. |
| **Bloque 1** | Limpieza de cláusulas obsoletas (`tarjetas-de-video` y `gamer`) en migración `06` | **Completado** | `supabase/migrations/20261208000600_authorized_initial_seed.sql` |
| **Bloques 7, 8, 9, 10, 13, 14** | Actualización del esquema SQL canónico (Estrategia A: 6 migraciones), 7 RPCs transaccionales PostgreSQL, RLS, `types.ts` y verificación | **Completado** | `03`, `04`, `06`, `src/integrations/supabase/types.ts`, `docs/etapa-4c3c/01`, `03`, `05`, `06` |
| **Bloques 3–6, 11, 12** | Lógica compartida de pedidos manuales, validaciones, cálculo monetario en centavos y funciones de servidor | **Completado** | `src/lib/order-state.ts`, `src/lib/orders.shared.ts`, `src/lib/orders-admin.shared.ts`, `src/lib/orders.functions.ts` |
| **Bloques 2, 3, 15** | Nuevo menú Pedidos con indicadores reales, filtros, formulario de nuevo pedido, edición de pendientes, confirmaciones de pago/cancelación, historial y movimientos | **Completado** | `src/components/admin/OrdersPanel.tsx`, `src/components/admin/ManualOrderDialog.tsx` |
| **Bloque 16** | Pruebas automatizadas (unitarias, integración simulada en memoria, seguridad y coherencia SQL) | **Completado** | `src/lib/orders-admin.test.ts`, `src/lib/orders-manual.test.ts`, `src/lib/sql-schema-coherence.test.ts` (140/140 aprobadas) |
| **Bloque 17 + Docs** | Auditorías técnicas finales (`tsc`, `eslint`, `build`, `bun audit`, bundles, SHA-256) y 9 documentos en `docs/etapa-4c4a/` | **Completado** | `docs/etapa-4c4a/progress.md` y `01`–`08` |

## Cierre de etapa
Etapa 4C.4.A cerrada formalmente. En espera de autorización explícita del propietario para iniciar la Etapa 4C.4.B.
