# Etapa 4C.4.D — Auditoría de Seguridad, Privacidad y Aislamiento de Bundle

**Proyecto:** PCForeverMX  
**Bloque cubierto:** Bloque 14  
**Resultado de auditoría estática y de compilación:** Aprobada (0 filtraciones detectadas en `.output/public/` y 0 vulnerabilidades en `bun audit`)

---

## 1. Aislamiento estricto entre datos públicos y datos comerciales privados

1. **Separación de módulos (`financing-public.ts` vs `financing-defaults.server.ts`):**
   - `src/lib/financing-public.ts` contiene únicamente las 8 claves/etiquetas públicas de formas de pago, configuración informativa de apartado y cálculo informativo de mensualidades (`importe / meses`). No contiene ni importa tasas base (`3.60`), tasas MSI (`4.57`..`27.17`), cuota fija, IVA sobre comisiones ni costos de proveedor.
   - `src/lib/financing-defaults.server.ts` está aislado exclusivamente del lado del servidor y nunca se importa desde rutas o componentes públicos.
2. **Contrato público de servidor (`resolvePublicFinancingFromRows`):**
   - Devuelve estrictamente las 4 claves públicas: `enabledMonths`, `minAmount`, `msiEnabled`, `status`.
   - Valida en servidor `payment_fee`, `payment_fixed_fee`, `payment_fee_iva`, `msi_rates` y `enabled_payment_methods` antes de publicar plazos MSI.
3. **Privilegios mínimos en PostgreSQL (`20261208000400_rls_and_least_privilege.sql`):**
   - `anon` no tiene `SELECT` sobre `pricing_settings`, `product_pricing`, `pricing_margins`, `assembly_quotes`, `orders`, `order_items`, `order_admin_accounting`, `order_inventory_movements`, `order_events`, `profiles` ni `user_roles`.
   - Sobre `public.site_settings`, `anon` únicamente tiene `GRANT SELECT` explícito por columna (incluyendo las 3 nuevas columnas no sensibles: `enabled_payment_methods`, `layaway_enabled`, `layaway_info_text`).
   - `authenticated` mantiene `REVOKE` de escritura directa sobre las 5 tablas de pedidos; toda mutación pasa por los 7 RPCs `SECURITY DEFINER` que validan `private.require_admin_actor()` y fijan `SET search_path = public, private, pg_temp`.

---

## 2. Verificación forense del bundle de producción (`.output/public/`)

Tras ejecutar `npm run build`, se ejecutó búsqueda forense sobre todo `.output/public/` buscando cadenas sensibles:
- `financing-defaults.server`, `DEFAULT_PAYMENT_BASE_FEE`, `DEFAULT_MSI_ADDITIONAL_RATES`
- Tasas iniciales privadas (`4.57`, `7.57`, `11.07`, `12.77`, `19.27`, `27.17`)
- Tablas privadas (`product_pricing`, `order_admin_accounting`)
- Artefactos retirados (`createClipOrder`, `CLIP_API_KEY`, `RESEND_API_KEY`)

**Resultado:** `0` coincidencias (`CLEAN_ZERO_LEAKS`).

---

## 3. Privacidad en WhatsApp, pedidos manuales y prevención de captura de tarjetas

- Los mensajes generados por `buildCartWhatsappMessage` y `buildPaymentLinkRequestMessage` jamás incluyen costos de proveedor, comisiones, márgenes, notas internas ni números de tarjeta.
- `containsSensitiveCardData` (`src/lib/orders.shared.ts`) valida PAN (prefijo IIN + algoritmo de Luhn) y menciones de CVV/CVC para bloquear su captura accidental en referencias y notas.
- `getMyOrders` selecciona exclusivamente `ORDER_CUSTOMER_SAFE_COLUMNS` filtrado por `user_id = context.userId`, jamás accede a `order_admin_accounting`.
- `simulateProfitability` en `src/lib/pricing.functions.ts` exige autenticación (`requireSupabaseAuth`) y rol administrador (`assertAdmin`) antes de calcular rentabilidad con configuración privada.

---

## 4. Auditoría de dependencias y código retirado

- `bun audit`: **0 vulnerabilidades** en **501 paquetes**.
- **0 referencias ejecutables** a pagos directos CLIP, OTP, Resend ni Drizzle.
- **Impresión de cotizaciones PDF** (`QuotePrint.tsx` y `quote-pdf.ts`) intacta y sin costos de proveedor ni desglose interno.
