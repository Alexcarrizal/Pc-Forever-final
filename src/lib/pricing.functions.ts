import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { z } from "zod";

import { normalizeTariffReferenceForStorage } from "@/lib/admin-financing-presentation";
import { dailyExchangeRateSchema } from "@/lib/exchange-rate.shared";
import {
  COMMISSION_ABSORPTION_MODES,
  FINANCING_MSI_MONTHS,
  PAYMENT_COMMISSION_CHANNELS,
  buildDefaultCommissionAbsorptionPolicies,
  calculateProfitabilitySimulation,
  commissionAbsorptionPoliciesSchema,
  msiRatesSchema,
  normalizeCommissionAbsorptionPolicies,
  normalizeMsiEnabledMonths,
  normalizeMsiRates,
  paymentChannelRatesSchema,
  paymentFixedFeeSchema,
  validateCommissionAbsorptionPolicies,
  validateCommissionTotals,
  type MsiRatesMap,
  type ProfitabilitySimulationResult,
} from "@/lib/financing";
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  DEFAULT_LAYAWAY_ENABLED,
  DEFAULT_LAYAWAY_INFO_TEXT,
  DEFAULT_MSI_MIN_AMOUNT,
  PUBLIC_PAYMENT_METHODS,
  normalizeEnabledPaymentMethods,
} from "@/lib/financing-public";
import {
  assertFirebaseAdmin,
  db,
  handleFirestoreError,
  nullableTsToIso,
  OperationType,
} from "@/lib/firebase";
import {
  DEFAULT_ROUNDING,
  costInMxn,
  discounted,
  suggestedPrice,
  type PricingConfig,
  type RoundingMode,
} from "@/lib/pricing";
import {
  computeBulkRepriceChanges,
  normalizeMarginName,
  resolveCategoryMargin,
  type LoadedPricingAdminData,
  type PricingCategoryRecord,
  type PricingMarginRecord,
  type ProductCostRecord,
} from "@/lib/pricing-admin.shared";
import { hasZeroSupplierCost } from "@/lib/product-availability";
import { normalizeOptionalExternalUrl } from "@/lib/product-normalization";
import { getSiteSettings } from "@/lib/site-settings.functions";

export { normalizeMarginName };
export type PricingMargin = PricingMarginRecord;
export type ProductCost = ProductCostRecord;
export type PricingAdminData = LoadedPricingAdminData;

const ADMIN_DEFAULT_MSI_RATES: MsiRatesMap = {
  "3": 4.57,
  "6": 7.57,
  "9": 11.07,
  "12": 12.77,
  "18": 19.27,
  "24": 27.17,
};

const ADMIN_DEFAULT_PRICING_CONFIG: PricingConfig = {
  rounding: DEFAULT_ROUNDING,
  min_margin: 10,
  card_fee: 0,
  payment_fee: 0,
  payment_fixed_fee: 0,
  payment_fee_iva: 16,
  msi_enabled: false,
  msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
  msi_rates: { ...ADMIN_DEFAULT_MSI_RATES },
  payment_channel_rates: {},
  commission_absorption_policies: buildDefaultCommissionAbsorptionPolicies({
    payment_fee: 0,
    payment_fixed_fee: 0,
    payment_fee_iva: 16,
    msi_enabled: false,
    msi_min_amount: DEFAULT_MSI_MIN_AMOUNT,
    msi_rates: ADMIN_DEFAULT_MSI_RATES,
    msi_enabled_months: [],
    payment_channel_rates: {},
  }),
  financing_tariff_reference: null,
  financing_tariff_updated_at: null,
  other_fee: 0,
  green_threshold: 25,
  yellow_threshold: 15,
  wholesale_mode: "discount",
  transfer_enabled: false,
  transfer_discount: 3,
  wholesale_enabled: false,
  wholesale_discount: 5,
  wholesale_min_qty: 3,
  msi_enabled_months: [],
  enabled_payment_methods: ["convenir", "efectivo", "transferencia"],
  layaway_enabled: false,
  layaway_info_text: DEFAULT_LAYAWAY_INFO_TEXT,
};

