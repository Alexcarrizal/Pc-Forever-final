# Catálogo de Objetos Eliminados del Paquete Activo — PCForeverMX (Etapa 4C.3.C)

> Todos los objetos listados en este documento fueron **excluidos definitivamente** del paquete canónico activo en `supabase/migrations/`. Sus definiciones originales se conservan únicamente como respaldo histórico no ejecutable en `docs/archive/`.

## 1. Tablas privadas eliminadas (6 tablas en `private.*`)

| Objeto eliminado | Origen histórico | Motivo de eliminación |
|---|---|---|
| `private.inventory_reservations` | Migración 25 (`20261205000000`) | Reservas temporales exclusivas de checkout directo CLIP. |
| `private.order_inventory_allocations` | Migración 25 (`20261205000000`) | Asignaciones de inventario para conciliación automática CLIP. |
| `private.clip_webhook_events` | Migración 25 (`20261205000000`) | Bitácora e idempotencia de webhooks de CLIP. |
| `private.order_alerts` | Migración 25 (`20261205000000`) | Alertas operativas exclusivas de pagos directos CLIP. |
| `private.recovery_rate_limits` | Migración 26 (`20261207000000`) | Limitador persistente de recuperación de pedidos de invitados. |
| `private.guest_order_verification_challenges` | Migración 26 (`20261207000000`) | Retos OTP / enlace de verificación por correo (Resend). |

## 2. RPCs y funciones eliminadas (12 funciones)

| Función eliminada | Origen histórico | Motivo |
|---|---|---|
| `public.create_clip_order_atomic(...)` | Migración 25 | Creación atómica de pedido para pago directo CLIP. |
| `public.attach_clip_checkout_atomic(...)` | Migración 25 | Vinculación de sesión/URL de CLIP Checkout. |
| `public.release_clip_order_atomic(...)` | Migración 25 | Liberación de reservas y cancelación por fallo/expiración CLIP. |
| `public.confirm_clip_order_payment_atomic(...)` | Migración 25 | Confirmación de cobro CLIP desde webhook/verificación. |
| `public.resolve_order_inventory_issue_atomic(...)` | Migración 25 | Resolución de incidencias de inventario de checkout CLIP. |
| `public.register_clip_webhook_event_atomic(...)` | Migración 25 | Registro idempotente de eventos webhook CLIP. |
| `public.complete_clip_webhook_event_atomic(...)` | Migración 25 | Cierre de estado de procesamiento de webhook CLIP. |
| `public.record_order_alert_atomic(...)` | Migración 25 | Registro de alertas de discrepancias CLIP. |
| `public.check_recovery_rate_limit_atomic(...)` | Migración 26 | Control de intentos OTP / recuperación de invitados. |
| `public.create_guest_order_verification_challenge_atomic(...)` | Migración 26 | Creación de reto OTP de un solo uso por correo. |
| `public.verify_guest_order_verification_challenge_atomic(...)` | Migración 26 | Validación de reto OTP / enlace seguro. |
| `private.assert_service_role_caller()` | Migraciones 25 y 26 | Helper exclusivo de las 11 RPCs de servidor eliminadas. |

## 3. Columnas eliminadas de `public.orders` (17 columnas)

| Columna eliminada | Origen histórico | Motivo |
|---|---|---|
| `clip_checkout_id` | Migración 19 | Identificador de sesión CLIP Checkout. |
| `clip_payment_id` | Migración 19 | Identificador de transacción CLIP. |
| `clip_payload` | Migración 19 | Carga útil cruda de respuesta/webhook CLIP. |
| `idempotency_key` | Migración 25 | Clave de idempotencia del endpoint `/api/clip/checkout`. |
| `checkout_session_token_hash` | Migración 25 | Hash de token de recuperación de sesión CLIP. |
| `checkout_attempt_id` | Migración 25 | Identificador de intento de checkout CLIP. |
| `payment_url` | Migración 25 | URL de redirección a pasarela CLIP. |
| `payment_expires_at` | Migración 25 | Expiración de sesión CLIP Checkout. |
| `payment_status_detail` | Migración 25 | Detalle técnico de estado de pasarela CLIP. |
| `paid_at` | Migración 25 | Marca de confirmación automática por webhook CLIP. |
| `cancelled_at` | Migración 25 | Marca de cancelación/expiración automática CLIP. |
| `inventory_status` | Migración 25 | Estado de asignación automática de inventario CLIP. |
| `inventory_notes` | Migración 25 | Notas de incidencia de inventario CLIP. |
| `inventory_resolved_at` | Migración 25 | Marca de resolución de incidencia CLIP. |
| `inventory_resolved_by` | Migración 25 | Usuario que resolvió incidencia CLIP. |
| `clip_last_synced_at` | Migración 25 | Última sincronización con API CLIP. |
| `clip_sync_error` | Migración 25 | Último error de sincronización con API CLIP. |

> También se eliminaron los 5 estados técnicos exclusivos de CLIP en `public.orders.status`: `payment_created`, `rejected`, `failed`, `expired`, `clip_error`.

## 4. Columnas renombradas en `public.pricing_settings` (5 columnas)

| Nombre anterior (retirado) | Nuevo nombre canónico | Valor inicial preservado |
|---|---|---|
| `clip_fee` | `payment_fee` | `3.6` (`numeric(10,6)`) |
| `clip_fee_iva` | `payment_fee_iva` | `16` (`numeric(10,6)`) |
| `clip_msi_enabled` | `msi_enabled` | `true` (`boolean`) |
| `clip_msi_min_amount` | `msi_min_amount` | `500` (`numeric(12,2)`) |
| `clip_msi_rates` | `msi_rates` | `{"3":4.57,"6":7.57,"9":11.07,"12":12.77,"18":19.27,"24":27.17}` (`jsonb`) |

## 5. Buckets de Storage excluidos (2 buckets)

- `videos-productos` (retirado: los videos de productos se gestionan exclusivamente por enlace externo en `products.video_url`; la ruta pasiva `src/routes/api/public/video.$name.ts` responde `404` cuando el bucket no existe).
- `fichas-tecnicas` (retirado sin referencias activas en el panel ni en la tienda).

## 6. Datos demo eliminados del seed inicial

- Los 8 productos de demostración de la migración 01 (`pc-gamer-forge-rtx4070`, `laptop-asus-rog-strix-g16`, `monitor-msi-optix-27`, `ssd-kingston-nv3-2tb`, `laptop-hp-victus-15`, `mini-pc-intel-nuc-i5`, `teclado-corsair-k70-pro`, `router-asus-ax5400`).

## 7. Archivos históricos retirados del árbol ejecutable (archivados intactos)

- Las 26 migraciones originales movidas a `docs/archive/supabase-migrations-legacy-26/`.
- El archivo alterno obsoleto movido de `supabase/pcforevermx_schema.sql` a `docs/archive/pcforevermx_schema_legacy.sql`.
- Los archivos previos de la Etapa 4C.2.B.1 (`docs/etapa-4c2b1/`) se conservan intactos solo como registro documental histórico y NO forman parte del flujo de instalación vigente.
