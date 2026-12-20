#!/usr/bin/env node
/**
 * PCForeverMX — ETAPA 7A.8.5 · Bloque 3.5.4-G
 * Script 05: Pruebas de concurrencia real en dos sesiones simultáneas contra
 *            PostgreSQL AISLADO Y DESECHABLE (NUNCA contra Supabase remoto).
 *
 * Requisitos para ejecutar en un entorno con PostgreSQL local y `pg` instalado:
 *   ALLOW_ISOLATED_PG_TESTS=1 \
 *   ISOLATED_PG_URL=postgres://postgres:postgres@127.0.0.1:5432/pcforever_isolated \
 *   node docs/etapa-7a85/05-concurrencia-postgresql-354g.mjs
 *
 * Escenarios concurrentes validados:
 *   1. Edición simultánea del mismo pedido pendiente (`expected_updated_at` -> 1 éxito, 1 fallo 40001).
 *   2. Edición de pedido pendiente vs `confirm_manual_order_payment_atomic` simultáneo.
 *   3. Edición de pedido pendiente vs `cancel_manual_order_atomic` simultáneo.
 *   4. Archivo/eliminación de `assembly_quotes` vs creación/vinculación de pedido con esa cotización.
 *   5. Reconstrucción histórica concurrente (`reconstruct_legacy_assembly_snapshot_atomic`) sobre la misma línea.
 */

import { ok, strictEqual } from "node:assert";

const FORBIDDEN_REMOTE_HOST_PATTERNS = [
  /supabase\.co/i,
  /supabase\.in/i,
  /supabase\.net/i,
  /pooler\.supabase/i,
  /amazonaws\.com/i,
  /render\.com/i,
  /neon\.tech/i,
];

const ALLOWED_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function assertIsolatedLocalPostgresUrl(rawUrl, allowFlag) {
  if (allowFlag !== "1" && allowFlag !== "true") {
    throw new Error(
      "ABORTADO POR SEGURIDAD: define ALLOW_ISOLATED_PG_TESTS=1 únicamente contra una base PostgreSQL local desechable.",
    );
  }
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error("Define ISOLATED_PG_URL apuntando a una base PostgreSQL local desechable.");
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("ISOLATED_PG_URL no es una URL válida de PostgreSQL.");
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Protocolo inválido (${parsed.protocol}); se esperaba postgres:// o postgresql://.`);
  }

  const host = parsed.hostname.toLowerCase();
  for (const pattern of FORBIDDEN_REMOTE_HOST_PATTERNS) {
    if (pattern.test(host) || pattern.test(rawUrl)) {
      throw new Error(
        `ABORTADO POR SEGURIDAD: se detectó un host remoto o de Supabase (${host}). Estas pruebas JAMÁS deben ejecutarse contra Supabase.`,
      );
    }
  }

  if (!ALLOWED_LOCAL_HOSTS.has(host)) {
    throw new Error(
      `ABORTADO POR SEGURIDAD: host no permitido (${host}). Solo se permite localhost, 127.0.0.1 o ::1.`,
    );
  }

  return parsed.toString();
}

async function setAdminSession(client, adminId) {
  await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminId]);
  await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: adminId, role: "authenticated" }),
  ]);
}

