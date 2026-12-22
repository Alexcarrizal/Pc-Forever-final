import assert from "node:assert/strict";
import test from "node:test";

import { POSTS } from "./blog-data";
import {
  clampServerLimit,
  decodeFirestoreValue,
  pickPublicProductDoc,
} from "./firestore-public-rest";
import type { NormalizedCatalogProduct } from "./product-normalization";
import { productShareImage } from "./product-share";
import {
  AUTHORIZED_WARRANTY_POLICY,
  buildBlogPostingJsonLd,
  buildLocalBusinessJsonLd,
  buildProductFallbackHead,
  buildProductJsonLd,
  buildProductOfferShippingDetails,
  buildSitemapXml,
  canonicalUrl,
  cleanPlainText,
  resolveProductSchemaDescription,
  resolveProductSchemaImages,
  safeJsonLd,
  SITE_ORIGIN,
} from "./seo";
import { FAQS } from "./store-data";

function makeProduct(overrides: Partial<NormalizedCatalogProduct> = {}): NormalizedCatalogProduct {
  return {
    slug: "ssd-stylos-120gb",
    name: "Unidad SSD Stylos 120 GB SATA III",
    brand: "Stylos",
    category: "almacenamiento",
    categoryName: "Almacenamiento",
    sku: "STY-SSD-120",
    price: 599,
    stock: 4,
    inventoryMode: "tracked",
    rating: 4.9,
    specs: [],
    description: "Unidad de estado sólido 2.5 pulgadas SATA III.",
    freeShipping: false,
    isOffer: false,
    imageUrl: "/api/public/img/ssd-120.jpg",
    gallery: [],
    ...overrides,
  };
}

test("canonicalUrl always stays strictly inside https://pcforever.com.mx", () => {
  assert.equal(canonicalUrl("/"), `${SITE_ORIGIN}/`);
  assert.equal(canonicalUrl("/catalogo"), `${SITE_ORIGIN}/catalogo`);
  assert.equal(canonicalUrl("producto/ssd-1"), `${SITE_ORIGIN}/producto/ssd-1`);
  assert.equal(canonicalUrl(""), `${SITE_ORIGIN}/`);
  assert.equal(canonicalUrl("//evil.example/phish"), `${SITE_ORIGIN}/evil.example/phish`);
  assert.equal(canonicalUrl("\\\\evil.example/phish"), `${SITE_ORIGIN}/evil.example/phish`);
  assert.ok(canonicalUrl("///evil.example").startsWith(`${SITE_ORIGIN}/`));
});

test("safeJsonLd escapes HTML/XSS, supports undefined, and bounds deep/cyclic nesting", () => {
  const payload = { name: '</script><img src="x">&\u2028\u2029' };
  const serialized = safeJsonLd(payload);
  assert.equal(serialized.includes("</script>"), false);
  assert.equal(serialized.includes("<"), false);
  assert.equal(serialized.includes(">"), false);
  assert.equal(serialized.includes("&"), false);
  assert.deepEqual(JSON.parse(serialized), payload);

  assert.equal(safeJsonLd(undefined), "null");

  const cyclic: Record<string, unknown> = { ok: true };
  cyclic["self"] = cyclic;
  assert.deepEqual(JSON.parse(safeJsonLd(cyclic)), { ok: true });

  let deep: Record<string, unknown> = { leaf: "too-deep" };
  for (let i = 0; i < 20; i++) {
    deep = { next: deep };
  }
  assert.doesNotThrow(() => JSON.parse(safeJsonLd(deep)));
});

test("cleanPlainText strips HTML tags, script/style blocks, entities, and excess whitespace", () => {
  assert.equal(
    cleanPlainText(
      "<p>Unidad <b>SSD</b>&nbsp;2.5&quot;   SATA &amp; NVMe</p><script>alert(1)</script>\n\n  <style>.x{}</style> rápida",
    ),
    'Unidad SSD 2.5" SATA & NVMe rápida',
  );
  assert.equal(cleanPlainText("   \n\t  "), "");
});

