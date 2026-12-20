import { z } from "zod";
import {
  FINANCING_MSI_MONTHS,
  commissionAbsorptionPoliciesSchema,
  normalizeCommissionAbsorptionPolicies,
  normalizeMsiEnabledMonths,
  paymentChannelRatesSchema,
  validateCommissionAbsorptionPolicies,
  validateCommissionTotals,
  type PaymentChannelRatesMap,
} from "@/lib/financing";
import {
  normalizeBoolean,
  normalizeOptionalExternalUrl,
  normalizeOptionalNumber,
  normalizeOptionalText,
  normalizeRequiredText,
} from "@/lib/product-normalization";
import { normalizeTariffReferenceForStorage } from "@/lib/admin-financing-presentation";
import { hasZeroSupplierCost, publicPriceForCost } from "@/lib/product-availability";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  DEFAULT_LAYAWAY_ENABLED,
  DEFAULT_LAYAWAY_INFO_TEXT,
  PUBLIC_PAYMENT_METHODS,
  normalizeEnabledPaymentMethods,
} from "@/lib/financing-public";
import {
  DEFAULT_PRICING,
  normalizeMsiRatesWithDefaults,
} from "@/lib/financing-defaults.server";
import { computeBreakdown, costInMxn, type PricingConfig, type RoundingMode } from "@/lib/pricing";
import {
  classifyPricingReadError,
  PricingConfigError,
  type LoadedPricingAdminData,
  type ParsedPricingConfigResult,
  type PricingCategoryRecord,
  type PricingConfigSource,
  type ProductCostRecord,
  type RawSupabaseError,
} from "@/lib/pricing-admin.shared";

const VALID_ROUNDING_MODES = new Set<RoundingMode>(["none", "peso", "five", "ten", "99", "00"]);

const SOURCE_LABELS: Record<PricingConfigSource, string> = {
  pricing_settings: "configuración de precios",
  site_settings: "configuración del sitio",
  pricing_margins: "grupos de márgenes",
  categories: "categorías",
  product_pricing: "costos de productos",
  products: "catálogo de productos",
};

function parseValidatedNumber(
  raw: unknown,
  fallback: number,
  field: string,
  source: PricingConfigSource,
  bounds: { min: number; max: number; integer?: boolean },
): number {
  if (raw == null) return fallback;
  if (typeof raw === "boolean" || (typeof raw === "string" && raw.trim() === "")) {
    throw new PricingConfigError(
      "invalid_data",
      source,
      `Dato inválido en ${SOURCE_LABELS[source]}: "${field}" no es un número válido.`,
    );
  }
  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    value < bounds.min ||
    value > bounds.max ||
    (bounds.integer && !Number.isInteger(value))
  ) {
    throw new PricingConfigError(
      "invalid_data",
      source,
      `Dato inválido en ${SOURCE_LABELS[source]}: "${field}" está fuera de rango permitido.`,
    );
  }
  return value;
}

/**
 * Valida y combina los registros leídos de `pricing_settings` y `site_settings` en servidor.
 * - Distingue explícitamente configuración existente válida vs fila inexistente (`null`).
 * - Lanza `PricingConfigError("invalid_data", ...)` ante valores corruptos o inconsistentes.
 */
