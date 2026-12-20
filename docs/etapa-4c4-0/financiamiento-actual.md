# Comportamiento Actual de Financiamiento Manual y Comisiones — PCForeverMX (Etapa 4C.4.0)

> **Alcance:** Auditoría documental de solo lectura sobre la lógica vigente de precios al cliente, descuentos, enlaces manuales de pago y meses sin intereses (MSI). **No se modificó ningún precio, margen, comisión, tasa MSI ni regla comercial durante la Etapa 4C.4.0.**

## 1. Resumen ejecutivo de reglas comerciales vigentes

1. **Al cliente NO se le cobra recargo por tarjeta ni por MSI:**
   - En la tienda pública (`ProductCard.tsx`, `producto.$slug.tsx`, `carrito.tsx`), el precio base del producto es **exactamente el mismo** para contado/acordar, enlace de pago manual en 1 exhibición y enlace de pago manual a 3, 6, 9, 12, 18 o 24 MSI.
   - La mensualidad se calcula dividiendo exactamente el total entre el número de meses (`computeMonthlyInstallment(total, months)` con aritmética decimal exacta y redondeo mitad hacia arriba a centavos MXN), sin agregar comisiones al cliente.
2. **Las comisiones son estrictamente internas (contabilidad y márgenes del administrador):**
   - Las tasas de comisión (`payment_fee`, `payment_fee_iva`, `msi_rates`) viven únicamente en `public.pricing_settings` (acceso exclusivo de administrador por RLS) y **nunca** se exponen al navegador público.
   - El cliente público solo recibe a través de `getPublicFinancingOptions()` tres campos no sensibles: `msiEnabled`, `minAmount` (`$500.00 MXN` por defecto) y `enabledMonths` (`[3, 6, 9, 12, 18, 24]` por defecto).
3. **Descuento por transferencia / efectivo (pago directo):**
   - Controlado por `public.site_settings.transfer_enabled` (valor inicial: `false`) y `transfer_discount` (valor inicial: `3%`).
   - Cuando `transfer_enabled = true`, el descuento aplica en la ficha del producto y en el carrito únicamente si la forma de pago elegida es `transferencia` o `efectivo` (`discounted(effectiveSubtotal, transfer_discount)`).
   - Cuando el cliente selecciona `clip` (1 exhibición) o `msi`, **no** aplica el descuento por pago directo.
4. **Campo de referencia interno `card_price` / `priceWithFee` (solo panel administrativo):**
   - En `src/lib/pricing.ts` (`computeBreakdown()` / `priceWithFee(publicPrice, cfg.card_fee)` con `card_fee = 3.6%`) y en la columna derivada `products.card_price` (calculada por el trigger SQL `private.sync_product_pricing`), existe una cifra de referencia administrativa `Precio / (1 - 0.036)` (`$12,448.13` para `$12,000.00`).
   - **Verificación en código:** `card_price` **no** se cobra ni se muestra al cliente en el catálogo, ficha de producto ni carrito; únicamente se muestra en el panel privado de administración (`PricingSection.tsx`, bloque *"Tarjeta y límites"*).

---

## 2. Fórmulas exactas verificadas en el código fuente

| Concepto | Archivo y función | Fórmula exacta |
|---|---|---|
| Precio con descuento por transferencia / efectivo | `src/lib/money.ts` → `discounted(price, pct)` | `round_cents(price_cents × (100 - pct) / 100)` (solo si `transfer_enabled = true` y pago es `transferencia` o `efectivo`). |
| Precio público en enlace manual (1 exhibición o MSI) | `src/routes/carrito.tsx` | `total = effectiveSubtotal` (sin recargo al cliente). |
| Mensualidad MSI al cliente | `src/lib/financing-public.ts` → `computeMonthlyInstallment(saleAmount, months)` | `divideHalfUp(saleCents, months) / 100` (aritmética `BigInt` en centavos MXN, redondeo mitad hacia arriba). |
| Comisión total porcentual antes de IVA (interna) | `src/lib/financing.ts` → `commissionTotalBeforeIva(base, add)` | `Comisión base + Comisión adicional MSI` (precisión decimal exacta). |
| Comisión total porcentual con IVA (interna) | `src/lib/financing.ts` → `commissionTotalWithIva(base, add, iva)` | `(Comisión base + Comisión adicional MSI) × (1 + IVA / 100)`. |
| Desglose interno en pesos (comisión y neto estimado) | `src/lib/financing.ts` → `calculateInternalCommission(...)` | `totalFee = saleAmount × totalWithIvaPct / 100` (centavos exactos); `estimatedNetAmount = saleAmount - totalFee`. |
| Referencia interna `Precio con tarjeta` (solo admin) | `src/lib/pricing.ts` → `priceWithFee(price, card_fee)` | `round_cents(price_cents / (1 - card_fee / 100))` (con `card_fee = 3.6%` por defecto; no se traslada al cliente). |

