# Informe Final — Etapa 4C.4.E (Correcciones Derivadas de la Auditoría Independiente)

**Proyecto:** PCForeverMX  
**Fecha:** 2026-12-09  
**Referencia de auditoría:** Revisión independiente del respaldo `PCForeverMX-respaldo-pre-etapa5.zip`  
**Estado:** **COMPLETADA — LISTO PARA REVISIÓN DEL PROPIETARIO (SIN EJECUTAR SQL NI INICIAR ETAPA 5)**

---

## 1. Resumen ejecutivo

Durante la Etapa 4C.4.E se atendieron de forma integral los cuatro hallazgos detectados en la auditoría independiente previa a la Etapa 5 (**H01, H02, H03 y H04**) y se entregó un diagnóstico exacto de los **5 errores de ejecución** observados al finalizar la Etapa 4C.4.D.

Todas las correcciones se aplicaron preservando intactas las condiciones comerciales iniciales de PCForeverMX (`3.60%` comisión base, `$0.00` comisión fija, `16%` IVA, mínimo MSI `$500`, plazos `3/6/9/12/18/24`, precios base, márgenes y descuentos de mayoreo), manteniendo exactamente las **6 migraciones SQL canónicas sin ejecutar** y ampliando la cobertura automatizada a **187 pruebas aprobadas (0 fallidas)** en **28 archivos**.

---

## 2. Estado inicial vs estado final

| Indicador | Inicio 4C.4.E | Cierre 4C.4.E |
|---|---:|---:|
| Pruebas automatizadas (`bun test`) | 174 aprobadas / 0 fallidas (27 archivos) | **187 aprobadas / 0 fallidas (28 archivos)** |
| Verificación de tipos (`npx tsc --noEmit`) | 0 errores | **0 errores** |
| ESLint de código (`--rule 'prettier/prettier: off'`) | 0 errores / 7 advertencias | **0 errores / 7 advertencias preexistentes** |
| Auditoría de dependencias (`bun audit`) | 0 vulnerabilidades (501 paquetes) | **0 vulnerabilidades (501 paquetes)** |
| Migraciones canónicas en `supabase/migrations/` | 6 (0 ejecutadas) | **6 (0 ejecutadas)** |
| Tablas públicas con RLS | 17 | **17** |
| Referencias obsoletas en `src/routeTree.gen.ts` (snapshot/ZIP) | 3 (`pago`, `clip-webhook`, `video.$name`) | **0** |

---

## 3. Resolución de H01 — Árbol de rutas desactualizado (`src/routeTree.gen.ts`)

### Causa raíz de por qué el respaldo ZIP contenía rutas eliminadas
Aunque `@tanstack/router-plugin` regeneraba `src/routeTree.gen.ts` automáticamente en el disco del contenedor cada vez que arrancaba Vite o corría `vite build`, la exportación **Download as ZIP** de Google AI Studio empaqueta el **snapshot persistido del espacio de trabajo** (actualizado por ediciones registradas de archivos), no los artefactos autogenerados solo en el sistema de archivos temporal del contenedor. Por esa razón, el snapshot seguía conservando la versión previa a la Etapa 4C.3.A con importaciones a `./routes/pago`, `./routes/api/public/clip-webhook` y `./routes/api/public/video.$name`.

### Corrección aplicada y verificación
1. Se regeneró `src/routeTree.gen.ts` mediante el compilador oficial de Vite / TanStack Start (`npx vite build`).
2. Se persistió explícitamente el contenido oficial regenerado en `src/routeTree.gen.ts` para que el disco local y el archivo exportado mediante *Download as ZIP* coincidan exactamente.
3. Se confirmó que `src/routeTree.gen.ts` declara únicamente las **13 rutas activas** del proyecto, con **0 referencias** a `./routes/pago`, `./routes/api/public/clip-webhook` o `./routes/api/public/video.$name`, tanto en el archivo generado como en el código fuente y los bundles de producción.
4. Se agregaron pruebas automatizadas en `src/lib/audit-4c4e-regressions.test.ts` que verifican la ausencia de las rutas eliminadas y confirman que cada ruta importada en `src/routeTree.gen.ts` corresponde a un archivo existente en `src/routes/`.

---

## 4. Resolución de H02 — Precios diferenciados heredados

Se eliminaron por completo los restos heredados de recargo por tarjeta (`card_price > price` vía `card_fee`) y precio diferenciado por transferencia/efectivo (`transfer_price`, `transfer_enabled`, `transfer_discount`) que podían contradecir la política comercial vigente de precio público uniforme:

1. **Migración 02 (`supabase/migrations/20261208000200_pricing_financing_and_quotes.sql`):**
   - `private.sync_product_pricing()` asigna `v_card := v_sale` (nunca aplica recargo por `card_fee` al precio público) y mantiene `v_transfer := NULL` cuando `transfer_enabled = false`.
   - `private.before_products_price_guard()` asegura `NEW.card_price := NEW.price` si supera el precio público y `NEW.transfer_price := NULL` mientras `transfer_enabled = false`.
   - `private.after_pricing_settings_sync()` dejó de disparar recálculos públicos ante cambios de `card_fee`.
   - `private.after_site_settings_sync()` ahora observa también `transfer_enabled` además de `transfer_discount` y `wholesale_discount`.
2. **Servidor (`src/lib/pricing.functions.ts`):**
   - Al guardar configuración del sitio se fuerza `transfer_enabled: false`.
   - `saveProductPricing` escribe `transfer_price: null` y `card_price: price`, preservando intacto `wholesale_price`.
3. **Panel administrativo (`src/components/admin/PricingPanel.tsx`, `src/components/admin/PricingSection.tsx`):**
   - El campo `card_fee` quedó etiquetado claramente como **referencia interna de simulación administrativa** (no altera precios públicos).
   - El interruptor de precio diferenciado por transferencia/efectivo permanece deshabilitado (`checked={false} disabled`) con aviso explícito.
   - El desglose por producto muestra `Precio público (tarjeta / MSI sin recargo)` y elimina la fila heredada de precio diferenciado por transferencia.
4. **Tienda pública (`src/routes/carrito.tsx`, `src/routes/producto.$slug.tsx`):**
   - Se fijó `transferSavings = 0` en carrito y se ocultó cualquier precio diferenciado por transferencia en la ficha de producto.
   - **Conservados intactos:** descuentos de mayoreo (`wholesale_*`), precios base, márgenes y opciones de MSI.

---

## 5. Resolución de H03 — Coherencia integral de financiamiento (Frontend, Servidor y SQL)

Se cerró la paridad de validación en las tres capas (navegador, servidor Node/TanStack y PostgreSQL):

1. **Validación profunda de `payment_channel_rates` en SQL y TypeScript:**
   - En la Migración 02 se agregó la función pura `IMMUTABLE` `private.is_valid_payment_channel_rates(jsonb, numeric, numeric, jsonb)` vinculada mediante `ALTER TABLE public.pricing_settings ADD CONSTRAINT pricing_settings_payment_channel_rates_valid`.
   - Valida canales permitidos (`terminal_fisica`, `enlace_manual`), rechaza campos no permitidos (incluyendo cualquier intento de definir `payment_fee_iva` por canal), verifica rangos de `payment_fee` (`0..50`), `payment_fixed_fee` (`0..9999.99`) y `msi_rates` (`0..<100`), y exige comisión total porcentual con IVA `< 100%` tanto para pago único como para los 6 plazos MSI.
   - `validateCommissionTotals` en `src/lib/financing.ts` valida ahora la estructura cruda completa ANTES de normalizar.
   - `resolvePublicFinancingFromRows` en `src/lib/financing.server.ts`, `getPublicFinancingOptions` en `src/lib/financing.functions.ts` y `loadServerPublicFinancingOnce` en `src/lib/catalog.functions.ts` cargan y validan `payment_channel_rates` (fallando cerrado ante corrupción) conservando exactamente las 4 claves públicas `{ enabledMonths, minAmount, msiEnabled, status }`.
2. **Eliminación de fallback silencioso a 0% ante tasas MSI ausentes o inválidas:**
   - Se incorporó `resolveStrictMsiSurchargePct()` en `src/lib/financing.ts` y se eliminó `coalesce(..., 0)` en `private.compute_order_internal_commission()` (Migración 03). Si falta la tasa del plazo MSI solicitado o es inválida, tanto TS como SQL lanzan error explícito (`22023`).
   - Se retiró cualquier lectura de `payment_fee_iva` a nivel de canal en `private.compute_order_internal_commission()` para garantizar IVA único global.
3. **Paridad exacta de redondeo a centavos en 2 pasos:**
   - `private.compute_order_internal_commission()` alinea paso 1 (`v_pct_before_iva := round(v_safe_total * (v_base + v_add) / 100.0, 2); v_before_iva := round(v_pct_before_iva + v_fixed, 2);`) y paso 2 (`v_iva_mxn := round(v_before_iva * v_iva / 100.0, 2)`) con `calculateInternalCommission()` en TypeScript.
4. **Comisión fija superior al importe de la operación (neto negativo):**
   - `calculateInternalCommission()` expone `commissionExceedsSale: boolean`.
   - `classifyProfitabilityAlert()` marca explícitamente nivel `loss` con mensaje claro cuando la comisión total supera el importe cobrado.
   - `ManualOrderDialog.tsx` muestra alerta explícita `role="alert"` cuando ocurre neto negativo.
   - Migración 03 (`order_admin_accounting_rates_valid` y `update_order_operational_fields_atomic`), `orders.shared.ts` (`updateOrderOperationalFieldsSchema`) y `OrdersPanel.tsx` permiten conciliar `actual_net_amount` negativo (conservando el cuadre `actual_commission_amount + actual_net_amount = orders.total`).