async function loadPricingConfigDoc(): Promise<{
  config: PricingConfig;
  exchangeRate: { rate: number | null; updatedAt: string | null };
  configState: "valid" | "missing";
}> {
  const path = "pricing_settings/main";
  const [pricingSnap, site] = await Promise.all([
    getDoc(doc(db, "pricing_settings", "main")).catch((error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }),
    getSiteSettings(),
  ]);

  const raw = pricingSnap.exists() ? pricingSnap.data() : null;
  const roundingVal = String(raw?.["rounding"] ?? DEFAULT_ROUNDING);
  const rounding: RoundingMode = ["none", "peso", "five", "ten", "99", "00"].includes(roundingVal)
    ? (roundingVal as RoundingMode)
    : DEFAULT_ROUNDING;

  const baseConfig: PricingConfig = {
    rounding,
    min_margin: Number(raw?.["min_margin"] ?? ADMIN_DEFAULT_PRICING_CONFIG.min_margin),
    card_fee: 0,
    payment_fee: 0,
    payment_fixed_fee: 0,
    payment_fee_iva: Number(raw?.["payment_fee_iva"] ?? 16),
    msi_enabled: false,
    msi_min_amount: Number(raw?.["msi_min_amount"] ?? DEFAULT_MSI_MIN_AMOUNT),
    msi_rates: normalizeMsiRates(raw?.["msi_rates"], ADMIN_DEFAULT_MSI_RATES),
    payment_channel_rates: {},
    financing_tariff_reference: normalizeTariffReferenceForStorage(
      raw?.["financing_tariff_reference"],
    ),
    financing_tariff_updated_at:
      typeof raw?.["financing_tariff_updated_at"] === "string"
        ? raw["financing_tariff_updated_at"]
        : null,
    other_fee: Number(raw?.["other_fee"] ?? 0),
    green_threshold: Number(raw?.["green_threshold"] ?? 25),
    yellow_threshold: Number(raw?.["yellow_threshold"] ?? 15),
    wholesale_mode: raw?.["wholesale_mode"] === "margin" ? "margin" : "discount",
    transfer_enabled: site.transfer_enabled,
    transfer_discount: site.transfer_discount,
    wholesale_enabled: site.wholesale_enabled,
    wholesale_discount: site.wholesale_discount,
    wholesale_min_qty: site.wholesale_min_qty,
    msi_enabled_months: site.msi_enabled_months,
    enabled_payment_methods: site.enabled_payment_methods,
    layaway_enabled: site.layaway_enabled,
    layaway_info_text: site.layaway_info_text,
  };

  const config: PricingConfig = {
    ...baseConfig,
    commission_absorption_policies: normalizeCommissionAbsorptionPolicies(
      raw?.["commission_absorption_policies"],
      baseConfig,
    ),
  };

  const rateVal = raw?.["usd_exchange_rate"];
  const rate = rateVal != null && Number.isFinite(Number(rateVal)) ? Number(rateVal) : null;
  const updatedAt =
    typeof raw?.["usd_exchange_rate_updated_at"] === "string"
      ? raw["usd_exchange_rate_updated_at"]
      : null;

  return {
    config,
    exchangeRate: { rate, updatedAt },
    configState: pricingSnap.exists() ? "valid" : "missing",
  };
}