---

## 3. Configuración vigente por defecto (verificada en SQL y TypeScript)

- **Comisión base (`payment_fee`):** `3.60%`
- **IVA sobre comisiones (`payment_fee_iva`):** `16%`
- **MSI activos por defecto (`msi_enabled`):** `true`
- **Compra mínima MSI (`msi_min_amount`):** `$500.00 MXN`
- **Plazos MSI habilitados (`site_settings.msi_enabled_months`):** `3, 6, 9, 12, 18 y 24 meses`
- **Tasas adicionales MSI (`msi_rates`):**
  - `3 MSI`: `4.57%`
  - `6 MSI`: `7.57%`
  - `9 MSI`: `11.07%`
  - `12 MSI`: `12.77%`
  - `18 MSI`: `19.27%`
  - `24 MSI`: `27.17%`
- **Descuento por transferencia/efectivo (`site_settings`):** `transfer_enabled = false`, `transfer_discount = 3%` (configurable por el administrador).

---

## 4. Ejemplo comparativo exacto: producto de `$12,000.00 MXN`

> Todos los montos fueron verificados ejecutando directamente `calculateInternalCommission()`, `computeMonthlyInstallment()` y `discounted()` sobre un producto con precio público base de **`$12,000.00 MXN`** (1 pieza, sin envío adicional).

### 4.1 Tabla comparativa completa (lo que paga el cliente vs. impacto interno)

| Forma de pago / Plazo | Total que paga el cliente | Mensualidad al cliente | Comisión base (3.60%) | Comisión adicional MSI | Comisión total antes de IVA | Comisión total con IVA (16%) | Comisión interna en MXN (con IVA) | Importe neto estimado para PCForeverMX |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Contado / Efectivo** *(config. inicial `transfer_enabled = false`)* | **$12,000.00** | Pago único | 0.00% | 0.00% | 0.00% | 0.00% | $0.00 | **$12,000.00** |
| **Transferencia SPEI** *(config. inicial `transfer_enabled = false`)* | **$12,000.00** | Pago único | 0.00% | 0.00% | 0.00% | 0.00% | $0.00 | **$12,000.00** |
| **Transferencia / Efectivo** *(si el admin activa `transfer_enabled = true` al 3%)* | **$11,640.00** *(ahorro -$360.00)* | Pago único | 0.00% | 0.00% | 0.00% | 0.00% | $0.00 | **$11,640.00** |
| **Enlace de pago manual (1 exhibición)** | **$12,000.00** | Pago único | 3.60% ($432.00) | 0.00% ($0.00) | 3.60% | **4.176%** | **$501.12** *(IVA $69.12)* | **$11,498.88** |
| **Enlace de pago manual · 3 MSI** | **$12,000.00** | **$4,000.00 / mes** | 3.60% ($432.00) | 4.57% ($548.40) | 8.17% | **9.4772%** | **$1,137.26** *(IVA $156.86)* | **$10,862.74** |
| **Enlace de pago manual · 6 MSI** | **$12,000.00** | **$2,000.00 / mes** | 3.60% ($432.00) | 7.57% ($908.40) | 11.17% | **12.9572%** | **$1,554.86** *(IVA $214.46)* | **$10,445.14** |
| **Enlace de pago manual · 9 MSI** | **$12,000.00** | **$1,333.33 / mes** | 3.60% ($432.00) | 11.07% ($1,328.40) | 14.67% | **17.0172%** | **$2,042.06** *(IVA $281.66)* | **$9,957.94** |
| **Enlace de pago manual · 12 MSI** | **$12,000.00** | **$1,000.00 / mes** | 3.60% ($432.00) | 12.77% ($1,532.40) | 16.37% | **18.9892%** | **$2,278.70** *(IVA $314.30)* | **$9,721.30** |
| **Enlace de pago manual · 18 MSI** | **$12,000.00** | **$666.67 / mes** | 3.60% ($432.00) | 19.27% ($2,312.40) | 22.87% | **26.5292%** | **$3,183.50** *(IVA $439.10)* | **$8,816.50** |
| **Enlace de pago manual · 24 MSI** | **$12,000.00** | **$500.00 / mes** | 3.60% ($432.00) | 27.17% ($3,260.40) | 30.77% | **35.6932%** | **$4,283.18** *(IVA $590.78)* | **$7,716.82** |

