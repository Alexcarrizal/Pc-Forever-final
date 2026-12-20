/**
 * Reglas centralizadas de disponibilidad e inventario de productos.
 *
 * Distingue explícitamente cinco estados comerciales reales sin modificar
 * el esquema SQL de `inventory_mode` (`tracked`, `backorder`, `untracked`):
 *
 * 1. `in_stock` (En existencia): producto activo, precio > $0, `inventory_mode = 'tracked'`
 *    con unidades disponibles (`stock - reserved_qty > 0`).
 * 2. `backorder` (Sobre pedido): producto activo, precio > $0, `inventory_mode = 'backorder'`.
 *    Comprable bajo pedido; nunca se presenta como mercancía físicamente en existencia.
 * 3. `untracked` (Sin control de inventario / Disponible): producto activo, precio > $0,
 *    `inventory_mode = 'untracked'`. Comprable según disponibilidad comercial sin inventar stock.
 * 4. `sold_out` (Agotado): producto activo con precio > $0 e `inventory_mode = 'tracked'`
 *    sin unidades disponibles (`stock - reserved_qty <= 0`).
 * 5. `unavailable` (No disponible comercialmente): producto inactivo (`is_active = false`),
 *    con costo cero / precio <= $0 o inválido, o con stock corrupto/negativo.
 *
 * Nunca asume que `stock = 0` equivale automáticamente a "sobre pedido".
 */

export const INVENTORY_MODES = ["tracked", "backorder", "untracked"] as const;
export type InventoryMode = (typeof INVENTORY_MODES)[number];

export type ProductAvailabilityKind = "in_stock" | "backorder" | "untracked" | "sold_out";

export type ProductCommercialStatus =
  | "in_stock"
  | "backorder"
  | "untracked"
  | "sold_out"
  | "unavailable";

export type ProductUnavailableReason =
  | "inactive"
  | "zero_or_invalid_price"
  | "invalid_stock"
  | "out_of_stock"
  | null;

export const CATALOG_AVAILABILITY_FILTERS = [
  "all",
  "in_stock",
  "backorder",
  "sold_out",
] as const;
export type CatalogAvailabilityFilter = (typeof CATALOG_AVAILABILITY_FILTERS)[number];

export const CATALOG_AVAILABILITY_FILTER_LABELS: Record<CatalogAvailabilityFilter, string> = {
  all: "Todos los productos visibles",
  in_stock: "En existencia",
  backorder: "Sobre pedido",
  sold_out: "Agotados",
};

export type ProductAvailabilityInput = {
  is_active: boolean;
  price: number;
  stock: number;
  inventory_mode?: InventoryMode | string | null | undefined;
  reserved_qty?: number | null | undefined;
  /** Opcional (uso interno/pruebas): costo 0 de proveedor vuelve no disponible comercialmente. */
  supplier_cost?: number | null | undefined;
};

export type ProductAvailabilityResult = {
  kind: ProductAvailabilityKind;
  status: ProductCommercialStatus;
  purchasable: boolean;
  requiresReservation: boolean;
  availableStock: number | null;
  inventoryMode: InventoryMode;
  unavailableReason: ProductUnavailableReason;
};

/** Empty supplier costs are unknown, not zero. */
export function hasZeroSupplierCost(
  amount: number | null,
  convertedCost: number | null = null,
): boolean {
  return (amount ?? convertedCost) === 0;
}

export function publicPriceForCost(
  price: number,
  amount: number | null,
  convertedCost: number | null = null,
): number {
  return hasZeroSupplierCost(amount, convertedCost) ? 0 : price;
}

export function isSoldOut(price: number): boolean {
  return !Number.isFinite(price) || price <= 0;
}

export function isInventoryMode(value: unknown): value is InventoryMode {
  return typeof value === "string" && (INVENTORY_MODES as readonly string[]).includes(value);
}

/**
 * Resuelve el modo de inventario del producto.
 * Si la columna `inventory_mode` está presente y es válida, se respeta estrictamente
 * (un producto `tracked` con `stock = 0` se considera agotado, nunca sobre pedido).
 * Si falta en datos heredados previos a la migración 3B, se infiere únicamente como
 * compatibilidad temporal (`stock > 0 => tracked`, `stock = 0 => backorder`).
 */
export function resolveInventoryMode(
  mode: InventoryMode | string | null | undefined,
  legacyStock?: number,
): InventoryMode {
  if (isInventoryMode(mode)) return mode;
  return typeof legacyStock === "number" && legacyStock > 0 ? "tracked" : "backorder";
}

