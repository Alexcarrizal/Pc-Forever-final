import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { bannerSchema, productSchema } from "@/lib/admin.shared";
import { updatePendingManualOrderSchema } from "@/lib/orders.shared";

const ROOT = process.cwd();

describe("Endurecimiento de servidor, validación de entradas y contrato SQL (Etapa 4C.4.C)", () => {
  it("bannerSchema bloquea esquemas javascript:, data:, ftp: y rutas protocol-relative //", () => {
    const base = {
      title: "Promo",
      subtitle: "Sub",
      cta_label: "Ver",
      sort_order: 1,
      is_active: true,
    };

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "/api/public/img/banner-1.webp",
        link_url: "/catalogo?categoria=laptops",
      }).success,
      true,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "https://cdn.example.com/banner.jpg",
        link_url: "https://pcforevermx.com/catalogo",
      }).success,
      true,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "javascript:alert(1)",
        link_url: "/catalogo",
      }).success,
      false,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "//evil.example/a.jpg",
        link_url: "/catalogo",
      }).success,
      false,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "/api/public/img/banner-1.webp",
        link_url: "javascript:alert(1)",
      }).success,
      false,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "/api/public/img/banner-1.webp",
        link_url: "data:text/html,<script>alert(1)</script>",
      }).success,
      false,
    );

    assert.equal(
      bannerSchema.safeParse({
        ...base,
        image_url: "/api/public/img/banner-1.webp",
        link_url: "//evil.example/phish",
      }).success,
      false,
    );
  });

  it("productSchema rechaza rutas de imagen protocol-relative // y javascript:", () => {
    const validProduct = {
      slug: "ssd-nvme-1tb",
      name: "SSD NVMe 1TB",
      category_id: "11111111-1111-4111-8111-111111111111",
      brand_id: null,
      price: 1200,
      old_price: null,
      stock: 5,
      badge: null,
      description: "Disco rápido",
      processor: null,
      ram: null,
      storage: null,
      image_url: "//evil.example/img.jpg",
      gallery: [],
      is_featured: false,
      is_active: true,
    };

    assert.equal(productSchema.safeParse(validProduct).success, false);
    assert.equal(
      productSchema.safeParse({ ...validProduct, image_url: "javascript:alert(1)" }).success,
      false,
    );
    assert.equal(
      productSchema.safeParse({ ...validProduct, image_url: "/api/public/img/ssd.webp" }).success,
      true,
    );
  });

  it("updatePendingManualOrderSchema acepta expectedUpdatedAt ISO con zona horaria y rechaza cadenas inválidas", () => {
    const base = {
      orderId: "11111111-1111-4111-8111-111111111111",
      order: {
        customer_name: "Ana García",
        customer_phone: "5512345678",
        items: [{ item_type: "manual" as const, name: "Servicio", qty: 1, unit_price: 450 }],
      },
    };

    assert.equal(
      updatePendingManualOrderSchema.safeParse({
        ...base,
        expectedUpdatedAt: "2026-12-08T16:00:00.000Z",
      }).success,
      true,
    );

    assert.equal(
      updatePendingManualOrderSchema.safeParse({
        ...base,
        expectedUpdatedAt: "not-a-timestamp",
      }).success,
      false,
    );
  });

  it("mantiene validación Zod en profile.functions.ts, esquema http(s) en supplier_url y lista blanca MIME en img.$name.ts", () => {
    const profileSrc = fs.readFileSync(path.join(ROOT, "src", "lib", "profile.functions.ts"), "utf8");
    assert.ok(profileSrc.includes("updateMyProfileSchema.parse(data)"));

    const pricingSrc = fs.readFileSync(path.join(ROOT, "src", "lib", "pricing.functions.ts"), "utf8");
    assert.ok(pricingSrc.includes("/^https?:\\/\\//i.test(v)"));

    const imgSrc = fs.readFileSync(
      path.join(ROOT, "src", "routes", "api", "public", "img.$name.ts"),
      "utf8",
    );
    assert.ok(imgSrc.includes("SAFE_IMAGE_MIME_TYPES"));
    assert.ok(imgSrc.includes('"X-Content-Type-Options": "nosniff"'));
    assert.equal(imgSrc.includes("image/svg+xml"), false);
  });

  it("migración 03 incluye guardas de conflicto de idempotencia y concurrencia optimista en edición de pendientes", () => {
    const mig03 = fs.readFileSync(
      path.join(ROOT, "supabase", "migrations", "20261208000300_manual_orders.sql"),
      "utf8",
    );

    assert.ok(mig03.includes("v_payload_hash text := md5(coalesce(p_payload::text, ''))"));
    assert.ok(mig03.includes("v_existing.prev_payload_hash IS DISTINCT FROM v_payload_hash"));
    assert.ok(mig03.includes("p_payload ->> 'expected_updated_at'"));
    assert.ok(mig03.includes("v_order.updated_at IS DISTINCT FROM v_expected_updated_at"));
    assert.ok(mig03.includes("v_prev_event.to_status IS DISTINCT FROM p_to_status"));
  });
});
