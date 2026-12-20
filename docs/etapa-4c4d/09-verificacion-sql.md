# Etapa 4C.4.D — Verificación Estática del Paquete SQL Canónico

**Proyecto:** PCForeverMX  
**Bloque cubierto:** Bloque 15  
**Restricción cumplida:** Ninguna migración SQL fue ejecutada. El paquete canónico permanece exactamente en **6 migraciones** (`20261208000100` a `20261208000600`) y el archivo histórico (`docs/archive/supabase-migrations-legacy-26/`) permanece intacto.

---

## 1. Resumen de ajustes mínimos en las 6 migraciones canónicas

| Migración | Estado en 4C.4.D | Cambios incorporados |
|---|---|---|
| `20261208000100_core_auth_and_catalog.sql` | Actualizada | Columnas `enabled_payment_methods`, `layaway_enabled`, `layaway_info_text` + constraints CHECK en `public.site_settings`. |
| `20261208000200_pricing_financing_and_quotes.sql` | Actualizada | Columnas `payment_fixed_fee`, `payment_channel_rates`, `financing_tariff_reference`, `financing_tariff_updated_at` + constraints CHECK en `public.pricing_settings`. Conserva valores iniciales exactos (`3.60%`, `$0.00`, `16%`, `$500`). |
| `20261208000300_manual_orders.sql` | Actualizada | `orders.payment_channel` (30 cols), 8 formas de pago + alias históricos en `orders_payment_method_valid`, 5 columnas nuevas en `order_admin_accounting` (20 cols, conciliación real), fórmula aditiva + tarifa por canal en `private.compute_order_internal_commission(..., text)`, `expected_updated_at` **obligatorio** en `update_pending_manual_order_atomic` y `update_order_operational_fields_atomic`. |
| `20261208000400_rls_and_least_privilege.sql` | Actualizada | `GRANT SELECT` explícito por columna en `site_settings` para las 3 columnas nuevas; firmas actualizadas en `REVOKE`/`GRANT EXECUTE` para `compute_order_internal_commission` y `update_order_operational_fields_atomic`. |
| `20261208000500_storage_product_images.sql` | Sin cambios | Único bucket privado `imagenes-productos` (`public = false`). |
| `20261208000600_authorized_initial_seed.sql` | Sin cambios | 12 categorías, 12 marcas, 20 márgenes, 9 servicios, 0 productos, 0 pedidos. |

---

## 2. Checksums SHA-256 actualizados (sincronizados en `docs/etapa-4c3c/03-orden-instalacion.md`)

| Archivo | SHA-256 |
|---|---|
| `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | `3ec3e07d34d4cd01a9d9bc82d8b3c92f7c8f99c966d0b32a71fef830553055f8` |
| `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | `e7288c6d02061b32ef41ef2c2b64bee7f99d11ac74ba3ad61abaeb6f16c42854` |
| `supabase/migrations/20261208000300_manual_orders.sql` | `52c1e05d2ed7e9d9e5ea8759e1bfac8d61a8ab940eba89e35c3926e5f10de2b9` |
| `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | `9024f6a6b3640bfa01ce664dae9e83ce6356b7fb5600a0a2e1cc7d6e5508dd9a` |
| `supabase/migrations/20261208000500_storage_product_images.sql` | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` |
| `supabase/migrations/20261208000600_authorized_initial_seed.sql` | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` |
| `docs/etapa-4c3c/04-verificacion-previa.sql` | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` |
| `docs/etapa-4c3c/05-verificacion-posterior.sql` | `85275ea61235e809da9f5f268f78f99800927b02bc2bea70bb8190a4d4ca4280` |

---

## 3. Coherencia verificada por pruebas automatizadas

- `src/lib/sql-schema-coherence.test.ts` valida:
  - Exactamente 6 migraciones `BEGIN; ... COMMIT;`, 26 legadas intactas en `docs/archive/`.
  - 17 tablas públicas con RLS, 0 tablas en `private`.
  - 30 columnas en `orders`, 20 columnas en `order_admin_accounting`, 9 columnas de financiamiento en `pricing_settings`, 3 columnas de formas de pago/apartado en `site_settings`.
  - Sincronización 1-a-1 con `src/integrations/supabase/types.ts`.
  - `04-verificacion-previa.sql` y `05-verificacion-posterior.sql` estrictamente de solo lectura (`SELECT`).