---

## 5. Qué se muestra en cada superficie de PCForeverMX

1. **Tarjeta de producto (`src/components/site/ProductCard.tsx`):**
   - Muestra el precio base (`$12,000`) y, si MSI está activo y el producto supera el mínimo (`$500`), la leyenda del plazo máximo elegible: *"Hasta 24 MSI de $500.00"*.
2. **Ficha del producto (`src/routes/producto.$slug.tsx`):**
   - Muestra el precio base (`$12,000`), la línea destacada *"Hasta 24 MSI de $500.00"*, el precio con descuento por transferencia/efectivo únicamente si `transfer_enabled = true`, y la sección *"Opciones de financiamiento"* con los 6 plazos activos (`3, 6, 9, 12, 18 y 24 MSI`) y su mensualidad exacta, más el aviso: *"Sujeto a disponibilidad del enlace de pago, monto mínimo de compra y tarjetas participantes."*
3. **Carrito (`src/routes/carrito.tsx`) y mensajes de WhatsApp (`src/lib/cart-state.ts`):**
   - Permite elegir: `A convenir`, `Transferencia bancaria`, `Efectivo`, `Link de pago CLIP` (1 exhibición) o `Link de pago CLIP a meses sin intereses`.
   - El total enviado al mensaje de WhatsApp (`buildCartWhatsappMessage` / `buildPaymentLinkRequestMessage`) **no agrega ninguna comisión** al cliente: coincide exactamente con `$12,000.00` (o `$11,640.00` si elige transferencia/efectivo con descuento activo).
   - Si el envío está pendiente de cotización (`convenir`, `uber` o `paqueteria` sin envío gratis), tanto la vista como el mensaje indican explícitamente *"Total (solo productos)"* y *"mensualidad estimada"*.
4. **Panel administrativo (`FinancingConfigCard.tsx` y `PricingSection.tsx`):**
   - `FinancingConfigCard.tsx` permite configurar la comisión base (`payment_fee`), IVA (`payment_fee_iva`), monto mínimo (`msi_min_amount`), activar/desactivar MSI globalmente y por plazo, y editar cada tasa adicional (`msi_rates`), mostrando en tiempo real el porcentaje total antes y después de IVA.
   - `PricingSection.tsx` muestra la previsualización privada de margen real, utilidad y la referencia interna de `card_fee` (`$12,448.13` con `3.6%`), nunca visible para clientes.

---

## 6. Observaciones comerciales para consideración del propietario (sin cambios aplicados)

- **Impacto de margen en plazos largos (18 y 24 MSI):** Al absorber PCForeverMX la comisión completa (`26.5292%` en 18 MSI y `35.6932%` en 24 MSI), un producto con margen de categoría del 15%–20% (p. ej. tarjetas de video, procesadores, laptops o PC Armada) recibiría un neto inferior al costo si se vende a 18 o 24 MSI al mismo precio de contado. Este comportamiento **es exactamente el que está implementado actualmente** y **no fue alterado**.
- **Nota sobre `card_fee` vs `payment_fee`:** `pricing_settings` conserva `card_fee` (`3.6%`, usado en el cálculo interno de referencia `products.card_price` y `PricingSection.tsx`) separado de `payment_fee` (`3.6%`, usado en `FinancingConfigCard.tsx` y `calculateInternalCommission()`). Ambos inician en `3.6%`; conviene tener presente que editar solo uno no sincroniza automáticamente al otro.
- Cualquier cambio comercial (trasladar comisión, limitar MSI por categoría/margen, ajustar tasas o unificar `card_fee`/`payment_fee`) requeriría autorización expresa del propietario en una etapa posterior.
