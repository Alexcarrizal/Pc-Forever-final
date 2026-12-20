# Etapa 4C.4.D — Pruebas Reales Pendientes Post-Instalación en Supabase

**Proyecto:** PCForeverMX  
**Bloque cubierto:** Bloque 17  
**Declaración obligatoria:** Ninguna prueba de base de datos, RLS, triggers, Storage ni concurrencia multi-sesión ha sido ejecutada contra una instancia real de PostgreSQL/Supabase. **El sistema NO debe considerarse listo para producción hasta completar satisfactoriamente el plan completo de pruebas reales.**

---

## 1. Integración con el plan maestro de pruebas reales

Se actualizó `docs/etapa-4c4c/11-plan-pruebas-reales.md` añadiendo la **Fase F — Configuración comercial definitiva, conciliación contable y concurrencia obligatoria (Etapa 4C.4.D)** junto a las Fases A–E existentes.

## 2. Lista de verificaciones obligatorias al instalar Supabase

1. **Instalación limpia y checksums:** verificar los 8 hashes SHA-256 actualizados en `docs/etapa-4c3c/03-orden-instalacion.md`, ejecutar `04-verificacion-previa.sql`, aplicar las 6 migraciones en orden y validar `05-verificacion-posterior.sql` (todos los indicadores en `true`).
2. **Regeneración y contraste de tipos:** ejecutar `supabase gen types typescript` contra el proyecto real y compararlo con `src/integrations/supabase/types.ts`.
3. **Aislamiento RLS real por rol (`anon`, cliente A, cliente B, admin):** confirmar que `anon` solo accede a `enabled_payment_methods`, `layaway_enabled` y `layaway_info_text` en `site_settings`, con acceso totalmente denegado a `pricing_settings` y `order_admin_accounting`.
4. **Concurrencia real en PostgreSQL (2 sesiones simultáneas):**
   - Confirmación simultánea por última unidad (`stock = 1`).
   - Confirmación con orden cruzado de productos (0 deadlocks).
   - Confirmación + cancelación simultáneas sobre el mismo pedido.
   - Rechazo `22023` cuando falta `expected_updated_at` y rechazo `40001` ante edición simultánea tanto en `update_pending_manual_order_atomic` como en `update_order_operational_fields_atomic`.
5. **Conciliación contable real en pedidos manuales:**
   - Verificar bloqueo de conciliación en estado `pending`.
   - Confirmar conciliación en `paid`/`shipped`/`delivered` validando que `actual_commission_amount + actual_net_amount = orders.total` sin modificar nunca `orders.total`.
   - Verificar paridad al centavo entre `calculateInternalCommission` (TypeScript) y `private.compute_order_internal_commission` (PostgreSQL) con cuota fija y tarifas por canal.
6. **Flujo comercial end-to-end en navegador real:**
   - Alternar formas de pago y apartado informativo desde admin y validar reflejo inmediato en `/producto/$slug`, `/catalogo` y `/carrito`.
   - Validar **"Validar en servidor"** en la Calculadora de Rentabilidad y confirmar que la lista de riesgos MSI del catálogo nunca modifica precios.
   - Confirmar en DevTools (Network + Sources) 0 exposición de tasas privadas o costos de proveedor.
