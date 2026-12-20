# Auditoría de Referencias Residuales — Etapa 4C.3.B (PCForeverMX)

Esta auditoría clasifica toda referencia residual detectada tras la eliminación definitiva de la infraestructura de servidor de pagos directos CLIP en las categorías obligatorias:

- **Categoría A — Código ejecutable exclusivo de pagos directos CLIP / OTP / Resend:** Debe ser **0**.
- **Categoría B — Columnas SQL, tipos o claves temporales compartidas con el financiamiento manual vigente:** Se conservan intactas hasta la Etapa 4C.3.C para no romper compatibilidad con el esquema SQL actual.
- **Categoría C — Flujo manual legítimo de solicitud de enlace de pago y formas de pago manuales:** Conservado por decisión expresa del propietario (WhatsApp, enlace de pago manual, preguntas frecuentes, etiquetas de pedidos).
- **Categoría D — Tipos generados de Supabase (`src/integrations/supabase/types.ts`) y migraciones/esquema SQL intactos:** Congelados en esta etapa; su limpieza corresponde a la Etapa 4C.3.C.
- **Categoría E — Falsos positivos no relacionados con CLIP ni Resend:** APIs del navegador (`navigator.clipboard`), CSS (`background-clip`), pruebas automatizadas que afirman la ausencia de términos prohibidos, o métodos internos de bibliotecas de Supabase (`supabase.auth.resend` / `realtime-js`).

---

## 1. Búsqueda de los 16 términos obligatorios de infraestructura directa

Términos verificados:
`createClipOrder`, `clip-webhook`, `clip.server`, `clip-verification`, `clip_checkout`, `clip_payment`, `clip_order`, `direct_checkout`, `CLIP_DIRECT_CHECKOUT_ENABLED`, `VITE_CLIP_DIRECT_CHECKOUT_ENABLED`, `recoverGuestOrderAccess`, `verifyGuestOrderRecovery`, `RESEND_API_KEY`, `ORDER_STATUS_SIGNING_SECRET`, `payclip`, `resend.com`.

| Ámbito auditado | Coincidencias encontradas | Clasificación |
| --- | --- | --- |
| `src/` (código fuente ejecutable, excluyendo `*.test.ts` y `src/integrations/supabase/types.ts`) | **0** | Limpio (0 Categoría A) |
| `.env.example`, `package.json`, `vite.config.ts` | **0** | Limpio (0 Categoría A) |
| `.output/public/` (bundle cliente de producción recién compilado) | **0** | Limpio (0 Categoría A) |
| `.output/server/` (bundle servidor de producción recién compilado) | **0** | Limpio (0 Categoría A) |
| `src/lib/cart-manual.test.ts` y `src/lib/orders-admin.test.ts` | Aserciones negativas (`not.toContain` / `strictEqual(..., false)`) | **Categoría E** (pruebas de regresión) |
| `src/integrations/supabase/types.ts` | Firmas de columnas/RPCs aún existentes en SQL vigente | **Categoría D** (pendiente Etapa 4C.3.C) |
| `supabase/migrations/*`, `supabase/pcforevermx_schema.sql`, `docs/etapa-4c2b1/*` | Intactos por restricción obligatoria | **Categoría D** (pendiente Etapa 4C.3.C) |

---

## 2. Clasificación exhaustiva de todas las coincidencias de `clip` en `src/`