test("resolveProductSchemaDescription prioritizes cleaned description, then real specs, then real product facts", () => {
  const fromDescription = resolveProductSchemaDescription(
    makeProduct({
      description: "<p>Disco   <b>SSD</b>&nbsp;SATA III</p>",
      specs: "Especificaciones secundarias",
    }),
  );
  assert.equal(fromDescription, "Disco SSD SATA III");

  const fromSpecsString = resolveProductSchemaDescription(
    makeProduct({
      description: "   ",
      specs: "<div>Monitor Curvo 30&quot;\n\nFull HD</div>",
    }),
  );
  assert.equal(fromSpecsString, 'Monitor Curvo 30" Full HD');

  const fromSpecsArray = resolveProductSchemaDescription(
    makeProduct({
      description: "",
      specs: [
        { label: "Procesador", value: "AMD Ryzen 7 5700G" },
        { label: "RAM", value: "16GB DDR4" },
      ],
    }),
  );
  assert.equal(fromSpecsArray, "Procesador: AMD Ryzen 7 5700G. RAM: 16GB DDR4.");

  const fromRealFacts = resolveProductSchemaDescription(
    makeProduct({
      description: "   ",
      specs: [],
      name: "8GB BUS 2666 OEM",
      brand: "Genérico",
      categoryName: "Ram",
      sku: undefined,
    }),
  );
  assert.equal(fromRealFacts, "8GB BUS 2666 OEM. Categoría: Ram.");
});

test("buildProductJsonLd includes real fields, MXN Offer, accurate availability, and never invents return policy", () => {
  const inStock = buildProductJsonLd(makeProduct({ stock: 5, inventoryMode: "tracked" }));
  assert.equal(inStock["@context"], "https://schema.org");
  assert.equal(inStock["@type"], "Product");
  assert.equal(inStock["name"], "Unidad SSD Stylos 120 GB SATA III");
  assert.equal(inStock["sku"], "STY-SSD-120");
  assert.deepEqual(inStock["brand"], { "@type": "Brand", name: "Stylos" });
  assert.equal(inStock["image"], `${SITE_ORIGIN}/api/public/img/ssd-120.jpg`);
  assert.equal(inStock["description"], "Unidad de estado sólido 2.5 pulgadas SATA III.");
  assert.equal("hasMerchantReturnPolicy" in inStock, false);

  const offer = inStock["offers"] as Record<string, unknown>;
  assert.equal(offer["@type"], "Offer");
  assert.equal(offer["priceCurrency"], "MXN");
  assert.equal(offer["price"], 599);
  assert.equal(offer["availability"], "https://schema.org/InStock");
  assert.deepEqual(offer["availableDeliveryMethod"], [
    "https://schema.org/ParcelService",
    "https://schema.org/OnSitePickup",
  ]);
  assert.equal("shippingDetails" in offer, false);
  assert.equal("hasMerchantReturnPolicy" in offer, false);
});

test("buildProductJsonLd emits OfferShippingDetails only for verifiable free-shipping products without invented handlingTime", () => {
  assert.equal(buildProductOfferShippingDetails({ freeShipping: false }), undefined);
  assert.equal(buildProductOfferShippingDetails({ freeShipping: undefined }), undefined);

  const freeProduct = buildProductJsonLd(
    makeProduct({
      slug: "laptop-hp-255r-g10",
      name: "Laptop HP 255R G10",
      price: 10560,
      freeShipping: true,
      description: "",
      specs: "AMD Ryzen 3 7335U | 8GB RAM | SSD 512GB",
    }),
  );

  assert.equal(freeProduct["description"], "AMD Ryzen 3 7335U | 8GB RAM | SSD 512GB");
  const offer = freeProduct["offers"] as Record<string, unknown>;
  assert.equal("hasMerchantReturnPolicy" in offer, false);
  assert.deepEqual(offer["shippingDetails"], {
    "@type": "OfferShippingDetails",
    shippingRate: {
      "@type": "MonetaryAmount",
      value: 0,
      currency: "MXN",
    },
    shippingDestination: {
      "@type": "DefinedRegion",
      addressCountry: "MX",
    },
    deliveryTime: {
      "@type": "ShippingDeliveryTime",
      transitTime: {
        "@type": "QuantitativeValue",
        minValue: 2,
        maxValue: 5,
        unitCode: "DAY",
      },
    },
  });
  const deliveryTime = (offer["shippingDetails"] as Record<string, unknown>)[
    "deliveryTime"
  ] as Record<string, unknown>;
  assert.equal("handlingTime" in deliveryTime, false);
});

