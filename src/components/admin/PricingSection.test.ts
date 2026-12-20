import { describe, test } from "node:test";
import { strictEqual } from "node:assert";

import { marginForCategory } from "@/components/admin/pricing-section.helpers";
import type { PricingAdminData } from "@/lib/pricing.functions";
import { DEFAULT_PRICING } from "@/lib/financing-defaults.server";

const base: PricingAdminData = {
  exchangeRate: { rate: null, updatedAt: null },
  config: DEFAULT_PRICING,
  margins: [
    { id: "m-otros", name: "Otros", margin: 30, wholesale_margin: null, sort_order: 0 },
    { id: "m-almacenamiento", name: "Almacenamiento", margin: 20, wholesale_margin: 12, sort_order: 1 },
    { id: "m-computadoras", name: "Computadoras", margin: 25, wholesale_margin: null, sort_order: 2 },
  ],
  categoryMargins: {},
  categoryNames: {
    "cat-almacenamiento": "Almacenamiento",
    "cat-computadoras": "Computadoras",
    "cat-ssd": "SSD",
    "cat-cables": "Cables",
  },
  costs: {},
};

const parentOf = (id: string) => (id === "cat-ssd" ? "cat-almacenamiento" : null);

describe("marginForCategory", () => {
  test("usa el enlace explícito de la categoría aunque exista un grupo con el mismo nombre", () => {
    const data: PricingAdminData = {
      ...base,
      categoryMargins: { "cat-almacenamiento": "m-computadoras" },
    };
    strictEqual(marginForCategory(data, "cat-almacenamiento", parentOf).margin, 25);
  });

  test("actualiza el margen automáticamente cuando la categoría tiene un grupo con su mismo nombre", () => {
    const t = marginForCategory(base, "cat-almacenamiento", parentOf);
    strictEqual(t.name, "Almacenamiento");
    strictEqual(t.margin, 20);
    strictEqual(t.wholesale, 12);
  });

  test("hereda el margen del padre cuando la subcategoría no tiene grupo propio", () => {
    strictEqual(marginForCategory(base, "cat-ssd", parentOf).margin, 20);
  });

  test("cae en el grupo Otros cuando no hay enlace ni coincidencia de nombre", () => {
    const t = marginForCategory(base, "cat-cables", parentOf);
    strictEqual(t.name, "Otros");
    strictEqual(t.margin, 30);
  });

  test("coincide el nombre sin importar mayúsculas ni espacios extra", () => {
    const data: PricingAdminData = {
      ...base,
      categoryNames: { "cat-x": "  almacenamiento " },
    };
    strictEqual(marginForCategory(data, "cat-x", parentOf).margin, 20);
  });
});
