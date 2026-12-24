import firebaseConfig from "../../firebase-applet-config.json";

type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

type FirestoreRestDocument = {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
};

type FirestoreRunQueryRow = {
  document?: FirestoreRestDocument;
};

export type ServerCategoryDoc = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  parent_id: string | null;
};

export type ServerBrandDoc = {
  id: string;
  name: string;
  slug: string;
};

export type ServerRawProductDoc = Record<string, unknown> & {
  id: string;
  created_at_iso: string;
  updated_at_iso: string | null;
};

export type ServerSitemapProductDoc = {
  id: string;
  slug: string;
  is_active: boolean;
  created_at_iso: string | null;
  updated_at_iso: string | null;
};

const FIRESTORE_REST_TIMEOUT_MS = 6_000;
const MAX_DECODE_DEPTH = 12;
const SITEMAP_PAGE_SIZE = 500;
const SITEMAP_MAX_PRODUCTS = 50_000;

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const CATEGORY_SELECT_FIELDS = ["slug", "name", "description", "parent_id"] as const;
const BRAND_SELECT_FIELDS = ["slug", "name"] as const;
const SITEMAP_PRODUCT_SELECT_FIELDS = ["slug", "is_active", "created_at", "updated_at"] as const;

/** Lista blanca explícita de campos públicos permitidos en documentos de `products`. */
export const PUBLIC_PRODUCT_FIELD_ALLOWLIST = [
  "slug",
  "name",
  "sku",
  "price",
  "old_price",
  "stock",
  "inventory_mode",
  "rating",
  "badge",
  "description",
  "processor",
  "ram",
  "storage",
  "motherboard",
  "pc_case",
  "power_supply",
  "graphics_card",
  "operating_system",
  "warranty",
  "extras",
  "image_url",
  "gallery",
  "video_url",
  "specs",
  "is_featured",
  "is_offer",
  "free_shipping",
  "is_active",
  "category_id",
  "brand_id",
  "created_at",
  "updated_at",
] as const;

function buildFieldProjection(fields: readonly string[]) {
  return {
    fields: fields.map((fieldPath) => ({ fieldPath })),
  };
}

function getValidatedPublicFirebaseConfig(): {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
} {
  const projectId =
    typeof firebaseConfig.projectId === "string" ? firebaseConfig.projectId.trim() : "";
  const firestoreDatabaseId =
    typeof firebaseConfig.firestoreDatabaseId === "string"
      ? firebaseConfig.firestoreDatabaseId.trim()
      : "";
  const apiKey = typeof firebaseConfig.apiKey === "string" ? firebaseConfig.apiKey.trim() : "";

  if (!projectId || !firestoreDatabaseId || !apiKey) {
    throw new Error("Firestore public configuration is incomplete");
  }
  return { projectId, firestoreDatabaseId, apiKey };
}

function getFirestoreDocumentsBaseUrl(projectId: string, firestoreDatabaseId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
}

/**
 * Decodifica un valor de Firestore REST con límite defensivo de recursión
 * y protección frente a claves peligrosas (`__proto__`, `constructor`, `prototype`).
 */
export function decodeFirestoreValue(value: FirestoreRestValue | undefined, depth = 0): unknown {
  if (depth > MAX_DECODE_DEPTH) return null;
  if (!value || typeof value !== "object") return null;
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) {
    const parsed = Number(value.integerValue);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if ("doubleValue" in value) {
    return Number.isFinite(value.doubleValue) ? value.doubleValue : 0;
  }
  if ("timestampValue" in value) return value.timestampValue;
  if ("stringValue" in value) return value.stringValue;
  if ("arrayValue" in value) {
    const items = Array.isArray(value.arrayValue?.values) ? value.arrayValue.values : [];
    return items.map((item) => decodeFirestoreValue(item, depth + 1));
  }
  if ("mapValue" in value) {
    const out = Object.create(null) as Record<string, unknown>;
    for (const [key, nested] of Object.entries(value.mapValue?.fields ?? {})) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
      out[key] = decodeFirestoreValue(nested, depth + 1);
    }
    return { ...out };
  }
  return null;
}

function decodeFirestoreFields(
  fields: Record<string, FirestoreRestValue> | undefined,
): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    out[key] = decodeFirestoreValue(value, 0);
  }
  return out;
}

function extractDocumentId(name: string | undefined): string {
  if (typeof name !== "string" || !name) return "";
  return name.split("/").pop() ?? "";
}

function resolveOptionalTimestamp(rawField: unknown, fallback: string | undefined): string | null {
  if (typeof rawField === "string" && rawField.trim()) {
    return rawField.trim();
  }
  if (typeof fallback === "string" && fallback.trim()) {
    return fallback.trim();
  }
  return null;
}