5. **Distinción entre nueva oferta comercial y registro de venta manual histórica:**
   - Se añadió el campo explícito `is_historical_sale` (por defecto `false`) en `manualOrderInputSchema`, `validateMsiSelectionForOrder` / `validateOrderPaymentForOrder`, `orders.functions.ts`, `ManualOrderDialog.tsx` y los RPCs `create_manual_order_atomic` y `update_pending_manual_order_atomic` (registrándose en `order_events.metadata`).
   - Cuando `is_historical_sale = false` (nueva oferta comercial): se exige que la forma de pago esté activa en `site_settings.enabled_payment_methods`, y para MSI se validan `msi_enabled`, `msi_enabled_months` y `msi_min_amount`.
   - Cuando `is_historical_sale = true` (venta manual histórica): se permite registrar métodos o plazos previos aunque ya no se oferten actualmente en tienda, **pero se sigue exigiendo una tasa MSI válida configurada** (nunca 0% silencioso) y las comisiones históricas guardadas en pedidos previos jamás se alteran al cambiar tarifas futuras.

---

## 6. Resolución de H04 — Límites defensivos del catálogo

1. `fetchAllCatalogRows` en `src/lib/catalog-batch.ts` expone ahora `ceilingLimit` junto a `truncatedAtCeiling`, manteniendo intacto el límite defensivo de memoria de `10,000` filas por consulta en lotes de `1,000`.
2. `listProducts` en `src/lib/catalog.functions.ts` emite `console.warn` en servidor cuando `batchResult.truncatedAtCeiling === true` y devuelve `truncatedAtCeiling` y `ceilingLimit` al cliente.
3. `src/routes/catalogo.tsx` despliega un banner informativo visible (`role="status"`) sobre la rejilla cuando se alcanza el techo defensivo, recomendando refinar filtros para que el catálogo **nunca trunque resultados de forma silenciosa**.
4. **Limitación documentada (pruebas de carga reales):** Mientras Supabase no esté instalado ni poblado con miles de registros reales, el comportamiento por encima de 1,000 y 10,000 filas solo está verificado mediante pruebas unitarias simuladas; la verificación con `EXPLAIN ANALYZE` en staging/producción quedó registrada en la Fase G de `docs/etapa-4c4c/11-plan-pruebas-reales.md`.

---

## 7. Diagnóstico exacto de los 5 errores de ejecución reportados tras 4C.4.D

Se verificó en vivo el servidor local (`http://127.0.0.1:3000`), donde todas las rutas públicas (`/`, `/catalogo`, `/carrito`, `/servicios`, `/contacto`) y funciones públicas devuelven **HTTP 200** sin caídas. Los 5 avisos/errores correspondían a tres causas concretas y diferenciadas:

| # | Error / Aviso observado | Archivo / Origen exacto | Causa real | ¿Problema de código o de entorno? | Estado tras 4C.4.E |
|---:|---|---|---|---|---|
| 1 | `Enter your environment variable to continue.` | `.env.example` (línea 15: `APP_PUBLIC_URL`) | Variable pública opcional declarada en `.env.example` aún no definida en el panel de secretos de AI Studio (se configura al publicar dominio final). | Entorno AI Studio (esperado, no bloquea la vista previa). | Documentado; sin valores inventados. |
| 2 | Importación rota `./routes/pago` | `src/routeTree.gen.ts` (snapshot previo del ZIP) | El archivo de ruta fue eliminado en 4C.3.A, pero el snapshot persistido de AI Studio no había guardado el `routeTree.gen.ts` regenerado. | Desfase de snapshot (H01). | **Resuelto y persistido.** |
| 3 | Importación rota `./routes/api/public/clip-webhook` | `src/routeTree.gen.ts` (snapshot previo del ZIP) | Misma causa que #2 (ruta webhook CLIP eliminada en 4C.3.A). | Desfase de snapshot (H01). | **Resuelto y persistido.** |
| 4 | Importación rota `./routes/api/public/video.$name` | `src/routeTree.gen.ts` (snapshot previo del ZIP) | Misma causa que #2 (ruta de video eliminada en 4C.4.0). | Desfase de snapshot (H01). | **Resuelto y persistido.** |
| 5 | Error en consultas de columnas 4C.4.D (`pricing_settings.payment_fixed_fee`, `site_settings.enabled_payment_methods`, `layaway_enabled`, `layaway_info_text`) y fallo previo de arranque de dev server | Vista previa conectada a proyecto Supabase antiguo (sin las 6 migraciones canónicas aplicadas aún) | Las 6 migraciones canónicas **no se han ejecutado todavía**; la vista previa sigue apuntando a un proyecto Supabase previo que no contiene las columnas nuevas. La app falla cerrado con gracia (`status: "error"` / valores por defecto seguros, HTTP 200). | Base de datos aún sin instalar (esperado hasta Etapa 5). | Verificado fail-closed seguro; desaparecerá al instalar las 6 migraciones en Etapa 5. |