test("buildProductJsonLd omits missing SKU, placeholder brand, missing image, and zero price while deriving real fallback description", () => {
  const minimal = buildProductJsonLd(
    makeProduct({
      sku: undefined,
      brand: "Genérico",
      description: "   ",
      specs: [],
      imageUrl: undefined,
      gallery: [],
      price: 0,
      stock: 0,
      inventoryMode: "tracked",
    }),
  );

  assert.equal("sku" in minimal, false);
  assert.equal("brand" in minimal, false);
  assert.equal(
    minimal["description"],
    "Unidad SSD Stylos 120 GB SATA III. Categoría: Almacenamiento.",
  );
  assert.equal("image" in minimal, false);

  const offer = minimal["offers"] as Record<string, unknown>;
  assert.equal("price" in offer, false);
  assert.equal("shippingDetails" in offer, false);
  assert.equal("hasMerchantReturnPolicy" in offer, false);
  assert.equal(offer["availability"], "https://schema.org/OutOfStock");
});

test("buildProductJsonLd marks untracked positive-price products as InStock and tracked stock 0 as OutOfStock", () => {
  const untracked = buildProductJsonLd(
    makeProduct({ price: 1299, stock: 0, inventoryMode: "untracked" }),
  );
  assert.equal(
    (untracked["offers"] as Record<string, unknown>)["availability"],
    "https://schema.org/InStock",
  );

  const outOfStock = buildProductJsonLd(
    makeProduct({ price: 1299, stock: 0, inventoryMode: "tracked" }),
  );
  assert.equal(
    (outOfStock["offers"] as Record<string, unknown>)["availability"],
    "https://schema.org/OutOfStock",
  );
});

test("buildProductFallbackHead emits noindex only on 404 not-found and never on transient errors", () => {
  const notFoundHead = buildProductFallbackHead("not-found");
  assert.equal(
    notFoundHead.meta.some((m) => "name" in m && m.name === "robots" && m.content === "noindex"),
    true,
  );

  const transientHead = buildProductFallbackHead("transient-error");
  assert.equal(
    transientHead.meta.some((m) => "name" in m && m.name === "robots"),
    false,
  );
});

test("productShareImage handles valid URLs and safely returns null on malformed/non-HTTPS URLs", () => {
  assert.equal(
    productShareImage("/api/public/img/photo.jpg"),
    `${SITE_ORIGIN}/api/public/img/photo.jpg?share=1`,
  );
  assert.equal(productShareImage("https://cdn.example.com/a.webp"), "https://cdn.example.com/a.webp");
  assert.equal(productShareImage("http://insecure.example.com/a.jpg"), null);
  assert.equal(productShareImage("javascript:alert(1)"), null);
  assert.equal(productShareImage("http://[invalid-ipv6"), null);
  assert.equal(productShareImage("   "), null);
});

test("resolveProductSchemaImages keeps only valid HTTPS URLs and deduplicates", () => {
  const images = resolveProductSchemaImages({
    imageUrl: "/api/public/img/a.jpg",
    gallery: [
      `${SITE_ORIGIN}/api/public/img/a.jpg`,
      "https://cdn.example.com/b.jpg",
      "http://insecure.example.com/c.jpg",
      "javascript:alert(1)",
      "",
    ],
  });
  assert.deepEqual(images, [
    `${SITE_ORIGIN}/api/public/img/a.jpg`,
    "https://cdn.example.com/b.jpg",
  ]);
});

test("buildLocalBusinessJsonLd uses verified PC Forever data without fabricated social profiles", () => {
  const biz = buildLocalBusinessJsonLd();
  assert.equal(biz["@type"], "ComputerStore");
  assert.equal(biz.name, "PC Forever");
  assert.equal(biz.url, `${SITE_ORIGIN}/`);
  assert.equal(biz.telephone, "+52 56 2005 3397");
  assert.equal(biz.email, "info@pcforever.com.mx");
  assert.equal(biz.address.streetAddress, "Av. Ignacio Manuel Altamirano 524");
  assert.equal(biz.address.addressRegion, "Estado de México");
  assert.equal(biz.address.addressCountry, "MX");
  assert.equal("sameAs" in biz, false);
  assert.equal("postalCode" in biz.address, false);
});

test("buildBlogPostingJsonLd reflects real post metadata without invented author", () => {
  const post = POSTS[0];
  assert.ok(post);
  const schema = buildBlogPostingJsonLd(post);
  assert.equal(schema["@type"], "BlogPosting");
  assert.equal(schema["headline"], post.title);
  assert.equal(schema["description"], post.excerpt);
  assert.equal(schema["datePublished"], post.date);
  assert.equal(schema["articleSection"], post.tag);
  assert.equal("author" in schema, false);
  assert.equal("dateModified" in schema, false);
});