export async function getPricingAdmin(): Promise<PricingAdminData> {
  await assertFirebaseAdmin();

  const [{ config, exchangeRate, configState }, marginsSnap, catsSnap, costsSnap] =
    await Promise.all([
      loadPricingConfigDoc(),
      getDocs(query(collection(db, "pricing_margins"), limit(200))).catch((error) =>
        handleFirestoreError(error, OperationType.LIST, "pricing_margins"),
      ),
      getDocs(query(collection(db, "categories"), limit(300))).catch((error) =>
        handleFirestoreError(error, OperationType.LIST, "categories"),
      ),
      getDocs(query(collection(db, "product_pricing"), limit(500))).catch((error) =>
        handleFirestoreError(error, OperationType.LIST, "product_pricing"),
      ),
    ]);

  const margins: PricingMarginRecord[] = marginsSnap.docs
    .map((d) => {
      const r = d.data();
      return {
        id: d.id,
        name: String(r["name"] ?? ""),
        margin: Number(r["margin"] ?? 0),
        wholesale_margin:
          r["wholesale_margin"] == null ? null : Number(r["wholesale_margin"]),
        sort_order: Number(r["sort_order"] ?? 0),
      };
    })
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "es"));

  const categoryMargins: Record<string, string | null> = {};
  const categoryNames: Record<string, string> = {};
  const categoryParents: Record<string, string | null> = {};

  for (const d of catsSnap.docs) {
    const r = d.data();
    categoryMargins[d.id] =
      typeof r["pricing_margin_id"] === "string" ? r["pricing_margin_id"] : null;
    categoryNames[d.id] = String(r["name"] ?? "");
    categoryParents[d.id] = typeof r["parent_id"] === "string" ? r["parent_id"] : null;
  }

  const costs: Record<string, ProductCostRecord> = {};
  for (const d of costsSnap.docs) {
    const r = d.data();
    costs[d.id] = {
      product_id: d.id,
      cost_price: r["cost_price"] == null ? null : Number(r["cost_price"]),
      target_margin: r["target_margin"] == null ? null : Number(r["target_margin"]),
      cost_currency: r["cost_currency"] === "USD" ? "USD" : "MXN",
      cost_amount: r["cost_amount"] == null ? null : Number(r["cost_amount"]),
      exchange_rate: r["exchange_rate"] == null ? null : Number(r["exchange_rate"]),
      add_iva: Boolean(r["add_iva"]),
      margin_manual: Boolean(r["margin_manual"]),
      price_manual: Boolean(r["price_manual"]),
      supplier_url: typeof r["supplier_url"] === "string" ? r["supplier_url"] : null,
      updated_at: nullableTsToIso(r["updated_at"]),
    };
  }

  return {
    exchangeRate,
    config,
    configState,
    margins,
    categoryMargins,
    categoryNames,
    categoryParents,
    costs,
  };
}

const pct = z.number().min(0).max(95);
const feePct = z.number().min(0).max(50);

export async function saveDailyExchangeRate({
  data,
}: {
  data: unknown;
}): Promise<{ updated: number }> {
  await assertFirebaseAdmin();
  const parsed = dailyExchangeRateSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Tipo de cambio inválido");
  }
  const rate = parsed.data.rate;
  const nowIso = new Date().toISOString();

  const [{ config }, costsSnap, productsSnap, catsSnap, marginsSnap] = await Promise.all([
    loadPricingConfigDoc(),
    getDocs(query(collection(db, "product_pricing"), limit(500))),
    getDocs(query(collection(db, "products"), limit(500))),
    getDocs(query(collection(db, "categories"), limit(300))),
    getDocs(query(collection(db, "pricing_margins"), limit(200))),
  ]);

  const settingsRef = doc(db, "pricing_settings", "main");
  const existingSettingsSnap = await getDoc(settingsRef);
  const existingSettings = existingSettingsSnap.exists() ? existingSettingsSnap.data() : {};

  const categories: PricingCategoryRecord[] = catsSnap.docs.map((d) => {
    const r = d.data();
    return {
      id: d.id,
      name: String(r["name"] ?? ""),
      parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
      pricing_margin_id:
        typeof r["pricing_margin_id"] === "string" ? r["pricing_margin_id"] : null,
    };
  });
  const margins: PricingMarginRecord[] = marginsSnap.docs.map((d) => {
    const r = d.data();
    return {
      id: d.id,
      name: String(r["name"] ?? ""),
      margin: Number(r["margin"] ?? 0),
      wholesale_margin:
        r["wholesale_margin"] == null ? null : Number(r["wholesale_margin"]),
      sort_order: Number(r["sort_order"] ?? 0),
    };
  });
  const productById = new Map(productsSnap.docs.map((d) => [d.id, d.data()]));

  const batch = writeBatch(db);
  batch.set(settingsRef, {
    ...existingSettings,
    rounding: existingSettings["rounding"] ?? config.rounding,
    min_margin: existingSettings["min_margin"] ?? config.min_margin,
    usd_exchange_rate: rate,
    usd_exchange_rate_updated_at: nowIso,
    updated_at: serverTimestamp(),
  });

  let updated = 0;
  for (const costDoc of costsSnap.docs) {
    const c = costDoc.data();
    if (c["cost_currency"] !== "USD") continue;
    const costAmount = c["cost_amount"] == null ? null : Number(c["cost_amount"]);
    if (costAmount == null || !Number.isFinite(costAmount)) continue;

    const newCostMxn = costInMxn(costAmount, "USD", rate, Boolean(c["add_iva"]));
    batch.update(costDoc.ref, {
      cost_price: newCostMxn,
      exchange_rate: rate,
      updated_at: serverTimestamp(),
    });
    updated++;

    const prod = productById.get(costDoc.id);
    if (!prod || Boolean(c["price_manual"])) continue;

    if (hasZeroSupplierCost(newCostMxn)) {
      batch.update(doc(db, "products", costDoc.id), {
        price: 0,
        card_price: 0,
        wholesale_price: null,
        updated_at: serverTimestamp(),
      });
      continue;
    }

    const catMargin = resolveCategoryMargin(
      typeof prod["category_id"] === "string" ? prod["category_id"] : null,
      categories,
      margins,
    );
    const effectiveMargin =
      Boolean(c["margin_manual"]) && c["target_margin"] != null
        ? Number(c["target_margin"])
        : catMargin?.margin ?? null;

    if (effectiveMargin != null) {
      const nextPrice = suggestedPrice(newCostMxn, effectiveMargin, config.rounding);
      if (nextPrice > 0) {
        batch.update(doc(db, "products", costDoc.id), {
          price: nextPrice,
          card_price: nextPrice,
          updated_at: serverTimestamp(),
        });
      }
    }
  }

  try {
    await batch.commit();
    return { updated };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, "pricing_settings/main");
  }
}