---

## 8. Paquete SQL canónico (6 migraciones sin ejecutar) y checksums SHA-256 vigentes

No se creó ninguna séptima migración ni se ejecutó SQL contra ninguna base de datos. Checksums actualizados y sincronizados en `docs/etapa-4c3c/03-orden-instalacion.md`:

| Archivo | SHA-256 | Modificado en 4C.4.E |
|---|---|---|
| `supabase/migrations/20261208000100_core_auth_and_catalog.sql` | `3ec3e07d34d4cd01a9d9bc82d8b3c92f7c8f99c966d0b32a71fef830553055f8` | No |
| `supabase/migrations/20261208000200_pricing_financing_and_quotes.sql` | `4c9a0344a4d9f8beafdf8d08a616e827bc19271f5698100ab87cedf856b20bb2` | Sí (H02 + H03) |
| `supabase/migrations/20261208000300_manual_orders.sql` | `a2ec5f8081f2fa3534ea3ad708e90d92323b50528a8eb77e6a1295d882f8472b` | Sí (H03) |
| `supabase/migrations/20261208000400_rls_and_least_privilege.sql` | `9024f6a6b3640bfa01ce664dae9e83ce6356b7fb5600a0a2e1cc7d6e5508dd9a` | No |
| `supabase/migrations/20261208000500_storage_product_images.sql` | `e0ae42aa9968f2159f69f9fffcfb15a9592b9cd01028e67e15d2efd62a391862` | No |
| `supabase/migrations/20261208000600_authorized_initial_seed.sql` | `aca30dfa3a924b35d44131661d9f2dea5799f8e1458692202efc1aa30978a1fc` | No |
| `docs/etapa-4c3c/04-verificacion-previa.sql` | `90090029ac4da5d976f79d7f1e52ec91d3eb2b6797ec03f7e3f7de7d8a593610` | No |
| `docs/etapa-4c3c/05-verificacion-posterior.sql` | `4df542a7ba03e29a5e6f2478e8272fa6a0ef846d125287b9f91868cf6002c550` | Sí (`ok_private_channel_rates_validator`) |

---

## 9. Verificaciones ejecutadas al cierre

- **Pruebas unitarias y de regresión (`bun test`):** 187 aprobadas, 0 fallidas, 28 archivos (incluye 13 pruebas nuevas en `src/lib/audit-4c4e-regressions.test.ts`).
- **TypeScript (`npx tsc --noEmit`):** 0 errores.
- **ESLint (`npx eslint . --rule 'prettier/prettier: off'`):** 0 errores, 7 advertencias preexistentes de `react-refresh/only-export-components`.
- **Auditoría de dependencias (`bun audit`):** 0 vulnerabilidades en 501 paquetes.
- **Compilación de producción y lint de applet (`compile_applet` + `lint_applet`):** Exitosas.
- **Auditoría de árbol de rutas y bundles públicos (`.output/public/`):** 0 referencias a `pago`, `clip-webhook`, `video.$name`, CLIP directo, OTP, Resend ni tasas privadas de comisión expuestas al cliente.
- **Coherencia SQL ↔ TypeScript (`src/lib/sql-schema-coherence.test.ts`):** Aprobada (6 migraciones, 17 tablas `public.*` con RLS, 0 tablas `private.*`, scripts de verificación 100% solo lectura).

---

## 10. Garantías y restricciones preservadas

- Ninguna migración SQL ejecutada ni base de datos modificada.
- Ninguna credencial ni variable secreta inventada o expuesta.
- Ninguna alteración a precios base, márgenes comerciales, descuentos de mayoreo ni tarifas comerciales iniciales.
- Carpeta `docs/archive/` intacta.
- Sin reintroducción de CLIP directo, webhooks, OTP, Resend ni Drizzle.

---

## 11. Estado final y condición para avanzar a Etapa 5

La Etapa **4C.4.E** queda concluida y auditada. El repositorio y el paquete canónico de 6 migraciones quedan listos para que el propietario descargue el respaldo actualizado y, cuando lo autorice expresamente, inicie la **Etapa 5** (instalación limpia en el nuevo proyecto Supabase, configuración de variables de entorno reales y ejecución completa de `docs/etapa-4c4c/11-plan-pruebas-reales.md`).
