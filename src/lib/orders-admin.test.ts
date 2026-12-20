import { strictEqual, deepStrictEqual } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

import {
  canAdminTransitionOrder,
  isOrderStatus,
  isPaidOrFulfilledStatus,
  ORDER_STATUSES,
  ORDER_STATUS_LABELS,
} from "@/lib/order-state";
import {
  isValidPostalCodeText,
  ORDER_SHIPPING_LABEL,
  ORDER_SHIPPING_METHODS,
} from "@/lib/orders.shared";

const ROOT = process.cwd();

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("order-state: estados generales y transiciones administrativas", () => {
  test("conserva exclusivamente los 5 estados generales compatibles con la base de datos", () => {
    deepStrictEqual([...ORDER_STATUSES], [
      "pending",
      "paid",
      "shipped",
      "delivered",
      "cancelled",
    ]);
    for (const status of ORDER_STATUSES) {
      strictEqual(isOrderStatus(status), true);
      strictEqual(Boolean(ORDER_STATUS_LABELS[status]), true);
    }
  });

  test("rechaza estados técnicos exclusivos de pagos directos CLIP", () => {
    const removedClipStatuses = [
      "payment_created",
      "clip_uncertain",
      "clip_error",
      "rejected",
      "failed",
      "expired",
    ];
    for (const status of removedClipStatuses) {
      strictEqual(isOrderStatus(status), false);
    }
  });

  test("identifica correctamente estados pagados o en cumplimiento", () => {
    strictEqual(isPaidOrFulfilledStatus("paid"), true);
    strictEqual(isPaidOrFulfilledStatus("shipped"), true);
    strictEqual(isPaidOrFulfilledStatus("delivered"), true);
    strictEqual(isPaidOrFulfilledStatus("pending"), false);
    strictEqual(isPaidOrFulfilledStatus("cancelled"), false);
  });

  test("permite únicamente las transiciones administrativas autorizadas", () => {
    strictEqual(canAdminTransitionOrder({ from: "pending", to: "paid" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "pending", to: "cancelled" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "paid", to: "cancelled" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "paid", to: "shipped" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "paid", to: "delivered" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "shipped", to: "delivered" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "pending", to: "pending" }).allowed, true);
    strictEqual(canAdminTransitionOrder({ from: "paid", to: "paid" }).allowed, true);
  });

  test("bloquea transiciones inválidas, regresivas o cancelación de pedidos enviados/entregados", () => {
    strictEqual(canAdminTransitionOrder({ from: "pending", to: "shipped" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "pending", to: "delivered" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "paid", to: "pending" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "shipped", to: "paid" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "shipped", to: "cancelled" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "delivered", to: "paid" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "delivered", to: "shipped" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "delivered", to: "cancelled" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "cancelled", to: "pending" }).allowed, false);
    strictEqual(canAdminTransitionOrder({ from: "cancelled", to: "paid" }).allowed, false);
  });
});

describe("orders.shared: métodos de envío y validación de código postal", () => {
  test("conserva los 4 métodos de envío actuales y sus etiquetas", () => {
    deepStrictEqual([...ORDER_SHIPPING_METHODS], [
      "recoger_tienda",
      "convenir",
      "uber",
      "paqueteria",
    ]);
    for (const method of ORDER_SHIPPING_METHODS) {
      strictEqual(Boolean(ORDER_SHIPPING_LABEL[method]), true);
    }
  });

  test("valida códigos postales mexicanos de 5 dígitos", () => {
    strictEqual(isValidPostalCodeText("01000"), true);
    strictEqual(isValidPostalCodeText("64000"), true);
    strictEqual(isValidPostalCodeText("1234"), false);
    strictEqual(isValidPostalCodeText("123456"), false);
    strictEqual(isValidPostalCodeText("ABCDE"), false);
    strictEqual(isValidPostalCodeText(null), false);
  });
});

describe("orders.functions.ts: contrato y protección de funciones de pedidos", () => {
  const ordersFnSource = readFileSync(resolve(ROOT, "src/lib/orders.functions.ts"), "utf8");

  test("expone únicamente las funciones autorizadas de pedidos manuales con autenticación y control admin", () => {
    const expectedFns = [
      "getMyOrders",
      "listAdminOrders",
      "getAdminOrderDetail",
      "getManualOrderFormOptions",
      "createManualOrder",
      "updatePendingManualOrder",
      "confirmManualOrderPayment",
      "cancelManualOrder",
      "transitionManualOrderStatus",
      "updateOrderOperationalFields",
      "updateOrderStatus",
      "reconstructLegacyAssemblySnapshot",
    ];
    for (const fnName of expectedFns) {
      strictEqual(ordersFnSource.includes(`export const ${fnName} =`), true, `Falta ${fnName}`);
    }

    strictEqual(ordersFnSource.includes("createClipOrder"), false);
    strictEqual(ordersFnSource.includes("getOrderStatus"), false);
    strictEqual(ordersFnSource.includes("recoverGuestOrderAccess"), false);
    strictEqual(ordersFnSource.includes("verifyGuestOrderRecovery"), false);
    strictEqual(ordersFnSource.includes("reconcileAdminClipOrder"), false);
    strictEqual(ordersFnSource.includes("resolveAdminOrderInventoryIssue"), false);
    strictEqual(ordersFnSource.includes("getAdminClipDiagnostics"), false);

    const authMiddlewareMatches =
      ordersFnSource.match(/middleware\(\[requireSupabaseAuth\]\)/g) ?? [];
    strictEqual(authMiddlewareMatches.length, expectedFns.length);
    const adminCheckMatches = ordersFnSource.match(/await assertAdmin\(context\)/g) ?? [];
    strictEqual(adminCheckMatches.length, expectedFns.length - 1);
  });

  test("usa selección explícita de columnas y ejecuta todas las mutaciones vía RPCs atómicos (cero UPDATE directo)", () => {
    strictEqual(ordersFnSource.includes('select("*")'), false);
    strictEqual(ordersFnSource.includes("supabaseAdmin"), false);
    strictEqual(ordersFnSource.includes("clip_checkout_id"), false);
    strictEqual(ordersFnSource.includes("clip_payment_id"), false);
    strictEqual(ordersFnSource.includes("clip_payload"), false);
    strictEqual(ordersFnSource.includes("release_clip_order_atomic"), false);
    strictEqual(ordersFnSource.includes('.from("orders")\n      .update('), false);
    strictEqual(ordersFnSource.includes('rpc("create_manual_order_atomic"'), true);
    strictEqual(ordersFnSource.includes('rpc("confirm_manual_order_payment_atomic"'), true);
    strictEqual(ordersFnSource.includes('rpc("cancel_manual_order_atomic"'), true);
    strictEqual(ordersFnSource.includes('rpc("transition_manual_order_status_atomic"'), true);
  });
});