export function parsePricingConfigRows(
  ps: Record<string, unknown> | null | undefined,
  ss: Record<string, unknown> | null | undefined,
): ParsedPricingConfigResult {
  const missingTables: ("pricing_settings" | "site_settings")[] = [];
  if (!ps) missingTables.push("pricing_settings");
  if (!ss) missingTables.push("site_settings");

  let rounding: RoundingMode = DEFAULT_PRICING.rounding;
  if (ps && ps["rounding"] != null) {
    if (
      typeof ps["rounding"] !== "string" ||
      !VALID_ROUNDING_MODES.has(ps["rounding"] as RoundingMode)
    ) {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        `Dato inválido en configuración de precios: modo de redondeo no reconocido ("${String(ps["rounding"])}").`,
      );
    }
    rounding = ps["rounding"] as RoundingMode;
  }

  let wholesaleMode: "discount" | "margin" = DEFAULT_PRICING.wholesale_mode;
  if (ps && ps["wholesale_mode"] != null) {
    if (ps["wholesale_mode"] !== "discount" && ps["wholesale_mode"] !== "margin") {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        `Dato inválido en configuración de precios: modo de mayoreo no reconocido ("${String(ps["wholesale_mode"])}").`,
      );
    }
    wholesaleMode = ps["wholesale_mode"];
  }

  if (
    ps &&
    ps["msi_rates"] != null &&
    (typeof ps["msi_rates"] !== "object" || Array.isArray(ps["msi_rates"]))
  ) {
    throw new PricingConfigError(
      "invalid_data",
      "pricing_settings",
      "Dato inválido en configuración de precios: las tasas MSI no tienen un formato válido.",
    );
  }

  let paymentChannelRates: PaymentChannelRatesMap = {};
  if (ps && ps["payment_channel_rates"] != null) {
    const parsedChannels = paymentChannelRatesSchema.safeParse(ps["payment_channel_rates"]);
    if (!parsedChannels.success) {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        `Dato inválido en configuración de precios: las tarifas por canal no son válidas (${parsedChannels.error.issues[0]?.message ?? "formato incorrecto"}).`,
      );
    }
    paymentChannelRates = parsedChannels.data;
  }

  let rawAbsorptionPolicies: unknown = undefined;
  if (ps && ps["commission_absorption_policies"] != null) {
    const parsedAbs = commissionAbsorptionPoliciesSchema.safeParse(
      ps["commission_absorption_policies"],
    );
    if (!parsedAbs.success) {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        `Dato inválido en configuración de precios: las políticas de absorción de comisiones no son válidas (${parsedAbs.error.issues[0]?.message ?? "formato incorrecto"}).`,
      );
    }
    const absValidationErrors = validateCommissionAbsorptionPolicies(parsedAbs.data);
    if (absValidationErrors.length > 0) {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        `Dato inválido en configuración de precios: ${absValidationErrors[0]}`,
      );
    }
    rawAbsorptionPolicies = parsedAbs.data;
  }

  if (ss && ss["msi_enabled_months"] != null && !Array.isArray(ss["msi_enabled_months"])) {
    throw new PricingConfigError(
      "invalid_data",
      "site_settings",
      "Dato inválido en configuración del sitio: los plazos MSI habilitados no son una lista válida.",
    );
  }

  const msiEnabledMonths =
    ss && ss["msi_enabled_months"] != null
      ? (() => {
          const rawArr = ss["msi_enabled_months"] as unknown[];
          const hasInvalidMonth = rawArr.some(
            (m) =>
              typeof m !== "number" ||
              !Number.isInteger(m) ||
              !(FINANCING_MSI_MONTHS as readonly number[]).includes(m),
          );
          if (hasInvalidMonth) {
            throw new PricingConfigError(
              "invalid_data",
              "site_settings",
              "Dato inválido en configuración del sitio: contiene plazos MSI no soportados.",
            );
          }
          return normalizeMsiEnabledMonths(rawArr as number[]);
        })()
      : [...FINANCING_MSI_MONTHS];

  if (
    ss &&
    ss["enabled_payment_methods"] != null &&
    !Array.isArray(ss["enabled_payment_methods"])
  ) {
    throw new PricingConfigError(
      "invalid_data",
      "site_settings",
      "Dato inválido en configuración del sitio: las formas de pago habilitadas no son una lista válida.",
    );
  }

  const enabledPaymentMethods =
    ss && ss["enabled_payment_methods"] != null
      ? (() => {
          const rawArr = ss["enabled_payment_methods"] as unknown[];
          const hasInvalidMethod = rawArr.some(
            (m) =>
              typeof m !== "string" ||
              !(PUBLIC_PAYMENT_METHODS as readonly string[]).includes(m),
          );
          if (hasInvalidMethod) {
            throw new PricingConfigError(
              "invalid_data",
              "site_settings",
              "Dato inválido en configuración del sitio: contiene formas de pago no autorizadas.",
            );
          }
          return normalizeEnabledPaymentMethods(rawArr);
        })()
      : [...DEFAULT_ENABLED_PAYMENT_METHODS];

  const config: PricingConfig = {
    rounding,
    min_margin: parseValidatedNumber(
      ps?.["min_margin"],
      DEFAULT_PRICING.min_margin,
      "min_margin",
      "pricing_settings",
      { min: 0, max: 95 },
    ),
    card_fee: parseValidatedNumber(
      ps?.["card_fee"],
      DEFAULT_PRICING.card_fee,
      "card_fee",
      "pricing_settings",
      { min: 0, max: 50 },
    ),
    payment_fee: parseValidatedNumber(
      ps?.["payment_fee"],
      DEFAULT_PRICING.payment_fee,
      "payment_fee",
      "pricing_settings",
      { min: 0, max: 50 },
    ),
    payment_fixed_fee: parseValidatedNumber(
      ps?.["payment_fixed_fee"],
      DEFAULT_PRICING.payment_fixed_fee ?? 0,
      "payment_fixed_fee",
      "pricing_settings",
      { min: 0, max: 9999.99 },
    ),
    payment_fee_iva: parseValidatedNumber(
      ps?.["payment_fee_iva"],
      DEFAULT_PRICING.payment_fee_iva,
      "payment_fee_iva",
      "pricing_settings",
      { min: 0, max: 50 },
    ),
    msi_enabled:
      ps?.["msi_enabled"] == null
        ? DEFAULT_PRICING.msi_enabled
        : typeof ps["msi_enabled"] === "boolean"
          ? ps["msi_enabled"]
          : (() => {
              throw new PricingConfigError(
                "invalid_data",
                "pricing_settings",
                'Dato inválido en configuración de precios: "msi_enabled" debe ser booleano.',
              );
            })(),
    msi_min_amount: parseValidatedNumber(
      ps?.["msi_min_amount"],
      DEFAULT_PRICING.msi_min_amount,
      "msi_min_amount",
      "pricing_settings",
      { min: 0, max: 9_999_999.99 },
    ),
    msi_rates: normalizeMsiRatesWithDefaults(ps?.["msi_rates"]),
    payment_channel_rates: paymentChannelRates,
    financing_tariff_reference: normalizeTariffReferenceForStorage(
      ps?.["financing_tariff_reference"],
    ),
    financing_tariff_updated_at:
      typeof ps?.["financing_tariff_updated_at"] === "string"
        ? ps["financing_tariff_updated_at"]
        : null,
    other_fee: parseValidatedNumber(
      ps?.["other_fee"],
      DEFAULT_PRICING.other_fee,
      "other_fee",
      "pricing_settings",
      { min: 0, max: 50 },
    ),
    green_threshold: parseValidatedNumber(
      ps?.["green_threshold"],
      DEFAULT_PRICING.green_threshold,
      "green_threshold",
      "pricing_settings",
      { min: 0, max: 95 },
    ),
    yellow_threshold: parseValidatedNumber(
      ps?.["yellow_threshold"],
      DEFAULT_PRICING.yellow_threshold,
      "yellow_threshold",
      "pricing_settings",
      { min: 0, max: 95 },
    ),
    wholesale_mode: wholesaleMode,
    transfer_enabled:
      ss?.["transfer_enabled"] == null
        ? DEFAULT_PRICING.transfer_enabled
        : Boolean(ss["transfer_enabled"]),
    transfer_discount: parseValidatedNumber(
      ss?.["transfer_discount"],
      DEFAULT_PRICING.transfer_discount,
      "transfer_discount",
      "site_settings",
      { min: 0, max: 50 },
    ),
    wholesale_enabled:
      ss?.["wholesale_enabled"] == null
        ? DEFAULT_PRICING.wholesale_enabled
        : Boolean(ss["wholesale_enabled"]),
    wholesale_discount: parseValidatedNumber(
      ss?.["wholesale_discount"],
      DEFAULT_PRICING.wholesale_discount,
      "wholesale_discount",
      "site_settings",
      { min: 0, max: 80 },
    ),
    wholesale_min_qty: parseValidatedNumber(
      ss?.["wholesale_min_qty"],
      DEFAULT_PRICING.wholesale_min_qty,
      "wholesale_min_qty",
      "site_settings",
      { min: 1, max: 9999, integer: true },
    ),
    msi_enabled_months: msiEnabledMonths,
    enabled_payment_methods: enabledPaymentMethods,
    layaway_enabled:
      ss?.["layaway_enabled"] == null
        ? DEFAULT_LAYAWAY_ENABLED
        : Boolean(ss["layaway_enabled"]),
    layaway_info_text:
      typeof ss?.["layaway_info_text"] === "string" && ss["layaway_info_text"].trim().length > 0
        ? ss["layaway_info_text"]
        : DEFAULT_LAYAWAY_INFO_TEXT,
  };

  if (config.green_threshold < config.yellow_threshold) {
    throw new PricingConfigError(
      "invalid_data",
      "pricing_settings",
      "Dato inválido en configuración de precios: el umbral verde no puede ser menor al umbral amarillo.",
    );
  }

  const commissionErrors = validateCommissionTotals(config);
  if (commissionErrors.length > 0) {
    throw new PricingConfigError(
      "invalid_data",
      "pricing_settings",
      `Dato inválido en configuración de precios: ${commissionErrors[0]}`,
    );
  }

  config.commission_absorption_policies = normalizeCommissionAbsorptionPolicies(
    rawAbsorptionPolicies,
    config,
  );

  const absorptionErrors = validateCommissionAbsorptionPolicies(
    config.commission_absorption_policies,
  );
  if (absorptionErrors.length > 0) {
    throw new PricingConfigError(
      "invalid_data",
      "pricing_settings",
      `Dato inválido en configuración de precios: ${absorptionErrors[0]}`,
    );
  }

  return {
    config,
    state: missingTables.length === 0 ? "valid" : "missing",
    missingTables,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadPricingConfigFromClient(supabase: any): Promise<ParsedPricingConfigResult> {
  let psRes: { data: Record<string, unknown> | null; error: RawSupabaseError | null };
  let ssRes: { data: Record<string, unknown> | null; error: RawSupabaseError | null };

  try {
    [psRes, ssRes] = await Promise.all([
      supabase.from("pricing_settings").select("*").maybeSingle(),
      supabase
        .from("site_settings")
        .select(
          "transfer_enabled,transfer_discount,wholesale_enabled,wholesale_discount,wholesale_min_qty,msi_enabled_months,enabled_payment_methods,layaway_enabled,layaway_info_text",
        )
        .maybeSingle(),
    ]);
  } catch (err) {
    throw classifyPricingReadError(err, "pricing_settings");
  }

  if (psRes.error) throw classifyPricingReadError(psRes.error, "pricing_settings");
  if (ssRes.error) throw classifyPricingReadError(ssRes.error, "site_settings");

  return parsePricingConfigRows(psRes.data, ssRes.data);
}

export function normalizeProductCostRow(c: Record<string, unknown>): ProductCostRecord {
  const updatedAt = normalizeOptionalText(c["updated_at"]);
  return {
    product_id: normalizeRequiredText(c["product_id"], ""),
    cost_price: normalizeOptionalNumber(c["cost_price"]),
    target_margin: normalizeOptionalNumber(c["target_margin"]),
    cost_currency: (c["cost_currency"] === "USD" ? "USD" : "MXN") as "MXN" | "USD",
    cost_amount: normalizeOptionalNumber(c["cost_amount"]),
    exchange_rate: normalizeOptionalNumber(c["exchange_rate"]),
    add_iva: normalizeBoolean(c["add_iva"], false),
    margin_manual: normalizeBoolean(c["margin_manual"], false),
    price_manual: normalizeBoolean(c["price_manual"], false),
    supplier_url: normalizeOptionalExternalUrl(c["supplier_url"]),
    ...(updatedAt !== null ? { updated_at: updatedAt } : {}),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadPricingAdminFromClient(supabase: any): Promise<LoadedPricingAdminData> {
  const [parsedConfig, marginsRes, catsRes, costsRes, exchangeRateRes] = await Promise.all([
    loadPricingConfigFromClient(supabase),
    supabase
      .from("pricing_margins")
      .select("id,name,margin,wholesale_margin,sort_order")
      .order("sort_order"),
    supabase.from("categories").select("id,name,parent_id,pricing_margin_id"),
    supabase
      .from("product_pricing")
      .select(
        "product_id,cost_price,target_margin,cost_currency,cost_amount,exchange_rate,add_iva,margin_manual,price_manual,supplier_url,updated_at",
      ),
    supabase
      .from("pricing_settings")
      .select("usd_exchange_rate,exchange_rate_updated_at")
      .maybeSingle(),
  ]).catch((err) => {
    throw classifyPricingReadError(err, "pricing_settings");
  });

  if (marginsRes.error) throw classifyPricingReadError(marginsRes.error, "pricing_margins");
  if (catsRes.error) throw classifyPricingReadError(catsRes.error, "categories");
  if (costsRes.error) throw classifyPricingReadError(costsRes.error, "product_pricing");
  if (exchangeRateRes.error) {
    throw classifyPricingReadError(exchangeRateRes.error, "pricing_settings");
  }

  const rawRate = exchangeRateRes.data?.usd_exchange_rate;
  let parsedRate: number | null = null;
  if (rawRate != null) {
    parsedRate = Number(rawRate);
    if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
      throw new PricingConfigError(
        "invalid_data",
        "pricing_settings",
        "Dato inválido en configuración de precios: el tipo de cambio USD almacenado no es válido.",
      );
    }
  }

  const cats = (catsRes.data ?? []) as PricingCategoryRecord[];
  const margins = (marginsRes.data ?? []).map((m: Record<string, unknown>) => ({
    id: String(m["id"]),
    name: String(m["name"]),
    margin: Number(m["margin"]),
    wholesale_margin: normalizeOptionalNumber(m["wholesale_margin"]),
    sort_order: Number(m["sort_order"] ?? 0),
  }));

  return {
    exchangeRate: {
      rate: parsedRate,
      updatedAt: (exchangeRateRes.data?.exchange_rate_updated_at as string | null | undefined) ?? null,
    },
    config: parsedConfig.config,
    configState: parsedConfig.state,
    margins,
    categoryMargins: Object.fromEntries(cats.map((c) => [c.id, c.pricing_margin_id ?? null])),
    categoryNames: Object.fromEntries(cats.map((c) => [c.id, c.name])),
    categoryParents: Object.fromEntries(cats.map((c) => [c.id, c.parent_id ?? null])),
    costs: Object.fromEntries(
      ((costsRes.data ?? []) as Record<string, unknown>[]).map((c) => {
        const normalized = normalizeProductCostRow(c);
        return [normalized.product_id, normalized];
      }),
    ),
  };
}

const strictNonEmptyNumber = (min: number, max: number, label: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === "string") {
        // Nunca convertir cadenas vacías ni strings sueltos en 0
        return Number.NaN;
      }
      return val;
    },
    z
      .number({ message: `${label} debe ser un número válido y no una cadena vacía.` })
      .finite(`${label} debe ser un número finito.`)
      .min(min, `${label} debe ser mayor o igual a ${min}.`)
      .max(max, `${label} excede el límite permitido.`),
  );

