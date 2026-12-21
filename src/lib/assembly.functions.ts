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
  where,
} from "firebase/firestore";

import { saveAdminProduct } from "@/lib/admin.functions";
import { slugifyProductName } from "@/lib/admin.shared";
import {
  archiveAssemblyQuoteInputSchema,
  deleteAssemblyQuoteInputSchema,
} from "@/lib/assembly-delete";
import {
  mapQuoteItemsToProductSpecs,
  publishQuoteInputSchema,
  quoteInputSchema,
  quoteSchema,
  sortQuotesByTotal,
  type AssemblyQuote,
} from "@/lib/assembly.shared";
import {
  assertFirebaseAdmin,
  db,
  handleFirestoreError,
  OperationType,
  tsToIso,
} from "@/lib/firebase";
import {
  assemblyComponentCost,
  assemblyTotals,
  DEFAULT_ROUNDING,
  type RoundingMode,
} from "@/lib/pricing";

export type AssemblyQuotesListResponse = {
  quotes: AssemblyQuote[];
  archiveSupported: boolean;
};

function generateQuoteFolio(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `ENS-${y}${m}${d}-${rand}`;
}

async function getLinkedOrdersByQuoteId(): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  const snap = await getDocs(query(collection(db, "order_admin_records"), limit(500)));
  const register = (quoteId: unknown, orderId: string) => {
    if (typeof quoteId !== "string" || !quoteId) return;
    const set = map.get(quoteId) ?? new Set<string>();
    set.add(orderId);
    map.set(quoteId, set);
  };

  for (const d of snap.docs) {
    const r = d.data();
    const orderId = d.id;
    const items = Array.isArray(r["order_items"]) ? r["order_items"] : [];
    for (const item of items) {
      if (item && typeof item === "object") {
        register((item as Record<string, unknown>)["assembly_quote_id"], orderId);
      }
    }
    const snaps = Array.isArray(r["assembly_snapshots"]) ? r["assembly_snapshots"] : [];
    for (const s of snaps) {
      if (s && typeof s === "object") {
        register((s as Record<string, unknown>)["assembly_quote_id"], orderId);
      }
    }
    const hist = Array.isArray(r["assembly_snapshot_history"])
      ? r["assembly_snapshot_history"]
      : [];
    for (const h of hist) {
      if (h && typeof h === "object") {
        register((h as Record<string, unknown>)["assembly_quote_id"], orderId);
      }
    }
  }
  return map;
}

export async function getAssemblyCatalog() {
  await assertFirebaseAdmin();
  try {
    const [productsSnap, costsSnap, categoriesSnap, settingsSnap] = await Promise.all([
      getDocs(query(collection(db, "products"), limit(500))),
      getDocs(query(collection(db, "product_pricing"), limit(500))),
      getDocs(query(collection(db, "categories"), limit(300))),
      getDoc(doc(db, "pricing_settings", "main")),
    ]);

    const settings = settingsSnap.exists() ? settingsSnap.data() : null;
    const dailyRate =
      settings?.["usd_exchange_rate"] == null ? null : Number(settings["usd_exchange_rate"]);
    const rounding = (settings?.["rounding"] ?? DEFAULT_ROUNDING) as RoundingMode;

    const costById = new Map(costsSnap.docs.map((d) => [d.id, d.data()]));

    const categories = categoriesSnap.docs
      .map((d) => ({ id: d.id, name: String(d.data()["name"] ?? "") }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));

    const products = productsSnap.docs
      .map((d) => {
        const p = d.data();
        const cost = costById.get(d.id);
        return {
          id: d.id,
          name: String(p["name"] ?? ""),
          sku: typeof p["sku"] === "string" ? p["sku"] : null,
          category_id: String(p["category_id"] ?? ""),
          image_url: typeof p["image_url"] === "string" ? p["image_url"] : null,
          is_active: Boolean(p["is_active"]),
          unit_cost: cost
            ? assemblyComponentCost(
                {
                  cost_price: cost["cost_price"] == null ? null : Number(cost["cost_price"]),
                  cost_amount:
                    cost["cost_amount"] == null ? null : Number(cost["cost_amount"]),
                  cost_currency: cost["cost_currency"] === "USD" ? "USD" : "MXN",
                  exchange_rate:
                    cost["exchange_rate"] == null ? null : Number(cost["exchange_rate"]),
                  add_iva: Boolean(cost["add_iva"]),
                },
                dailyRate,
              )
            : null,
        };
      })
      .sort((a, b) => {
        const costA = a.unit_cost ?? Number.POSITIVE_INFINITY;
        const costB = b.unit_cost ?? Number.POSITIVE_INFINITY;
        return costA - costB || a.name.localeCompare(b.name, "es");
      });

    return { rounding, categories, products };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "assembly_quotes");
  }
}