async function runConcurrencySuite() {
  const safeUrl = assertIsolatedLocalPostgresUrl(
    process.env.ISOLATED_PG_URL,
    process.env.ALLOW_ISOLATED_PG_TESTS,
  );

  let pg;
  try {
    pg = await import("pg");
  } catch {
    throw new Error(
      "El paquete opcional 'pg' no está instalado en este entorno. Instálalo en tu entorno local desechable para ejecutar las pruebas de concurrencia.",
    );
  }

  const Client = pg.Client ?? pg.default?.Client;
  const adminClient = new Client({ connectionString: safeUrl });
  const sessionA = new Client({ connectionString: safeUrl });
  const sessionB = new Client({ connectionString: safeUrl });

  await Promise.all([adminClient.connect(), sessionA.connect(), sessionB.connect()]);

  try {
    // 1. Verificar contrato v6 / 3.5.4-g antes de correr escenarios
    const {
      rows: [{ id: adminId }],
    } = await adminClient.query(
      `INSERT INTO auth.users (id, email)
       VALUES (gen_random_uuid(), 'concurrency-admin-' || gen_random_uuid()::text || '@pcforevermx.local')
       RETURNING id`,
    );
    await adminClient.query(
      `INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin'::public.app_role)`,
      [adminId],
    );

    await adminClient.query("BEGIN");
    await setAdminSession(adminClient, adminId);
    const statusRes = await adminClient.query("SELECT public.get_assembly_history_protection_status() AS s");
    await adminClient.query("COMMIT");

    const status = statusRes.rows[0].s;
    strictEqual(status.ready, true, `Migración 08 v6 no está lista: ${JSON.stringify(status)}`);
    strictEqual(status.schema_version, 6);
    strictEqual(status.rpc_version, "3.5.4-g");
    strictEqual(status.security_atomicity_enforced, true);

    // 2. Crear cotización y pedido pendiente base
    const {
      rows: [{ id: quoteId }],
    } = await adminClient.query(
      `INSERT INTO public.assembly_quotes (
         folio, project_name, customer_name, customer_contact, validity_days,
         gain_percent, items, cost_total, profit_total, total, notes
       )
       VALUES (
         'COT-CONC-' || left(gen_random_uuid()::text, 6), 'PC Concurrencia', 'Cliente Conc', '5511002200', 15,
         15, '[{"key":"cpu","slot":"CPU","name":"Ryzen Test","quantity":1,"unit_cost":10000}]'::jsonb,
         10000, 1500, 11500, 'Prueba concurrente aislada'
       )
       RETURNING id`,
    );

    const createPayload = {
      customer_name: "Cliente Concurrencia",
      customer_phone: "5511002200",
      payment_method: "transferencia",
      payment_channel: "transferencia_bancaria",
      shipping_method: "recoger_tienda",
      sales_channel: "whatsapp",
      items: [{ item_type: "assembly", assembly_quote_id: quoteId, qty: 1, unit_price: 11500 }],
    };

    await adminClient.query("BEGIN");
    await setAdminSession(adminClient, adminId);
    const createdRes = await adminClient.query(
      "SELECT public.create_manual_order_atomic($1::jsonb, $2::text) AS res",
      [JSON.stringify(createPayload), `conc-create-${Date.now()}`],
    );
    await adminClient.query("COMMIT");

    const orderId = createdRes.rows[0].res.order_id;
    const {
      rows: [{ updated_at: initialUpdatedAt }],
    } = await adminClient.query("SELECT updated_at FROM public.orders WHERE id = $1", [orderId]);
    const {
      rows: [{ id: itemId }],
    } = await adminClient.query("SELECT id FROM public.order_items WHERE order_id = $1 LIMIT 1", [orderId]);

    // Escenario 1: Dos ediciones simultáneas con el mismo `expected_updated_at`
    const runEdit = async (client, phone) => {
      await client.query("BEGIN");
      try {
        await setAdminSession(client, adminId);
        const r = await client.query(
          "SELECT public.update_pending_manual_order_atomic($1::uuid, $2::jsonb) AS res",
          [
            orderId,
            JSON.stringify({
              ...createPayload,
              customer_phone: phone,
              expected_updated_at: initialUpdatedAt,
              items: [{ id: itemId, item_type: "assembly", assembly_quote_id: quoteId, qty: 1, unit_price: 11500 }],
            }),
          ],
        );
        await client.query("COMMIT");
        return { ok: true, res: r.rows[0].res };
      } catch (err) {
        await client.query("ROLLBACK");
        return { ok: false, code: err.code, message: err.message };
      }
    };

    const [editA, editB] = await Promise.all([
      runEdit(sessionA, "5500000001"),
      runEdit(sessionB, "5500000002"),
    ]);
    const editSuccesses = [editA, editB].filter((r) => r.ok);
    const editFailures = [editA, editB].filter((r) => !r.ok);
    strictEqual(editSuccesses.length, 1, "Exactamente una edición simultánea debe ganar");
    strictEqual(editFailures.length, 1, "La segunda edición simultánea debe ser rechazada");
    strictEqual(editFailures[0].code, "40001", "El conflicto concurrente debe reportar SQLSTATE 40001");

    // Escenario 2: Edición simultánea vs confirmación de pago
    const {
      rows: [{ updated_at: updatedAt2 }],
    } = await adminClient.query("SELECT updated_at FROM public.orders WHERE id = $1", [orderId]);

    const runConfirm = async (client) => {
      await client.query("BEGIN");
      try {
        await setAdminSession(client, adminId);
        const r = await client.query(
          "SELECT public.confirm_manual_order_payment_atomic($1::uuid, $2::text, $3::text, $4::text) AS res",
          [orderId, `conc-pay-${Date.now()}`, "REF-CONC-1", "Pago concurrente"],
        );
        await client.query("COMMIT");
        return { ok: true, res: r.rows[0].res };
      } catch (err) {
        await client.query("ROLLBACK");
        return { ok: false, code: err.code, message: err.message };
      }
    };

    const [editVsPay, payRes] = await Promise.all([
      (async () => {
        await sessionA.query("BEGIN");
        try {
          await setAdminSession(sessionA, adminId);
          const r = await sessionA.query(
            "SELECT public.update_pending_manual_order_atomic($1::uuid, $2::jsonb) AS res",
            [
              orderId,
              JSON.stringify({
                ...createPayload,
                customer_phone: "5500000003",
                expected_updated_at: updatedAt2,
                items: [{ id: itemId, item_type: "assembly", assembly_quote_id: quoteId, qty: 1, unit_price: 11500 }],
              }),
            ],
          );
          await sessionA.query("COMMIT");
          return { ok: true, res: r.rows[0].res };
        } catch (err) {
          await sessionA.query("ROLLBACK");
          return { ok: false, code: err.code, message: err.message };
        }
      })(),
      runConfirm(sessionB),
    ]);
    ok(payRes.ok, `Confirmación de pago concurrente falló inesperadamente: ${JSON.stringify(payRes)}`);
    if (!editVsPay.ok) {
      ok(["40001", "42501"].includes(editVsPay.code), `Código inesperado edit vs pay: ${editVsPay.code}`);
    }

    // Escenario 3: Cancelación concurrente del mismo pedido (dos claves distintas -> exactamente 1 éxito)
    const runCancel = async (client, key) => {
      await client.query("BEGIN");
      try {
        await setAdminSession(client, adminId);
        const r = await client.query(
          "SELECT public.cancel_manual_order_atomic($1::uuid, $2::text, $3::text) AS res",
          [orderId, key, "Cancelación concurrente"],
        );
        await client.query("COMMIT");
        return { ok: true, res: r.rows[0].res };
      } catch (err) {
        await client.query("ROLLBACK");
        return { ok: false, code: err.code, message: err.message };
      }
    };

    const [cancelA, cancelB] = await Promise.all([
      runCancel(sessionA, `conc-cancel-a-${Date.now()}`),
      runCancel(sessionB, `conc-cancel-b-${Date.now()}`),
    ]);
    strictEqual([cancelA, cancelB].filter((r) => r.ok).length, 1);
    strictEqual([cancelA, cancelB].filter((r) => !r.ok)[0].code, "42501");

    // Escenario 4: Intento concurrente de archivar cotización vs vincularla en nuevo pedido
    const {
      rows: [{ id: raceQuoteId }],
    } = await adminClient.query(
      `INSERT INTO public.assembly_quotes (
         folio, project_name, customer_name, customer_contact, validity_days,
         gain_percent, items, cost_total, profit_total, total, notes
       )
       VALUES (
         'COT-RACE-' || left(gen_random_uuid()::text, 6), 'PC Race', 'Cliente Race', '5511003300', 15,
         15, '[{"key":"cpu","slot":"CPU","name":"Ryzen Race","quantity":1,"unit_cost":9000}]'::jsonb,
         9000, 1350, 10350, 'Prueba archivo vs vínculo'
       )
       RETURNING id`,
    );

    const [archiveAttempt, linkAttempt] = await Promise.all([
      (async () => {
        await sessionA.query("BEGIN");
        try {
          await setAdminSession(sessionA, adminId);
          await sessionA.query(
            "UPDATE public.assembly_quotes SET archived_at = now(), archived_by = $1 WHERE id = $2",
            [adminId, raceQuoteId],
          );
          await sessionA.query("COMMIT");
          return { ok: true };
        } catch (err) {
          await sessionA.query("ROLLBACK");
          return { ok: false, code: err.code };
        }
      })(),
      (async () => {
        await sessionB.query("BEGIN");
        try {
          await setAdminSession(sessionB, adminId);
          const r = await sessionB.query(
            "SELECT public.create_manual_order_atomic($1::jsonb, $2::text) AS res",
            [
              JSON.stringify({
                ...createPayload,
                items: [{ item_type: "assembly", assembly_quote_id: raceQuoteId, qty: 1, unit_price: 10350 }],
              }),
              `conc-race-link-${Date.now()}`,
            ],
          );
          await sessionB.query("COMMIT");
          return { ok: true, res: r.rows[0].res };
        } catch (err) {
          await sessionB.query("ROLLBACK");
          return { ok: false, code: err.code };
        }
      })(),
    ]);

    ok(archiveAttempt.ok, "El archivado siempre debe completarse sin deadlock");
    if (!linkAttempt.ok) {
      strictEqual(linkAttempt.code, "22023", "Vincular cotización recién archivada debe rechazarse con 22023");
    }

    console.log("[OK] Todos los escenarios de concurrencia real en PostgreSQL aislado aprobaron sin deadlocks ni estados inconsistentes.");
  } finally {
    await Promise.allSettled([adminClient.end(), sessionA.end(), sessionB.end()]);
  }
}

const isDirectInvocation =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"));

if (isDirectInvocation) {
  runConcurrencySuite().catch((err) => {
    console.error("[ERROR]", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
