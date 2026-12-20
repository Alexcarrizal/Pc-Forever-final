import { collection, getDocs, limit, query, where } from "firebase/firestore";

import { db } from "@/lib/firebase";
import { SERVICES } from "@/lib/store-data";

export type ServiceItem = {
  slug: string;
  name: string;
  desc: string;
  price: string;
};

export async function listPublicServices(): Promise<ServiceItem[]> {
  if (typeof window === "undefined") {
    return SERVICES as ServiceItem[];
  }
  try {
    const q = query(
      collection(db, "services"),
      where("is_active", "==", true),
      limit(100),
    );
    const snap = await getDocs(q);
    if (snap.empty) return SERVICES as ServiceItem[];

    return snap.docs
      .map((d) => {
        const row = d.data();
        return {
          slug: String(row["slug"] ?? ""),
          name: String(row["name"] ?? ""),
          desc: String(row["description"] ?? ""),
          price: String(row["price"] ?? ""),
          sort_order: Number(row["sort_order"] ?? 0),
        };
      })
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ slug, name, desc, price }) => ({ slug, name, desc, price }));
  } catch {
    return SERVICES as ServiceItem[];
  }
}
