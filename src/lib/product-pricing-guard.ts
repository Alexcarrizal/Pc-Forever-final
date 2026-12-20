import type { AdminProductFormState } from "@/lib/admin.shared";
import { normalizeProductCostForForm } from "@/lib/admin.shared";
import { hasZeroSupplierCost } from "@/lib/product-availability";
import {
  normalizeOptionalExternalUrl,
  normalizeOptionalNumber,
} from "@/lib/product-normalization";
import type { ProductCostRecord } from "@/lib/pricing-admin.shared";

export type PricingCellDisplayState =
  | { kind: "loading"; label: "Cargando costos…" }
  | { kind: "error"; label: "Error al cargar costos" }
  | { kind: "empty"; label: "Sin costo"; existingRow?: ProductCostRecord }
  | { kind: "cost"; cost: ProductCostRecord; amount: number; currency: "MXN" | "USD" };

export type InlineCostCommitDecision =
  | { action: "cancel" }
  | { action: "invalid"; error: string }
  | { action: "unchanged" }
  | { action: "save"; amount: number };

export const FINANCIAL_FORM_FIELDS = [
  "cost_price",
  "cost_currency",
  "cost_amount",
  "exchange_rate",
  "add_iva",
  "margin_manual",
  "price_manual",
  "target_margin",
  "supplier_url",
  "price",
] as const;

export type FinancialFormField = (typeof FINANCIAL_FORM_FIELDS)[number];

const FINANCIAL_FIELD_SET = new Set<string>(FINANCIAL_FORM_FIELDS);

export function isFinancialFormPatch(patch: Record<string, unknown>): boolean {
  return Object.keys(patch).some((key) => FINANCIAL_FIELD_SET.has(key));
}

export function hasRegisteredProductCost(
  cost: Pick<ProductCostRecord, "cost_amount" | "cost_price"> | null | undefined,
): boolean {
  if (!cost) return false;
  return cost.cost_amount != null || cost.cost_price != null;
}

/**
 * Diferencia explícitamente entre carga en curso, error de lectura,
 * producto sin costo comprobado y producto con costo registrado.
 */
export function resolveProductCostDisplayState(params: {
  isLoading: boolean;
  isError: boolean;
  hasData: boolean;
  cost: ProductCostRecord | undefined;
}): PricingCellDisplayState {
  if (params.isError) {
    return { kind: "error", label: "Error al cargar costos" };
  }
  if (params.isLoading || !params.hasData) {
    return { kind: "loading", label: "Cargando costos…" };
  }
  const amount = params.cost?.cost_amount ?? params.cost?.cost_price ?? null;
  if (params.cost && amount != null) {
    return {
      kind: "cost",
      cost: params.cost,
      amount,
      currency: params.cost.cost_currency === "USD" ? "USD" : "MXN",
    };
  }
  return params.cost
    ? { kind: "empty", label: "Sin costo", existingRow: params.cost }
    : { kind: "empty", label: "Sin costo" };
}

/**
 * Evalúa la confirmación de InlineCost sin convertir nunca cadenas vacías en 0.
 */
export function parseInlineCostCommit(
  rawValue: string,
  currentAmount: number | null,
): InlineCostCommitDecision {
  const trimmed = rawValue.trim();
  if (trimmed === "") {
    return { action: "cancel" };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0) {
    return { action: "invalid", error: "Costo inválido" };
  }
  if (currentAmount != null && amount === currentAmount) {
    return { action: "unchanged" };
  }
  return { action: "save", amount };
}

/**
 * Hidrata los campos financieros desde una respuesta tardía únicamente si el formulario
 * aún no estaba hidratado y el administrador no ha modificado campos financieros.
 * Jamás sobrescribe ediciones legítimas ni altera campos no financieros (stock, nombre, etc.).
 */
export function mergeLatePricingIntoForm(
  form: AdminProductFormState,
  cost: ProductCostRecord | undefined,
  state: { pricingHydrated: boolean; pricingDirty: boolean },
): { hydrated: boolean; form: AdminProductFormState } {
  if (state.pricingHydrated || state.pricingDirty) {
    return { hydrated: false, form };
  }
  const normalizedCost = normalizeProductCostForForm(cost);
  return {
    hydrated: true,
    form: {
      ...form,
      ...normalizedCost,
    },
  };
}

export type SaveProductPricingPayload = {
  product_id: string;
  cost_price: number | null;
  public_price: number;
  target_margin: number | null;
  wholesale_margin: number | null;
  cost_currency: "MXN" | "USD";
  cost_amount: number | null;
  exchange_rate: number | null;
  add_iva: boolean;
  margin_manual: boolean;
  price_manual: boolean;
  supplier_url: string | null;
  clear_cost: boolean;
  expected_updated_at: string | null;
};

