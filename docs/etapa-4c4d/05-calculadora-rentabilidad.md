# Calculadora Administrativa de Rentabilidad y Alertas de Catálogo — Etapa 4C.4.D

> **Proyecto:** PCForeverMX
> **Fecha:** 2026-12-08
> **Ubicación en código:** `src/lib/financing.ts` (`calculateProfitabilitySimulation`, `evaluateCatalogFinancingRisks`), `src/lib/pricing.functions.ts` (`simulateProfitability`), `src/components/admin/ProfitabilityCalculatorCard.tsx`, `src/components/admin/PricingPanel.tsx`.

---

## 1. Propósito y aislamiento de acceso

La calculadora de rentabilidad es una herramienta **exclusivamente administrativa** protegida por:
- Middleware `requireSupabaseAuth` + verificación de rol `assertAdmin(context)` en `simulateProfitability`.
- Lectura en servidor de `public.pricing_settings` y `public.site_settings` sin exponer costos, márgenes ni tasas en rutas públicas.
- Ningún texto, cálculo o botón de esta calculadora es accesible para visitantes anónimos ni clientes autenticados sin rol `admin`.

---

## 2. Entradas soportadas

1. **Carga rápida desde producto del catálogo** (opcional): llena precio público y costo comercial capturado en `product_pricing` (si existe; nunca inventa costos).
2. **Captura manual libre**:
   - Precio de venta (MXN).
   - Costo comercial del producto (MXN) + casilla "El costo comercial capturado ya incluye IVA".
   - Descuento comercial aplicado (MXN).
   - Envío cobrado al cliente (MXN).
   - Envío absorbido por PCForeverMX (MXN).
   - Canal tarifario a simular: `Tarifa general vigente`, `Terminal física` o `Enlace de pago manual`.
   - Modo objetivo opcional: `Sin objetivo`, `Utilidad objetivo ($ MXN)` o `Margen neto objetivo (%)`.

---

## 3. Comparativa multi-escenario y alertas

Para cada escenario (`Efectivo / Transferencia`, `Tarjeta / Enlace (1 exhibición)`, `3 MSI`, `6 MSI`, `9 MSI`, `12 MSI`, `18 MSI` y `24 MSI`), la tabla muestra:
- Pago mensual informativo al cliente (sin recargos).
- Comisión total con IVA (desglosando IVA de la comisión y cuota fija si existe).
- Importe neto estimado recibido por PCForeverMX.
- Ganancia comercial estimada (no fiscal) y margen neto (%).
- Precio general de punto de equilibrio.
- Precio general objetivo simulado (etiquetado explícitamente como referencia general de catálogo y **jamás** como recargo por pago con tarjeta).
- Etiqueta de alerta comercial: `Saludable`, `Margen bajo`, `Equilibrio`, `Pérdida` o `Config. inválida`.

Incluye el aviso obligatorio `PROFITABILITY_NON_FISCAL_NOTICE` aclarando que se trata de una estimación comercial operativa y no de un cálculo fiscal definitivo.

---

## 4. Advertencias de margen en catálogo (estrictamente solo lectura — Bloque 6)

Debajo de la calculadora se muestra la tarjeta **«Alertas de margen en catálogo con MSI activos (solo lectura)»**, impulsada por `evaluateCatalogFinancingRisks`:
- Evalúa todos los productos activos con costo comercial capturado cuyo precio cumpla `msi_min_amount`.
- Identifica en qué plazos MSI habilitados el producto caería en pérdida (`loss` / `break_even`) o por debajo del `min_margin` configurado (`low_margin`).
- **Garantía de no mutación:** nunca altera precios de catálogo, nunca cambia márgenes y nunca desactiva MSI de forma automática.
