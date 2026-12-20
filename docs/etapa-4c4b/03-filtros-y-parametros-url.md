# 03 — Filtros Combinados, Paginación y Parámetros URL (Etapa 4C.4.B)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.B
- **Módulos normativos:** `src/lib/catalog-filters.ts`, `src/lib/catalog.functions.ts` y `src/routes/catalogo.tsx`

---

## 1. Lógica booleana de combinación

- **Dentro del grupo Meses sin intereses (`msi`):** **Lógica OR.**  
  Ejemplo: si el cliente selecciona `3 MSI` y `12 MSI`, se muestran los productos elegibles para al menos uno de esos plazos (`matchesSelectedMsiTerms`).
- **Entre grupos distintos de filtros:** **Lógica AND.**  
  Ejemplo: `Categoría = Laptops` **AND** `Marca = HP` **AND** `Precio máximo = $15,000` **AND** `Disponibilidad = En existencia` **AND** `MSI = 12 MSI` **AND** `Solo promociones` **AND** `Búsqueda por texto`.
- Todos los filtros existentes se conservaron intactos: categorías y subcategorías, marcas, precio máximo, búsqueda por texto, promociones y ordenamiento (`menor`, `mayor`, `vendidos`, `nuevos`, `ofertas`).

---

## 2. Filtrado completo antes de paginar y eficiencia de consultas

En `listProducts` (`src/lib/catalog.functions.ts`):
1. Ejecuta **una única consulta principal** de productos activos en Supabase aplicando filtros compatibles en SQL (`is_active = true`, categoría + subcategorías, marcas, texto `q`, `maxPrice`, `onlyOffers` y ordenamiento).
2. Cuando hay plazos MSI seleccionados, carga la configuración pública de financiamiento **una sola vez por petición** (en paralelo a la consulta de productos, jamás una consulta por producto).
3. Aplica `filterAndPaginateCatalogProducts()` sobre el **conjunto completo de productos coincidentes** (disponibilidad + elegibilidad MSI centralizada), calcula `totalCount` y `totalPages`, ajusta `page` si excede el rango real, y **sólo al final** recorta la página solicitada (`pageSize = 12` por defecto).
4. Los contadores del encabezado (`X productos`), el rango visible (`Mostrando A–B de X`) y los botones de paginación siempre corresponden al conjunto completo filtrado.

---

## 3. Parámetros URL compartibles y persistentes

Validados por `validateCatalogSearch()` en `src/lib/catalog-filters.ts` y vinculados al `validateSearch` de `/catalogo`:

| Parámetro | Ejemplo | Reglas de validación y limpieza |
|---|---|---|
| `categoria` | `laptops` o `todas` | Conserva compatibilidad total con enlaces previos (`/catalogo?categoria=...`) |
| `marca` | `HP` | Cadena recortada; `"todas"` se omite |
| `q` | `ryzen` | Conserva compatibilidad con el buscador de `SiteHeader.tsx` |
| `precioMax` | `15000` | Entero finito `>= 1000`; valores negativos o inválidos se ignoran |
| `ofertas` | `true` / `1` | Booleano limpio; se omite cuando es `false` |
| `disponibilidad` | `in_stock` \| `backorder` \| `sold_out` | Ignora `"all"` o cualquier valor fuera del catálogo permitido |
| `msi` | `3,12` | Parsea comas o arreglo, deduplica, ordena ascendente, ignora valores inválidos y descarta automáticamente plazos deshabilitados en administración |
| `orden` | `mayor` \| `vendidos` \| `nuevos` \| `ofertas` | Omite el orden por defecto (`menor`) e ignora valores inválidos |
| `pagina` | `2` | Entero `>= 2` (la página 1 se omite); se reinicia al cambiar cualquier filtro |

### Persistencia y privacidad
- **Conserva filtros al:** recargar la página, usar Atrás/Adelante del navegador, entrar a `/producto/$slug` y regresar, o compartir el enlace.
- **Sin datos personales (PII):** `validateCatalogSearch()` descarta cualquier parámetro no listado (como `email`, `phone` o nombres).

---

## 4. Experiencia de usuario (Computadora y Celular)

- **Computadora (`lg:block`):** Panel lateral izquierdo integrado al diseño `surface-card` actual con orden claro: Categoría, Marca, Precio máximo, Disponibilidad, Meses sin intereses y Solo promociones, más acción rápida `Limpiar`.
- **Celular (`lg:hidden`):** Botón accesible **Filtros** con contador de filtros activos que abre un panel lateral (`Sheet`) con todas las secciones, borrador editable, botón **Aplicar filtros**, botón **Limpiar filtros** y cierre accesible.
- **Resultados:** Conteo total exacto, etiquetas de filtros activos con eliminación individual (`×`), botón **Limpiar todos**, controles de paginación y estado vacío informativo con recuperación en un clic.
