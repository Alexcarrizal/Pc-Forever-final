# Presentación Pública, Carrito, WhatsApp y Apartados Informativos — Etapa 4C.4.D

> **Proyecto:** PCForeverMX
> **Fecha:** 2026-12-08
> **Archivos clave:** `src/lib/financing-public.ts`, `src/lib/checkout-options.ts`, `src/lib/cart-state.ts`, `src/routes/producto.$slug.tsx`, `src/routes/carrito.tsx`, `src/routes/catalogo.tsx`.

---

## 1. Página de producto (`src/routes/producto.$slug.tsx`)

La sección **«Formas de pago y financiamiento»** muestra exclusivamente información pública autorizada:
- **Modalidades visibles:** filtradas dinámicamente según `site_settings.enabled_payment_methods` (los 8 medios autorizados).
- **Respeto de precio público:** aclara explícitamente que el precio publicado se respeta sin recargos por pago con tarjeta ni por enlace manual.
- **Desglose MSI:** muestra únicamente los plazos habilitados en los que el producto cumple `msi_min_amount` y está disponible, indicando mensualidad y total sin recargos, aclaración de sobre pedido (`backorder`) cuando aplique y el aviso `FINANCING_DISCLAIMER`.
- **Apartado informativo:** cuando `layaway_enabled && enabled_payment_methods.includes("apartado")`, muestra el texto editable configurado por el propietario (`layaway_info_text`) y un botón de consulta directa por WhatsApp.

---

## 2. Coherencia del filtro dinámico MSI en catálogo (`src/routes/catalogo.tsx` + `src/lib/catalog.functions.ts`)

- Se conserva íntegra la lógica de la Etapa 4C.4.B (disponibilidad `available_now`, `backorder`, `all`, filtro dinámico por plazos MSI y badge de mensualidades).
- `loadServerPublicFinancingOnce` en `src/lib/catalog.functions.ts` lee adicionalmente `payment_fixed_fee` y `enabled_payment_methods` para validar coherencia en servidor: si el propietario desactiva `msi` en `enabled_payment_methods`, la tienda pública deja de ofrecer MSI de manera consistente en catálogo, ficha y carrito.

---

## 3. Carrito y mensajes WhatsApp (`src/routes/carrito.tsx` + `src/lib/cart-state.ts`)

- **Filtrado dinámico:** muestra únicamente las formas de pago habilitadas en `site_settings.enabled_payment_methods` (y oculta `apartado` si `layaway_enabled === false`).
- **Compatibilidad retroactiva:** si un navegador conservaba `"clip"` en `localStorage`, `sanitizeCartPreferences` lo normaliza automáticamente a `"enlace_pago"`.
- **Separación de flujos:**
  - `enlace_pago` y `msi` permiten solicitar un **ENLACE DE PAGO MANUAL** por WhatsApp (o elegir «Prefiero cotizar por WhatsApp»).
  - `efectivo`, `transferencia`, `tarjeta_debito`, `tarjeta_credito`, `apartado` y `convenir` generan el resumen estructurado de WhatsApp sin exigir correo electrónico para enlace remoto.
- **Transparencia de envío pendiente:** conserva `Total (solo productos)` + aviso explícito de que el costo de envío se confirmará por WhatsApp antes de emitir el enlace o cerrar el total.
- **Integridad del carrito:** abrir WhatsApp no vacía el carrito, no crea pedidos automáticamente y no descuenta inventario.
- **Cero filtración en mensajes:** los mensajes de WhatsApp jamás incluyen costos de proveedor, márgenes, comisiones internas, IVA sobre comisiones ni datos de tarjeta.

---

## 4. Apartados exclusivamente informativos

- No existen abonos automatizados, calendarios de pago, penalizaciones inventadas ni reservas automáticas de inventario.
- Toda solicitud de apartado se coordina manualmente con el equipo de PCForeverMX vía WhatsApp usando el texto configurado en `site_settings.layaway_info_text`.