export function resolveProductAvailability(
  input: ProductAvailabilityInput,
): ProductAvailabilityResult {
  const mode = resolveInventoryMode(input.inventory_mode, input.stock);
  const price = Number(input.price);
  const stock = Number(input.stock ?? 0);
  const reserved = Math.max(0, Math.floor(Number(input.reserved_qty ?? 0)));

  if (!input.is_active) {
    return {
      kind: "sold_out",
      status: "unavailable",
      purchasable: false,
      requiresReservation: mode === "tracked",
      availableStock: mode === "tracked" ? 0 : null,
      inventoryMode: mode,
      unavailableReason: "inactive",
    };
  }

  if (
    isSoldOut(price) ||
    (input.supplier_cost !== undefined &&
      input.supplier_cost !== null &&
      hasZeroSupplierCost(input.supplier_cost))
  ) {
    return {
      kind: "sold_out",
      status: "unavailable",
      purchasable: false,
      requiresReservation: mode === "tracked",
      availableStock: mode === "tracked" ? 0 : null,
      inventoryMode: mode,
      unavailableReason: "zero_or_invalid_price",
    };
  }

  if (!Number.isInteger(stock) || stock < 0) {
    return {
      kind: "sold_out",
      status: "unavailable",
      purchasable: false,
      requiresReservation: mode === "tracked",
      availableStock: mode === "tracked" ? 0 : null,
      inventoryMode: mode,
      unavailableReason: "invalid_stock",
    };
  }

  if (mode === "tracked") {
    const available = Math.max(0, stock - reserved);
    if (available <= 0) {
      return {
        kind: "sold_out",
        status: "sold_out",
        purchasable: false,
        requiresReservation: true,
        availableStock: 0,
        inventoryMode: "tracked",
        unavailableReason: "out_of_stock",
      };
    }
    return {
      kind: "in_stock",
      status: "in_stock",
      purchasable: true,
      requiresReservation: true,
      availableStock: available,
      inventoryMode: "tracked",
      unavailableReason: null,
    };
  }

  if (mode === "untracked") {
    return {
      kind: "untracked",
      status: "untracked",
      purchasable: true,
      requiresReservation: false,
      availableStock: null,
      inventoryMode: "untracked",
      unavailableReason: null,
    };
  }

  return {
    kind: "backorder",
    status: "backorder",
    purchasable: true,
    requiresReservation: false,
    availableStock: null,
    inventoryMode: "backorder",
    unavailableReason: null,
  };
}

export type ProductAvailabilityLabel =
  | "En existencia"
  | "Sobre pedido"
  | "Disponible"
  | "Agotado"
  | "No disponible";

/**
 * Etiqueta pública unificada de disponibilidad para catálogo, tarjetas,
 * carrusel, relacionados, resultados de búsqueda, carrito y ficha individual.
 *
 * - `in_stock` (tracked con stock > 0): "En existencia"
 * - `backorder`: "Sobre pedido" (nunca afirma existencia física inmediata)
 * - `untracked`: "Disponible" (disponibilidad comercial sin inventar stock físico)
 * - `sold_out` (tracked sin existencias): "Agotado"
 * - `unavailable` (costo cero, precio inválido o inactivo): "No disponible"
 */
export function getProductAvailabilityLabel(
  availability: Pick<ProductAvailabilityResult, "kind"> & {
    status?: ProductCommercialStatus | undefined;
  },
): ProductAvailabilityLabel {
  if (availability.status === "unavailable") {
    return "No disponible";
  }
  switch (availability.kind) {
    case "in_stock":
      return "En existencia";
    case "backorder":
      return "Sobre pedido";
    case "untracked":
      return "Disponible";
    case "sold_out":
      return "Agotado";
  }
}

export type ProductAvailabilityTone = "success" | "warning" | "info" | "destructive";

/** Tono visual unificado para el indicador de disponibilidad en toda la tienda. */
export function getProductAvailabilityTone(
  availability: Pick<ProductAvailabilityResult, "kind"> & {
    status?: ProductCommercialStatus | undefined;
  },
): ProductAvailabilityTone {
  if (availability.status === "unavailable" || availability.kind === "sold_out") {
    return "destructive";
  }
  if (availability.kind === "backorder") {
    return "warning";
  }
  if (availability.kind === "untracked") {
    return "info";
  }
  return "success";
}

/**
 * Evalúa si un producto cumple con el filtro de disponibilidad seleccionado en catálogo.
 *
 * - Los productos inactivos (`unavailableReason === "inactive"`) jamás son visibles públicamente.
 * - `all`: incluye todos los productos activos visibles del catálogo.
 * - `in_stock`: estrictamente productos `tracked` con existencia física disponible (`status === "in_stock"`).
 *   Nunca afirma que un producto `untracked` tiene inventario físico.
 * - `backorder`: estrictamente productos sobre pedido elegibles (`status === "backorder"`).
 * - `sold_out`: productos activos sin disponibilidad de compra inmediata (`sold_out` o precio $0 / no disponible).
 */
export function matchesCatalogAvailabilityFilter(
  availability: ProductAvailabilityResult,
  filter: CatalogAvailabilityFilter,
): boolean {
  if (availability.unavailableReason === "inactive") {
    return false;
  }
  switch (filter) {
    case "all":
      return true;
    case "in_stock":
      return availability.status === "in_stock";
    case "backorder":
      return availability.status === "backorder";
    case "sold_out":
      return availability.status === "sold_out" || availability.status === "unavailable";
  }
}

export function isCatalogAvailabilityFilter(value: unknown): value is CatalogAvailabilityFilter {
  return (
    typeof value === "string" &&
    (CATALOG_AVAILABILITY_FILTERS as readonly string[]).includes(value)
  );
}

export function getProductSchemaAvailabilityUrl(
  availability: Pick<ProductAvailabilityResult, "kind">,
): string {
  switch (availability.kind) {
    case "in_stock":
    case "untracked":
      return "https://schema.org/InStock";
    case "backorder":
      return "https://schema.org/BackOrder";
    case "sold_out":
      return "https://schema.org/OutOfStock";
  }
}