# Archivo Histórico SQL — PCForeverMX (NO EJECUTABLE)

> **ADVERTENCIA OPERATIVA:** Los archivos en este directorio (`docs/archive/`) son exclusivamente **respaldo histórico de referencia**. **NO deben ejecutarse** contra la nueva base de datos de Supabase ni moverse de regreso a `supabase/migrations/`.

## Contenido archivado en la Etapa 4C.3.C

1. **`supabase-migrations-legacy-26/`** (26 archivos `.sql`):
   - Migraciones originales (`20260805173142_...` a `20261207000000_etapa4c1_recovery_security.sql`) acumuladas antes de cancelar definitivamente los pagos directos con CLIP, la verificación OTP de invitados y la integración Resend.
   - Contenían los 8 productos de demostración, buckets excluidos (`videos-productos`, `fichas-tecnicas`), 17 columnas exclusivas de pagos directos CLIP en `public.orders`, 6 tablas privadas de CLIP/OTP en `private.*`, 11 RPCs exclusivas de pagos directos/OTP y permisos históricos incompatibles en `private` y `site_settings`.
2. **`pcforevermx_schema_legacy.sql`**:
   - Archivo alterno `supabase/pcforevermx_schema.sql` (2,209 líneas) retirado del árbol activo porque duplicaba definiciones antiguas, buckets excluidos y columnas de CLIP.

## Paquete activo vigente

El paquete canónico, limpio y reproducible para instalar la nueva base de datos de PCForeverMX reside exclusivamente en `supabase/migrations/` (6 migraciones ordenadas `20261208000100` a `20261208000600`), documentado en `docs/etapa-4c3c/`.
