import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { ZodError, type z } from "zod";

import {
  bannerIdSchema,
  bannerSchema,
  brandSchema,
  categorySchema,
  idSchema,
  normalizeAdminProductRow,
  productSchema,
  productUpdateSchema,
  serviceSchema,
  type AdminBanner,
  type AdminBrand,
  type AdminCategory,
  type AdminProduct,
  type AdminService,
} from "@/lib/admin.shared";
import {
  assertFirebaseAdmin,
  db,
  handleFirestoreError,
  isCurrentUserAdmin,
  OperationType,
  waitForAuthReady,
} from "@/lib/firebase";
import { SERVICES } from "@/lib/store-data";

export type {
  AdminBanner,
  AdminBrand,
  AdminCategory,
  AdminProduct,
  AdminService,
} from "@/lib/admin.shared";

const validate =
  <S extends z.ZodType>(schema: S) =>
  (data: unknown): z.infer<S> => {
    try {
      return schema.parse(data);
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          JSON.stringify(e.issues.map((i) => ({ path: i.path, message: i.message }))),
        );
      }
      throw e;
    }
  };

export async function getMyRoles(): Promise<{ roles: string[]; isAdmin: boolean }> {
  const user = await waitForAuthReady();
  if (!user) return { roles: [], isAdmin: false };
  const admin = await isCurrentUserAdmin();
  return {
    roles: admin ? ["admin"] : [],
    isAdmin: admin,
  };
}

export async function listAdminProducts(): Promise<AdminProduct[]> {
  await assertFirebaseAdmin();
  const path = "products";
  try {
    const snap = await getDocs(query(collection(db, path), limit(500)));
    return snap.docs
      .map((d) => normalizeAdminProductRow({ ...d.data(), id: d.id } as never))
      .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, "es"));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateAdminProduct({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = validate(productUpdateSchema)(data);
  const { id, price, old_price, is_active, stock, inventory_mode } = parsed;
  const prodPath = `products/${id}`;
  const prodRef = doc(db, "products", id);

  try {
    const currentSnap = await getDoc(prodRef);
    if (!currentSnap.exists()) {
      throw new Error("Producto no encontrado.");
    }
    const currentPrice = Number(currentSnap.data()["price"] ?? 0);

    await updateDoc(prodRef, {
      price,
      old_price,
      is_active,
      ...(stock !== undefined ? { stock } : {}),
      ...(inventory_mode !== undefined ? { inventory_mode } : {}),
      updated_at: serverTimestamp(),
    });

    if (currentPrice !== Number(price)) {
      const pricingRef = doc(db, "product_pricing", id);
      const pricingSnap = await getDoc(pricingRef);
      if (pricingSnap.exists()) {
        await updateDoc(pricingRef, {
          price_manual: true,
          updated_at: serverTimestamp(),
        });
      }
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message === "Producto no encontrado.") throw error;
    handleFirestoreError(error, OperationType.UPDATE, prodPath);
  }
}

function isSameFirestoreValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => Object.is(item, b[idx]));
  }
  return false;
}

