import { test } from "node:test";
import assert from "node:assert/strict";
import { productShareImage, productShareUrl } from "./product-share";

test("product links always share the public product, not the editor homepage", () => {
  const url = new URL(productShareUrl("mini-pc-hp-prodesk-600-g3-mini", "/api/public/img/hp.png"));
  assert.equal(url.origin, "https://pcforever.com.mx");
  assert.equal(url.pathname, "/producto/mini-pc-hp-prodesk-600-g3-mini");
  assert.ok(url.searchParams.get("foto"));
  assert.notEqual(productShareUrl("hp", "/api/public/img/hp.png"), productShareUrl("hp", "/api/public/img/hp-new.png"));
});

test("uploaded product photos use a lightweight photo rendition", () => {
  assert.equal(productShareImage("/api/public/img/hp.png"), "https://pcforever.com.mx/api/public/img/hp.png?share=1");
  assert.equal(productShareImage("https://example.com/hp.jpg"), "https://example.com/hp.jpg");
  assert.equal(productShareImage(), null);
});