export const saveProductPricingInputSchema = z.object({
  product_id: z.string().uuid(),
  cost_price: strictNonEmptyNumber(0, 9_999_999, "El costo real").nullable().optional(),
  public_price: strictNonEmptyNumber(0, 9_999_999, "El precio público").optional(),
  target_margin: strictNonEmptyNumber(0, 95, "El margen objetivo").nullable().optional(),
  wholesale_margin: strictNonEmptyNumber(0, 95, "El margen de mayoreo").nullable().optional(),
  cost_currency: z.enum(["MXN", "USD"]).optional(),
  cost_amount: strictNonEmptyNumber(0, 9_999_999, "El costo de proveedor").nullable().optional(),
  exchange_rate: strictNonEmptyNumber(0, 1000, "El tipo de cambio").nullable().optional(),
  add_iva: z.boolean().optional(),
  margin_manual: z.boolean().optional(),
  price_manual: z.boolean().optional(),
  supplier_url: z
    .preprocess(
      (val) => {
        if (val === undefined) return undefined;
        return normalizeOptionalExternalUrl(val);
      },
      z
        .string()
        .max(2000)
        .url("Link del distribuidor inválido")
        .refine(
          (v) => /^https?:\/\//i.test(v),
          "El link del distribuidor debe iniciar con http:// o https://",
        )
        .nullable()
        .optional(),
    ),
  clear_cost: z.boolean().optional().default(false),
  expected_updated_at: z.string().trim().min(1).nullable().optional(),
});

