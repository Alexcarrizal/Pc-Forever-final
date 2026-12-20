# Progreso — Etapa 4C.4.D: Configuración Comercial Definitiva del Financiamiento y Formas de Pago

Proyecto: **PCForeverMX**  
Estado general: **Completada (pendiente autorización del propietario para instalar Supabase y ejecutar pruebas reales)**  
Restricción operativa activa: **Ninguna migración SQL se ejecutó en esta etapa. Cero pasarelas de pago directo. Cero alteración automática de precios o márgenes.**

## Estado por bloque

| Bloque | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| Bloque 0 | Diagnóstico inicial y línea base | Completado | Revisión de `financing*.ts`, `pricing*.ts`, `orders*.ts`, `cart-state.ts`, `checkout-options.ts`, `producto.$slug.tsx`, `carrito.tsx`, `PricingPanel.tsx`, `FinancingConfigCard.tsx`, `OrdersPanel.tsx`, `ManualOrderDialog.tsx` y paquete SQL canónico (6 migraciones). Línea base: 163 pruebas aprobadas, 0 errores TS, 0 errores ESLint de código. |
| Bloque 1 | Política comercial, marco legal y fuentes | Completado | Documentados `01-politica-comercial.md` y `02-fuentes-y-restricciones-contractuales.md` con las 5 fuentes oficiales de referencia (Profeco y Clip), aclarando que son referencias generales y no sustituyen el contrato vigente del comercio. |
| Bloque 2 | Parámetros de financiamiento y tarifas por canal | Completado | Centralización en `financing.ts`, `financing-defaults.server.ts`, `pricing-admin.server.ts`, `pricing.functions.ts`, `FinancingConfigCard.tsx` y migraciones `01`..`04`; `03-configuracion-financiamiento.md` generado. |
| Bloque 3 | 6 plazos MSI configurables (3, 6, 9, 12, 18, 24) | Completado | Conserva valores iniciales vigentes (`3.60%`, `$0.00` fijo, `16%` IVA, `$500` mínimo) y agrega soporte opcional `payment_channel_rates` (`{}` por defecto). |
| Bloque 4 | Fórmulas matemáticas aditivas exactas y redondeo | Completado | Fórmula aditiva exacta `(% + fija + IVA)` alineada al centavo entre TypeScript (BigInt) y PostgreSQL (`compute_order_internal_commission`); `04-formulas-y-redondeos.md` generado. |
| Bloque 5 | Calculadora administrativa de rentabilidad y alertas | Completado | Creado `ProfitabilityCalculatorCard.tsx` + endpoint servidor autenticado `simulateProfitability` en `pricing.functions.ts` montado en `PricingPanel.tsx`; `05-calculadora-rentabilidad.md` generado. |
| Bloque 6 | Advertencias de margen insuficiente en catálogo | Completado | Evaluador informativo de solo lectura `evaluateCatalogFinancingRisks` integrado en `ProfitabilityCalculatorCard.tsx`; cero alteración automática de precios o MSI. |
| Bloque 7 | Presentación pública en página de producto | Completado | Sección «Formas de pago y financiamiento» en `producto.$slug.tsx` con modalidades habilitadas, MSI sin recargos, enlace manual y apartado informativo. |
| Bloque 8 | Coherencia del filtro dinámico MSI en catálogo | Completado | Etapa 4C.4.B intacta; `catalog.functions.ts` respeta también `enabled_payment_methods` y `payment_fixed_fee` en servidor. |
| Bloque 9 | Carrito, 8 formas de pago y mensajes WhatsApp | Completado | `checkout-options.ts`, `cart-state.ts` y `carrito.tsx` actualizados a los 8 medios autorizados, copia neutral de enlace manual, envío pendiente transparente y cero datos internos en WhatsApp; `06-formas-pago-y-whatsapp.md` generado. |
| Bloque 10 | Apartados exclusivamente informativos | Completado | Texto configurable en `site_settings.layaway_info_text`, botón informativo de WhatsApp, cero automatización de abonos o reserva de stock. |
| Bloque 11 | Formas de pago habilitadas y configuración del sitio | Completado | `enabled_payment_methods`, `layaway_enabled` y `layaway_info_text` en `site_settings` con SELECT explícito por columna y cero tasas privadas. |
| Bloque 12 | Pedidos manuales, canal de cobro y conciliación real | Completado | 8 formas activas + 2 alias históricos, `payment_channel`, cero doble comisión, conciliación real confirmada en `order_admin_accounting` sin alterar `orders.total`, aviso de no devolución de comisiones; `07-pedidos-y-contabilidad.md` generado. |
| Bloque 13 | Concurrencia optimista obligatoria | Completado | `expected_updated_at` obligatorio en `update_pending_manual_order_atomic` y `update_order_operational_fields_atomic` (Zod + SQL + UI). |
| Bloque 14 | Seguridad, privacidad y aislamiento de bundle | Completado | Auditoría forense de `.output/public/` (`0` fugas), `bun audit` (`0` vulnerabilidades en 501 paquetes), `08-seguridad-y-privacidad.md` generado. |
| Bloque 15 | Revisión del paquete SQL canónico y checksums | Completado | Exactamente 6 migraciones canónicas, `types.ts` sincronizado, `05-verificacion-posterior.sql` (solo lectura) y 8 checksums SHA-256 actualizados; `09-verificacion-sql.md` generado. |
| Bloque 16 | Pruebas automatizadas integrales | Completado | `174 pass / 0 fail` en 27 archivos de prueba (`financing-commercial-4c4d.test.ts` añadido). |
| Bloque 17 | Documentación final, plan de pruebas reales y cierre | Completado | Fase F agregada a `docs/etapa-4c4c/11-plan-pruebas-reales.md`; generados `10-pruebas-reales-pendientes.md` y `11-informe-final.md`. |
