# Limpieza de Código Obsoleto y Auditoría Segura de Advertencias ESLint — Etapa 4C.4.C (Bloques 10 y 11)

- **Proyecto**: PCForeverMX
- **Alcance**: Escaneo integral de archivos huérfanos en `src/`, variables de entorno en `.env.example`, restos CLIP/OTP/Resend/Drizzle/fichas/videos y clasificación de las 12 advertencias ESLint heredadas.

## 1. Limpieza de código obsoleto y archivos sin uso (Bloque 10)

| Elemento | Tipo | Estado | Motivo |
| --- | --- | --- | --- |
| `drizzle.config.ts` y carpeta `drizzle/` | Configuración / espejos SQL legados | **Eliminados** (Bloque 2) | Dependencia Drizzle retirada; 0 uso en producción. |
| `src/components/ui/input-otp.tsx` | Componente UI huérfano | **Eliminado** (Bloque 2) | Exclusivo de OTP retirado; 0 importaciones. |
| `src/lib/category-sort.ts` | Módulo huérfano heredado | **Eliminado** (Bloque 10) | Resto de tienda previa (`"Plataformas de Audio"`, `"Plataformas de video"`, `"Plataformas de Video (combos)"`) con **0 referencias** en todo el proyecto. |
| `.env.example` | Plantilla de entorno | **Verificada limpia** | Contiene únicamente 6 variables vigentes (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_PUBLIC_URL`); 0 variables de CLIP o Resend. |
| Restos CLIP / OTP / Resend / `datasheet_url` / `videos-productos` / `fichas-tecnicas` | Escaneo global en `src/` | **0 referencias ejecutables** | Las únicas menciones existen dentro de aserciones negativas en pruebas automatizadas (`orders-admin.test.ts` y `sql-schema-coherence.test.ts`). |

## 2. Auditoría y limpieza segura de advertencias ESLint (Bloque 11)

- **Reglas respetadas**: No se deshabilitó ninguna regla de ESLint ni se aplicó reformateo masivo con Prettier sobre archivos no relacionados.
- **Separación estricta de métricas ESLint**:
  - **Errores de código (`--rule 'prettier/prettier: off'`)**: **0**.
  - **Advertencias de código**: reducidas de **12 → 7** (eliminadas las **5** advertencias propias de la aplicación).
  - **Avisos de estilo Prettier (`prettier/prettier`)**: **682** avisos de formato preexistentes en el repositorio (reportados por separado, sin tocar código ajeno).

### Advertencias eliminadas (5 de 5 en código propio de la aplicación)

| Archivo original | Advertencias previas | Corrección segura aplicada |
| --- | --- | --- |
| `src/components/admin/PricingSection.tsx` | 3 (`react-refresh/only-export-components`: `usePricingAdmin`, `marginForCategory`, `finalCostMxn`) | Extraídos a `src/components/admin/pricing-section.helpers.ts`; actualizados los 4 puntos de importación (`PricingSection.tsx`, `ProductsPanel.tsx`, `PricingPanel.tsx`, `PricingSection.test.ts`). |
| `src/components/admin/QuotePrint.tsx` | 2 (`react-refresh/only-export-components`: `quoteMoney`, `quoteDate`) | Extraídos a `src/components/admin/quote-print.helpers.ts`; actualizados los 2 puntos de importación (`QuotePrint.tsx`, `AssembliesPanel.tsx`). |

### Advertencias conservadas intencionalmente (7 — bajo riesgo, patrón estándar de librería/contexto)

| Archivo | Regla | Motivo para conservar sin alterar |
| --- | --- | --- |
| `src/components/ui/badge.tsx` | `react-refresh/only-export-components` | Exporta `badgeVariants` (patrón estándar de shadcn/ui). |
| `src/components/ui/button.tsx` | `react-refresh/only-export-components` | Exporta `buttonVariants` (patrón estándar de shadcn/ui). |
| `src/components/ui/form.tsx` | `react-refresh/only-export-components` | Exporta `useFormField` (patrón estándar de shadcn/ui). |
| `src/components/ui/navigation-menu.tsx` | `react-refresh/only-export-components` | Exporta `navigationMenuTriggerStyle` (patrón estándar de shadcn/ui). |
| `src/components/ui/sidebar.tsx` | `react-refresh/only-export-components` | Exporta `useSidebar` (patrón estándar de shadcn/ui). |
| `src/components/ui/toggle.tsx` | `react-refresh/only-export-components` | Exporta `toggleVariants` (patrón estándar de shadcn/ui). |
| `src/hooks/useCart.tsx` | `react-refresh/only-export-components` | Exporta `CartProvider` + `useCart` juntos (patrón estándar de contexto React). |
