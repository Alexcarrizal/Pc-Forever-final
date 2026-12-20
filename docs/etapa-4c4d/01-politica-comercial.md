# 01 — Política Comercial Definitiva de Financiamiento y Formas de Pago

Proyecto: **PCForeverMX**  
Etapa: **4C.4.D — Configuración Comercial Definitiva del Financiamiento y Formas de Pago**

## 1. Principios comerciales obligatorios

PCForeverMX adopta una política comercial transparente, alineada con la legislación mexicana de protección al consumidor y con la operación manual sin pasarela de pagos directos integrada:

1. **Cero recargos al cliente por pago con tarjeta o MSI:**
   - El precio público de cualquier producto en catálogo, ficha de producto, carrito y pedido manual **nunca aumenta** cuando el cliente elige pagar con tarjeta de débito, tarjeta de crédito, enlace de pago manual o meses sin intereses (`fee = 0`).
   - Las comisiones de aceptación bancaria/agregador son **costos comerciales internos** que asume el negocio y se analizan exclusivamente en el panel administrativo (calculadora de rentabilidad y contabilidad interna del pedido).
2. **Prohibición de simulaciones o rodeos contractuales:**
   - No se aplican recargos automáticos al seleccionar tarjeta.
   - No se presentan comisiones ocultas ni falsos meses sin intereses con sobrecosto al cliente.
   - No se crean descuentos automáticos en efectivo/transferencia diseñados para evadir prohibiciones legales o contractuales de diferenciación de precios. Las opciones existentes de descuento por transferencia o mayoreo permanecen bajo control explícito y apagadas por defecto (`transfer_enabled = false`, `wholesale_enabled = false`), y su uso o desactivación queda exclusivamente bajo decisión comercial y legal del propietario.
   - Si el propietario desea evaluar un precio comercial general que absorba costos de aceptación, dicha evaluación ocurre **exclusivamente** como simulación interna en la calculadora de rentabilidad administrativa, nunca como recargo dinámico al elegir tarjeta.
3. **Conservación estricta del catálogo actual:**
   - Ningún ajuste de configuración de financiamiento modifica automáticamente los precios de venta ni los márgenes configurados de los productos del catálogo.
   - Se conservan íntegros los valores iniciales vigentes de la tienda:
     - Comisión base inicial: `3.60 %`
     - Comisión fija inicial: `$0.00 MXN`
     - IVA sobre comisiones: `16 %`
     - Monto mínimo para MSI: `$500.00 MXN` (no se reduce automáticamente a `$300.00 MXN`)
     - Sobretasas MSI iniciales (antes de IVA): `3 MSI: 4.57 %`, `6 MSI: 7.57 %`, `9 MSI: 11.07 %`, `12 MSI: 12.77 %`, `18 MSI: 19.27 %`, `24 MSI: 27.17 %`.
4. **Cero pasarelas automáticas de cobro:**
   - La integración directa con CLIP fue cancelada definitivamente en las Etapas 4C.3.A–4C.3.C.
   - Todos los pagos con tarjeta o enlace de pago se gestionan manualmente fuera del sitio (terminal física en mostrador o enlace manual emitido por el comercio tras coordinación por WhatsApp).

## 2. Catálogo definitivo de las 8 formas de pago autorizadas

| Clave técnica | Nombre comercial visible | Naturaleza operativa | Comisión interna estimada |
| --- | --- | --- | --- |
| `efectivo` | Efectivo | Pago directo en tienda/entrega | `$0.00` (0 %) |
| `transferencia` | Transferencia bancaria | Transferencia SPEI verificada manualmente | `$0.00` (0 %) |
| `tarjeta_debito` | Tarjeta de débito | Cobro manual en terminal física o enlace de pago en 1 exhibición | Comisión base (+ fija si aplica) + IVA |
| `tarjeta_credito` | Tarjeta de crédito | Cobro manual en terminal física o enlace de pago en 1 exhibición | Comisión base (+ fija si aplica) + IVA |
| `msi` | Meses sin intereses | Cobro manual con tarjeta de crédito participante en 3, 6, 9, 12, 18 o 24 MSI (si elegible) | (Comisión base + sobretasa MSI) (+ fija si aplica) + IVA |
| `enlace_pago` | Enlace de pago manual | Solicitud de link de pago a distancia (1 exhibición o MSI según coordinación) | Comisión base (+ fija si aplica) + IVA (sin duplicar con tarjeta) |
| `apartado` | Apartado | Modalidad **exclusivamente informativa**, coordinada manualmente por WhatsApp | `$0.00` hasta confirmar el método de pago real en pedido manual |
| `convenir` | Pago a convenir | El cliente y PCForeverMX acuerdan el método al coordinar el pedido | `$0.00` hasta definir método real |

> Compatibilidad histórica en pedidos manuales: las claves heredadas `clip` y `clip_msi` permanecen reconocidas en validación y lectura para preservar compatibilidad con registros o pruebas previas, mapeando su tratamiento contable de manera equivalente a `enlace_pago` y `msi`, respectivamente, y separando siempre el **método de pago** (`payment_method`) del **canal de cobro** (`payment_channel`) para evitar doble cobro de comisiones.

## 3. Política de meses sin intereses (MSI)

- Plazos soportados y configurables de forma individual: **3, 6, 9, 12, 18 y 24 meses**.
- Un producto o carrito muestra MSI en el sitio público **únicamente** cuando se cumplen todas estas condiciones:
  1. La configuración pública de financiamiento fue verificada correctamente desde Supabase (`state === "verified"`).
  2. El interruptor global `msi_enabled` está activo (`true`).
  3. Existen plazos habilitados en `msi_enabled_months` (y la forma de pago `msi` está habilitada).
  4. El producto está activo, disponible para compra (`purchasable === true`) y su precio (o subtotal del carrito) es mayor o igual a `msi_min_amount`.
- Cada opción pública muestra el plazo, la mensualidad exacta (`precio / meses`, sin intereses adicionales) y el aviso de que está sujeta a tarjetas participantes y a la confirmación manual del enlace o terminal.
- Para productos en modalidad `backorder` ("Sobre pedido"), se aclara explícitamente que el cobro o enlace a MSI se emite únicamente tras confirmar existencias con el proveedor.

## 4. Política de apartados (exclusivamente informativos)

- El apartado en PCForeverMX es **100 % informativo** y se coordina de forma personalizada por WhatsApp.
- El sistema **NO** crea calendarios de abonos automáticos, **NO** cobra anticipos en línea, **NO** crea pedidos automáticos desde el carrito y **NO** descuenta ni aparta inventario automáticamente.
- El texto informativo visible en tienda es completamente configurable por el propietario y no inventa porcentajes de enganche, plazos máximos, penalizaciones ni reglas de reembolso.
