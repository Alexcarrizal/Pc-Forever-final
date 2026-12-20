import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const ROOT = resolve(process.cwd());
const MIGRATIONS_DIR = resolve(ROOT, "supabase/migrations");
const DOCS_DIR = resolve(ROOT, "docs/etapa-7a85");

const M01_PATH = resolve(MIGRATIONS_DIR, "20261208000100_core_auth_and_catalog.sql");
const M03_PATH = resolve(MIGRATIONS_DIR, "20261208000300_manual_orders.sql");
const M08_PATH = resolve(
  MIGRATIONS_DIR,
  "20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const VERIFY_02_PATH = resolve(DOCS_DIR, "02-verificacion-posterior-migracion-08.sql");
const ISOLATED_04_PATH = resolve(DOCS_DIR, "04-pruebas-aisladas-postgresql-354g.sql");
const CONCURRENCY_05_PATH = resolve(DOCS_DIR, "05-concurrencia-postgresql-354g.mjs");

const m01Sql = readFileSync(M01_PATH, "utf8");
const m03Sql = readFileSync(M03_PATH, "utf8");
const m08Sql = readFileSync(M08_PATH, "utf8");
const verify02Sql = readFileSync(VERIFY_02_PATH, "utf8");
const isolated04Sql = readFileSync(ISOLATED_04_PATH, "utf8");
const concurrency05Js = readFileSync(CONCURRENCY_05_PATH, "utf8");

function stripSqlLineComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => (line.trim().startsWith("--") ? "" : line))
    .join("\n");
}

function extractFirstGroupAll(text: string, regex: RegExp): string[] {
  const results: string[] = [];
  for (const match of text.matchAll(regex)) {
    const group = match[1];
    if (typeof group === "string") {
      results.push(group);
    }
  }
  return results;
}

function extractCheckAllowedLiterals(sql: string, constraintName: string): Set<string> {
  const escaped = constraintName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`CONSTRAINT\\s+${escaped}\\s+CHECK\\s*\\(([\\s\\S]*?)\\n\\s*\\)`, "i");
  const match = sql.match(re);
  const body = match?.[1];
  assert.ok(body, `No se encontró la restricción canónica ${constraintName} en M03`);
  return new Set(extractFirstGroupAll(body, /'([a-z0-9_]+)'/g));
}

