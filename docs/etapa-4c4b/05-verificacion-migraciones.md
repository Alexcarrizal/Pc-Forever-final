# 05 — Verificación del Esquema SQL e Identificación de los 8 Archivos (Etapa 4C.4.B)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.B (Bloque 13)
- **Estado de ejecución SQL:** **0 migraciones ejecutadas.** No se modificó ninguna base de datos real ni local.

---

## 1. Reutilización íntegra de las 6 migraciones canónicas

La Etapa 4C.4.B reutilizó el 100 % del esquema SQL preparado en la Etapa 4C.4.A:
- **0 tablas agregadas** (no se crearon tablas innecesarias para filtros).
- **0 nuevas categorías de inventario en SQL** (`inventory_mode` mantiene intactos `tracked`, `backorder` y `untracked`).
- **0 modificaciones** en las 6 migraciones canónicas ni en los 2 scripts auxiliares de verificación.

---

## 2. Aclaración definitiva de la discrepancia documental: 6 migraciones canónicas vs 8 archivos SQL

Los **8 archivos SQL con huellas SHA-256 reportados** se dividen con total claridad en dos categorías distintas:

### A) 6 migraciones canónicas de instalación activa (`supabase/migrations/`)

Son los únicos 6 archivos que se aplicarán en orden cronológico cuando se autorice la instalación de la nueva base de datos Supabase:

| # | Ruta exacta | Finalidad | SHA-256 verificado (intacto) |
|---|---|---|---|
| 1 | `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | Autenticación base (`profiles`, `user_roles`), catálogo (`categories`, `brands`, `products`, `services`), `site_settings` y `inventory_mode` | `ad80183e55c1ae180dfc0825de92f01a8d67d55e5aca78c03cbe71d825a0e2f5` |
| 2 | `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | Motor de precios privado (`product_pricing`, `pricing_settings`, `margin_groups`), tasa USD, triggers de precio/costo cero y cotizaciones de ensamble (`assembly_quotes`) | `b997bdbe1b5ce785894b33ff63ac8f7f04d1f81191f0ba7427d976af1ad53ce` |
| 3 | `supabase/migrations/20261208000300_manual_orders.sql` | Pedidos manuales (`orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`), triggers inmutables y 7 RPCs transaccionales (resolución de M1) | `059b671c4fa055af72436dbf8996f8a88227078ef824353d8d06c5a0788ef88b` |
| 4 | `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | RLS en las 17 tablas públicas, cero escrituras directas en tablas de pedidos y privilegios mínimos (`REVOKE ALL` / `GRANT EXECUTE`) | `bd12e3886dfde3682260b3f83feec6a52010d468824e84dbf924a14f987abc98` |
| 5 | `supabase/migrations/20261208000500_storage_product_images.sql` | Bucket privado de imágenes de productos y políticas de almacenamiento | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` |
| 6 | `supabase/migrations/20261208000600_authorized_initial_seed.sql` | Semilla inicial autorizada (12 categorías, 12 marcas, 20 grupos de márgenes, 9 servicios, 0 productos/clientes/pedidos demo; sin cláusulas obsoletas `tarjetas-de-video`/`gamer`) | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` |

### B) 2 scripts auxiliares de verificación de sólo lectura (`docs/etapa-4c3c/`)

**NO son migraciones ni modifican datos ni esquema**; son diagnósticos 100 % `SELECT` para ejecutar antes y después de la instalación futura:

| # | Ruta exacta | Finalidad | SHA-256 verificado (intacto) |
|---|---|---|---|
| 7 | `docs/etapa-4c3c/04-verificacion-previa.sql` | Script auxiliar de sólo lectura para confirmar que la nueva instancia Supabase está vacía y lista antes de aplicar las 6 migraciones | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` |
| 8 | `docs/etapa-4c3c/05-verificacion-posterior.sql` | Script auxiliar de sólo lectura para auditar tras instalar que existen las 17 tablas públicas con RLS, 0 en `private`, 12 RPCs públicos y semilla exacta | `ba7533c5d3b932f4a2486e1f87a705cacbf6df9b1a351979313a55ad95bd7434` |

---

## 3. Confirmación de integridad bit a bit

Los 8 hashes SHA-256 verificados al cierre de la Etapa 4C.4.B coinciden **100 % idénticos** con los hashes registrados al cierre de la Etapa 4C.4.A. Adicionalmente, las 26 migraciones históricas archivadas en `docs/archive/supabase-migrations-legacy-26/` permanecen intactas.
