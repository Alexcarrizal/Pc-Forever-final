# 03 — Seguridad del Financiamiento y Aislamiento de Comisiones Privadas (Etapa 4C.4.C)

## 1. Hallazgo previo resuelto

En las etapas anteriores (4C.4.A y 4C.4.B) los chunks públicos del catálogo ya estaban libres de tasas y comisiones privadas; sin embargo, el chunk descargable del panel administrativo (`.output/public/assets/admin-*.js`) todavía incluía las constantes literales de respaldo (`DEFAULT_PAYMENT_BASE_FEE = 3.6`, `DEFAULT_PAYMENT_FEE_IVA = 16`, `DEFAULT_MSI_ADDITIONAL_RATES = { 3: 4.57, 6: 7.57, 9: 11.07, 12: 12.77, 18: 19.27, 24: 27.17 }` y `DEFAULT_PRICING`), debido a referencias estáticas en `src/lib/financing.ts`, `src/lib/pricing.ts`, `src/lib/pricing-admin.shared.ts`, `src/components/admin/ManualOrderDialog.tsx` y `src/components/admin/PricingSection.tsx`.

## 2. Arquitectura aplicada (servidor exclusivo)

1. **`src/lib/financing-defaults.server.ts` (nuevo módulo exclusivo de servidor)**:
   - Centraliza `DEFAULT_PAYMENT_BASE_FEE`, `DEFAULT_PAYMENT_FEE_IVA`, `DEFAULT_MSI_ADDITIONAL_RATES`, `DEFAULT_PRICING` y `normalizeMsiRatesWithDefaults`.
   - Al llevar sufijo `.server.ts` e importarse dinámicamente dentro de los `handler` de `createServerFn`, TanStack Start / Vite jamás lo incluye en ningún chunk del navegador.
2. **`src/lib/pricing-admin.server.ts` (nuevo módulo exclusivo de servidor)**:
   - Aloja `parsePricingConfigRows`, `loadPricingConfigFromClient` y `loadPricingAdminFromClient`, evitando que el código del navegador importe `DEFAULT_PRICING` o las tasas iniciales de respaldo.
3. **`src/lib/financing.ts` y `src/lib/pricing.ts`**:
   - Conservan únicamente fórmulas puras, tipos, esquemas Zod y formateadores sin valores comerciales privados incrustados.
   - `normalizeMsiRates()` usa un mapa neutro (`0%`) cuando se ejecuta en cliente sobre datos ya devueltos por funciones autenticadas de servidor.
4. **Componentes administrativos (`ManualOrderDialog.tsx` y `PricingSection.tsx`)**:
   - Retirados `FALLBACK_FINANCING_CONFIG` y `DEFAULT_PRICING`.
   - Los cálculos y vistas previas internas se alimentan exclusivamente de respuestas autenticadas del servidor (`getManualOrderFormOptions` y `getPricingAdmin`), mostrando estado de carga mientras no llegan los datos reales.
5. **Integridad comercial preservada**:
   - Tasas iniciales en servidor (`3.6%`, IVA `16%`, `4.57%` a `27.17%`), fórmulas exactas en centavos/BigInt, redondeo y contrato público (`{ msiEnabled, minAmount, enabledMonths, status }`) sin cambios comerciales.

## 3. Verificación sobre compilación real (`.output/public/` y `.output/server/`)

- Escaneo completo sobre **todos** los archivos de `.output/public/` (tanto tienda pública como `admin-*.js`):
  - **0 coincidencias** de `DEFAULT_PAYMENT_BASE_FEE`, `DEFAULT_MSI_ADDITIONAL_RATES`, `DEFAULT_PRICING`, `FALLBACK_FINANCING_CONFIG`, `4.57`, `7.57`, `11.07`, `12.77`, `19.27`, `27.17`, `payment_fee: 3.6`, `card_fee: 3.6`.
- Confirmado que `.output/server/` conserva intactos los defaults de respaldo únicamente en el runtime de servidor.
- Todas las pruebas existentes (155 pruebas en 24 archivos) pasan sin regresión.
