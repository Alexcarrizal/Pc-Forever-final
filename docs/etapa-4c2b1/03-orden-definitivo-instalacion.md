# Orden Definitivo de Instalación — PCForeverMX (Etapa 4C.2.B.1)

> **Estado**: Paquete SQL preparado y validado estáticamente. **No ejecutar ninguna sentencia contra bases de datos reales hasta recibir autorización expresa en Etapa 4C.2.B.2.**
> **Regla de integridad**: Las 26 migraciones originales en `supabase/migrations/` se conservan intactas y sin edición silenciosa.

---

## 1. Secuencia exacta de 5 fases (A → E)

La instalación controlada sobre una base de datos Supabase completamente nueva y vacía debe seguir estrictamente este orden:

### Fase A — Verificación previa (solo lectura)
- Ejecutar `docs/etapa-4c2b1/04-verificacion-previa.sql` en el proyecto nuevo.
- Confirmar que:
  - `public` tiene **0 tablas**, el esquema `private` **no existe**, `auth.users` tiene **0 usuarios** y `storage.buckets` no contiene `imagenes-productos`.

### Fase B — Migraciones base históricas `01` a `23` (en orden cronológico exacto)
1. `20260805173142_8622e93d-aa7a-419b-8f6f-e9c5447a3ae5.sql` _(crea catálogo, 12 categorías, 12 marcas y 8 productos demo que se limpiarán en Fase E)_
2. `20260805174324_019b2722-0b2a-438a-8495-8945ba5c2cc3.sql`
3. `20260805174341_e42e6e13-db20-4ac6-90d7-1b1a41e009cc.sql`
4. `20260805175630_ea6dd2a8-2734-45c9-bdda-cfe07d357ca7.sql`
5. `20260805180320_165ca849-40b1-4f0c-9dbf-d24570bee99e.sql`
6. `20260805180404_55f23741-f9f3-4d34-9220-948ff05d82b0.sql`
7. `20260805185246_498d5cb9-2fda-4789-9fd8-40ea01df5b9f.sql`
8. `20260805191256_01d39981-d98f-4c18-ba16-98e0806853b9.sql`
9. `20260805215244_412a6b8b-1db1-4c92-977a-90d56f453205.sql`
10. `20260806001013_a8223aec-cd39-4879-9f21-025f5948f81f.sql` _(archivo vacío intencional)_
11. `20260806004219_efc99fbf-c2ea-4977-a1fc-9f73feebc752.sql` _(crea `services` e inserta los 9 servicios plantilla)_
12. `20260806005625_72957eac-2e6e-4b4d-9a5b-aebfb951f275.sql`
13. `20260806222747_f7a7147a-e30d-4336-8f98-b81d78c34d06.sql`
14. `20260806233205_20a3ff50-0b70-4560-a6d4-8533ec3dd716.sql`
15. `20260806233235_04a25041-f23a-477c-a3cf-009bc73e7833.sql`
16. `20260807000223_ab89c164-7473-47ae-b747-19baabf64638.sql`
17. `20260809200135_c4b8f61c-26b6-4e10-b586-56fdefda6e64.sql`
18. `20260809220046_c7ee63f5-d8b9-460e-b0b8-345c36667cf5.sql`
19. `20260820183437_4eeeeba8-b0bc-4a33-90b7-50be5f5ccc23.sql`
20. `20260821171338_8b0b5bc6-b547-4dc5-9176-797571efaaa9.sql`
21. `20260911003351_95b61e32-9d1a-49e5-8fc6-255abb1783b4.sql`
22. `20260929225606_94ad8773-a4ee-42d3-a97a-5f104f4f5dc9.sql` _(crea `pricing_margins` con 20 grupos, `pricing_settings` y `product_pricing`)_
23. `20260930002231_fea14402-f42a-48e3-ae2f-63709f469939.sql`

### Fase C — Script complementario `docs/etapa-4c2b1/01-pre-24.sql`
- Crea bucket privado `imagenes-productos` (`public = false`).
- Agrega `site_settings.msi_enabled_months` (`[3,6,9,12,18]`), `products.free_shipping`, campos USD/manuales en `pricing_settings` y `product_pricing`.
- Crea `public.assembly_quotes` + `assembly_quotes_folio_seq` + RLS exclusivo admin.
- Instala las 5 funciones de precios/tipo de cambio (`cost_in_mxn`, `round_catalog_price`, `category_margins_for`, `recalc_product_sale_price`, `set_daily_usd_exchange_rate`) y los triggers sin recursividad.

