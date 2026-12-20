# Progreso Etapa 4C.1 — PCForeverMX

## Estado general

- **Estado**: Etapa 4C.1 corregida, auditada y verificada en modo controlado.
- **Restricciones activas**:
  - `CLIP_DIRECT_CHECKOUT_ENABLED=false`, `VITE_CLIP_DIRECT_CHECKOUT_ENABLED=false`
  - `EMAIL_PROVIDER=disabled`
  - Sin ejecución de migraciones SQL en Supabase real
  - Sin credenciales privadas ni envío real de correos

## Bloques completados (implementación + corrección y auditoría final)

1. **Bloque 1 — Corrección segura de HTTP 403 / CSRF**:
   - `src/lib/csrf-config.ts` y `src/start.ts`: diferenciación de `development`, `preview` (Google AI Studio / Cloud Run) y `production` sin comodines (`*`) ni confianza ciega en `Host` / `X-Forwarded-Host` / `Origin` / `Sec-Fetch-Site`.
   - Verificado por HTTP real contra Vite dev en los 7 grupos de `_serverFn/*` (`getSiteSettings`, `getPublicFinancingOptions`, `listPublicServices`, catálogo, roles, carrito y recuperación OTP).
2. **Bloque 2 — Auditoría y endurecimiento OTP**:
   - `src/routes/pago.tsx`: `{ name: "referrer", content: "no-referrer" }` y limpieza inmediata de `?codigo=` mediante `navigate({ replace: true })` sin perder el estado ni usar `localStorage`/`sessionStorage`.
   - `src/lib/order-recovery.server.ts`: comparación de hashes de correo con `constantTimeStringEqual` y cero exposición en logs.
3. **Bloque 3 — Auditoría SQL sin ejecutar**:
   - `supabase/migrations/20261207000000_etapa4c1_recovery_security.sql`: defensa en profundidad con `ENABLE ROW LEVEL SECURITY` en las 2 tablas `private.*` además de `REVOKE ALL` para `PUBLIC, anon, authenticated`, `private.assert_service_role_caller()` y `ORDER BY trim(b->>'key')`.
4. **Bloque 4 — Auditoría de reconciliación del carrito y concurrencia multi-pestaña**:
   - `src/lib/cart-state.ts` y `src/hooks/useCart.tsx`: fusión monotónica CRDT (`mergeCartCheckoutReconciliationStates`) previa a persistir + `BroadcastChannel` para evitar pérdida de actualizaciones sin depender de atomicidad en eventos `storage`; pruebas para duplicados y confirmaciones fuera de orden.
5. **Bloque 5 — Diagnóstico de Prettier y vulnerabilidad `esbuild`**:
   - 706 errores `prettier/prettier` en 73 archivos preexistentes (0 en archivos Etapa 4C.1; no se reformateó masivamente).
   - Vulnerabilidad moderada `esbuild <= 0.24.2` confinada exclusivamente a `node_modules/@esbuild-kit/core-utils/node_modules/esbuild@0.18.20` (`drizzle-kit` dev-only); `vite` usa `esbuild@0.25.12` y `tsx` usa `esbuild@0.28.2`, sin impacto en el servidor desplegado ni compilación de producción.
6. **Bloque 6 — Documentación y pruebas finales**:
   - `docs/supabase-etapa-4c1-setup.md` y `src/lib/clip-stage4c1.test.ts` actualizados y verificados.