export type PlanProductPricingSaveInput = {
  isEdit: boolean;
  productId?: string | undefined;
  pricingHydrated: boolean;
  pricingDirty: boolean;
  pricingQueryReady: boolean;
  pricingQueryError: boolean;
  clearCostConfirmed: boolean;
  initialCategoryId: string | null;
  currentCategoryId: string;
  initialSnapshot: ProductCostRecord | null;
  form: Pick<
    AdminProductFormState,
    | "cost_price"
    | "cost_currency"
    | "cost_amount"
    | "exchange_rate"
    | "add_iva"
    | "margin_manual"
    | "price_manual"
    | "target_margin"
    | "supplier_url"
    | "price"
  >;
  publicPrice: number;
  resolvedCategoryMargin: { margin: number; wholesale: number | null } | null;
};

export type PlanProductPricingSaveResult =
  | { action: "skip" }
  | {
      action: "block";
      reason: "pricing_error" | "not_hydrated" | "confirm_clear_cost" | "missing_margin_config";
      error: string;
    }
  | {
      action: "save";
      payload: Omit<SaveProductPricingPayload, "product_id">;
    };

/**
 * Decide con seguridad si guardar un producto debe omitir `saveProductPricing`,
 * bloquear por protección financiera o enviar un payload financiero completo y autorizado.
 */