### Fase D — Migraciones CLIP y seguridad `24`, `25` y `26`
24. `20261204000000_clip_msi_config.sql` _(amplía `pricing_settings`, actualiza `site_settings.msi_enabled_months` a 24 MSI, endurece `orders`)_
25. `20261205000000_clip_checkout_stage3b.sql` _(crea `inventory_mode`, tablas `private.*`, 8 RPCs CLIP e índices únicos parciales)_
26. `20261207000000_etapa4c1_recovery_security.sql` _(crea `private.recovery_rate_limits`, `private.guest_order_verification_challenges` y 3 RPCs OTP/rate-limit)_

### Fase E — Script complementario `docs/etapa-4c2b1/02-post-26.sql` + verificación final
1. Ejecutar `docs/etapa-4c2b1/02-post-26.sql`:
   - Restaura `USAGE ON SCHEMA private TO authenticated` manteniendo `REVOKE ALL` en las 6 tablas `private.*`, en `assert_service_role_caller()` y en las 11 RPCs de servidor.
   - Asegura permisos `SELECT` (11 columnas públicas) e `INSERT, UPDATE` (admin RLS) en `public.site_settings`.
   - Elimina de forma protegida únicamente los **8 productos demo** de la migración `01`, dejando **`0` productos**.
2. Ejecutar `docs/etapa-4c2b1/05-verificacion-posterior.sql` (solo lectura) y comprobar todas las aserciones de estructura, seguridad y conteos (`12` categorías, `12` marcas, `20` márgenes, `9` servicios, `0` productos, `0` pedidos).

---

## 2. Evaluación: Supabase Dashboard SQL Editor vs Supabase CLI

| Criterio | Instalación controlada por SQL Editor / Runner por fases (Recomendado) | `supabase db push` directo sobre `supabase/migrations/` |
| --- | --- | --- |
| **Compatibilidad con `01–23` + `Pre-24` + `24–26` + `Post-26`** | **100 % compatible.** Permite intercalar `01-pre-24.sql` antes de `20261204000000` y `02-post-26.sql` al final sin alterar los 26 archivos originales. | **Falla en seco** si se corre `db push` sin ubicar `Pre-24` dentro de `supabase/migrations/` con timestamp entre `20260930002231` y `20261204000000`. |
| **Trazabilidad en `supabase_migrations.schema_migrations`** | No escribe automáticamente en `schema_migrations`, pero puede conciliarse ordenadamente (o ejecutarse con un runner que registre versiones). | Registra cada archivo en `supabase_migrations.schema_migrations` por orden lexicográfico de prefijo `YYYYMMDDHHMMSS`. |
| **Riesgo de editar migraciones históricas** | Cero: se mantienen los 26 archivos originales intactos para auditoría. | Requiere insertar archivos con timestamps puente en `supabase/migrations/` si se automatiza 100 % con CLI. |

### Regla para historial de migraciones (si en etapas posteriores se usa Supabase CLI)
- **Mientras `01-pre-24.sql` y `02-post-26.sql` permanezcan en `docs/etapa-4c2b1/`**:
  - Ejecutar la instalación por fases (A → E) mediante el SQL Editor de Supabase o un script controlado por fase.
  - Si posteriormente se vincula Supabase CLI al proyecto ya instalado, **nunca re-ejecutar migraciones `01–26` sobre la base viva**; utilizar `supabase migration repair --status applied <version>` tras validar el esquema completo con `05-verificacion-posterior.sql`.
- **Alternativa futura autorizable**: Si el propietario prefiere `supabase db push` automatizado en CI/CD, bastaría en su momento copiar `01-pre-24.sql` como `supabase/migrations/20261203235959_pre_24_bridge.sql` y `02-post-26.sql` como `supabase/migrations/20261207000001_post_26_bridge.sql` _(sin modificar ninguno de los 26 archivos originales)_. En esta Etapa **4C.2.B.1** permanecen exclusivamente en `docs/etapa-4c2b1/` según lo autorizado.
