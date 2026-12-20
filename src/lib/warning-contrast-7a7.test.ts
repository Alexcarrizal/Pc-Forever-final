import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { buildCancellationPreview } from "@/lib/orders-admin.shared";

/** Convierte un canal sRGB (0..255) a luminancia lineal según WCAG 2.1. */
function srgbChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Calcula luminancia relativa WCAG 2.1 de un color RGB hexadecimal (#rrggbb). */
function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/** Relación de contraste WCAG 2.1 (1..21). */
function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Mezcla color RGBA sobre un fondo opaco RGB para evaluar superficies semitransparentes en modo oscuro. */
function alphaBlend(fgHex: string, alpha: number, bgHex: string): string {
  const f = fgHex.replace("#", "");
  const b = bgHex.replace("#", "");
  const mix = (fc: number, bc: number) => Math.round(fc * alpha + bc * (1 - alpha));
  const r = mix(Number.parseInt(f.slice(0, 2), 16), Number.parseInt(b.slice(0, 2), 16));
  const g = mix(Number.parseInt(f.slice(2, 4), 16), Number.parseInt(b.slice(2, 4), 16));
  const bl = mix(Number.parseInt(f.slice(4, 6), 16), Number.parseInt(b.slice(4, 6), 16));
  return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

describe("Etapa 7A.7 — Contraste y accesibilidad de avisos de advertencia (WCAG AA >= 4.5:1)", () => {
  it("1. La paleta de advertencia en modo claro y oscuro supera ampliamente 4.5:1 (texto) y 3:1 (icono)", () => {
    // Valores exactos de Tailwind Amber + superficies del tema PCForeverMX
    const amber50 = "#fffbeb";
    const amber100 = "#fef3c7";
    const amber300 = "#fcd34d";
    const amber700 = "#b45309";
    const amber800 = "#92400e";
    const amber900 = "#78350f";
    const amber950 = "#451a03";
    const lightSurface = "#ffffff";
    const darkSurface = "#151722";
    const darkWarningSurface = alphaBlend(amber950, 0.4, darkSurface);

    // Modo claro: banner principal (text-amber-950 sobre bg-amber-50)
    assert.ok(wcagContrastRatio(amber950, amber50) >= 13.5);
    // Modo claro: badges y avisos secundarios (text-amber-800 y text-amber-900 sobre bg-amber-50 / blanco; WCAG AA >= 4.5:1)
    assert.ok(wcagContrastRatio(amber800, amber50) >= 6.5);
    assert.ok(wcagContrastRatio(amber900, amber50) >= 8.5);
    assert.ok(wcagContrastRatio(amber800, lightSurface) >= 6.8);
    // Modo claro: icono AlertTriangle (text-amber-700 sobre bg-amber-50: ~4.84:1, supera 3.0:1 y 4.5:1)
    assert.ok(wcagContrastRatio(amber700, amber50) >= 4.5);

    // Modo oscuro: banner principal (dark:text-amber-100 sobre dark:bg-amber-950/40)
    assert.ok(wcagContrastRatio(amber100, darkWarningSurface) >= 12.0);
    // Modo oscuro: badges e iconos (dark:text-amber-300 sobre dark:bg-amber-950/40 y darkSurface)
    assert.ok(wcagContrastRatio(amber300, darkWarningSurface) >= 9.0);
    assert.ok(wcagContrastRatio(amber300, darkSurface) >= 10.0);
  });

  it("2. El cuadro de confirmación de cancelación de pedido pagado usa alto contraste, mantiene AlertTriangle y conserva el mensaje completo", () => {
    const ordersSrc = readFileSync(
      resolve(process.cwd(), "src/components/admin/OrdersPanel.tsx"),
      "utf8",
    );

    // No debe conservar el texto ilegible text-amber-200 ni icono text-amber-400 sin prefijo dark:
    assert.equal(/(^|[^:])text-amber-(100|200|300|400|500|600)\b/.test(ordersSrc), false);

    // Debe incluir el bloque de advertencia accesible con AlertTriangle y noAutomaticRefundNotice
    assert.match(
      ordersSrc,
      /role="alert"\s+className="flex items-start gap-2\.5 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-500\/40 dark:bg-amber-950\/40 dark:text-amber-100"/,
    );
    assert.match(
      ordersSrc,
      /<AlertTriangle className="mt-0\.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" \/>/,
    );
    assert.match(ordersSrc, /cancellationPreview\.noAutomaticRefundNotice/);

    // Verificar que la lógica y el mensaje completo de cancelación de pedido pagado permanecen intactos
    const preview = buildCancellationPreview("paid", [
      {
        id: "mov-1",
        order_id: "ord-1",
        order_item_id: "item-1",
        product_id: "prod-1",
        product_name_snapshot: "Mouse USB de prueba",
        product_sku_snapshot: "TEST-001",
        movement_type: "sale_deduction",
        quantity: 2,
        stock_before: 5,
        stock_after: 3,
        inventory_mode_at_movement: "tracked",
        admin_user_id: "admin-1",
        operation_key: "confirm-ord-1",
        reversed_movement_id: null,
        notes: null,
        created_at: "2026-12-10T15:00:00.000Z",
      },
    ]);
    assert.equal(preview.allowed, true);
    assert.equal(preview.willRestoreInventory, true);
    assert.equal(preview.restorations[0]?.quantity, 2);
    assert.match(preview.noAutomaticRefundNotice, /NO realiza devoluciones automáticas de dinero/i);
    assert.match(preview.noAutomaticRefundNotice, /reembolsos/i);
    assert.match(preview.noAutomaticRefundNotice, /comisiones/i);
  });

  it("3. Ningún aviso de advertencia auditado utiliza texto ámbar de bajo contraste en modo claro", () => {
    const auditedFiles = [
      "src/components/admin/OrdersPanel.tsx",
      "src/components/admin/PricingSection.tsx",
      "src/components/admin/ProfitabilityCalculatorCard.tsx",
      "src/routes/catalogo.tsx",
      "src/routes/producto.$slug.tsx",
      "src/components/site/ProductCard.tsx",
    ];

    const lowContrastLightAmber = /(^|[^:])text-amber-(100|200|300|400|500|600)\b/;
    for (const relPath of auditedFiles) {
      const content = readFileSync(resolve(process.cwd(), relPath), "utf8");
      assert.equal(
        lowContrastLightAmber.test(content),
        false,
        `Se detectó texto ámbar de bajo contraste en modo claro en ${relPath}`,
      );
    }
  });
});
