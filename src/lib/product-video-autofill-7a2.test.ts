import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  INVALID_EXTERNAL_VIDEO_URL_MESSAGE,
  NO_CREDENTIAL_AUTOFILL_PROPS,
  normalizeAdminProductRow,
  normalizeProductVideoUrl,
  productSchema,
  resolveProductVideoUrlForSave,
  validateOptionalProductVideoUrl,
} from "./admin.shared";

const BASE_PRODUCT_PAYLOAD = {
  slug: "pc-gamer-ryzen-5",
  name: "PC Gamer Ryzen 5",
  sku: "PCF-R5-001",
  category_id: "11111111-1111-4111-8111-111111111111",
  brand_id: null,
  price: 14999,
  old_price: null,
  stock: 5,
  inventory_mode: "tracked" as const,
  badge: null,
  description: "Equipo ensamblado de prueba",
  processor: null,
  ram: null,
  storage: null,
  motherboard: null,
  pc_case: null,
  power_supply: null,
  graphics_card: null,
  operating_system: null,
  warranty: null,
  extras: null,
  image_url: null,
  gallery: [],
  video_url: null as string | null,
  weight_kg: 12,
  length_cm: 50,
  width_cm: 25,
  height_cm: 48,
  specs: "",
  is_featured: false,
  is_active: true,
  free_shipping: false,
};

describe("Etapa 7A.2 — Inicialización, edición, limpieza y validación de video en productos", () => {
  it("inicializa vacío al crear un producto nuevo y guarda null como campo opcional", () => {
    const initialVideo = normalizeProductVideoUrl(undefined);
    assert.equal(initialVideo, "");
    assert.equal(resolveProductVideoUrlForSave(initialVideo), null);

    const validation = validateOptionalProductVideoUrl(initialVideo);
    assert.deepEqual(validation, { valid: true, normalized: null });

    const parsed = productSchema.safeParse({
      ...BASE_PRODUCT_PAYLOAD,
      video_url: validation.normalized,
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.video_url, null);
    }
  });

  it("recupera exclusivamente el video_url almacenado en la base de datos al editar", () => {
    const withVideo = normalizeAdminProductRow({
      ...BASE_PRODUCT_PAYLOAD,
      id: "22222222-2222-4222-8222-222222222222",
      video_url: "https://youtu.be/dQw4w9WgXcQ",
    });
    assert.equal(normalizeProductVideoUrl(withVideo.video_url), "https://youtu.be/dQw4w9WgXcQ");

    const withoutVideo = normalizeAdminProductRow({
      ...BASE_PRODUCT_PAYLOAD,
      id: "33333333-3333-4333-8333-333333333333",
      video_url: null,
    });
    assert.equal(normalizeProductVideoUrl(withoutVideo.video_url), "");

    const withSpaces = normalizeProductVideoUrl("  https://vimeo.com/123456789  ");
    assert.equal(withSpaces, "https://vimeo.com/123456789");
  });

  it("permite limpiar/vaciar un enlace de video existente y persistir null", () => {
    assert.equal(resolveProductVideoUrlForSave(""), null);
    assert.equal(resolveProductVideoUrlForSave("   \t  "), null);

    const cleared = validateOptionalProductVideoUrl("   ");
    assert.deepEqual(cleared, { valid: true, normalized: null });

    const parsed = productSchema.safeParse({
      ...BASE_PRODUCT_PAYLOAD,
      id: "44444444-4444-4444-8444-444444444444",
      video_url: cleared.normalized,
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.video_url, null);
    }
  });

  it("acepta enlaces válidos de YouTube, TikTok, Facebook, Instagram y Vimeo", () => {
    const supportedUrls = [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.tiktok.com/@pcforevermx/video/7345678901234567890",
      "https://www.facebook.com/watch/?v=123456789012345",
      "https://www.instagram.com/reel/C1234567890/",
      "https://vimeo.com/987654321",
    ];

    for (const url of supportedUrls) {
      const check = validateOptionalProductVideoUrl(`  ${url}  `);
      assert.deepEqual(check, { valid: true, normalized: url });

      const parsed = productSchema.safeParse({
        ...BASE_PRODUCT_PAYLOAD,
        video_url: check.normalized,
      });
      assert.equal(parsed.success, true, `Debe aceptar: ${url}`);
    }
  });

  it("rechaza correos electrónicos autocompletados y URLs no soportadas", () => {
    const invalidValues = [
      "admin@pcforevermx.com",
      "usuario@gmail.com",
      "mailto:admin@pcforevermx.com",
      "https://example.com/video.mp4",
      "javascript:alert(1)",
      "/api/public/video/local.mp4",
      "solo-texto",
    ];

    for (const value of invalidValues) {
      const check = validateOptionalProductVideoUrl(value);
      assert.equal(check.valid, false, `Debe rechazar: ${value}`);
      if (!check.valid) {
        assert.equal(check.error, INVALID_EXTERNAL_VIDEO_URL_MESSAGE);
      }

      const parsed = productSchema.safeParse({
        ...BASE_PRODUCT_PAYLOAD,
        video_url: value,
      });
      assert.equal(parsed.success, false, `productSchema debe rechazar: ${value}`);
    }
  });
});

