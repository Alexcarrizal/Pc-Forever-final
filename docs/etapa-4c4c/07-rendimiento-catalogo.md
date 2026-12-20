# Análisis de Escalabilidad, Rendimiento y Límite PostgREST del Catálogo — Etapa 4C.4.C (Bloque 9)

- **Proyecto**: PCForeverMX
- **Alcance**: `src/lib/catalog.functions.ts`, `src/lib/catalog-batch.ts`, `src/lib/catalog-filters.ts`, `src/components/site/ProductCard.tsx` y `src/routes/catalogo.tsx`.
- **Nota metodológica obligatoria**: Las mediciones sobre 100, 500, 1,000 y 5,000 productos corresponden a **pruebas sintéticas en memoria** (`src/lib/catalog-scalability.test.ts`) y **NO** sustituyen pruebas de latencia/EXPLAIN ANALYZE en una instancia real de Supabase/PostgreSQL.

## 1. Problemas reales detectados en el catálogo previo

| ID | Severidad | Archivo | Problema detectado |
| --- | --- | --- | --- |
| **PERF-01** | Medio | `src/lib/catalog.functions.ts` (`listProducts`) | `listProducts` ejecutaba una sola consulta PostgREST sin `.range()`. Dado que PostgREST aplica un límite predeterminado `max_rows = 1000`, cualquier catálogo con más de 1,000 productos activos sufría **truncamiento silencioso** antes de filtrar disponibilidad/MSI y paginar (contadores totales y páginas inexactas). |
| **PERF-02** | Medio | `src/lib/catalog.functions.ts` (`getHomeCatalog`) | `getHomeCatalog` descargaba **todos** los productos activos completos (con `description`, `specs` de hasta 20 KB y 10 campos de componentes) únicamente para tomar los primeros 12 destacados y 4 ofertas. |
| **PERF-03** | Bajo | `src/lib/catalog.functions.ts` (`listProducts`, `getProductDetail` relacionados) | Todas las tarjetas (`ProductCard.tsx`) solicitaban la proyección completa `PRODUCT_COLUMNS` incluyendo `description`, `specs`, `gallery`, `video_url` y campos técnicos detallados que `ProductCard.tsx` nunca renderiza. |

## 2. Optimizaciones seguras implementadas en el Bloque 9

1. **Paginación automática por lotes `.range(from, to)` (`src/lib/catalog-batch.ts`)**:
   - Se implementó `fetchAllCatalogRows` con tamaño de lote `CATALOG_BATCH_SIZE = 1000` y techo defensivo `MAX_CATALOG_FETCH_ROWS = 10_000`.
   - En `listProducts`, se agregó un desempate determinista `.order("id", { ascending: true })` para garantizar que los cortes entre lotes `.range()` nunca omitan ni dupliquen productos con mismo precio o fecha de creación.
   - Resultado: catálogos de **1 a 10,000 productos activos** dejan de sufrir truncamiento silencioso en la fila 1,000, manteniendo conteos totales exactos y paginación consistente posterior al filtrado de disponibilidad y MSI.
2. **Proyección ligera `PRODUCT_CARD_COLUMNS`**:
   - Se separó `PRODUCT_CARD_COLUMNS` (solo los 14 campos que renderiza `ProductCard.tsx`) de `PRODUCT_COLUMNS` (reservada exclusivamente para la ficha individual `getProductDetail`).
   - La búsqueda textual SQL (`name.ilike`, `sku.ilike`, `description.ilike`) continúa filtrando por `description` en PostgreSQL sin necesidad de transferir descripciones ni especificaciones extensas por cada tarjeta.
3. **Consultas acotadas en `getHomeCatalog`**:
   - Reemplazado el escaneo completo de la tabla `products` por dos consultas ligeras en paralelo: `limit(12)` para recientes/destacados y `limit(24)` filtrado por `old_price IS NOT NULL AND price > 0` para las 4 ofertas, usando `PRODUCT_CARD_COLUMNS`.

## 3. Cobertura sintética verificada (`src/lib/catalog-scalability.test.ts`)

| Escenario sintético (en memoria) | Lotes `.range()` simulados (cap 1,000) | Resultado verificado |
| --- | --- | --- |
| 100 productos | 1 lote | Conteo y paginación exactos, sin truncamiento |
| 500 productos | 1 lote | Conteo y paginación exactos, sin truncamiento |
| 1,000 productos | 2 lotes (1,000 + verificación vacía) | Conteo exacto (1,000), sin truncamiento |
| 5,000 productos | 6 lotes (5 × 1,000 + cierre) | Conteo exacto (>1,000 resultados filtrados por `in_stock` + `6/12 MSI`), página 1 y última página consistentes |
| Techo defensivo (`maxRows`) | 2 lotes con tope 2,000 sobre 2,500 | `truncatedAtCeiling = true` sin desbordamiento de memoria |

## 4. Propuesta arquitectónica futura para catálogos > 10,000 productos (sin implementar en esta etapa)

Cuando PCForeverMX supere varios miles de productos activos en producción real, la siguiente evolución recomendada es mover el filtrado de disponibilidad (`inventory_mode` + `stock`) y elegibilidad MSI (`price >= msi_min_amount`) a un **RPC SQL paginado en PostgreSQL** (`public.search_catalog_products_paginated`) apoyado en:

- Índices parciales compuestos en `public.products`:
  - `(is_active, category_id, price, id)`
  - `(is_active, inventory_mode, stock, price, id)`
  - Índice GIN `pg_trgm` sobre `name`, `sku` y `description` para acelerar `ILIKE '%term%'`.
- `LIMIT page_size OFFSET (page - 1) * page_size` con `COUNT(*) OVER()` ejecutado 100 % en PostgreSQL sin transferir lotes intermedios a Node.js.
- Esta evolución se pospone intencionalmente para no introducir cambios no solicitados en el paquete SQL canónico antes de la instalación inicial.
