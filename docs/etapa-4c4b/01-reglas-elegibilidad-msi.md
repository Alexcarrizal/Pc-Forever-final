# 01 — Reglas Dinámicas y Centralizadas de Elegibilidad MSI (Etapa 4C.4.B)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.B
- **Módulos normativos:** `src/lib/financing.server.ts`, `src/lib/financing.functions.ts`, `src/lib/financing-public.ts` y `src/hooks/usePublicFinancing.ts`

---

## 1. Origen dinámico de los plazos disponibles

Los plazos mostrados en el filtro **Meses sin intereses** del catálogo, en las tarjetas, en el detalle de producto y en el carrito **nunca se obtienen de una lista fija**. Se resuelven dinámicamente en el servidor a partir de la configuración administrativa vigente en Supabase:

1. `public.pricing_settings`:
   - `msi_enabled` (debe ser estrictamente `true`).
   - `msi_min_amount` (importe mínimo válido `>= 0`).
   - `msi_rates` (mapa JSONB de tasas adicionales por plazo).
   - `payment_fee` y `payment_fee_iva` (comisión base e IVA sobre comisiones).
2. `public.site_settings`:
   - `msi_enabled_months` (arreglo de plazos habilitados en administración).

### Validación estricta en servidor (`resolvePublicFinancingFromRows`)

- Si falta la fila de `pricing_settings` o `site_settings`, o `msi_enabled_months` no es un arreglo válido, **no se inventan plazos** (`msiEnabled: false, enabledMonths: []`).
- Cada plazo habilitado en `site_settings.msi_enabled_months` se valida contra `pricing_settings.msi_rates`:
  - Debe existir una tasa numérica finita `>= 0` y `< 100`.
  - La comisión total incluyendo IVA `(payment_fee + rate) × (1 + payment_fee_iva / 100)` debe ser estrictamente `< 100%`.
  - Si un plazo carece de tasa válida, se excluye automáticamente sin inventar valores por defecto.
- La respuesta enviada al navegador contiene **únicamente** `{ msiEnabled, minAmount, enabledMonths, status }` — nunca tasas, porcentajes de comisión ni IVA.

---

## 2. Función centralizada de elegibilidad por producto

Toda la tienda reutiliza una sola función pura: **`evaluateProductMsiEligibility(product, config)`** en `src/lib/financing-public.ts`.

Se usa de forma idéntica en:
- Filtro MSI del catálogo (`src/lib/catalog-filters.ts` y `src/lib/catalog.functions.ts`).
- Tarjetas de productos (`src/components/site/ProductCard.tsx`).
- Ficha individual del producto (`src/routes/producto.$slug.tsx`).
- Validación de financiamiento del carrito (`src/routes/carrito.tsx`, usando la misma verificación `isPublicFinancingVerified` + `getEligiblePublicMsiOptions` + `resolveProductAvailability`).

### Condiciones evaluadas

| Condición | Comportamiento exacto |
|---|---|
| Error de lectura de configuración (`status === "error"`) | `eligible = false` (`financing_unverified`); se ocultan ofertas MSI no verificadas y se muestra opción de reintento sin bloquear el catálogo |
| Financiamiento deshabilitado (`msiEnabled = false`) | `eligible = false` (`financing_disabled`); no se muestran etiquetas ni filtro MSI activo |
| Lista de plazos válidos vacía | `eligible = false` (`no_enabled_terms`) |
| Producto inactivo (`is_active = false`), costo cero o precio inválido (`<= $0`) | `eligible = false` (`not_purchasable`) |
| Producto `tracked` agotado (`stock - reserved <= 0`) | `eligible = false` (`not_purchasable`); jamás se ofrece a MSI |
| Producto `tracked` en existencia (`stock > 0`) | Elegible si `precio vigente >= minAmount` |
| Producto `backorder` (sobre pedido) | Elegible si `precio vigente >= minAmount`, marcado explícitamente como **`Sobre pedido`** (`isBackorder = true`) |
| Producto `untracked` (sin control de inventario) | Elegible si `precio vigente >= minAmount` (sin inventar unidades de stock) |
| Producto en promoción (`old_price > price`) | Evalúa el **precio vigente promocional** contra `minAmount`; si el descuento baja el precio por debajo del mínimo, deja de calificar a MSI |
| Etiqueta `Hasta X MSI de $Y` | Siempre corresponde al **mayor plazo válido y elegible** (`maxOption`) calculado en centavos exactos sin recargos al cliente (`fee = 0`) |

---

## 3. Política comercial intacta

No se modificó ningún precio base, mensualidad, comisión, tasa MSI ni margen de ganancia. Todas las mensualidades se calculan dividiendo el precio vigente entre el plazo (`computeMonthlyInstallment`) sin trasladar comisiones al comprador.