describe("Bloque 3.5.4-J.1 — Corrección de hallazgos B-01, H-02, H-03 y H-04", () => {
  it("B-01: M08 no contiene llamadas a public.has_role y la política de order_accounting_history usa private.has_role", () => {
    assert.match(
      m01Sql,
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+private\.has_role\s*\(/i,
      "M01 debe definir la función canónica private.has_role",
    );

    const m08WithoutComments = stripSqlLineComments(m08Sql);
    assert.equal(
      /\bpublic\.has_role\b/i.test(m08WithoutComments),
      false,
      "M08 no debe invocar public.has_role en ninguna sentencia SQL",
    );

    const policyMatch = m08Sql.match(
      /CREATE\s+POLICY\s+"Admins ven historial contable de pedidos"\s+ON\s+public\.order_accounting_history\s+FOR\s+SELECT\s+TO\s+authenticated\s+USING\s*\(([^;]+)\);/i,
    );
    const policyExpr = policyMatch?.[1]?.trim();
    assert.ok(
      policyExpr,
      'Debe existir la política RLS "Admins ven historial contable de pedidos" en public.order_accounting_history',
    );
    assert.equal(
      policyExpr,
      "private.has_role(auth.uid(), 'admin'::public.app_role)",
      "La política RLS de order_accounting_history debe invocar private.has_role(auth.uid(), 'admin'::public.app_role)",
    );

    const allM08Policies = [
      ...m08Sql.matchAll(
        /CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+public\.[a-z0-9_]+\s+FOR\s+SELECT\s+TO\s+authenticated\s+USING\s*\(([^;]+)\);/gi,
      ),
    ];
    assert.equal(allM08Policies.length, 4, "M08 debe definir exactamente 4 políticas RLS nuevas");
    for (const match of allM08Policies) {
      const policyName = match[1] ?? "(desconocida)";
      const usingExpr = (match[2] ?? "").trim();
      assert.equal(
        usingExpr,
        "private.has_role(auth.uid(), 'admin'::public.app_role)",
        `La política "${policyName}" debe usar private.has_role`,
      );
    }
  });

  it("H-02: public.order_accounting_history otorga GRANT ALL a service_role y mantiene mínimo privilegio para PUBLIC/anon/authenticated", () => {
    const newTables = [
      "public.order_assembly_snapshots",
      "public.order_assembly_snapshot_history",
      "public.order_assembly_snapshot_events",
      "public.order_accounting_history",
    ];

    for (const tableName of newTables) {
      const esc = tableName.replace(".", "\\.");
      assert.match(
        m08Sql,
        new RegExp(
          `REVOKE\\s+ALL\\s+ON\\s+TABLE\\s+${esc}\\s+FROM\\s+PUBLIC,\\s*anon,\\s*authenticated;`,
          "i",
        ),
        `Falta REVOKE ALL FROM PUBLIC, anon, authenticated en ${tableName}`,
      );
      assert.match(
        m08Sql,
        new RegExp(`GRANT\\s+SELECT\\s+ON\\s+TABLE\\s+${esc}\\s+TO\\s+authenticated;`, "i"),
        `Falta GRANT SELECT TO authenticated en ${tableName}`,
      );
      assert.match(
        m08Sql,
        new RegExp(`GRANT\\s+ALL\\s+ON\\s+TABLE\\s+${esc}\\s+TO\\s+service_role;`, "i"),
        `Falta GRANT ALL TO service_role en ${tableName}`,
      );
      assert.equal(
        new RegExp(
          `GRANT\\s+(?:ALL|INSERT|UPDATE|DELETE|TRUNCATE)\\s+ON\\s+TABLE\\s+${esc}\\s+TO\\s+(?:PUBLIC|anon|authenticated)\\b`,
          "i",
        ).test(m08Sql),
        false,
        `No debe concederse escritura directa ni ALL a PUBLIC/anon/authenticated sobre ${tableName}`,
      );
    }
  });

  it("H-03: scripts 04 y 05 usan exclusivamente valores canónicos de pago, canal y envío admitidos por M03", () => {
    const allowedPaymentMethods = extractCheckAllowedLiterals(
      m03Sql,
      "orders_payment_method_valid",
    );
    const allowedPaymentChannels = extractCheckAllowedLiterals(
      m03Sql,
      "orders_payment_channel_valid",
    );
    const allowedShippingMethods = extractCheckAllowedLiterals(
      m03Sql,
      "orders_shipping_method_valid",
    );

    assert.ok(allowedPaymentMethods.has("transferencia"));
    assert.ok(allowedPaymentChannels.has("transferencia_bancaria"));
    assert.ok(allowedShippingMethods.has("recoger_tienda"));

    assert.equal(
      /'(transfer|pickup)'/.test(isolated04Sql),
      false,
      "Script 04 no debe contener los literales no canónicos 'transfer' ni 'pickup'",
    );

    const sql04PaymentMethods = extractFirstGroupAll(
      isolated04Sql,
      /'payment_method',\s*'([a-z0-9_]+)'/g,
    );
    const sql04PaymentChannels = extractFirstGroupAll(
      isolated04Sql,
      /'payment_channel',\s*'([a-z0-9_]+)'/g,
    );
    const sql04ShippingMethods = extractFirstGroupAll(
      isolated04Sql,
      /'shipping_method',\s*'([a-z0-9_]+)'/g,
    );

    assert.equal(sql04PaymentMethods.length, 4, "Script 04 debe probar 4 payloads JSONB de pago");
    assert.equal(sql04PaymentChannels.length, 4, "Script 04 debe probar 4 payloads JSONB de canal");
    assert.equal(sql04ShippingMethods.length, 4, "Script 04 debe probar 4 payloads JSONB de envío");

    for (const value of sql04PaymentMethods) {
      assert.ok(allowedPaymentMethods.has(value), `payment_method inválido en script 04: ${value}`);
    }
    for (const value of sql04PaymentChannels) {
      assert.ok(
        allowedPaymentChannels.has(value),
        `payment_channel inválido en script 04: ${value}`,
      );
    }
    for (const value of sql04ShippingMethods) {
      assert.ok(
        allowedShippingMethods.has(value),
        `shipping_method inválido en script 04: ${value}`,
      );
    }

    assert.match(
      isolated04Sql,
      /'PCF-SPOOF-0001',\s*'Cliente Spoof',\s*'5511223344',\s*'pending',\s*1000,\s*1000,\s*'transferencia',\s*'transferencia_bancaria',\s*'recoger_tienda',\s*'whatsapp'/,
      "El INSERT de prueba de suplantación en script 04 debe usar transferencia / transferencia_bancaria / recoger_tienda",
    );

    assert.equal(
      /["'](transfer|pickup)["']/.test(concurrency05Js),
      false,
      "Script 05 no debe contener 'transfer' ni 'pickup'",
    );

    const js05Methods = extractFirstGroupAll(concurrency05Js, /payment_method:\s*"([a-z0-9_]+)"/g);
    const js05Channels = extractFirstGroupAll(
      concurrency05Js,
      /payment_channel:\s*"([a-z0-9_]+)"/g,
    );
    const js05Shippings = extractFirstGroupAll(
      concurrency05Js,
      /shipping_method:\s*"([a-z0-9_]+)"/g,
    );

    assert.ok(js05Methods.length >= 1);
    assert.ok(js05Channels.length >= 1);
    assert.ok(js05Shippings.length >= 1);
    for (const value of js05Methods) {
      assert.ok(allowedPaymentMethods.has(value), `payment_method inválido en script 05: ${value}`);
    }
    for (const value of js05Channels) {
      assert.ok(
        allowedPaymentChannels.has(value),
        `payment_channel inválido en script 05: ${value}`,
      );
    }
    for (const value of js05Shippings) {
      assert.ok(
        allowedShippingMethods.has(value),
        `shipping_method inválido en script 05: ${value}`,
      );
    }
  });

  it("H-04: script 02 coincide exactamente con los 14 índices reales de M08 (incluidos los 9 de historial/eventos)", () => {
    const realM08Indexes = [
      ...new Set(
        extractFirstGroupAll(
          m08Sql,
          /CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?\s+([a-z0-9_]+)\s+ON\s+public\./gi,
        ),
      ),
    ].sort();

    assert.equal(realM08Indexes.length, 14, "M08 debe crear exactamente 14 índices en public");

    const idxBlockMatch = verify02Sql.match(/AND\s+indexname\s+IN\s*\(([\s\S]*?)\)\s*ORDER\s+BY/i);
    const idxBlock = idxBlockMatch?.[1];
    assert.ok(idxBlock, "Script 02 debe contener la consulta de auditoría de índices");

    const listedIndexes = extractFirstGroupAll(idxBlock, /'([a-z0-9_]+)'/g).sort();

    assert.deepEqual(
      listedIndexes,
      realM08Indexes,
      "Los índices auditados en script 02 deben coincidir exactamente con los 14 índices reales de M08",
    );
  });

  it("H-04: scripts 02 y 04 listan exactamente las 24 funciones privadas y 8 RPCs públicas reales de M08", () => {
    const realPrivateFns = [
      ...new Set(
        extractFirstGroupAll(
          m08Sql,
          /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+private\.([a-z0-9_]+)\s*\(/gi,
        ),
      ),
    ].sort();

    const realPublicFns = [
      ...new Set(
        extractFirstGroupAll(
          m08Sql,
          /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+public\.([a-z0-9_]+)\s*\(/gi,
        ),
      ),
    ].sort();

    assert.equal(realPrivateFns.length, 24, "M08 debe definir exactamente 24 funciones privadas");
    assert.equal(realPublicFns.length, 8, "M08 debe definir exactamente 8 RPCs públicas");

    for (const [label, content] of [
      ["02-verificacion-posterior", verify02Sql],
      ["04-pruebas-aisladas", isolated04Sql],
    ] as const) {
      assert.equal(
        content.includes("guard_archived_assembly_quote_mutation"),
        false,
        `${label} no debe contener el nombre obsoleto guard_archived_assembly_quote_mutation`,
      );
      assert.ok(
        content.includes("guard_assembly_quote_archived_readonly"),
        `${label} debe incluir guard_assembly_quote_archived_readonly`,
      );
      assert.ok(
        content.includes("resolve_admin_actor_identity"),
        `${label} debe incluir resolve_admin_actor_identity`,
      );
      assert.ok(
        content.includes("build_order_accounting_snapshot_json"),
        `${label} debe incluir build_order_accounting_snapshot_json`,
      );
    }

    const s02PrivateBlock = verify02Sql.match(
      /n\.nspname\s*=\s*'private'\s+AND\s+p\.proname\s+IN\s*\(([\s\S]*?)\)\)/i,
    )?.[1];
    assert.ok(s02PrivateBlock, "Script 02 debe auditar las funciones privadas de M08");
    const s02PrivateFns = extractFirstGroupAll(s02PrivateBlock, /'([a-z0-9_]+)'/g).sort();
    assert.deepEqual(
      s02PrivateFns,
      realPrivateFns,
      "Las funciones privadas en script 02 deben coincidir exactamente con M08",
    );

    const s02PublicBlock = verify02Sql.match(
      /n\.nspname\s*=\s*'public'\s+AND\s+p\.proname\s+IN\s*\(([\s\S]*?)\)\)/i,
    )?.[1];
    assert.ok(s02PublicBlock, "Script 02 debe auditar las RPCs públicas de M08");
    const s02PublicFns = extractFirstGroupAll(s02PublicBlock, /'([a-z0-9_]+)'/g).sort();
    assert.deepEqual(
      s02PublicFns,
      realPublicFns,
      "Las RPCs públicas en script 02 deben coincidir exactamente con M08",
    );

    const s04PrivateBlock = isolated04Sql.match(
      /v_private_fns\s+text\[\]\s*:=\s*ARRAY\[([\s\S]*?)\];/i,
    )?.[1];
    assert.ok(s04PrivateBlock, "Script 04 debe definir v_private_fns");
    const s04PrivateFns = extractFirstGroupAll(s04PrivateBlock, /'([a-z0-9_]+)'/g).sort();
    assert.deepEqual(
      s04PrivateFns,
      realPrivateFns,
      "v_private_fns en script 04 debe coincidir exactamente con las 24 funciones privadas de M08",
    );
  });

  it("Integridad: las migraciones canónicas M01–M07 permanecen intactas y el contrato v6 / 3.5.4-g no cambió", () => {
    const expectedCanonicalHashes: Record<string, string> = {
      "20261208000100_core_auth_and_catalog.sql": "3ec3e07d34d4cd01",
      "20261208000200_pricing_financing_and_quotes.sql": "4c9a0344a4d9f8be",
      "20261208000300_manual_orders.sql": "a2ec5f8081f2fa35",
      "20261208000400_rls_and_least_privilege.sql": "9024f6a6b3640bfa",
      "20261208000500_storage_product_images.sql": "e0ae42aa9968f215",
      "20261208000600_authorized_initial_seed.sql": "aca30dfa3a924b35",
      "20261210000700_commission_absorption_and_snapshots.sql": "aa7ab47b29629a43",
    };

    for (const [filename, expectedPrefix] of Object.entries(expectedCanonicalHashes)) {
      const bytes = readFileSync(resolve(MIGRATIONS_DIR, filename));
      const actualPrefix = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
      assert.equal(
        actualPrefix,
        expectedPrefix,
        `La migración canónica ${filename} no debe ser modificada`,
      );
    }

    assert.match(m08Sql, /'schema_version',\s*6\b/);
    assert.match(m08Sql, /'rpc_version',\s*'3\.5\.4-g'/);
  });
});