export async function listAssemblyQuotes(): Promise<AssemblyQuotesListResponse> {
  await assertFirebaseAdmin();
  const path = "assembly_quotes";
  try {
    const [quotesSnap, ordersByQuoteId] = await Promise.all([
      getDocs(query(collection(db, path), limit(300))),
      getLinkedOrdersByQuoteId(),
    ]);

    const quotes: AssemblyQuote[] = quotesSnap.docs.map((d) => {
      const row = d.data();
      const parsed = quoteSchema.parse({
        id: d.id,
        project_name: row["project_name"],
        category: typeof row["category"] === "string" ? row["category"] : "",
        customer_name: row["customer_name"],
        customer_contact: row["customer_contact"] ?? "",
        validity_days: Number(row["validity_days"] ?? 7),
        gain_percent: Number(row["gain_percent"] ?? 0),
        items: Array.isArray(row["items"]) ? row["items"] : [],
        notes: typeof row["notes"] === "string" ? row["notes"] : "",
      });
      return {
        ...parsed,
        id: d.id,
        folio: String(row["folio"] ?? ""),
        created_at: tsToIso(row["created_at"]),
        cost_total: Number(row["cost_total"] ?? 0),
        profit_total: Number(row["profit_total"] ?? 0),
        total: Number(row["total"] ?? 0),
        archived_at: typeof row["archived_at"] === "string" ? row["archived_at"] : null,
        archived_by: typeof row["archived_by"] === "string" ? row["archived_by"] : null,
        linked_orders_count: ordersByQuoteId.get(d.id)?.size ?? 0,
        published_product_id:
          typeof row["published_product_id"] === "string" ? row["published_product_id"] : null,
        published_product_slug:
          typeof row["published_product_slug"] === "string" ? row["published_product_slug"] : null,
      };
    });

    return {
      quotes: sortQuotesByTotal(quotes),
      archiveSupported: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAssemblyQuote({ data }: { data: unknown }): Promise<AssemblyQuote> {
  await assertFirebaseAdmin();
  const result = quoteInputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(result.error.issues[0]?.message ?? "Revisa los datos de la cotización");
  }
  const input = result.data;

  const settingsSnap = await getDoc(doc(db, "pricing_settings", "main"));
  const rounding = (
    settingsSnap.exists() ? (settingsSnap.data()["rounding"] ?? DEFAULT_ROUNDING) : DEFAULT_ROUNDING
  ) as RoundingMode;

  const totals = assemblyTotals(
    input.items.map((item) => ({ unit_cost: item.unit_cost, quantity: item.quantity })),
    input.gain_percent,
    rounding,
  );

  const id = input.id ?? crypto.randomUUID();
  const ref = doc(db, "assembly_quotes", id);
  const path = `assembly_quotes/${id}`;

  try {
    if (input.id) {
      const existingSnap = await getDoc(ref);
      if (!existingSnap.exists()) {
        throw new Error("La cotización no existe.");
      }
      const existing = existingSnap.data();
      if (typeof existing["archived_at"] === "string" && existing["archived_at"]) {
        throw new Error("No puedes editar una cotización archivada. Restáurala primero.");
      }
      await updateDoc(ref, {
        project_name: input.project_name,
        category: input.category || null,
        customer_name: input.customer_name,
        customer_contact: input.customer_contact,
        validity_days: input.validity_days,
        gain_percent: input.gain_percent,
        items: input.items,
        notes: input.notes,
        cost_total: totals.cost,
        profit_total: totals.gain,
        total: totals.total,
        updated_at: serverTimestamp(),
      });
      return {
        ...input,
        id,
        folio: String(existing["folio"] ?? ""),
        created_at: tsToIso(existing["created_at"]),
        cost_total: totals.cost,
        profit_total: totals.gain,
        total: totals.total,
        archived_at: null,
        archived_by: null,
        published_product_id:
          typeof existing["published_product_id"] === "string"
            ? existing["published_product_id"]
            : null,
        published_product_slug:
          typeof existing["published_product_slug"] === "string"
            ? existing["published_product_slug"]
            : null,
      };
    }

    const folio = generateQuoteFolio();
    await setDoc(ref, {
      id,
      folio,
      project_name: input.project_name,
      category: input.category || null,
      customer_name: input.customer_name,
      customer_contact: input.customer_contact,
      validity_days: input.validity_days,
      gain_percent: input.gain_percent,
      items: input.items,
      notes: input.notes,
      cost_total: totals.cost,
      profit_total: totals.gain,
      total: totals.total,
      archived_at: null,
      archived_by: null,
      published_product_id: null,
      published_product_slug: null,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    return {
      ...input,
      id,
      folio,
      created_at: new Date().toISOString(),
      cost_total: totals.cost,
      profit_total: totals.gain,
      total: totals.total,
      archived_at: null,
      archived_by: null,
      published_product_id: null,
      published_product_slug: null,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("archivada") || error.message.includes("no existe"))
    ) {
      throw error;
    }
    handleFirestoreError(error, input.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteAssemblyQuote({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = deleteAssemblyQuoteInputSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }
  const { id } = parsed.data;
  const linked = await getLinkedOrdersByQuoteId();
  const linkedCount = linked.get(id)?.size ?? 0;
  if (linkedCount > 0) {
    throw new Error(
      `No puedes eliminar esta cotización porque está vinculada a ${linkedCount} pedido(s). Archívala para conservar el historial.`,
    );
  }
  const path = `assembly_quotes/${id}`;
  try {
    await deleteDoc(doc(db, "assembly_quotes", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function archiveAssemblyQuote({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true; id: string; archived_at: string; archived_by: string | null }> {
  const admin = await assertFirebaseAdmin();
  const parsed = archiveAssemblyQuoteInputSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }
  const nowIso = new Date().toISOString();
  const path = `assembly_quotes/${parsed.data.id}`;
  try {
    await updateDoc(doc(db, "assembly_quotes", parsed.data.id), {
      archived_at: nowIso,
      archived_by: admin.uid,
      updated_at: serverTimestamp(),
    });
    return { ok: true, id: parsed.data.id, archived_at: nowIso, archived_by: admin.uid };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function restoreAssemblyQuote({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true; id: string }> {
  await assertFirebaseAdmin();
  const parsed = archiveAssemblyQuoteInputSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("El identificador de la cotización no es válido.");
  }
  const path = `assembly_quotes/${parsed.data.id}`;
  try {
    await updateDoc(doc(db, "assembly_quotes", parsed.data.id), {
      archived_at: null,
      archived_by: null,
      updated_at: serverTimestamp(),
    });
    return { ok: true, id: parsed.data.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function resolveUniqueProductSlug(
  baseName: string,
  preferredSlug: string | undefined,
  excludeProductId?: string,
): Promise<string> {
  const rawBase = slugifyProductName(preferredSlug?.trim() || baseName) || "ensamble-pc";
  const base = rawBase.slice(0, 110);
  let candidate = base;
  for (let suffix = 2; suffix <= 50; suffix++) {
    const snap = await getDocs(
      query(collection(db, "products"), where("slug", "==", candidate), limit(2)),
    );
    const conflict = snap.docs.find((d) => d.id !== excludeProductId);
    if (!conflict) return candidate;
    candidate = `${base.slice(0, 105)}-${suffix}`;
  }
  return `${base.slice(0, 95)}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Publica una cotización de ensamble como producto en venta en el catálogo público,
 * mapeando sus componentes a las especificaciones, guardando su costo en `product_pricing`
 * (privado) y vinculando la cotización al producto publicado.
 */
export async function publishAssemblyQuoteAsProduct({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true; productId: string; slug: string; updated: boolean }> {
  await assertFirebaseAdmin();
  const parsed = publishQuoteInputSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Revisa los datos para publicar en tienda.");
  }
  const input = parsed.data;

  const quoteRef = doc(db, "assembly_quotes", input.quote_id);
  const quoteSnap = await getDoc(quoteRef);
  if (!quoteSnap.exists()) {
    throw new Error("La cotización seleccionada ya no existe.");
  }
  const quoteRow = quoteSnap.data();
  if (typeof quoteRow["archived_at"] === "string" && quoteRow["archived_at"]) {
    throw new Error("Restaura esta cotización antes de publicarla en la tienda.");
  }

  const parsedQuote = quoteSchema.parse({
    id: quoteSnap.id,
    project_name: quoteRow["project_name"],
    category: typeof quoteRow["category"] === "string" ? quoteRow["category"] : "",
    customer_name: quoteRow["customer_name"],
    customer_contact: quoteRow["customer_contact"] ?? "",
    validity_days: Number(quoteRow["validity_days"] ?? 7),
    gain_percent: Number(quoteRow["gain_percent"] ?? 0),
    items: Array.isArray(quoteRow["items"]) ? quoteRow["items"] : [],
    notes: typeof quoteRow["notes"] === "string" ? quoteRow["notes"] : "",
  });

  const existingPublishedId =
    input.update_existing && typeof quoteRow["published_product_id"] === "string"
      ? quoteRow["published_product_id"]
      : undefined;

  let targetProductId: string | undefined;
  let existingProductSlug: string | undefined;
  if (existingPublishedId) {
    const existingProdSnap = await getDoc(doc(db, "products", existingPublishedId));
    if (existingProdSnap.exists()) {
      targetProductId = existingPublishedId;
      const existingData = existingProdSnap.data();
      if (typeof existingData["slug"] === "string" && existingData["slug"]) {
        existingProductSlug = existingData["slug"];
      }
    }
  }

  const slug = await resolveUniqueProductSlug(
    input.name,
    input.slug?.trim() || existingProductSlug,
    targetProductId,
  );

  const specs = mapQuoteItemsToProductSpecs(parsedQuote.items);
  const cleanDescription =
    input.description.trim() ||
    [
      "Equipo ensamblado a medida y probado antes de entrega.",
      specs.summaryText,
      parsedQuote.notes.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");

  const savedProduct = await saveAdminProduct({
    data: {
      ...(targetProductId ? { id: targetProductId } : {}),
      slug,
      name: input.name,
      sku: String(quoteRow["folio"] ?? "").slice(0, 60) || null,
      category_id: input.category_id,
      brand_id: null,
      price: input.price,
      old_price: null,
      stock: input.inventory_mode === "tracked" ? input.stock : 0,
      inventory_mode: input.inventory_mode,
      badge: input.badge || null,
      description: cleanDescription.slice(0, 20000),
      processor: specs.processor,
      ram: specs.ram,
      storage: specs.storage,
      motherboard: specs.motherboard,
      pc_case: specs.pc_case,
      power_supply: specs.power_supply,
      graphics_card: specs.graphics_card,
      operating_system: null,
      warranty: null,
      extras: specs.extras,
      image_url: input.image_url?.trim() || null,
      gallery: [],
      video_url: null,
      weight_kg: 8,
      length_cm: 50,
      width_cm: 30,
      height_cm: 50,
      specs: "",
      is_featured: input.is_featured,
      is_active: input.is_active,
      is_offer: input.is_offer,
      free_shipping: input.free_shipping,
    },
  });

  // Guarda el costo privado del ensamble en product_pricing (nunca en products)
  const quoteCostTotal = Number(quoteRow["cost_total"] ?? 0);
  const safeCost = Number.isFinite(quoteCostTotal) && quoteCostTotal >= 0 ? quoteCostTotal : 0;
  const rawMargin = Number(quoteRow["gain_percent"] ?? 0);
  const safeMargin =
    Number.isFinite(rawMargin) && rawMargin >= 0 && rawMargin <= 95 ? rawMargin : null;

  const pricingRef = doc(db, "product_pricing", savedProduct.id);
  const pricingPath = `product_pricing/${savedProduct.id}`;
  try {
    const existingPricingSnap = await getDoc(pricingRef);
    const pricingPayload = {
      cost_price: safeCost,
      cost_currency: "MXN" as const,
      cost_amount: safeCost,
      exchange_rate: null,
      add_iva: false,
      target_margin: safeMargin,
      wholesale_margin: null,
      margin_manual: true,
      price_manual: true,
      supplier_url: null,
    };
    if (existingPricingSnap.exists()) {
      await updateDoc(pricingRef, {
        ...pricingPayload,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(pricingRef, {
        product_id: savedProduct.id,
        ...pricingPayload,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, pricingPath);
  }

  const quotePath = `assembly_quotes/${input.quote_id}`;
  try {
    await updateDoc(quoteRef, {
      published_product_id: savedProduct.id,
      published_product_slug: slug,
      updated_at: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, quotePath);
  }

  return {
    ok: true,
    productId: savedProduct.id,
    slug,
    updated: Boolean(targetProductId),
  };
}