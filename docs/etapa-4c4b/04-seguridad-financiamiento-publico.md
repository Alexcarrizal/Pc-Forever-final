# 04 — Seguridad de Información Comercial y Revisión de Chunks Administrativos (Etapa 4C.4.B)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.B (Bloque 10)

---

## 1. Clasificación de la información comercial

Para evaluar correctamente cualquier exposición en el navegador, distinguimos tres niveles de datos:

1. **Información comercial autorizada para el público:**
   - Precios de venta vigentes (`price`, `old_price`), disponibilidad comercial (`En existencia`, `Sobre pedido`, `Disponible`, `Agotado`, `No disponible`), si MSI está activo (`msiEnabled`), monto mínimo (`minAmount`) y plazos habilitados (`enabledMonths`).
   - Entregada exclusivamente por `getPublicFinancingOptions` y `catalog.functions.ts`.
2. **Información administrativa obtenida mediante consultas autenticadas (`assertAdmin` + RLS):**
   - Costos reales de proveedores (`product_pricing`), márgenes configurados en BD (`margin_groups`, `pricing_settings`), tasas reales de comisión guardadas en `pricing_settings.msi_rates`, contabilidad interna de pedidos (`order_admin_accounting`) y bitácoras de inventario.
   - Nunca accesible para `anon` ni usuarios `authenticated` sin rol `admin`.
3. **Información privada que debe permanecer exclusivamente en el servidor:**
   - Credenciales (`SUPABASE_SERVICE_ROLE_KEY`), lógica de validación server-side de `msi_rates` (`src/lib/financing.server.ts`), y valores de respaldo de comisiones internas que no deberían estar embebidos como constantes estáticas en archivos JavaScript servidos al navegador.

---

## 2. Verificación de rutas y chunks públicos (Etapa 4C.4.B)

- **Aislamiento de `financing.server.ts`:** En esta etapa se aisló la validación de `pricing_settings.msi_rates`, `payment_fee` y `payment_fee_iva` dentro de `src/lib/financing.server.ts`, importado **dinámicamente** únicamente dentro del handler de servidor de `src/lib/financing.functions.ts` y `src/lib/catalog.functions.ts`.
- **Respuesta pública minimalista:** `getPublicFinancingOptions()` devuelve estrictamente `{ msiEnabled, minAmount, enabledMonths, status }` (4 claves públicas); **jamás** incluye `msi_rates`, `payment_fee`, `payment_fee_iva`, costos ni márgenes.
- **Consultas públicas de catálogo (`PRODUCT_COLUMNS`):** No seleccionan `product_pricing`, costos de proveedor, enlaces de proveedor, márgenes ni tasas de comisión.
- **Resultado en chunks públicos de tienda:** `0` ocurrencias de tasas privadas, comisiones internas, costos o credenciales en los chunks de inicio, catálogo, detalle de producto, carrito, servicios, blog, contacto y `/cuenta`.

---

## 3. Auditoría de chunks administrativos (`admin-*.js`) — Observación de 4C.4.A

Cualquier archivo JavaScript servido al navegador —incluso el chunk de una ruta autenticada como `/admin`— puede ser descargado e inspeccionado por cualquiera que conozca su URL en `.output/public/assets/`. **No debe considerarse confidencial ninguna constante embebida en un chunk administrativo.**

### Exposición encontrada e inventario exacto de importaciones

Al auditar `src/` y el bundle compilado `.output/public/assets/admin-*.js`, se confirmó que el chunk administrativo contiene las constantes **por defecto** (no los valores vivos de BD, pero sí las tasas iniciales de referencia) debido a los siguientes imports en componentes de cliente del panel `/admin`:

1. `src/components/admin/ManualOrderDialog.tsx` importa `DEFAULT_PAYMENT_BASE_FEE` y `DEFAULT_MSI_ADDITIONAL_RATES` desde `@/lib/financing` (para `FALLBACK_FINANCING_CONFIG` mientras carga la consulta autenticada).
2. `src/components/admin/FinancingConfigCard.tsx` importa helpers y tipos desde `@/lib/financing`.
3. `src/components/admin/PricingPanel.tsx` importa `validateCommissionTotals` desde `@/lib/financing` y `DEFAULT_PRICING_CONFIG` desde `@/lib/pricing.ts` (el cual a su vez referencia `DEFAULT_PAYMENT_BASE_FEE` y `DEFAULT_MSI_ADDITIONAL_RATES`).
4. `src/components/admin/OrdersPanel.tsx` importa `formatExactPercent` desde `@/lib/financing`.

### Evaluación de severidad

- **Severidad:** **Media / Arquitectónica (NO crítica bloqueante).**
- **Por qué no es crítica ni obliga a detener 4C.4.B:**
  - No expone credenciales, llaves, costos de proveedor, márgenes reales, datos de clientes ni valores vivos de la base de datos.
  - Los porcentajes por defecto (`3.6%`, `16%`, tasas estándar de referencia) son tarifas públicas de mercado de enlaces de pago y no secretos criptográficos ni costos privados de proveedores.
  - Los cálculos contables definitivos ya se recalculan en servidor y en PostgreSQL (`private.compute_order_internal_commission`).

### Corrección propuesta para Etapa 4C.4.C o 4C.4.D

Para eliminar por completo las constantes numéricas de comisiones del bundle de cliente de `/admin` sin alterar el comportamiento de la Etapa 4C.4.A ni la política comercial:
1. Mover `DEFAULT_PAYMENT_BASE_FEE`, `DEFAULT_PAYMENT_FEE_IVA`, `DEFAULT_MSI_ADDITIONAL_RATES` y `DEFAULT_PRICING_CONFIG` a módulos `*.server.ts` exclusivamente del servidor.
2. En `ManualOrderDialog.tsx`, `FinancingConfigCard.tsx` y `PricingPanel.tsx`, consumir exclusivamente la configuración devuelta por funciones de servidor autenticadas (`assertAdmin`), mostrando un estado de carga mientras llega en lugar de un `FALLBACK_FINANCING_CONFIG` con tasas embebidas.
3. Mantener en el cliente administrativo únicamente utilidades de formato sin constantes de negocio (`formatExactPercent`, `formatCurrencyMXN`).

Conforme a las instrucciones de la Etapa 4C.4.B, esta refactorización administrativa se deja documentada y reservada para la Etapa 4C.4.C o 4C.4.D para no modificar los componentes de pedidos de la Etapa 4C.4.A.