export async function saveAdminProduct({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true; id: string }> {
  await assertFirebaseAdmin();
  const parsed = validate(productSchema)(data);
  const { id: existingId, ...values } = parsed;

  const id = existingId ?? crypto.randomUUID();
  const path = `products/${id}`;
  const ref = doc(db, "products", id);

  let currentData: Record<string, unknown> | null = null;
  if (existingId) {
    try {
      const currentSnap = await getDoc(ref);
      if (!currentSnap.exists()) {
        throw new Error("Producto no encontrado.");
      }
      currentData = currentSnap.data();
    } catch (error) {
      if (error instanceof Error && error.message.includes("Producto no encontrado")) throw error;
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  // Verify unique slug across products only on creation or when slug changed
  if (!currentData || currentData["slug"] !== values.slug) {
    const dupQuery = query(
      collection(db, "products"),
      where("slug", "==", values.slug),
      limit(2),
    );
    const dupSnap = await getDocs(dupQuery);
    const conflict = dupSnap.docs.find((d) => d.id !== existingId);
    if (conflict) {
      throw new Error(
        "Ya existe un producto con ese slug (dirección web). Cámbialo o edita el producto existente.",
      );
    }
  }

  // Verify selected category exists on creation or when category changed
  if (!currentData || currentData["category_id"] !== values.category_id) {
    const categorySnap = await getDoc(doc(db, "categories", values.category_id));
    if (!categorySnap.exists()) {
      throw new Error(
        "La categoría seleccionada ya no existe. Recarga la página y vuelve a seleccionarla.",
      );
    }
  }

  try {
    if (existingId && currentData) {
      const previousSlug = String(currentData["slug"] ?? "");
      if (previousSlug && previousSlug !== values.slug) {
        const previousRedirectRef = doc(db, "product_slug_redirects", previousSlug);
        const destinationRedirectRef = doc(db, "product_slug_redirects", values.slug);
        await runTransaction(db, async (transaction) => {
          const [freshProduct, previousRedirect, destinationRedirect, slugMatches] = await Promise.all([
            transaction.get(ref),
            transaction.get(previousRedirectRef),
            transaction.get(destinationRedirectRef),
            transaction.get(
              query(collection(db, "products"), where("slug", "==", values.slug), limit(2)),
            ),
          ]);
          if (!freshProduct.exists()) throw new Error("Producto no encontrado.");
          if (slugMatches.docs.some((match) => match.id !== id)) {
            throw new Error("Ya existe otro producto con ese slug.");
          }
          if (
            previousRedirect.exists() &&
            previousRedirect.data()["product_id"] !== id
          ) {
            throw new Error("El slug anterior ya está reservado por otra redirección.");
          }
          if (
            destinationRedirect.exists() &&
            destinationRedirect.data()["product_id"] !== id
          ) {
            throw new Error("El nuevo slug está reservado por una redirección de otro producto.");
          }

          const freshData = freshProduct.data();
          if (freshData["slug"] !== previousSlug) {
            throw new Error("El producto cambió mientras se guardaba. Recarga y vuelve a intentarlo.");
          }
          const patch: Record<string, unknown> = { updated_at: serverTimestamp() };
          for (const [key, val] of Object.entries(values)) {
            if (!isSameFirestoreValue(freshData[key], val)) patch[key] = val;
          }
          transaction.update(ref, patch);
          if (previousRedirect.exists()) {
            transaction.update(previousRedirectRef, { updated_at: serverTimestamp() });
          } else {
            transaction.set(previousRedirectRef, {
              product_id: id,
              created_at: serverTimestamp(),
              updated_at: serverTimestamp(),
            });
          }
          if (destinationRedirect.exists()) transaction.delete(destinationRedirectRef);
        });
      } else {
        const patch: Record<string, unknown> = { updated_at: serverTimestamp() };
        for (const [key, val] of Object.entries(values)) {
          if (!isSameFirestoreValue(currentData[key], val)) patch[key] = val;
        }
        await updateDoc(ref, patch);
      }
      return { ok: true, id };
    }

    const redirectRef = doc(db, "product_slug_redirects", values.slug);
    await runTransaction(db, async (transaction) => {
      const [existingProduct, existingRedirect, slugMatches] = await Promise.all([
        transaction.get(ref),
        transaction.get(redirectRef),
        transaction.get(
          query(collection(db, "products"), where("slug", "==", values.slug), limit(1)),
        ),
      ]);
      if (existingProduct.exists()) {
        throw new Error("El identificador del producto ya existe. Recarga y vuelve a intentarlo.");
      }
      if (slugMatches.size > 0) {
        throw new Error("Ya existe otro producto con ese slug.");
      }
      if (existingRedirect.exists()) {
        throw new Error("Ese slug está reservado como dirección anterior de otro producto.");
      }
      transaction.set(ref, {
        id,
        ...values,
        transfer_price: null,
        card_price: values.price,
        wholesale_price: null,
        rating: 5,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    });
    return { ok: true, id };
  } catch (error) {
    if (
      error instanceof Error &&
      [
        "Producto no encontrado",
        "Ya existe otro producto con ese slug",
        "El slug anterior ya está reservado",
        "El nuevo slug está reservado",
        "El producto cambió mientras se guardaba",
        "El identificador del producto ya existe",
        "Ese slug está reservado",
      ].some((message) => error.message.includes(message))
    ) {
      throw error;
    }
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteAdminProduct({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = idSchema.parse(data);
  const path = `products/${id}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, "products", id));
    batch.delete(doc(db, "product_pricing", id));
    await batch.commit();
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteAdminProductBySlug({
  data,
}: {
  data: unknown;
}): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = data as { slug?: unknown };
  if (typeof parsed?.slug !== "string" || !parsed.slug.trim()) {
    throw new Error("Slug inválido");
  }
  const slug = parsed.slug.trim();
  const path = "products";
  try {
    const snap = await getDocs(
      query(collection(db, path), where("slug", "==", slug), limit(5)),
    );
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
      batch.delete(doc(db, "product_pricing", d.id));
    }
    await batch.commit();
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAdminCategories(): Promise<AdminCategory[]> {
  await assertFirebaseAdmin();
  const path = "categories";
  try {
    const snap = await getDocs(query(collection(db, path), limit(300)));
    const rows: AdminCategory[] = snap.docs.map((d) => {
      const r = d.data();
      return {
        id: d.id,
        slug: String(r["slug"] ?? ""),
        name: String(r["name"] ?? ""),
        description: typeof r["description"] === "string" ? r["description"] : null,
        sort_order: Number(r["sort_order"] ?? 0),
        parent_id: typeof r["parent_id"] === "string" ? r["parent_id"] : null,
      };
    });

    const byId = new Map(rows.map((r) => [r.id, r]));
    const compareName = (a: AdminCategory, b: AdminCategory) =>
      a.name.localeCompare(b.name, "es", { sensitivity: "base" });

    const parents = rows
      .filter((r) => !r.parent_id || !byId.has(r.parent_id))
      .sort(compareName);

    const ordered: AdminCategory[] = [];
    for (const parent of parents) {
      ordered.push(parent);
      const children = rows.filter((r) => r.parent_id === parent.id).sort(compareName);
      ordered.push(...children);
    }
    return ordered;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAdminCategory({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = validate(categorySchema)(data);
  const { id: existingId, ...values } = parsed;
  const id = existingId ?? crypto.randomUUID();
  const path = `categories/${id}`;
  const ref = doc(db, "categories", id);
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
        pricing_margin_id: null,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteAdminCategory({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = idSchema.parse(data);
  const linked = await getDocs(
    query(collection(db, "products"), where("category_id", "==", id), limit(1)),
  );
  if (!linked.empty) {
    throw new Error("La categoría tiene productos asignados");
  }
  const path = `categories/${id}`;
  try {
    await deleteDoc(doc(db, "categories", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAdminBrands(): Promise<AdminBrand[]> {
  await assertFirebaseAdmin();
  const path = "brands";
  try {
    const snap = await getDocs(query(collection(db, path), limit(300)));
    return snap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: d.id,
          name: String(r["name"] ?? ""),
          slug: String(r["slug"] ?? ""),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAdminBrand({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = validate(brandSchema)(data);
  const { id: existingId, ...values } = parsed;
  const id = existingId ?? crypto.randomUUID();
  const path = `brands/${id}`;
  const ref = doc(db, "brands", id);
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

export async function deleteAdminBrand({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = idSchema.parse(data);
  const linked = await getDocs(
    query(collection(db, "products"), where("brand_id", "==", id), limit(1)),
  );
  if (!linked.empty) {
    throw new Error("La marca tiene productos asignados");
  }
  const path = `brands/${id}`;
  try {
    await deleteDoc(doc(db, "brands", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAdminBanners(): Promise<AdminBanner[]> {
  await assertFirebaseAdmin();
  const path = "banners";
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: d.id,
          title: String(r["title"] ?? ""),
          subtitle: typeof r["subtitle"] === "string" ? r["subtitle"] : null,
          image_url: typeof r["image_url"] === "string" ? r["image_url"] : null,
          link_url: typeof r["link_url"] === "string" ? r["link_url"] : null,
          cta_label: typeof r["cta_label"] === "string" ? r["cta_label"] : null,
          sort_order: Number(r["sort_order"] ?? 0),
          is_active: Boolean(r["is_active"]),
        };
      })
      .sort((a, b) => a.sort_order - b.sort_order);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAdminBanner({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = validate(bannerSchema)(data);
  const { id: existingId, ...values } = parsed;
  const id = existingId ?? crypto.randomUUID();
  const path = `banners/${id}`;
  const ref = doc(db, "banners", id);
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

export async function deleteAdminBanner({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = bannerIdSchema.parse(data);
  const path = `banners/${id}`;
  try {
    await deleteDoc(doc(db, "banners", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAdminServices(): Promise<AdminService[]> {
  await assertFirebaseAdmin();
  const path = "services";
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: d.id,
          slug: String(r["slug"] ?? ""),
          name: String(r["name"] ?? ""),
          description: String(r["description"] ?? ""),
          price: String(r["price"] ?? ""),
          sort_order: Number(r["sort_order"] ?? 0),
          is_active: Boolean(r["is_active"]),
        };
      })
      .sort((a, b) => a.sort_order - b.sort_order);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAdminService({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = validate(serviceSchema)(data);
  const { id: existingId, ...values } = parsed;
  const id = existingId ?? crypto.randomUUID();
  const path = `services/${id}`;
  const ref = doc(db, "services", id);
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

export async function deleteAdminService({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const { id } = idSchema.parse(data);
  const path = `services/${id}`;
  try {
    await deleteDoc(doc(db, "services", id));
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/** Inicialización opcional de categorías, marcas y servicios base (solo por acción explícita del admin cuando está vacío). */
export async function seedInitialCatalogBase(): Promise<{
  categoriesCreated: number;
  brandsCreated: number;
  servicesCreated: number;
}> {
  await assertFirebaseAdmin();
  const [catsSnap, brandsSnap, servicesSnap] = await Promise.all([
    getDocs(query(collection(db, "categories"), limit(1))),
    getDocs(query(collection(db, "brands"), limit(1))),
    getDocs(query(collection(db, "services"), limit(1))),
  ]);

  const batch = writeBatch(db);
  let categoriesCreated = 0;
  let brandsCreated = 0;
  let servicesCreated = 0;

  if (catsSnap.empty) {
    const starterCats = [
      { slug: "laptops", name: "Laptops", description: "Equipos portátiles para trabajo, estudio y gaming." },
      { slug: "pc-gamer", name: "PC Gamer", description: "Computadoras armadas listas para jugar y crear." },
      { slug: "componentes", name: "Componentes", description: "Procesadores, tarjetas madre, RAM, SSD y GPU." },
      { slug: "monitores", name: "Monitores", description: "Pantallas Full HD, QHD y alta frecuencia." },
      { slug: "perifericos", name: "Periféricos", description: "Teclados, mouse, audífonos y accesorios." },
      { slug: "almacenamiento", name: "Almacenamiento", description: "SSD NVMe, SATA y discos duros." },
    ];
    starterCats.forEach((cat, idx) => {
      const id = crypto.randomUUID();
      batch.set(doc(db, "categories", id), {
        id,
        slug: cat.slug,
        name: cat.name,
        description: cat.description,
        sort_order: idx,
        parent_id: null,
        pricing_margin_id: null,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
      categoriesCreated++;
    });
  }

  if (brandsSnap.empty) {
    const starterBrands = [
      { slug: "amd", name: "AMD" },
      { slug: "asus", name: "ASUS" },
      { slug: "corsair", name: "Corsair" },
      { slug: "gigabyte", name: "Gigabyte" },
      { slug: "hp", name: "HP" },
      { slug: "intel", name: "Intel" },
      { slug: "kingston", name: "Kingston" },
      { slug: "lenovo", name: "Lenovo" },
      { slug: "logitech", name: "Logitech" },
      { slug: "msi", name: "MSI" },
    ];
    starterBrands.forEach((brand) => {
      const id = crypto.randomUUID();
      batch.set(doc(db, "brands", id), {
        id,
        slug: brand.slug,
        name: brand.name,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
      brandsCreated++;
    });
  }

  if (servicesSnap.empty) {
    SERVICES.slice(0, 8).forEach((srv, idx) => {
      const id = crypto.randomUUID();
      batch.set(doc(db, "services", id), {
        id,
        slug: srv.slug,
        name: srv.name,
        description: srv.desc,
        price: srv.price,
        sort_order: idx,
        is_active: true,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
      servicesCreated++;
    });
  }

  if (categoriesCreated + brandsCreated + servicesCreated > 0) {
    await batch.commit();
  }

  return { categoriesCreated, brandsCreated, servicesCreated };
}
