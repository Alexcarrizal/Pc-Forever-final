# Verificación del Paquete Canónico de Instalación SQL — Etapa 4C.4.C (Bloque 14)

- **Proyecto**: PCForeverMX
- **Estado de ejecución**: **0 migraciones ejecutadas**. Todo el paquete está verificado estáticamente y listo para cuando el propietario autorice expresamente la etapa de instalación en su nuevo proyecto Supabase.

## 1. Inventario y hashes SHA-256 vigentes

Los siguientes hashes SHA-256 fueron recalculados tras el endurecimiento de la migración `03` en el Bloque 6 y sincronizados también en `docs/etapa-4c3c/03-orden-instalacion.md`:

| Orden | Archivo | Rol | SHA-256 |
|---:|---|---|---|
| 0 | `docs/etapa-4c3c/04-verificacion-previa.sql` | Solo lectura (pre-instalación) | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` |
| 1 | `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | Auth, perfiles, roles y catálogo base | `ad80183e55c1ae180dfc0825de92f01a8d67d55e5aca78c03cbe71d825a0e2f5` |
| 2 | `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | Precios, márgenes, financiamiento y cotizaciones | `b997bdbe1b5ce785894b033ff63ac8f7f04d1f81191f0ba7427d976af1ad53ce` |
| 3 | `supabase/migrations/20261208000300_manual_orders.sql` | Pedidos manuales, inventario inmutable y 7 RPCs atómicos (**endurecido en 4C.4.C**) | `4708e6c47cd0184852ac3e82e7bb16c884199ca839a40ccd724f45d4753ddc08` |
| 4 | `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | RLS en 17 tablas y privilegios mínimos | `bd12e3886dfde3682260b3f83feec6a52010d468824e84dbf924a14f987abc98` |
| 5 | `supabase/migrations/20261208000500_storage_product_images.sql` | Bucket privado único `imagenes-productos` | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` |
| 6 | `supabase/migrations/20261208000600_authorized_initial_seed.sql` | Seed inicial autorizado (sin productos demo ni clientes) | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` |
| 7 | `docs/etapa-4c3c/05-verificacion-posterior.sql` | Solo lectura (post-instalación) | `ba7533c5d3b932f4a2486e1f87a705cacbf6df9b1a351979313a55ad95bd7434` |

## 2. Coherencia del ecosistema de instalación

- **Migraciones activas**: Exactamente 6 archivos en `supabase/migrations/`, todos envueltos en `BEGIN; ... COMMIT;`.
- **Archivo histórico intacto**: `docs/archive/supabase-migrations-legacy-26/` conserva los 26 archivos originales sin alteraciones; `docs/archive/pcforevermx_schema_legacy.sql` preservado.
- **Tipado TypeScript (`src/integrations/supabase/types.ts`)**: Alineado estáticamente con las 17 tablas `public.*`, 5 funciones de precios, 7 RPCs de pedidos manuales y 5 columnas renombradas de financiamiento (verificado por `sql-schema-coherence.test.ts`). Las mejoras de Bloque 6 en `03_manual_orders.sql` conservaron intactas las firmas RPC (usando `expected_updated_at` dentro de `p_payload jsonb`), manteniendo 100 % compatibilidad con `types.ts` y `GRANT EXECUTE`.
- **Variables de entorno (`.env.example`)**: 6 variables limpias compatibles con las nuevas claves `sb_publishable_` y `sb_secret_` + `APP_PUBLIC_URL` HTTPS.
- **Bootstrap del primer administrador**: Documentado en `docs/etapa-4c3c/06-alta-primer-administrador.md` (alta manual vía Supabase Auth + inserción en `public.user_roles` por `service_role`/SQL Editor; cero cuentas hardcodeadas en SQL).
- **Política comercial conservada**: Cero alteraciones en tasas de comisión, IVA, plazos MSI, márgenes iniciales, categorías (12), marcas (12), grupos de márgenes (20) ni servicios plantilla (9).