| Archivo | Coincidencias | Categoría | Justificación técnica |
| --- | --- | --- | --- |
| `src/lib/financing.ts` | 61 | **B** | Columnas SQL temporales (`clip_fee`, `clip_fee_iva`, `clip_msi_enabled`, `clip_msi_min_amount`, `clip_msi_rates`) y alias internos compartidos con `pricing.ts` y `pricing.functions.ts` para cálculo exacto de comisiones manuales y MSI. |
| `src/lib/financing-public.ts` | 9 | **B** | Alias de compatibilidad (`CLIP_CONFIG_MSI_MONTHS`, `PublicClipFinancing`, etc.) usados por módulos públicos de financiamiento manual sin lógica de pago directo. |
| `src/lib/financing.functions.ts` | 18 | **B** | Consulta de solo lectura sobre columnas compartidas `clip_msi_enabled` y `clip_msi_min_amount` en `pricing_settings`. |
| `src/lib/pricing.ts` | 18 | **B** | Modelo de configuración de precios enlazado a columnas `clip_fee*` y `clip_msi_*` de `pricing_settings`. |
| `src/lib/pricing.functions.ts` | 23 | **B** | Lectura y guardado administrativo de columnas `clip_fee*` y `clip_msi_*` en `pricing_settings`. Mensajes de error depurados a redacción neutral de financiamiento manual. |
| `src/components/admin/FinancingConfigCard.tsx` | 21 | **B** | Enlace de estado del formulario administrativo con columnas `clip_fee*` y `clip_msi_*` (etiquetas visibles ya renombradas a financiamiento/comisiones manuales en 4C.3.A). |
| `src/lib/site-settings.functions.ts` | 2 | **B** | Importación de alias de plazos MSI habilitados (`msi_enabled_months`). |
| `src/lib/order-state.ts` | 2 | **B / C** | Valores `"clip"` y `"clip_msi"` en `ORDER_PAYMENT_METHODS` requeridos por la restricción `CHECK` vigente en `public.orders.payment_method` y por solicitudes manuales de enlace de pago. |
| `src/components/admin/OrdersPanel.tsx` | 2 | **B / C** | Mapeo visual de `clip` y `clip_msi` a `"Enlace de pago manual (1 exhibición)"` y `"Enlace de pago manual (MSI)"`. |
| `src/lib/checkout-options.ts` | 12 | **C** | Opciones manuales del carrito: `"Link de pago CLIP"` y `"Link de pago CLIP a meses sin intereses"` (solicitud manual vía WhatsApp, sin pago directo). |
| `src/lib/cart-state.ts` | 11 | **C** | Generación de mensaje de WhatsApp para solicitud manual de enlace de pago y selección de plazos MSI. |
| `src/hooks/useCart.tsx` | 5 | **B / C** | Alias de tipo `ClipConfigMsiMonths` para estado de plazos MSI en carrito manual. |
| `src/routes/carrito.tsx` | 9 | **C** | Etiquetas de solicitud manual de enlace de pago por WhatsApp y aviso informativo de MSI. |
| `src/routes/catalogo.tsx` | 2 | **B** | Alias `EMPTY_PUBLIC_CLIP_FINANCING` para fallback informativo de MSI en catálogo. |
| `src/routes/index.tsx` | 2 | **B** | Alias `EMPTY_PUBLIC_CLIP_FINANCING` para fallback informativo de MSI en inicio. |
| `src/routes/producto.$slug.tsx` | 9 | **B / E** | 8 alias de financiamiento informativo MSI (**B**) y 1 atributo `clipboard-write` de iframe YouTube (**E**). |
| `src/lib/store-data.ts` | 1 | **C** | Pregunta frecuente informativa de métodos de pago aceptados en tienda. |
| `src/integrations/supabase/types.ts` | 60 | **D** | Definiciones generadas del esquema SQL vigente; se actualizarán al limpiar SQL en la Etapa 4C.3.C. |
| `src/lib/financing.test.ts` | 57 | **B / E** | Pruebas unitarias de comisiones manuales, IVA 16 % y 6 plazos MSI exactos. |
| `src/lib/cart-manual.test.ts` | 13 | **C / E** | Pruebas del carrito manual, WhatsApp y verificación de ausencia de `createClipOrder`. |
| `src/lib/orders-admin.test.ts` | 35 | **E** | Pruebas de regresión de la Etapa 4C.3.B que verifican la eliminación de infraestructura CLIP/OTP/Resend. |
| `src/components/site/ShareButtons.tsx` | 1 | **E** | `navigator.clipboard.writeText(url)` (portapapeles del navegador). |
| `src/styles.css` | 1 | **E** | `background-clip: text` (propiedad CSS estándar). |

---

## 3. Verificación de bundles compilados (`.output/public` y `.output/server`)

- **Búsqueda de los 16 términos prohibidos:** `0` coincidencias en `.output/public/` y `0` coincidencias en `.output/server/`.
- **Búsqueda ampliada de `resend` en bundles:** Las únicas apariciones corresponden al código interno de las dependencias oficiales de Supabase (`@supabase/auth-js` método `supabase.auth.resend` y `@supabase/realtime-js` método `this.joinPush.resend`), sin ninguna relación con el proveedor de correo Resend (`api.resend.com`), que fue eliminado por completo.
- **Rutas generadas (`src/routeTree.gen.ts`):** Confirmada la ausencia total de `/api/public/clip-webhook` y `/pago`.

## 4. Conclusión de auditoría residual

- **Categoría A restante en código ejecutable y bundles de producción:** **0**.
- Toda referencia residual pertenece exclusivamente a **Categoría B** (compatibilidad temporal de financiamiento manual con SQL vigente), **Categoría C** (solicitud manual de enlace de pago por WhatsApp), **Categoría D** (SQL/tipos congelados hasta la Etapa 4C.3.C) o **Categoría E** (falsos positivos y pruebas de regresión).
