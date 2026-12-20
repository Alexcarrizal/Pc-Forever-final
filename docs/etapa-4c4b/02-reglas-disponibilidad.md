# 02 — Reglas de Disponibilidad y Resolución del Hallazgo M4 (Etapa 4C.4.B)

- **Proyecto:** PCForeverMX
- **Etapa:** 4C.4.B
- **Módulo central:** `src/lib/product-availability.ts`
- **Hallazgo resuelto:** **M4** (inconsistencia de filtro de disponibilidad en catálogo y unificación de etiquetas en toda la tienda)

---

## 1. Diagnóstico del hallazgo M4

En la auditoría de la Etapa 4C.3.D se detectó que:
1. `src/lib/catalog.functions.ts` implementaba `if (data.onlyStock) query = query.gt("price", 0);`, sin evaluar `inventory_mode` ni `stock`. Un producto `tracked` con `stock = 0` y precio positivo pasaba falsamente el filtro de existencias.
2. El catálogo no ofrecía filtros explícitos de disponibilidad (`Todos`, `En existencia`, `Sobre pedido`, `Agotados`).
3. `product-availability.ts` devolvía la misma etiqueta `"Disponible"` tanto para productos `tracked` con existencia física real como para productos `untracked`, y no distinguía `sold_out` (agotado por stock 0) de `unavailable` (no disponible comercialmente por precio $0, costo cero o inactividad).
4. El carrito (`src/routes/carrito.tsx`) no mostraba etiquetas unificadas de disponibilidad por producto.

---

## 2. Clasificación centralizada de los 5 estados reales

Sin agregar nuevos valores SQL a `inventory_mode` (se conservan intactos `tracked`, `backorder` y `untracked` de la Etapa 4C.4.A), `resolveProductAvailability()` clasifica cada producto en exactamente uno de cinco estados comerciales (`status`):

| Estado (`status`) | Condición | `purchasable` | Etiqueta unificada | Tono visual |
|---|---|---|---|---|
| `in_stock` | Activo, `price > 0`, `tracked` y `stock - reserved > 0` | `true` | **En existencia** | `success` |
| `backorder` | Activo, `price > 0`, `backorder` | `true` | **Sobre pedido** | `warning` (ámbar) |
| `untracked` | Activo, `price > 0`, `untracked` | `true` | **Disponible** | `info` |
| `sold_out` | Activo, `price > 0`, `tracked` y `stock - reserved <= 0` | `false` | **Agotado** | `destructive` |
| `unavailable` | Inactivo (`is_active = false`), costo cero (`supplier_cost = 0`), `price <= 0` / inválido o stock corrupto | `false` | **No disponible** | `destructive` |

### Garantías clave
- **Productos sobre pedido (`backorder`):** Se identifican siempre como **Sobre pedido** (tanto en badge como en indicador de estado y aviso en la sección de financiamiento del detalle); nunca se presentan como mercancía físicamente en existencia.
- **Productos sin control de inventario (`untracked`):** Se muestran como **Disponible** (disponibilidad comercial vigente), con `availableStock = null`, sin inventar cantidades físicas ni aparecer bajo el filtro estricto **En existencia**.
- **Productos agotados (`sold_out`) y no disponibles (`unavailable`):** Tienen `purchasable = false`, botones de compra deshabilitados y nunca califican para compra a MSI.
- **Productos inactivos (`is_active = false`):** Permanecen excluidos de todas las consultas públicas y de todos los filtros de catálogo.

---

## 3. Reglas del filtro de disponibilidad del catálogo

Implementado de forma centralizada en `matchesCatalogAvailabilityFilter()` (`src/lib/product-availability.ts`):

| Opción en catálogo | Código | Productos incluidos |
|---|---|---|
| **Todos los productos visibles** | `all` | Todos los productos activos visibles (`in_stock`, `backorder`, `untracked`, `sold_out` y activos con precio $0); nunca incluye inactivos |
| **En existencia** | `in_stock` | Estrictamente productos `tracked` con existencias disponibles (`status === "in_stock"`) |
| **Sobre pedido** | `backorder` | Estrictamente productos `backorder` elegibles (`status === "backorder"`) |
| **Agotados** | `sold_out` | Productos activos sin disponibilidad inmediata (`status === "sold_out"` o `status === "unavailable"` activo) |

---

## 4. Consistencia verificada en toda la tienda

Todas las superficies consumen `getProductAvailabilityLabel()` y `getProductAvailabilityTone()`:
- **Catálogo y resultados de búsqueda:** `src/routes/catalogo.tsx` + `src/components/site/ProductCard.tsx`.
- **Tarjetas (inicio, carrusel, ofertas y relacionados):** `src/components/site/ProductCard.tsx`.
- **Detalle de producto:** `src/routes/producto.$slug.tsx` (además de JSON-LD `Schema.org`).
- **Carrito:** `src/routes/carrito.tsx` vía `getProductsCartMeta` (`src/lib/catalog.functions.ts`).
