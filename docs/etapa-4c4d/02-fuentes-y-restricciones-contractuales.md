# 02 — Fuentes Oficiales de Referencia y Restricciones Legales / Contractuales

Proyecto: **PCForeverMX**  
Etapa: **4C.4.D — Configuración Comercial Definitiva del Financiamiento y Formas de Pago**

> **Advertencia importante sobre alcance legal y contractual:**  
> Las fuentes listadas a continuación constituyen **referencias públicas generales** consultadas para diseñar parámetros configurables y salvaguardas comerciales en el software. **No sustituyen el contrato mercantil individual, anexo de comisiones vigente ni la asesoría legal o fiscal del propietario de PCForeverMX.** El sistema nunca sobrescribe automáticamente las tasas del propietario con valores de referencia externos.

## 1. Fuentes oficiales de referencia

1. **Profeco (Gobierno de México) — Prohibición de recargo por pago con tarjeta:**
   - URL: `https://www.gob.mx/profeco/prensa/profeco-reitera-que-el-cobro-de-comision-por-pago-con-tarjeta-es-una-violacion-a-la-ley`
   - Referencia clave: La Procuraduría Federal del Consumidor reitera que trasladar al consumidor una comisión o recargo adicional por pagar con tarjeta de crédito o débito vulnera la Ley Federal de Protección al Consumidor y las disposiciones aplicables al comercio.
   - Impacto en PCForeverMX:
     - `orders.fee` se fija en `0` en la política vigente.
     - El precio exhibido al público no cambia al seleccionar tarjeta de débito, crédito, enlace manual o MSI.
     - No existen recargos ocultos ni cálculos que encarezcan el producto por elegir tarjeta.

2. **Clip — Términos y Condiciones de la Aplicación (México):**
   - URL: `https://www.clip.mx/terminos-app`
   - Referencia clave: Regula el uso de la aplicación y servicios de aceptación de pagos por el comercio afiliado, incluyendo obligaciones de respeto de precio al tarjetahabiente, manejo de contracargos, cancelaciones y condiciones sobre comisiones de servicio.

3. **Clip — Términos de Servicio de la Tienda (Shop):**
   - URL: `https://shop.clip.mx/policies/terms-of-service`
   - Referencia clave: Condiciones aplicables a adquisición de lectores/terminales y servicios asociados.

4. **Clip — Calculadora oficial de comisiones:**
   - URL: `https://clip.mx/como-funciona-clip/calculadora-clip`
   - Referencia clave: Ilustra la estructura aditiva de comisión base + sobretasa MSI más el 16 % de IVA aplicado sobre la comisión, así como la diferencia entre el importe cobrado al cliente y el importe neto depositado al comercio.

5. **Clip — Blog oficial sobre costos de ofrecer Meses Sin Intereses (referencia diciembre 2026):**
   - URL: `https://blog.clip.mx/articulo/cuanto-cuesta-ofrecer-meses-sin-intereses-en-tu-negocio`
   - Referencia clave: Documenta de forma general las sobretasas habituales por plazo MSI (3, 6, 9, 12, 18 y 24 meses) y que los montos mínimos o bancos participantes pueden variar según canal y contrato del comercio.

## 2. Restricciones técnicas derivadas de estas fuentes

| Restricción | Cómo la cumple PCForeverMX |
| --- | --- |
| **Sin recargo al cliente por tarjeta/MSI** | El motor de carrito y pedidos manuales mantiene `fee = 0` y no incrementa precios por forma de pago. |
| **Sin supuestos no verificados por canal** | Las tasas por canal (`terminal_fisica` vs `enlace_manual`) se almacenan opcionalmente en `pricing_settings.payment_channel_rates` (vacío `{}` por defecto); el sistema nunca inventa ni asume automáticamente una tarifa distinta para enlaces a distancia o terminal física sin configuración explícita del propietario. |
| **Sin reducción automática del mínimo MSI** | El monto mínimo inicial permanece en `$500.00 MXN` y es editable únicamente por el administrador; nunca se reduce automáticamente a `$300.00 MXN`. |
| **Sin devolución automática de comisiones en cancelaciones** | Al cancelar un pedido pagado, el panel muestra un aviso explícito de que la cancelación en sistema no reembolsa automáticamente dinero ni devuelve comisiones cobradas por el proveedor de pagos, las cuales deben conciliarse manualmente fuera del sistema. |
| **Separación entre utilidad comercial estimada y contabilidad fiscal** | Toda ganancia estimada en la calculadora de rentabilidad y en contabilidad interna de pedidos se etiqueta explícitamente como **estimación comercial interna (no fiscal)**, diferenciando costo del producto, IVA del producto (si aplica), comisión de aceptación e IVA de la comisión. |
| **Confidencialidad absoluta de comisiones y márgenes** | Ninguna tasa de comisión, sobretasa MSI, comisión fija, costo de proveedor o margen se expone en el cliente público, en los mensajes de WhatsApp ni en las columnas visibles para el cliente en `public.orders`. |

## 3. Verificación pendiente por el propietario

Antes de publicar promociones de MSI en producción, el propietario deberá verificar directamente en su cuenta/contrato vigente de su agregador o terminal bancaria:

1. Su comisión base real en terminal física y en enlaces de pago a distancia (y si existe alguna comisión fija por transacción).
2. Las sobretasas exactas vigentes para 3, 6, 9, 12, 18 y 24 MSI.
3. El monto mínimo contractual aplicable para MSI y la lista actualizada de bancos/tarjetas participantes.
4. La política de devolución o no devolución de comisiones ante cancelaciones o reembolsos en su proveedor de pagos.
5. Registrar en el panel administrativo la referencia de fuente y la fecha de última verificación (`financing_tariff_reference` y `financing_tariff_updated_at`).