describe("Etapa 4C.3.B: regresión de eliminación de infraestructura de pagos directos", () => {
  test("los archivos de infraestructura de servidor CLIP, OTP, Resend y order-pricing fueron eliminados", () => {
    const deletedFiles = [
      "src/lib/clip.server.ts",
      "src/lib/clip-verification.server.ts",
      "src/routes/api/public/clip-webhook.ts",
      "src/lib/checkout.functions.ts",
      "src/lib/order-recovery.server.ts",
      "src/lib/email-provider.server.ts",
      "src/lib/order-pricing.ts",
      "src/routes/pago.tsx",
    ];
    for (const relPath of deletedFiles) {
      strictEqual(existsSync(resolve(ROOT, relPath)), false);
    }
  });

  test("routeTree.gen.ts no registra rutas de pago directo ni webhooks CLIP", () => {
    const routeTree = readFileSync(resolve(ROOT, "src/routeTree.gen.ts"), "utf8");
    strictEqual(routeTree.includes("clip-webhook"), false);
    strictEqual(routeTree.includes("/pago"), false);
    strictEqual(routeTree.includes("PagoRoute"), false);
  });

  test("no existen llamadas a APIs externas de CLIP ni Resend ni funciones de cobro en src/", () => {
    const forbiddenInRuntime = [
      "api.payclip.com",
      "api.resend.com",
      "createClipOrder",
      "recoverGuestOrderAccess",
      "verifyGuestOrderRecovery",
      "reconcileAdminClipOrder",
      "resolveAdminOrderInventoryIssue",
      "getAdminClipDiagnostics",
      "CLIP_DIRECT_CHECKOUT_ENABLED",
      "VITE_CLIP_DIRECT_CHECKOUT_ENABLED",
      "ORDER_STATUS_SIGNING_SECRET",
      "RESEND_API_KEY",
    ];

    const srcFiles = walkFiles(resolve(ROOT, "src")).filter(
      (f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"),
    );

    for (const file of srcFiles) {
      const content = readFileSync(file, "utf8");
      for (const token of forbiddenInRuntime) {
        strictEqual(
          content.includes(token),
          false,
          `Referencia prohibida "${token}" encontrada en ${file}`,
        );
      }
    }
  });

  test(".env.example no contiene variables exclusivas de pagos directos, OTP ni Resend y conserva Supabase y APP_PUBLIC_URL", () => {
    const envExample = readFileSync(resolve(ROOT, ".env.example"), "utf8");
    const removedVars = [
      "VITE_CLIP_DIRECT_CHECKOUT_ENABLED",
      "CLIP_DIRECT_CHECKOUT_ENABLED",
      "CLIP_ENVIRONMENT",
      "CLIP_SANDBOX_API_KEY",
      "CLIP_SANDBOX_SECRET_KEY",
      "CLIP_SANDBOX_WEBHOOK_SECRET",
      "CLIP_API_KEY",
      "CLIP_SECRET_KEY",
      "CLIP_WEBHOOK_SECRET",
      "CLIP_CHECKOUT_TTL_MINUTES",
      "ORDER_STATUS_SIGNING_SECRET",
      "TRUST_PROXY",
      "TRUSTED_PROXY_HOPS",
      "EMAIL_PROVIDER",
      "EMAIL_FROM",
      "RESEND_API_KEY",
      "GUEST_RECOVERY_CODE_TTL_MINUTES",
      "GUEST_RECOVERY_RESEND_COOLDOWN_SECONDS",
    ];

    for (const envVar of removedVars) {
      strictEqual(envExample.includes(envVar), false);
    }

    for (const keptVar of [
      "VITE_SUPABASE_URL",
      "VITE_SUPABASE_ANON_KEY",
      "SUPABASE_URL",
      "SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "APP_PUBLIC_URL",
    ]) {
      strictEqual(envExample.includes(keptVar), true);
    }
  });

  test("conserva protección CSRF en src/start.ts y módulos de financiamiento manual", () => {
    const startTs = readFileSync(resolve(ROOT, "src/start.ts"), "utf8");
    strictEqual(startTs.includes("createCsrfMiddleware"), true);
    strictEqual(existsSync(resolve(ROOT, "src/lib/financing.ts")), true);
    strictEqual(existsSync(resolve(ROOT, "src/lib/financing-public.ts")), true);
    strictEqual(existsSync(resolve(ROOT, "src/lib/financing.functions.ts")), true);
    strictEqual(existsSync(resolve(ROOT, "src/components/admin/FinancingConfigCard.tsx")), true);
  });
});