async function runPublicFirestoreQuery(
  structuredQuery: Record<string, unknown>,
): Promise<FirestoreRestDocument[]> {
  const { projectId, firestoreDatabaseId, apiKey } = getValidatedPublicFirebaseConfig();
  const url = `${getFirestoreDocumentsBaseUrl(projectId, firestoreDatabaseId)}:runQuery`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({ structuredQuery }),
    signal: AbortSignal.timeout(FIRESTORE_REST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Firestore public REST query failed (${res.status})`);
  }
  const rows = (await res.json()) as FirestoreRunQueryRow[];
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => (row.document ? [row.document] : []));
}

/** Lee categorías públicas desde Firestore REST en contexto SSR/servidor (respeta firestore.rules). */
export async function fetchPublicCategoriesServer(): Promise<ServerCategoryDoc[]> {
  const docs = await runPublicFirestoreQuery({
    from: [{ collectionId: "categories" }],
    select: buildFieldProjection(CATEGORY_SELECT_FIELDS),
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    limit: 300,
  });
  return docs.map((doc) => {
    const r = decodeFirestoreFields(doc.fields);
    return {
      id: extractDocumentId(doc.name),
      slug: typeof r["slug"] === "string" ? r["slug"] : "",
      name: typeof r["name"] === "string" ? r["name"] : "",
      description: typeof r["description"] === "string" ? r["description"] : null,
      parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
    };
  });
}

/** Lee marcas públicas desde Firestore REST en contexto SSR/servidor (respeta firestore.rules). */
export async function fetchPublicBrandsServer(): Promise<ServerBrandDoc[]> {
  const docs = await runPublicFirestoreQuery({
    from: [{ collectionId: "brands" }],
    select: buildFieldProjection(BRAND_SELECT_FIELDS),
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    limit: 300,
  });
  return docs
    .map((doc) => {
      const r = decodeFirestoreFields(doc.fields);
      return {
        id: extractDocumentId(doc.name),
        slug: typeof r["slug"] === "string" ? r["slug"] : "",
        name: typeof r["name"] === "string" ? r["name"] : "",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
}

/** Construye un documento de producto copiando únicamente la lista blanca pública explícita. */
export function pickPublicProductDoc(doc: FirestoreRestDocument): ServerRawProductDoc {
  const decoded = decodeFirestoreFields(doc.fields);
  const safeFields = Object.create(null) as Record<string, unknown>;
  for (const fieldName of PUBLIC_PRODUCT_FIELD_ALLOWLIST) {
    if (fieldName in decoded) {
      safeFields[fieldName] = decoded[fieldName];
    }
  }

  const createdIso = resolveOptionalTimestamp(decoded["created_at"], doc.createTime) ?? "";
  const updatedIso = resolveOptionalTimestamp(decoded["updated_at"], doc.updateTime);

  return {
    ...safeFields,
    id: extractDocumentId(doc.name),
    created_at_iso: createdIso,
    updated_at_iso: updatedIso,
  };
}

/** Valida y acota límites numéricos para consultas paginadas/limitadas. */
export function clampServerLimit(maxDocs: number, fallback = 500, maxAllowed = 1000): number {
  if (typeof maxDocs !== "number" || !Number.isFinite(maxDocs)) {
    return fallback;
  }
  return Math.max(1, Math.min(maxAllowed, Math.floor(maxDocs)));
}

/** Lee productos activos públicos (`is_active == true`) desde Firestore REST en servidor. */
export async function fetchActiveProductsServer(maxDocs = 500): Promise<ServerRawProductDoc[]> {
  const safeLimit = clampServerLimit(maxDocs, 500, 1000);
  const docs = await runPublicFirestoreQuery({
    from: [{ collectionId: "products" }],
    select: buildFieldProjection(PUBLIC_PRODUCT_FIELD_ALLOWLIST),
    where: {
      fieldFilter: {
        field: { fieldPath: "is_active" },
        op: "EQUAL",
        value: { booleanValue: true },
      },
    },
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    limit: safeLimit,
  });
  return docs.map(pickPublicProductDoc);
}

/**
 * Lee todos los productos activos públicos para `/sitemap.xml` usando proyección mínima
 * y paginación real por cursor (`__name__`), evitando truncamiento a 1,000 documentos.
 */
export async function fetchActiveProductSitemapEntriesServer(
  pageSize = SITEMAP_PAGE_SIZE,
  maxTotal = SITEMAP_MAX_PRODUCTS,
): Promise<ServerSitemapProductDoc[]> {
  const safePageSize = clampServerLimit(pageSize, SITEMAP_PAGE_SIZE, 1000);
  const safeMaxTotal = clampServerLimit(maxTotal, SITEMAP_MAX_PRODUCTS, SITEMAP_MAX_PRODUCTS);

  const results: ServerSitemapProductDoc[] = [];
  let lastDocumentName: string | null = null;

  while (results.length < safeMaxTotal) {
    const remaining = safeMaxTotal - results.length;
    const batchLimit = Math.min(safePageSize, remaining);
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: "products" }],
      select: buildFieldProjection(SITEMAP_PRODUCT_SELECT_FIELDS),
      where: {
        fieldFilter: {
          field: { fieldPath: "is_active" },
          op: "EQUAL",
          value: { booleanValue: true },
        },
      },
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      limit: batchLimit,
    };

    if (lastDocumentName) {
      structuredQuery["startAt"] = {
        values: [{ referenceValue: lastDocumentName }],
        before: false,
      };
    }

    const docs = await runPublicFirestoreQuery(structuredQuery);
    if (docs.length === 0) break;

    for (const doc of docs) {
      const decoded = decodeFirestoreFields(doc.fields);
      const slug = typeof decoded["slug"] === "string" ? decoded["slug"].trim() : "";
      const isActive = decoded["is_active"] === true;
      results.push({
        id: extractDocumentId(doc.name),
        slug,
        is_active: isActive,
        created_at_iso: resolveOptionalTimestamp(decoded["created_at"], doc.createTime),
        updated_at_iso: resolveOptionalTimestamp(decoded["updated_at"], doc.updateTime),
      });
    }

    const tailName = docs[docs.length - 1]?.name ?? null;
    if (!tailName || tailName === lastDocumentName || docs.length < batchLimit) {
      break;
    }
    lastDocumentName = tailName;
  }

  return results;
}

/** Lee un producto activo puntual por slug desde Firestore REST en servidor. */
export async function fetchActiveProductBySlugServer(
  slug: string,
): Promise<ServerRawProductDoc | null> {
  const cleanSlug = slug.trim();
  if (!cleanSlug || cleanSlug.length > 160) return null;
  const docs = await runPublicFirestoreQuery({
    from: [{ collectionId: "products" }],
    select: buildFieldProjection(PUBLIC_PRODUCT_FIELD_ALLOWLIST),
    where: {
      compositeFilter: {
        op: "AND",
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: "is_active" },
              op: "EQUAL",
              value: { booleanValue: true },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: "slug" },
              op: "EQUAL",
              value: { stringValue: cleanSlug },
            },
          },
        ],
      },
    },
    limit: 1,
  });
  const first = docs[0];
  return first ? pickPublicProductDoc(first) : null;
}

/** Resuelve un slug histórico a la dirección vigente de un producto activo. */
export async function fetchActiveProductSlugRedirectServer(slug: string): Promise<string | null> {
  const cleanSlug = slug.trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleanSlug) || cleanSlug.length > 120) return null;
  const { projectId, firestoreDatabaseId, apiKey } = getValidatedPublicFirebaseConfig();
  const base = getFirestoreDocumentsBaseUrl(projectId, firestoreDatabaseId);
  const headers = { "x-goog-api-key": apiKey };
  const redirectResponse = await fetch(
    `${base}/product_slug_redirects/${encodeURIComponent(cleanSlug)}?mask.fieldPaths=product_id`,
    { headers, signal: AbortSignal.timeout(FIRESTORE_REST_TIMEOUT_MS) },
  );
  if (redirectResponse.status === 404) return null;
  if (!redirectResponse.ok) throw new Error(`Firestore slug redirect lookup failed (${redirectResponse.status})`);
  const redirectDoc = (await redirectResponse.json()) as FirestoreRestDocument;
  const productId = decodeFirestoreFields(redirectDoc.fields)["product_id"];
  if (typeof productId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(productId)) return null;

  const activeProducts = await runPublicFirestoreQuery({
    from: [{ collectionId: "products" }],
    select: buildFieldProjection(["id", "slug", "is_active"]),
    where: {
      compositeFilter: {
        op: "AND",
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: "id" },
              op: "EQUAL",
              value: { stringValue: productId },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: "is_active" },
              op: "EQUAL",
              value: { booleanValue: true },
            },
          },
        ],
      },
    },
    limit: 1,
  });
  if (activeProducts.length === 0) return null;
  const product = decodeFirestoreFields(activeProducts[0].fields);
  const currentSlug = product["slug"];
  return typeof currentSlug === "string" &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(currentSlug) && currentSlug !== cleanSlug
    ? currentSlug
    : null;
}
