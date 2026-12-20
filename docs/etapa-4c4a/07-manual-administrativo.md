# 07 — Manual Administrativo de Pedidos Manuales (PCForeverMX)

Esta guía explica en lenguaje claro cómo operar el nuevo menú **Pedidos** dentro del panel de administración (`/admin`) para registrar ventas recibidas por WhatsApp, teléfono, tienda física, correo o sitio web, confirmar pagos controlando el inventario y cancelar pedidos cuando corresponda.

---

## 1. Vista general del menú Pedidos

Al entrar a **Administración → Pedidos**, encontrarás:

- **5 tarjetas de resumen reales (clicables):** *Total de pedidos*, *Pendientes de pago*, *Pagados*, *Enviados* y *Entregados*. Hacer clic en cualquiera filtra la lista automáticamente.
- **Filtros rápidos:** Búsqueda por folio (`PCF-...`), cliente, teléfono, correo o referencia; filtro por estado, canal de venta, forma de pago, método de envío y rango de fechas.
- **Botón principal `+ Nuevo pedido`:** Abre el formulario para registrar una venta manual.
- **Detalle desplegable por pedido:** Al abrir un pedido verás sus artículos, resumen financiero para el cliente, bloque privado de comisión/neto estimado (sólo visible para administradores), edición rápida de paquetería/guía/referencia/notas, movimientos de inventario e historial cronológico de cambios.

> **Importante:** Los pedidos **no se borran**. Si un pedido no procede, se utiliza la acción **Cancelar pedido** para conservar la trazabilidad completa.

---

## 2. Cómo registrar una venta recibida por WhatsApp (Paso a paso)

1. Entra a **Administración → Pedidos** y haz clic en **`+ Nuevo pedido`**.
2. **Selecciona el tipo de cliente:**
   - **Cliente invitado (predeterminado):** Ideal para ventas rápidas por WhatsApp. Captura **Nombre completo** y **Teléfono** (mínimo 8 dígitos). El **correo electrónico es opcional**; si el cliente no proporcionó correo, déjalo vacío (el sistema nunca inventará un correo falso ni creará una cuenta).
   - **Cliente registrado:** Úsalo sólo si el cliente ya tiene cuenta en PCForeverMX y deseas que vea el pedido en su sección *Mi cuenta*. Selecciónalo de la lista desplegable.
3. **Elige el canal de venta:** Selecciona **WhatsApp** (o *Teléfono*, *Tienda física*, *Correo electrónico* o *Sitio web*).
4. **Agrega los artículos del pedido** usando las pestañas disponibles:
   - **Catálogo:** Busca y agrega productos reales de la tienda (verás si manejan stock real, sobre pedido o disponibilidad manual).
   - **Servicios:** Selecciona un servicio plantilla (ej. armado o mantenimiento) o ajústalo si es necesario.
   - **Ensambles:** Importa una cotización de ensamble guardada.
   - **Concepto manual:** Agrega cualquier concepto libre con su descripción y precio.
   - Puedes ajustar cantidades y descuentos por línea si aplica.
5. **Configura la entrega o envío:**
   - Elige entre *Recoger en tienda*, *Entrega o envío por acordar*, *Uber o DiDi* o *Paquetería*.
   - Si eliges **Paquetería**, el **Código Postal de 5 dígitos** es obligatorio (se conservan los ceros iniciales, ej. `06700`).
   - Si el costo de envío aún no está definido, activa **“Costo de envío pendiente por cotizar”**; el pedido quedará claramente marcado con **Total provisional** hasta que actualices el costo antes de confirmar el pago.
   - Si el envío es gratuito o el cliente recoge en tienda, deja el costo en `$0` con la casilla desactivada.
6. **Selecciona la forma de pago manual:**
   - *Pago por acordar*, *Transferencia bancaria (SPEI)*, *Efectivo*, *Enlace de pago (contado)* o *Enlace de pago (MSI)* eligiendo el plazo habilitado (3, 6, 9, 12, 18 o 24 meses).
   - Opcionalmente agrega una referencia corta (ej. folio SPEI) o notas. **Nunca escribas números de tarjeta bancaria ni códigos CVV/CVC**; el sistema los bloqueará por seguridad.
