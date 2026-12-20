import { describe, test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert";

import { isSupportedExternalVideoUrl, resolveVideoSource } from "@/lib/video-embed";

describe("Enlaces externos de video de productos", () => {
  test("convierte enlaces de YouTube (watch, youtu.be, shorts y embed)", () => {
    deepStrictEqual(resolveVideoSource("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), {
      kind: "embed",
      src: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    });
    deepStrictEqual(resolveVideoSource("https://youtu.be/dQw4w9WgXcQ"), {
      kind: "embed",
      src: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    });
    deepStrictEqual(resolveVideoSource("https://www.youtube.com/shorts/dQw4w9WgXcQ"), {
      kind: "embed",
      src: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    });
  });

  test("convierte enlaces de TikTok, Vimeo, Facebook e Instagram", () => {
    deepStrictEqual(resolveVideoSource("https://www.tiktok.com/@pcforever/video/7345678901234567890"), {
      kind: "embed",
      src: "https://www.tiktok.com/embed/v2/7345678901234567890",
    });
    deepStrictEqual(resolveVideoSource("https://vimeo.com/123456789"), {
      kind: "embed",
      src: "https://player.vimeo.com/video/123456789",
    });
    deepStrictEqual(resolveVideoSource("https://www.facebook.com/watch/?v=987654321"), {
      kind: "embed",
      src: "https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fwatch%2F%3Fv%3D987654321&show_text=false",
    });
    deepStrictEqual(resolveVideoSource("https://www.instagram.com/reel/CxYz123AbC/"), {
      kind: "embed",
      src: "https://www.instagram.com/reel/CxYz123AbC/embed",
    });
  });

  test("rechaza archivos locales, enlaces directos mp4, esquemas peligrosos y dominios no permitidos", () => {
    strictEqual(isSupportedExternalVideoUrl("/api/public/video/demo.mp4"), false);
    strictEqual(isSupportedExternalVideoUrl("https://cdn.ejemplo.com/video.mp4"), false);
    strictEqual(isSupportedExternalVideoUrl("javascript:alert(1)"), false);
    strictEqual(isSupportedExternalVideoUrl("https://evil-youtube.com/watch?v=dQw4w9WgXcQ"), false);
    strictEqual(isSupportedExternalVideoUrl(""), false);
  });
});