test("buildSitemapXml validates origin, priority, changefreq, strips XML 1.0 control chars, and deduplicates", () => {
  const xml = buildSitemapXml([
    { loc: `${SITE_ORIGIN}/`, changefreq: "daily", priority: "1.0" },
    { loc: `${SITE_ORIGIN}/`, changefreq: "daily", priority: "1.0" },
    { loc: "https://evil.example/hijack", changefreq: "daily", priority: "1.0" },
    { loc: "http://pcforever.com.mx/insecure", changefreq: "daily", priority: "1.0" },
    {
      loc: `${SITE_ORIGIN}/producto/a&b\u0000\u0007`,
      lastmod: "2026-04-10T15:00:00.000Z",
      changefreq: "weekly",
      priority: "0.8",
    },
    {
      loc: `${SITE_ORIGIN}/catalogo`,
      changefreq: "invalid<tag>" as unknown as "daily",
      priority: "9.9",
    },
  ]);

  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  assert.equal(xml.match(/<url>/g)?.length, 3);
  assert.equal(xml.includes("evil.example"), false);
  assert.equal(xml.includes("http://pcforever.com.mx"), false);
  assert.equal(xml.includes("\u0000"), false);
  assert.equal(xml.includes("\u0007"), false);
  assert.equal(xml.includes("<loc>https://pcforever.com.mx/producto/a&amp;b</loc>"), true);
  assert.equal(xml.includes("<lastmod>2026-04-10</lastmod>"), true);
  assert.equal(xml.includes("invalid<tag>"), false);
  assert.equal(xml.includes("<priority>9.9</priority>"), false);
});

test("firestore-public-rest enforces allowlist, blocks prototype pollution keys, bounds depth, and validates limits", () => {
  assert.equal(clampServerLimit(Number.NaN, 500, 1000), 500);
  assert.equal(clampServerLimit(Number.POSITIVE_INFINITY, 500, 1000), 500);
  assert.equal(clampServerLimit(-10, 500, 1000), 1);
  assert.equal(clampServerLimit(5000, 500, 1000), 1000);

  const decodedMap = decodeFirestoreValue({
    mapValue: {
      fields: {
        safe: { stringValue: "ok" },
        __proto__: { stringValue: "polluted" },
        constructor: { stringValue: "polluted" },
        prototype: { stringValue: "polluted" },
      },
    },
  }) as Record<string, unknown>;
  assert.equal(decodedMap["safe"], "ok");
  assert.equal(Object.prototype.hasOwnProperty.call(decodedMap, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(decodedMap, "constructor"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(decodedMap, "prototype"), false);

  let nestedValue: { mapValue: { fields: Record<string, unknown> } } = {
    mapValue: { fields: { leaf: { stringValue: "deep" } } },
  };
  for (let i = 0; i < 16; i++) {
    nestedValue = { mapValue: { fields: { n: nestedValue } } };
  }
  assert.doesNotThrow(() =>
    decodeFirestoreValue(nestedValue as Parameters<typeof decodeFirestoreValue>[0]),
  );

  const rawDoc = pickPublicProductDoc({
    name: "projects/p/databases/d/documents/products/doc-123",
    fields: {
      slug: { stringValue: "ssd-120" },
      name: { stringValue: "SSD 120GB" },
      price: { integerValue: "599" },
      supplier_cost: { doubleValue: 350.5 },
      product_pricing: { stringValue: "secret" },
      margin_percent: { doubleValue: 25 },
      __proto__: { stringValue: "bad" },
    },
  });
  assert.equal(rawDoc.id, "doc-123");
  assert.equal(rawDoc["slug"], "ssd-120");
  assert.equal(rawDoc["price"], 599);
  assert.equal("supplier_cost" in rawDoc, false);
  assert.equal("product_pricing" in rawDoc, false);
  assert.equal("margin_percent" in rawDoc, false);
  assert.equal(rawDoc.updated_at_iso, null);
  assert.equal(rawDoc.created_at_iso, "");
});

test("authorized warranty policy is enforced in store FAQs", () => {
  const warrantyFaq = FAQS.find((item) => item.q.toLowerCase().includes("garant"));
  assert.ok(warrantyFaq);
  assert.equal(warrantyFaq.a, AUTHORIZED_WARRANTY_POLICY);
  assert.equal(warrantyFaq.a.includes("30 días de cambio físico"), false);
});