7. **Descuento administrativo (opcional):** Si aplicas un descuento global al pedido, escribe obligatoriamente el **motivo del descuento** (sólo visible para administración).
8. **Revisa el resumen en vivo:**
   - Verifica el **Total para el cliente** (siempre sin recargos adicionales).
   - Si el pago es por enlace manual o MSI, verás en el recuadro administrativo la **comisión interna estimada** y el **neto estimado** que PCForeverMX absorbe.
9. Haz clic en **`Crear pedido (Pendiente)`**.
   - El pedido queda creado con folio secuencial (`PCF-...`) en estado **Pendiente de pago**.
   - **En este paso todavía NO se descuenta inventario.** Mientras siga pendiente, puedes editar cualquier dato del pedido haciendo clic en **Editar pedido**.

---

## 3. Cómo confirmar un pago manualmente revisando el inventario

1. Abre el detalle del pedido en estado **Pendiente de pago** y haz clic en **`Confirmar pago`**.
2. Se abrirá el cuadro de confirmación mostrando una **vista previa exacta del impacto en inventario**:
   - **Productos con stock real (`tracked`):** Mostrará el stock actual y el stock que quedará tras confirmar (ej. `5 → 4`).
   - **Productos sobre pedido (`backorder`):** Indicará que se marcarán para **surtido sobre pedido** sin generar stock negativo.
   - **Disponibilidad manual (`untracked`), servicios, ensambles y conceptos manuales:** Indicarán explícitamente que no modifican existencias.
   - **Alerta de faltante:** Si algún producto con stock real no tiene unidades suficientes, el botón de confirmación se bloqueará avisando qué artículo presenta faltante (tendrás que ajustar stock o editar el pedido pendiente antes de confirmar).
3. Captura la **referencia de pago** (por ejemplo, folio SPEI, número de autorización o comprobante de enlace manual; **sin números de tarjeta ni CVV**) y, si deseas, una nota interna.
4. Haz clic en **`Confirmar pago y aplicar inventario`**.
5. En una sola operación segura:
   - El pedido cambia a **Pagado**.
   - Se descuenta únicamente el inventario real correspondiente y se registra en la bitácora inmutable de movimientos.
   - A partir de este momento los precios, artículos y totales quedan protegidos contra edición comercial (aún podrás actualizar paquetería, guía, referencia y notas operativas).

---

## 4. Cómo avanzar envío y entrega

- Desde un pedido **Pagado**, puedes hacer clic en **`Marcar como enviado`** (capturando paquetería y número de guía si aplica) o directamente en **`Marcar como entregado`** (útil cuando el cliente recoge en tienda).
- Desde un pedido **Enviado**, puedes finalizarlo con **`Marcar como entregado`** (estado final).

---

## 5. Cómo cancelar un pedido elegible (restauración de stock y reembolso manual)

Sólo se pueden cancelar pedidos en estado **Pendiente de pago** o **Pagado**. Los pedidos **Enviados** o **Entregados** no pueden cancelarse desde esta acción.

1. Abre el detalle del pedido elegible y haz clic en **`Cancelar pedido`**.
2. Revisa la vista previa de cancelación:
   - **Si estaba Pendiente de pago:** Te confirmará que **no se sumará ni modificará stock**, ya que nunca hubo descuento.
   - **Si estaba Pagado:** Te listará **exactamente qué unidades descontadas se restaurarán al inventario** (basándose en los movimientos reales registrados al pagar) y mostrará un **aviso destacado indicando que la cancelación NO realiza ningún reembolso bancario ni de enlace de pago de forma automática**.
   - Si algún producto descontado fue eliminado del catálogo después de haberse pagado el pedido, el sistema bloqueará la cancelación automática para evitar inconsistencias y te indicará el artículo afectado.
3. Escribe el **motivo de la cancelación** (quedará registrado en la contabilidad interna y en el historial del pedido).
4. Haz clic en **`Confirmar cancelación`**.
5. **Importante si el pedido estaba Pagado:** Gestiona el reembolso económico al cliente manualmente por transferencia o en tu portal de cobro externo y anota el folio o confirmación del reembolso en las notas internas del pedido.
