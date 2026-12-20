# Fórmulas Comerciales y Reglas de Redondeo — Etapa 4C.4.D

> **Proyecto:** PCForeverMX
> **Fecha:** 2026-12-08
> **Principio rector:** Toda la aritmética monetaria opera en centavos enteros (`roundHalfUp`) en TypeScript (`src/lib/financing.ts`) y en `numeric` con `round(..., 2)` en PostgreSQL (`private.compute_order_internal_commission`), garantizando coincidencia exacta y cero errores de punto flotante.

---

## 1. Fórmula aditiva exacta de comisión interna (1 exhibición y MSI)

Para un importe cobrado al cliente $S \ge 0$ (en MXN), con:
- $b$ = comisión base porcentual (`payment_fee`, p. ej. `3.60`),
- $m$ = sobretasa adicional MSI (`msi_rates[plazo]` si aplica MSI, o `0` en 1 exhibición),
- $f$ = comisión fija por operación (`payment_fixed_fee` en MXN, `0.00` por defecto),
- $\text{iva}$ = porcentaje de IVA sobre comisión (`payment_fee_iva`, p. ej. `16.00`):

1. **Comisión porcentual acumulada antes de IVA:**
   $$r_{\text{antes}} = b + m$$
2. **Comisión antes de IVA (MXN, redondeada a 2 decimales):**
   $$C_{\text{antes}} = \operatorname{round}_2\!\left(\frac{S \cdot (b + m)}{100} + f\right)$$
3. **IVA de la comisión (MXN, redondeado a 2 decimales):**
   $$I_C = \operatorname{round}_2\!\left(\frac{C_{\text{antes}} \cdot \text{iva}}{100}\right)$$
4. **Comisión total con IVA (MXN):**
   $$C_{\text{total}} = C_{\text{antes}} + I_C$$
5. **Importe neto estimado recibido por PCForeverMX (MXN):**
   $$N = S - C_{\text{total}}$$
6. **Porcentaje total equivalente sobre la parte variable (informativo):**
   $$r_{\text{total}} = \operatorname{round}_6\!\left((b + m) \cdot \left(1 + \frac{\text{iva}}{100}\right)\right)$$

### Conciliación exacta de desglose
Para que los subtotales mostrados en UI coincidan exactamente al centavo con $C_{\text{antes}}$:
- $\text{baseFeeAmount} = \operatorname{round}_2(S \cdot b / 100)$
- $\text{fixedFeeAmount} = \operatorname{round}_2(f)$
- $\text{additionalMsiFeeAmount} = C_{\text{antes}} - \text{baseFeeAmount} - \text{fixedFeeAmount}$ (cuando aplica MSI; en 1 exhibición `additionalMsiFeeAmount = 0` y `baseFeeAmount = C_antes - fixedFeeAmount`).

Con `payment_fixed_fee = 0`, esta fórmula conserva compatibilidad al centavo con la etapa anterior y agrega soporte exacto cuando el propietario captura una cuota fija por transacción.

---

## 2. Pago mensual al cliente (sin recargos ocultos)

PCForeverMX **no cobra recargos por pago con tarjeta ni por MSI**:
- **Total a pagar por el cliente:** exactamente $S$ (precio público vigente del producto o del pedido).
- **Pago mensual informativo para plazo $n \in \{3, 6, 9, 12, 18, 24\}$:**
  $$P_{\text{mensual}} = \operatorname{round}_2\!\left(\frac{S}{n}\right)$$
- **Condiciones de elegibilidad:** `msiEnabled === true`, `n` incluido en `enabledMonths`, y $S \ge \text{minAmount}$.

---

## 3. Fórmulas de la calculadora administrativa de rentabilidad

Para una operación simulada en el panel administrativo con:
- $S_0$ = precio de venta unitario/operación,
- $D$ = descuento comercial aplicado ($0 \le D \le S_0$),
- $E_c$ = envío cobrado al cliente ($\ge 0$),
- $E_a$ = envío absorbido por PCForeverMX ($\ge 0$),
- $K$ = costo comercial total del producto/operación (ya con o sin IVA según la casilla marcada por el propietario).

1. **Importe total cobrado al cliente:**
   $$T = \max(0, S_0 - D + E_c)$$
2. **Comisión total con IVA ($C_{\text{total}}$) y neto recibido ($N = T - C_{\text{total}}$):**
   - Efectivo / Transferencia: $C_{\text{total}} = 0$, $N = T$.
   - Tarjeta 1 exhibición / Enlace manual / MSI $n$: se aplica la fórmula aditiva exacta sobre $T$ usando el canal elegido (`general`, `terminal_fisica` o `enlace_manual`), aplicando la comisión **una sola vez**.
3. **Ganancia comercial estimada (no fiscal):**
   $$G = N - K - E_a$$
4. **Margen neto estimado sobre el importe cobrado (%):**
   $$M = \begin{cases} \operatorname{round}_2\!\left(\dfrac{G}{T} \cdot 100\right) & \text{si } T > 0 \\ 0 & \text{si } T = 0 \end{cases}$$
5. **Precio general de punto de equilibrio ($G = 0$) para una tasa efectiva $r = \frac{(b+m)(1+\text{iva}/100)}{100}$ y cuota fija con IVA $F = f \cdot (1 + \text{iva}/100)$:**
   $$S_{\text{equilibrio}} = \operatorname{round}_2\!\left(\frac{K + E_a + F}{1 - r} + D - E_c\right) \quad (\text{si } r < 1)$$
6. **Precio general objetivo de catálogo (simulado, jamás recargo por tarjeta):**
   - Con utilidad objetivo en pesos $U^*$:
     $$S_{\text{obj}} = \operatorname{round}_2\!\left(\frac{K + E_a + F + U^*}{1 - r} + D - E_c\right)$$
   - Con margen neto objetivo $m^* \in [0, 95)$ (siempre que $r + m^*/100 < 1$):
     $$S_{\text{obj}} = \operatorname{round}_2\!\left(\frac{K + E_a + F}{1 - r - m^*/100} + D - E_c\right)$$

> **Aviso obligatorio en interfaz:** Toda cifra de ganancia o margen mostrada por la calculadora es una **estimación comercial operativa** y no sustituye contabilidad fiscal, declaraciones de IVA/ISR ni los estados de cuenta reales del proveedor de pagos.

---

## 4. Niveles de alerta comercial

| Nivel | Condición | Interpretación |
|---|---|---|
| `invalid_config` | Comisión total con IVA $\ge 100\%$ o parámetro negativo/corrupto | Bloquea cálculo y exige corregir configuración |
| `loss` | $G < 0$ | Pérdida directa tras absorber comisión y envío |
| `break_even` | $G = 0$ | Punto de equilibrio exacto sin utilidad |
| `low_margin` | $G > 0$ y $M < \text{min\_margin}$ | Rentabilidad por debajo del margen mínimo configurado |
| `positive` | $G > 0$ y $M \ge \text{min\_margin}$ | Rentabilidad saludable para el escenario simulado |