export function planProductPricingSave(
  input: PlanProductPricingSaveInput,
): PlanProductPricingSaveResult {
  const parsedCostPrice = normalizeOptionalNumber(input.form.cost_price);
  const parsedCostAmount = normalizeOptionalNumber(input.form.cost_amount);
  const parsedExchangeRate = normalizeOptionalNumber(input.form.exchange_rate);
  const parsedManualMargin = normalizeOptionalNumber(input.form.target_margin);
  const normalizedSupplierUrl = normalizeOptionalExternalUrl(input.form.supplier_url);

  const formHasZeroCost = hasZeroSupplierCost(parsedCostAmount, parsedCostPrice);
  const effectiveCostPrice = parsedCostPrice ?? 0;
  const formHasCost =
    parsedCostAmount !== null ||
    (parsedCostPrice !== null && parsedCostPrice > 0) ||
    formHasZeroCost;

  // Caso 1: Producto nuevo (creación o clonación)
  if (!input.isEdit) {
    const hasAnyFinancialData =
      formHasCost || input.form.price_manual || normalizedSupplierUrl !== null;

    if (!hasAnyFinancialData) {
      return { action: "skip" };
    }
    if (input.pricingQueryError || !input.pricingQueryReady || !input.resolvedCategoryMargin) {
      return {
        action: "block",
        reason: input.pricingQueryError ? "pricing_error" : "missing_margin_config",
        error:
          "No se pudo verificar la configuración vigente de precios y márgenes. Reintenta antes de guardar costos.",
      };
    }

    const targetMargin =
      effectiveCostPrice > 0
        ? input.form.margin_manual && parsedManualMargin !== null
          ? parsedManualMargin
          : input.resolvedCategoryMargin.margin
        : null;

    return {
      action: "save",
      payload: {
        cost_price: formHasCost ? effectiveCostPrice : null,
        public_price: input.publicPrice,
        target_margin: targetMargin,
        wholesale_margin: input.resolvedCategoryMargin.wholesale,
        cost_currency: input.form.cost_currency,
        cost_amount: parsedCostAmount,
        exchange_rate: input.form.cost_currency === "USD" ? parsedExchangeRate : null,
        add_iva: input.form.add_iva,
        margin_manual: input.form.margin_manual && parsedManualMargin !== null,
        price_manual: input.form.price_manual,
        supplier_url: normalizedSupplierUrl,
        clear_cost: false,
        expected_updated_at: null,
      },
    };
  }

  // Caso 2: Edición de producto existente
  const categoryChanged =
    input.initialCategoryId !== null && input.initialCategoryId !== input.currentCategoryId;
  const hadExistingCost = hasRegisteredProductCost(input.initialSnapshot);

  // Si la información financiera falló al cargar o nunca se hidrató:
  // jamás invocar saveProductPricing; bloquear si se intentó modificar precios o categoría.
  if (input.pricingQueryError || !input.pricingQueryReady || !input.pricingHydrated) {
    if (!input.pricingDirty && !categoryChanged) {
      return { action: "skip" };
    }
    return {
      action: "block",
      reason: input.pricingQueryError ? "pricing_error" : "not_hydrated",
      error:
        "No se pudo verificar la información financiera vigente del producto. Reintenta antes de guardar cambios financieros o de categoría.",
    };
  }

  // Edición exclusivamente no financiera (inventario, nombre, descripción, imágenes, etc.):
  // no tocar product_pricing en absoluto.
  if (!input.pricingDirty && !categoryChanged) {
    return { action: "skip" };
  }

  // Cambio de categoría sin edición financiera directa:
  // si el producto tenía costo, actualizar márgenes y recálculo legítimo conservando costos e IVA.
  if (!input.pricingDirty && categoryChanged) {
    if (!hadExistingCost || !input.initialSnapshot) {
      return { action: "skip" };
    }
    if (!input.resolvedCategoryMargin) {
      return {
        action: "block",
        reason: "missing_margin_config",
        error:
          "No se pudo verificar el margen objetivo de la nueva categoría. Reintenta antes de guardar.",
      };
    }

    const snap = input.initialSnapshot;
    const snapHasPositiveCost = (snap.cost_price ?? 0) > 0;
    const keepManualMargin = Boolean(snap.margin_manual && snap.target_margin != null);
    const nextTargetMargin = snapHasPositiveCost
      ? keepManualMargin
        ? snap.target_margin
        : input.resolvedCategoryMargin.margin
      : null;

    return {
      action: "save",
      payload: {
        cost_price: snap.cost_price,
        public_price: input.publicPrice,
        target_margin: nextTargetMargin,
        wholesale_margin: input.resolvedCategoryMargin.wholesale,
        cost_currency: snap.cost_currency,
        cost_amount: snap.cost_amount,
        exchange_rate: snap.cost_currency === "USD" ? snap.exchange_rate : null,
        add_iva: snap.add_iva,
        margin_manual: keepManualMargin,
        price_manual: snap.price_manual,
        supplier_url: snap.supplier_url,
        clear_cost: false,
        expected_updated_at: snap.updated_at ?? null,
      },
    };
  }

  // Edición financiera explícita (`pricingDirty === true`)
  if (!input.resolvedCategoryMargin) {
    return {
      action: "block",
      reason: "missing_margin_config",
      error:
        "No se pudo verificar la configuración vigente de precios y márgenes. Reintenta antes de guardar.",
    };
  }

  // Si existía un costo registrado y el usuario lo dejó vacío, exigir confirmación explícita.
  if (hadExistingCost && !formHasCost) {
    if (!input.clearCostConfirmed) {
      return {
        action: "block",
        reason: "confirm_clear_cost",
        error:
          "Este producto ya tiene un costo registrado. Marca la confirmación para eliminar el costo antes de guardar.",
      };
    }

    return {
      action: "save",
      payload: {
        cost_price: null,
        public_price: input.publicPrice,
        target_margin: null,
        wholesale_margin: input.resolvedCategoryMargin.wholesale,
        cost_currency: input.form.cost_currency,
        cost_amount: null,
        exchange_rate: null,
        add_iva: false,
        margin_manual: false,
        price_manual: input.form.price_manual,
        supplier_url: normalizedSupplierUrl,
        clear_cost: true,
        expected_updated_at: input.initialSnapshot?.updated_at ?? null,
      },
    };
  }

  const targetMargin =
    effectiveCostPrice > 0
      ? input.form.margin_manual && parsedManualMargin !== null
        ? parsedManualMargin
        : input.resolvedCategoryMargin.margin
      : null;

  return {
    action: "save",
    payload: {
      cost_price: formHasCost ? effectiveCostPrice : null,
      public_price: input.publicPrice,
      target_margin: targetMargin,
      wholesale_margin: input.resolvedCategoryMargin.wholesale,
      cost_currency: input.form.cost_currency,
      cost_amount: parsedCostAmount,
      exchange_rate: input.form.cost_currency === "USD" ? parsedExchangeRate : null,
      add_iva: input.form.add_iva,
      margin_manual: input.form.margin_manual && parsedManualMargin !== null,
      price_manual: input.form.price_manual,
      supplier_url: normalizedSupplierUrl,
      clear_cost: false,
      expected_updated_at: input.initialSnapshot?.updated_at ?? null,
    },
  };
}

/** Claves de consulta afectadas cuando un pedido descuenta o restaura existencias. */
export const ORDER_INVENTORY_INVALIDATION_KEYS = [
  ["admin-orders"],
  ["admin-manual-order-options"],
  ["admin-products"],
  ["catalog"],
  ["catalog-products"],
  ["cart-products-meta"],
  ["assembly-catalog"],
  ["home"],
  ["product"],
] as const;

export function invalidateOrderInventoryCaches(
  queryClient: { invalidateQueries: (filters: { queryKey: readonly unknown[] }) => unknown },
  orderId?: string,
) {
  for (const queryKey of ORDER_INVENTORY_INVALIDATION_KEYS) {
    void queryClient.invalidateQueries({ queryKey });
  }
  if (orderId) {
    void queryClient.invalidateQueries({ queryKey: ["admin-order-detail", orderId] });
  }
}