export type SaveProductPricingInput = z.infer<typeof saveProductPricingInputSchema>;

function areSamePricingTimestamps(a: string | null | undefined, b: string | null | undefined): boolean {
  const normA = normalizeOptionalText(a);
  const normB = normalizeOptionalText(b);
  if (normA === normB) return true;
  if (!normA || !normB) return false;
  const msA = Date.parse(normA);
  const msB = Date.parse(normB);
  return Number.isFinite(msA) && Number.isFinite(msB) && msA === msB;
}

const PRICING_CONCURRENCY_ERROR =
  "La información financiera de este producto cambió en otra sesión o pestaña. Recarga los datos antes de guardar para evitar sobrescribir costos.";

const PRICING_CLEAR_CONFIRMATION_ERROR =
  "No se permite eliminar ni vaciar un costo registrado sin confirmación explícita (clear_cost).";

/**
 * Ejecuta en servidor el guardado seguro de `product_pricing`:
 * - Distingue campos omitidos (`undefined`, conserva valor vigente) de borrado explícito (`clear_cost: true`).
 * - Impide que solicitudes incompletas o sin confirmación borren un costo previamente registrado.
 * - Aplica control de concurrencia optimista mediante `expected_updated_at`.
 * - Mantiene coherencia entre precio público, precio manual y costo real.
 */
