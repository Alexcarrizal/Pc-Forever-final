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
} from "firebase/firestore";

import {
  archiveAssemblyQuoteInputSchema,
  deleteAssemblyQuoteInputSchema,
} from "@/lib/assembly-delete";
import {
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
      .sort((a, b) => a.name.localeCompare(b.name, "es"));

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
      };
    }

    const folio = generateQuoteFolio();
    await setDoc(ref, {
      id,
      folio,
      project_name: input.project_name,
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