const configSchema = z
  .object({
    rounding: z.enum(["none", "peso", "five", "ten", "99", "00"]),
    min_margin: pct,
    card_fee: feePct,
    payment_fee: feePct,
    payment_fixed_fee: paymentFixedFeeSchema.default(0),
    payment_fee_iva: feePct,
    msi_enabled: z.boolean(),
    msi_min_amount: z.number().finite().min(0).max(9_999_999.99),
    msi_rates: msiRatesSchema,
    payment_channel_rates: paymentChannelRatesSchema.default({}),
    commission_absorption_policies: commissionAbsorptionPoliciesSchema.optional(),
    financing_tariff_reference: z
      .string()
      .trim()
      .max(240)
      .nullable()
      .optional()
      .transform((v) => normalizeTariffReferenceForStorage(v)),
    financing_tariff_updated_at: z.string().datetime({ offset: true }).nullable().optional(),
    other_fee: feePct,
    green_threshold: pct,
    yellow_threshold: pct,
    wholesale_mode: z.enum(["discount", "margin"]),
    transfer_enabled: z.boolean(),
    transfer_discount: feePct,
    wholesale_enabled: z.boolean(),
    wholesale_discount: z.number().min(0).max(80),
    wholesale_min_qty: z.number().int().min(1).max(9999),
    msi_enabled_months: z
      .array(
        z
          .number()
          .int()
          .refine((v) => (FINANCING_MSI_MONTHS as readonly number[]).includes(v)),
      )
      .default([...FINANCING_MSI_MONTHS]),
    enabled_payment_methods: z
      .array(z.enum(PUBLIC_PAYMENT_METHODS))
      .min(1, "Debe mantenerse habilitada al menos una forma de pago.")
      .default([...DEFAULT_ENABLED_PAYMENT_METHODS]),
    layaway_enabled: z.boolean().default(DEFAULT_LAYAWAY_ENABLED),
    layaway_info_text: z
      .string()
      .trim()
      .min(10, "El texto informativo de apartado debe tener al menos 10 caracteres.")
      .max(600, "El texto informativo de apartado no puede exceder 600 caracteres.")
      .default(DEFAULT_LAYAWAY_INFO_TEXT),
  })
  .refine((d) => d.green_threshold >= d.yellow_threshold, {
    message: "El umbral verde debe ser mayor o igual al umbral amarillo.",
  })
  .superRefine((d, ctx) => {
    for (const message of validateCommissionTotals(d)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
    for (const message of validateCommissionAbsorptionPolicies(
      d.commission_absorption_policies,
    )) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
  });

export async function savePricingConfig({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true; pendingMigrationNotice?: string }> {
  await assertFirebaseAdmin();
  const parsedRes = configSchema.safeParse(data);
  if (!parsedRes.success) {
    throw new Error(parsedRes.error.issues[0]?.message ?? "Configuración de precios inválida.");
  }
  const parsed = parsedRes.data;
  const {
    transfer_enabled: _transferEnabled,
    transfer_discount,
    wholesale_enabled,
    wholesale_discount,
    wholesale_min_qty,
    msi_enabled_months,
    enabled_payment_methods,
    layaway_enabled,
    layaway_info_text,
    commission_absorption_policies,
    ...priv
  } = parsed;

  const normalizedAbsorption = commission_absorption_policies
    ? normalizeCommissionAbsorptionPolicies(commission_absorption_policies, {
        ...priv,
        msi_enabled_months: normalizeMsiEnabledMonths(msi_enabled_months),
      })
    : undefined;

  const [existingPricingSnap, currentSite] = await Promise.all([
    getDoc(doc(db, "pricing_settings", "main")),
    getSiteSettings(),
  ]);
  const existingPricing = existingPricingSnap.exists() ? existingPricingSnap.data() : {};

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, "pricing_settings", "main"), {
      ...(existingPricing["usd_exchange_rate"] != null
        ? { usd_exchange_rate: existingPricing["usd_exchange_rate"] }
        : {}),
      ...(existingPricing["usd_exchange_rate_updated_at"] != null
        ? { usd_exchange_rate_updated_at: existingPricing["usd_exchange_rate_updated_at"] }
        : {}),
      ...priv,
      financing_tariff_updated_at: priv.financing_tariff_updated_at ?? new Date().toISOString(),
      ...(normalizedAbsorption !== undefined
        ? { commission_absorption_policies: normalizedAbsorption }
        : {}),
      updated_at: serverTimestamp(),
    });

    batch.set(doc(db, "site_settings", "main"), {
      ...currentSite,
      transfer_enabled: false,
      transfer_discount,
      wholesale_enabled,
      wholesale_discount,
      wholesale_min_qty,
      msi_enabled_months: normalizeMsiEnabledMonths(msi_enabled_months),
      enabled_payment_methods: normalizeEnabledPaymentMethods(enabled_payment_methods),
      layaway_enabled,
      layaway_info_text,
      updated_at: serverTimestamp(),
    });
    await batch.commit();
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, "pricing_settings/main");
  }
}

