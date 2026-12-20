# Datos Iniciales Autorizados (Catálogo Limpio) — PCForeverMX (Etapa 4C.3.C)

> **Fuente canónica:** `supabase/migrations/20261208000600_authorized_initial_seed.sql` (100% idempotente mediante `ON CONFLICT DO NOTHING`; no sobrescribe personalizaciones posteriores del propietario).

## 1. Resumen de conteos iniciales

| Entidad | Cantidad sembrada | Regla del propietario |
|---|---:|---|
| Categorías (`public.categories`) | **12** | Conservar las 12 categorías base. |
| Marcas (`public.brands`) | **12** | Conservar las 12 marcas base. |
| Grupos de márgenes (`public.pricing_margins`) | **20** | Conservar los 20 grupos de márgenes con sus porcentajes originales. |
| Servicios plantilla (`public.services`) | **9** | Conservar los 9 servicios técnicos plantilla. |
| Configuración pública (`public.site_settings`) | **1** (singleton) | Conservar configuración estructural (incluye 24 MSI). |
| Configuración de precios (`public.pricing_settings`) | **1** (singleton) | Conservar tasas/comisiones/redondeo; `usd_exchange_rate = NULL`. |
| **Productos (`public.products`)** | **0** | Catálogo inicia con cero productos (sin 8 productos demo). |
| **Costos (`public.product_pricing`)** | **0** | Sin costos ficticios. |
| **Pedidos (`public.orders`)** | **0** | Sin pedidos ni ventas de demostración. |
| **Cotizaciones (`public.assembly_quotes`)** | **0** | Sin cotizaciones previas. |
| **Banners (`public.banners`)** | **0** | Sin banners ficticios. |
| **Usuarios / Perfiles / Roles** | **0** | Alta controlada del primer administrador tras instalar (`07-primer-administrador.md`). |

---

## 2. Configuraciones comerciales singleton iniciales

### `public.site_settings` (`id = true`)
- `maintenance_mode`: `false`
- `maintenance_title`: `'Sitio en construcción'`
- `maintenance_message`: `'Estamos actualizando nuestra página. Vuelve pronto.'`
- `transfer_enabled`: `false`, `transfer_discount`: `3` (%)
- `wholesale_enabled`: `false`, `wholesale_discount`: `5` (%), `wholesale_min_qty`: `3`
- `msi_enabled_months`: `[3, 6, 9, 12, 18, 24]`

### `public.pricing_settings` (`id = true`)
- `rounding`: `'peso'`
- `min_margin`: `10` (%)
- `card_fee`: `3.6` (%)
- `payment_fee`: `3.6` (%) *(renombrada desde `clip_fee`)*
- `payment_fee_iva`: `16` (%) *(renombrada desde `clip_fee_iva`)*
- `msi_enabled`: `true` *(renombrada desde `clip_msi_enabled`)*
- `msi_min_amount`: `500` MXN *(renombrada desde `clip_msi_min_amount`)*
- `msi_rates`: `{"3": 4.57, "6": 7.57, "9": 11.07, "12": 12.77, "18": 19.27, "24": 27.17}` *(renombrada desde `clip_msi_rates`)*
- `other_fee`: `0`, `green_threshold`: `25`, `yellow_threshold`: `15`, `wholesale_mode`: `'discount'`
- `usd_exchange_rate`: **`NULL`** (sin tipo de cambio ficticio; se captura diariamente desde Precios y márgenes)
- `exchange_rate_updated_at`: **`NULL`**

---

## 3. Las 12 categorías base (`public.categories`)

| Orden | Slug | Nombre | Descripción | Enlace inicial a margen (`pricing_margin_id`) |
|---:|---|---|---|---|
| 1 | `computadoras` | Computadoras | Equipos de escritorio | Resuelve por `category_margins_for` (Otros / 30% o asignación admin) |
| 2 | `laptops` | Laptops | Portátiles y ultrabooks | `Laptops` (15%) |
| 3 | `mini-pc` | Mini PC | Formato compacto | Resuelve dinámicamente |
| 4 | `monitores` | Monitores | Alta tasa de refresco | `Monitores` (18%) |
| 5 | `gaming` | Gaming | Setups de alto FPS | Resuelve dinámicamente *(nota abajo)* |
| 6 | `componentes` | Componentes | CPU, GPU, RAM, SSD | Resuelve dinámicamente |
| 7 | `impresoras` | Impresoras | Láser y tinta continua | `Impresoras` (15%) |
| 8 | `redes` | Redes | Routers y switches | Resuelve dinámicamente |
| 9 | `accesorios` | Accesorios | Periféricos premium | `Accesorios` (35%) |
| 10 | `software` | Software | Licencias originales | Resuelve dinámicamente |
| 11 | `streaming` | Streaming | Audio, video y captura | Resuelve dinámicamente |
| 12 | `servicios` | Servicios técnicos | Soporte certificado | Resuelve dinámicamente |

> **Nota de fidelidad histórica:** Se conservó exactamente la sentencia `UPDATE` original de la migración 22 (que vincula `accesorios`, `monitores`, `impresoras`, `laptops`, además de `tarjetas-de-video` y `gamer` si dichas categorías o subcategorías se crean posteriormente) sin inventar reglas comerciales nuevas.

---

## 4. Las 12 marcas base (`public.brands`)

`hp` (HP), `dell` (Dell), `lenovo` (Lenovo), `asus` (ASUS), `msi` (MSI), `kingston` (Kingston), `adata` (ADATA), `amd` (AMD), `intel` (Intel), `gigabyte` (Gigabyte), `corsair` (Corsair), `yeyian` (Yeyian).

---

## 5. Los 20 grupos de márgenes (`public.pricing_margins`)

| Orden | Grupo | Margen (%) | Orden | Grupo | Margen (%) |
|---:|---|---:|---:|---|---:|
| 1 | Mouse / Teclado | 30 | 11 | Tarjetas madre | 18 |
| 2 | Audífonos | 30 | 12 | Fuentes de poder | 20 |
| 3 | Accesorios | 35 | 13 | Gabinetes | 25 |
| 4 | Cables / Adaptadores | 40 | 14 | Monitores | 18 |
| 5 | Memorias USB | 30 | 15 | Impresoras | 15 |
| 6 | RAM | 25 | 16 | Laptops | 15 |
| 7 | SSD | 22 | 17 | PC Armada | 20 |
| 8 | HDD | 20 | 18 | PC Gamer | 20 |
| 9 | Tarjetas de video | 15 | 19 | Accesorios Gamer | 30 |
| 10 | Procesadores | 15 | 20 | Otros | 30 |

---

## 6. Los 9 servicios plantilla (`public.services`)

1. `mantenimiento-preventivo` — Mantenimiento preventivo (`Desde $499`)
2. `mantenimiento-correctivo` — Mantenimiento correctivo (`Desde $650`)
3. `cambio-ssd` — Cambio de SSD (`Desde $350`)
4. `cambio-ram` — Cambio o ampliación de RAM (`Desde $250`)
5. `instalacion-windows` — Instalación de Windows (`Desde $450`)
6. `respaldo-informacion` — Respaldo de información (`Desde $400`)
7. `recuperacion-datos` — Recuperación de datos (`Cotización`)
8. `armado-pc-gamer` — Armado de PC Gamer (`Desde $1,200`)
9. `cotizacion-personalizada` — Cotización personalizada (`Sin costo`)