export async function executeSaveProductPricing(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  rawInput: unknown,
  options?: {
    syncPublicProduct?: (params: {
      productId: string;
      price: number;
      wholesale: number | null;
    }) => Promise<void>;
  },
) {
  const data = saveProductPricingInputSchema.parse(rawInput);

  const { config: cfg } = await loadPricingConfigFromClient(sb);

  const [{ data: prod, error: pe }, { data: existingRaw, error: existingErr }, daily] =
    await Promise.all([
      sb.from("products").select("price").eq("id", data.product_id).single(),
      sb
        .from("product_pricing")
        .select(
          "product_id,cost_price,target_margin,cost_currency,cost_amount,exchange_rate,add_iva,margin_manual,price_manual,supplier_url,updated_at",
        )
        .eq("product_id", data.product_id)
        .maybeSingle(),
      sb.from("pricing_settings").select("usd_exchange_rate").maybeSingle(),
    ]);

  if (pe) throw new Error(pe.message);
  if (existingErr) throw new Error(existingErr.message);
  if (daily.error) throw new Error(daily.error.message);

  const existing: ProductCostRecord | null = existingRaw
    ? normalizeProductCostRow(existingRaw as Record<string, unknown>)
    : null;
  const existingUpdatedAt = existing?.updated_at ?? null;

  // Control de concurrencia optimista: bloquea guardados con snapshot financiero desactualizado.
  if (data.expected_updated_at !== undefined) {
    if (!areSamePricingTimestamps(existingUpdatedAt, data.expected_updated_at)) {
      throw new Error(PRICING_CONCURRENCY_ERROR);
    }
  }

  const existingHasCost = Boolean(
    existing && (existing.cost_amount != null || existing.cost_price != null),
  );

  // Detectar intentos explícitos o implícitos de vaciar un costo ya registrado sin `clear_cost: true`.
  const explicitlyNullifiedCostAmount = data.cost_amount === null;
  const explicitlyNullifiedCostPrice = data.cost_price === null;
  const providesNewPositiveOrZeroCost =
    (typeof data.cost_amount === "number" && Number.isFinite(data.cost_amount)) ||
    (typeof data.cost_price === "number" && Number.isFinite(data.cost_price));

  if (
    existingHasCost &&
    !data.clear_cost &&
    !providesNewPositiveOrZeroCost &&
    (explicitlyNullifiedCostAmount || explicitlyNullifiedCostPrice)
  ) {
    throw new Error(PRICING_CLEAR_CONFIRMATION_ERROR);
  }

  // Resolver cada campo diferenciando:
  // 1) `clear_cost: true` -> limpia costo, IVA, margen e indicadores derivados manteniendo precio y enlace si aplica.
  // 2) Campo omitido (`undefined`) -> conserva el valor existente en BD.
  // 3) Campo proporcionado -> aplica el nuevo valor validado.
  const effectiveCurrency: "MXN" | "USD" = data.cost_currency ?? existing?.cost_currency ?? "MXN";
  const effectivePriceManual: boolean =
    data.price_manual !== undefined ? data.price_manual : (existing?.price_manual ?? false);
  const effectiveSupplierUrl: string | null =
    data.supplier_url !== undefined ? data.supplier_url : (existing?.supplier_url ?? null);

  let effectiveCostAmount: number | null;
  let effectiveCostPriceInput: number | null;
  let effectiveAddIva: boolean;
  let effectiveMarginManual: boolean;
  let effectiveTargetMargin: number | null;
  let effectiveExchangeRateInput: number | null;

  if (data.clear_cost) {
    effectiveCostAmount = null;
    effectiveCostPriceInput = null;
    effectiveAddIva = false;
    effectiveMarginManual = false;
    effectiveTargetMargin = null;
    effectiveExchangeRateInput = null;
  } else {
    effectiveCostAmount =
      data.cost_amount !== undefined ? data.cost_amount : (existing?.cost_amount ?? null);
    effectiveCostPriceInput =
      data.cost_price !== undefined ? data.cost_price : (existing?.cost_price ?? null);
    effectiveAddIva = data.add_iva !== undefined ? data.add_iva : (existing?.add_iva ?? false);
    effectiveMarginManual =
      data.margin_manual !== undefined ? data.margin_manual : (existing?.margin_manual ?? false);
    effectiveTargetMargin =
      data.target_margin !== undefined ? data.target_margin : (existing?.target_margin ?? null);
    effectiveExchangeRateInput =
      data.exchange_rate !== undefined ? data.exchange_rate : (existing?.exchange_rate ?? null);
  }

  const zeroCost = hasZeroSupplierCost(effectiveCostAmount, effectiveCostPriceInput);
  const exchangeRate =
    effectiveCurrency === "USD" && !data.clear_cost
      ? Number(daily.data?.usd_exchange_rate ?? effectiveExchangeRateInput ?? 0)
      : null;

  if (effectiveCurrency === "USD" && !data.clear_cost && !zeroCost && !(exchangeRate && exchangeRate > 0)) {
    throw new Error("Guarda primero el tipo de cambio del día en Precios y márgenes");
  }

  const cost =
    effectiveCostAmount == null
      ? (effectiveCostPriceInput ?? 0)
      : costInMxn(effectiveCostAmount, effectiveCurrency, exchangeRate ?? 1, effectiveAddIva);

  const hasCost = cost > 0 || zeroCost;

  // Si es una actualización parcial en modo automático con costo existente y sin cambio de precio explícito,
  // conservar el precio actual consistente con el costo y el margen vigente.
  const basePublicPrice = data.public_price ?? Number(prod.price);
  const price = publicPriceForCost(basePublicPrice, effectiveCostAmount, effectiveCostPriceInput);

  const b = computeBreakdown({
    cost,
    targetMargin: effectiveTargetMargin ?? 0,
    wholesaleMargin: data.wholesale_margin ?? null,
    publicPrice: price,
    cfg: { ...cfg, transfer_enabled: false, wholesale_enabled: true },
  });

  const pricingRow = {
    product_id: data.product_id,
    cost_price: hasCost ? cost : null,
    target_margin: hasCost ? effectiveTargetMargin : null,
    cost_currency: effectiveCurrency,
    cost_amount: hasCost ? effectiveCostAmount : null,
    exchange_rate: hasCost ? exchangeRate : null,
    add_iva: hasCost ? effectiveAddIva : false,
    margin_manual: hasCost ? effectiveMarginManual : false,
    price_manual: effectivePriceManual,
    supplier_url: effectiveSupplierUrl,
    profit_amount: hasCost ? b.profit : null,
    real_margin: hasCost ? b.realMargin : null,
    minimum_price: hasCost ? b.minimumPrice : null,
  };

  if (existing && data.expected_updated_at !== undefined && existingUpdatedAt !== null) {
    const updateQuery = sb
      .from("product_pricing")
      .update(pricingRow)
      .eq("product_id", data.product_id)
      .eq("updated_at", existingUpdatedAt)
      .select("product_id,updated_at");
    const r1 = await updateQuery;
    if (r1.error) throw new Error(r1.error.message);
    if (!Array.isArray(r1.data) || r1.data.length === 0) {
      throw new Error(PRICING_CONCURRENCY_ERROR);
    }
  } else {
    const r1 = await sb.from("product_pricing").upsert(pricingRow);
    if (r1.error) throw new Error(r1.error.message);
  }

  // Si el precio es manual, costo cero o sin costo para cálculo automático, conservar el
  // precio explícito; jamás recargar `card_price` por comisión ni activar `transfer_price` diferenciado.
  if (data.public_price != null && (effectivePriceManual || !hasCost || zeroCost)) {
    if (options?.syncPublicProduct) {
      await options.syncPublicProduct({
        productId: data.product_id,
        price,
        wholesale: b.wholesale,
      });
    } else {
      const r2 = await sb
        .from("products")
        .update({ price, transfer_price: null, card_price: price, wholesale_price: b.wholesale })
        .eq("id", data.product_id);
      if (r2.error) throw new Error(r2.error.message);
    }
  }

  return { ok: true };
}