describe("Etapa 7A.2 — Regresión anti-autocompletado en formulario de productos y limpieza de YoloEnvío", () => {
  const productsPanelSource = readFileSync(
    resolve(process.cwd(), "src/components/admin/ProductsPanel.tsx"),
    "utf8",
  );
  const pricingSectionSource = readFileSync(
    resolve(process.cwd(), "src/components/admin/PricingSection.tsx"),
    "utf8",
  );
  const authRouteSource = readFileSync(resolve(process.cwd(), "src/routes/auth.tsx"), "utf8");

  it("expone atributos HTML estándar y exclusiones de gestores de contraseñas", () => {
    assert.equal(NO_CREDENTIAL_AUTOFILL_PROPS.autoComplete, "off");
    assert.equal(NO_CREDENTIAL_AUTOFILL_PROPS["data-lpignore"], "true");
    assert.equal(NO_CREDENTIAL_AUTOFILL_PROPS["data-1p-ignore"], "true");
    assert.equal(NO_CREDENTIAL_AUTOFILL_PROPS["data-bwignore"], "true");
    assert.equal(NO_CREDENTIAL_AUTOFILL_PROPS["data-form-type"], "other");
  });

  it("configura el campo de video con type='url', identificador específico, sin @usuario y protegido contra autofill", () => {
    assert.match(productsPanelSource, /id="product-external-video-url"/);
    assert.match(productsPanelSource, /name="product_external_video_url"/);
    assert.match(productsPanelSource, /type="url"/);
    assert.match(productsPanelSource, /inputMode="url"/);
    assert.match(productsPanelSource, /<form[\s\S]*?autoComplete="off"/);
    assert.match(productsPanelSource, /\.\.\.NO_CREDENTIAL_AUTOFILL_PROPS/);
    assert.doesNotMatch(productsPanelSource, /@usuario/i);
  });

  it("aplica protección anti-autocompletado también en PricingSection y respeta auth.tsx", () => {
    assert.match(pricingSectionSource, /\.\.\.NO_CREDENTIAL_AUTOFILL_PROPS/);
    // No se debe desactivar el autocompletado legítimo en formularios de inicio de sesión.
    assert.doesNotMatch(authRouteSource, /NO_CREDENTIAL_AUTOFILL_PROPS|data-lpignore/);
  });

  it("elimina la referencia obsoleta a YoloEnvío conservando peso y dimensiones del empaque", () => {
    assert.doesNotMatch(productsPanelSource, /YoloEnv[ií]o/i);
    assert.match(productsPanelSource, /name="product_package_weight_kg"/);
    assert.match(productsPanelSource, /name="product_package_length_cm"/);
    assert.match(productsPanelSource, /name="product_package_width_cm"/);
    assert.match(productsPanelSource, /name="product_package_height_cm"/);
  });
});