const profitabilityInputSchema = z.object({
  salePrice: z.number().finite().min(0).max(9_999_999.99),
  commercialCost: z.number().finite().min(0).max(9_999_999.99),
  productCostIncludesIva: z.boolean().default(true),
  discountAmount: z.number().finite().min(0).max(9_999_999.99).default(0),
  shippingChargedToCustomer: z.number().finite().min(0).max(999_999.99).default(0),
  shippingAbsorbedCost: z.number().finite().min(0).max(999_999.99).default(0),
  targetProfitMxn: z.number().finite().min(0).max(9_999_999.99).nullable().optional(),
  targetMarginPct: z.number().finite().min(0).max(95).nullable().optional(),
  paymentChannel: z.enum(PAYMENT_COMMISSION_CHANNELS).nullable().optional(),
  absorptionMode: z
    .enum(["configured", ...COMMISSION_ABSORPTION_MODES])
    .default("configured"),
  customerSharePct: z.number().finite().min(0).max(100).nullable().optional(),
  includeSplitModalities: z.boolean().default(true),
});

export async function simulateProfitability({
  data,
}: {
  data: unknown;
}): Promise<ProfitabilitySimulationResult> {
  await assertFirebaseAdmin();
  const parsed = profitabilityInputSchema.parse(data);
  const { config: cfg } = await loadPricingConfigDoc();
  return calculateProfitabilitySimulation({
    salePrice: parsed.salePrice,
    commercialCost: parsed.commercialCost,
    productCostIncludesIva: parsed.productCostIncludesIva,
    discountAmount: parsed.discountAmount,
    shippingChargedToCustomer: parsed.shippingChargedToCustomer,
    shippingAbsorbedCost: parsed.shippingAbsorbedCost,
    targetProfitMxn: parsed.targetProfitMxn ?? null,
    targetMarginPct: parsed.targetMarginPct ?? null,
    lowMarginThresholdPct: cfg.min_margin,
    paymentChannel: parsed.paymentChannel ?? null,
    includeSplitModalities: parsed.includeSplitModalities,
    absorptionSimulation: {
      mode: parsed.absorptionMode,
      customerSharePct: parsed.customerSharePct ?? null,
    },
    config: {
      payment_fee: cfg.payment_fee,
      payment_fixed_fee: cfg.payment_fixed_fee ?? 0,
      payment_fee_iva: cfg.payment_fee_iva,
      msi_enabled: cfg.msi_enabled,
      msi_min_amount: cfg.msi_min_amount,
      msi_rates: cfg.msi_rates,
      msi_enabled_months: normalizeMsiEnabledMonths(cfg.msi_enabled_months),
      payment_channel_rates: cfg.payment_channel_rates ?? {},
      commission_absorption_policies: cfg.commission_absorption_policies,
      financing_tariff_reference: cfg.financing_tariff_reference ?? null,
      financing_tariff_updated_at: cfg.financing_tariff_updated_at ?? null,
    },
  });
}

const marginSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  margin: pct,
  wholesale_margin: pct.nullable(),
  sort_order: z.number().int().min(0).max(999),
});

export async function saveMargin({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = marginSchema.parse(data);
  const { id: existingId, ...values } = parsed;
  const id = existingId ?? crypto.randomUUID();
  const path = `pricing_margins/${id}`;
  const ref = doc(db, "pricing_margins", id);
  try {
    if (existingId) {
      await updateDoc(ref, {
        ...values,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id,
        ...values,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteMargin({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = z.object({ id: z.string().uuid() }).parse(data);
  const path = `pricing_margins/${id}`;
  try {
    await deleteDoc(doc(db, "pricing_margins", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function setCategoryMargin({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = z
    .object({
      category_id: z.string().uuid(),
      pricing_margin_id: z.string().uuid().nullable(),
    })
    .parse(data);
  const path = `categories/${parsed.category_id}`;
  try {
    await updateDoc(doc(db, "categories", parsed.category_id), {
      pricing_margin_id: parsed.pricing_margin_id,
      updated_at: serverTimestamp(),
    });
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

const saveProductPricingSchema = z.object({
  product_id: z.string().uuid(),
  cost_price: z.number().finite().min(0).max(9_999_999).nullable().optional(),
  public_price: z.number().finite().min(0).max(9_999_999).optional(),
  target_margin: pct.nullable().optional(),
  wholesale_margin: pct.nullable().optional(),
  cost_currency: z.enum(["MXN", "USD"]).optional(),
  cost_amount: z.number().finite().min(0).max(9_999_999).nullable().optional(),
  exchange_rate: z.number().finite().min(0).max(1000).nullable().optional(),
  add_iva: z.boolean().optional(),
  margin_manual: z.boolean().optional(),
  price_manual: z.boolean().optional(),
  supplier_url: z.preprocess(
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

export async function saveProductPricing({ data }: { data: unknown }) {
  await assertFirebaseAdmin();
  const parsed = saveProductPricingSchema.parse(data);
  const pricingRef = doc(db, "product_pricing", parsed.product_id);
  const prodRef = doc(db, "products", parsed.product_id);
  const path = `product_pricing/${parsed.product_id}`;

  const [{ config, exchangeRate }, existingPricingSnap, prodSnap, catsSnap, marginsSnap] =
    await Promise.all([
      loadPricingConfigDoc(),
      getDoc(pricingRef),
      getDoc(prodRef),
      getDocs(query(collection(db, "categories"), limit(300))),
      getDocs(query(collection(db, "pricing_margins"), limit(200))),
    ]);

  if (!prodSnap.exists()) {
    throw new Error("El producto no existe.");
  }

  const prev = existingPricingSnap.exists() ? existingPricingSnap.data() : null;
  const prod = prodSnap.data();

  const currency: "MXN" | "USD" =
    parsed.cost_currency ?? (prev?.["cost_currency"] === "USD" ? "USD" : "MXN");
  const addIva = parsed.add_iva ?? Boolean(prev?.["add_iva"]);
  const rate =
    currency === "USD"
      ? (parsed.exchange_rate ??
        (prev?.["exchange_rate"] != null ? Number(prev["exchange_rate"]) : null) ??
        exchangeRate.rate ??
        1)
      : null;

  let costAmount: number | null;
  let costPrice: number | null;

  if (parsed.clear_cost) {
    costAmount = null;
    costPrice = null;
  } else {
    const rawAmount =
      parsed.cost_amount !== undefined
        ? parsed.cost_amount
        : parsed.cost_price !== undefined
          ? parsed.cost_price
          : prev?.["cost_amount"] != null
            ? Number(prev["cost_amount"])
            : prev?.["cost_price"] != null
              ? Number(prev["cost_price"])
              : null;
    costAmount = rawAmount;
    costPrice =
      rawAmount != null ? costInMxn(rawAmount, currency, rate ?? 1, addIva) : null;
  }

  const marginManual = parsed.margin_manual ?? Boolean(prev?.["margin_manual"]);
  const priceManual = parsed.price_manual ?? Boolean(prev?.["price_manual"]);
  const targetMargin = marginManual
    ? (parsed.target_margin ??
      (prev?.["target_margin"] != null ? Number(prev["target_margin"]) : null))
    : null;
  const wholesaleMargin =
    parsed.wholesale_margin !== undefined
      ? parsed.wholesale_margin
      : prev?.["wholesale_margin"] != null
        ? Number(prev["wholesale_margin"])
        : null;
  const supplierUrl =
    parsed.supplier_url !== undefined
      ? parsed.supplier_url
      : typeof prev?.["supplier_url"] === "string"
        ? prev["supplier_url"]
        : null;

  const categories: PricingCategoryRecord[] = catsSnap.docs.map((d) => {
    const r = d.data();
    return {
      id: d.id,
      name: String(r["name"] ?? ""),
      parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
      pricing_margin_id:
        typeof r["pricing_margin_id"] === "string" ? r["pricing_margin_id"] : null,
    };
  });
  const margins: PricingMarginRecord[] = marginsSnap.docs.map((d) => {
    const r = d.data();
    return {
      id: d.id,
      name: String(r["name"] ?? ""),
      margin: Number(r["margin"] ?? 0),
      wholesale_margin:
        r["wholesale_margin"] == null ? null : Number(r["wholesale_margin"]),
      sort_order: Number(r["sort_order"] ?? 0),
    };
  });

  const catMargin = resolveCategoryMargin(
    typeof prod["category_id"] === "string" ? prod["category_id"] : null,
    categories,
    margins,
  );
  const effectiveMargin = targetMargin ?? catMargin?.margin ?? null;

  let nextPrice =
    parsed.public_price !== undefined ? parsed.public_price : Number(prod["price"] ?? 0);

  if (costPrice !== null && hasZeroSupplierCost(costPrice)) {
    nextPrice = 0;
  } else if (!priceManual && costPrice !== null && costPrice > 0 && effectiveMargin !== null) {
    nextPrice = suggestedPrice(costPrice, effectiveMargin, config.rounding);
  }

  let wholesale: number | null = null;
  if (config.wholesale_enabled && nextPrice > 0) {
    if (config.wholesale_mode === "margin" && costPrice && costPrice > 0) {
      const wm = wholesaleMargin ?? catMargin?.wholesale ?? null;
      if (wm != null) wholesale = suggestedPrice(costPrice, wm, config.rounding);
    } else {
      wholesale = discounted(nextPrice, config.wholesale_discount);
    }
  }

  try {
    const batch = writeBatch(db);
    if (existingPricingSnap.exists()) {
      batch.update(pricingRef, {
        cost_price: costPrice,
        cost_currency: currency,
        cost_amount: costAmount,
        exchange_rate: rate,
        add_iva: addIva,
        target_margin: targetMargin,
        wholesale_margin: wholesaleMargin,
        margin_manual: marginManual,
        price_manual: priceManual,
        supplier_url: supplierUrl,
        updated_at: serverTimestamp(),
      });
    } else {
      batch.set(pricingRef, {
        product_id: parsed.product_id,
        cost_price: costPrice,
        cost_currency: currency,
        cost_amount: costAmount,
        exchange_rate: rate,
        add_iva: addIva,
        target_margin: targetMargin,
        wholesale_margin: wholesaleMargin,
        margin_manual: marginManual,
        price_manual: priceManual,
        supplier_url: supplierUrl,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }

    batch.update(prodRef, {
      price: nextPrice,
      transfer_price: null,
      card_price: nextPrice,
      wholesale_price: wholesale,
      updated_at: serverTimestamp(),
    });

    await batch.commit();
    return {
      ok: true,
      price: nextPrice,
      cost_price: costPrice,
      wholesale_price: wholesale,
      updated_at: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function bulkReprice({ data }: { data: { apply: boolean } }) {
  await assertFirebaseAdmin();
  const parsed = z.object({ apply: z.boolean() }).parse(data);
  const [{ config, exchangeRate }, costsSnap, productsSnap, catsSnap, marginsSnap] =
    await Promise.all([
      loadPricingConfigDoc(),
      getDocs(query(collection(db, "product_pricing"), limit(500))),
      getDocs(query(collection(db, "products"), limit(500))),
      getDocs(query(collection(db, "categories"), limit(300))),
      getDocs(query(collection(db, "pricing_margins"), limit(200))),
    ]);

  const changes = computeBulkRepriceChanges({
    costs: costsSnap.docs.map((d) => {
      const c = d.data();
      return {
        product_id: d.id,
        cost_price: c["cost_price"] == null ? null : Number(c["cost_price"]),
        cost_currency: (c["cost_currency"] === "USD" ? "USD" : "MXN") as "MXN" | "USD",
        cost_amount: c["cost_amount"] == null ? null : Number(c["cost_amount"]),
        exchange_rate: c["exchange_rate"] == null ? null : Number(c["exchange_rate"]),
        add_iva: Boolean(c["add_iva"]),
        target_margin: c["target_margin"] == null ? null : Number(c["target_margin"]),
        margin_manual: Boolean(c["margin_manual"]),
        price_manual: Boolean(c["price_manual"]),
      };
    }),
    products: productsSnap.docs.map((d) => {
      const p = d.data();
      return {
        id: d.id,
        name: String(p["name"] ?? ""),
        price: Number(p["price"] ?? 0),
        category_id: String(p["category_id"] ?? ""),
      };
    }),
    categories: catsSnap.docs.map((d) => {
      const r = d.data();
      return {
        id: d.id,
        name: String(r["name"] ?? ""),
        parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
        pricing_margin_id:
          typeof r["pricing_margin_id"] === "string" ? r["pricing_margin_id"] : null,
      };
    }),
    margins: marginsSnap.docs.map((d) => {
      const m = d.data();
      return {
        id: d.id,
        name: String(m["name"] ?? ""),
        margin: Number(m["margin"] ?? 0),
        wholesale_margin:
          m["wholesale_margin"] == null ? null : Number(m["wholesale_margin"]),
      };
    }),
    rounding: config.rounding,
    dailyExchangeRate: exchangeRate.rate,
  });

  if (parsed.apply && changes.length > 0) {
    const batch = writeBatch(db);
    for (const ch of changes) {
      batch.update(doc(db, "products", ch.id), {
        price: ch.to,
        card_price: ch.to,
        updated_at: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, "products");
    }
  }

  return { changes, applied: parsed.apply };
}
