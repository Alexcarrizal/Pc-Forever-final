import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { ORDER_STATUSES } from "./order-state";

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");
const ARCHIVE_LEGACY_DIR = path.join(ROOT, "docs", "archive", "supabase-migrations-legacy-26");
const ARCHIVE_SCHEMA_FILE = path.join(ROOT, "docs", "archive", "pcforevermx_schema_legacy.sql");
const TYPES_FILE = path.join(ROOT, "src", "integrations", "supabase", "types.ts");
const PRE_VERIFY_SQL = path.join(ROOT, "docs", "etapa-4c3c", "04-verificacion-previa.sql");
const POST_VERIFY_SQL = path.join(ROOT, "docs", "etapa-4c3c", "05-verificacion-posterior.sql");
const PRE_VERIFY_07_SQL = path.join(ROOT, "docs", "etapa-7a81", "01-verificacion-previa-migracion-07.sql");
const POST_VERIFY_07_SQL = path.join(ROOT, "docs", "etapa-7a81", "02-verificacion-posterior-migracion-07.sql");
const PRE_VERIFY_08_SQL = path.join(ROOT, "docs", "etapa-7a85", "01-verificacion-previa-migracion-08.sql");
const POST_VERIFY_08_SQL = path.join(ROOT, "docs", "etapa-7a85", "02-verificacion-posterior-migracion-08.sql");

const EXPECTED_MIGRATIONS = [
  "20261208000100_core_auth_and_catalog.sql",
  "20261208000200_pricing_financing_and_quotes.sql",
  "20261208000300_manual_orders.sql",
  "20261208000400_rls_and_least_privilege.sql",
  "20261208000500_storage_product_images.sql",
  "20261208000600_authorized_initial_seed.sql",
  // Migración incremental Etapa 7A.8 (aditiva; no modifica las 6 migraciones canónicas 01..06)
  "20261210000700_commission_absorption_and_snapshots.sql",
  // Migración aditiva Etapa 7A.8.5 · Fase 3.5.2 (protección histórica de cotizaciones y snapshots de ensambles)
  "20261216000800_assembly_quotes_protection_and_snapshots.sql",
];

const EXPECTED_PUBLIC_TABLES = [
  "assembly_quotes",
  "banners",
  "brands",
  "categories",
  "order_accounting_history",
  "order_admin_accounting",
  "order_assembly_snapshot_events",
  "order_assembly_snapshot_history",
  "order_assembly_snapshots",
  "order_events",
  "order_inventory_movements",
  "order_items",
  "orders",
  "pricing_margins",
  "pricing_settings",
  "product_pricing",
  "products",
  "profiles",
  "services",
  "site_settings",
  "user_roles",
];

const EXPECTED_ORDER_COLUMNS = [
  "id",
  "order_number",
  "user_id",
  "customer_name",
  "customer_email",
  "customer_phone",
  "sales_channel",
  "items",
  "subtotal",
  "discount_amount",
  "shipping_cost",
  "shipping_cost_pending",
  "fee",
  "total",
  "shipping_method",
  "shipping_address",
  "shipping_postal_code",
  "shipping_references",
  "shipping_carrier",
  "tracking_number",
  "payment_method",
  "payment_channel",
  "msi_months",
  "payment_reference",
  "payment_confirmed_at",
  "cancelled_at",
  "status",
  "notes",
  "created_at",
  "updated_at",
];

const EXPECTED_MANUAL_ORDER_RPCS = [
  "list_admin_registered_customers",
  "create_manual_order_atomic",
  "update_pending_manual_order_atomic",
  "confirm_manual_order_payment_atomic",
  "cancel_manual_order_atomic",
  "transition_manual_order_status_atomic",
  "update_order_operational_fields_atomic",
];

const RENAMED_FINANCING_COLUMNS = [
  "payment_fee",
  "payment_fixed_fee",
  "payment_fee_iva",
  "payment_channel_rates",
  "financing_tariff_reference",
  "financing_tariff_updated_at",
  "msi_enabled",
  "msi_min_amount",
  "msi_rates",
];

const LEGACY_REMOVED_FINANCING_COLUMNS = [
  "clip_fee",
  "clip_fee_iva",
  "clip_msi_enabled",
  "clip_msi_min_amount",
  "clip_msi_rates",
];

const EXPECTED_PRICING_FUNCTIONS = [
  "category_margins_for",
  "cost_in_mxn",
  "recalc_product_sale_price",
  "round_catalog_price",
  "set_daily_usd_exchange_rate",
];

const FORBIDDEN_SQL_ARTIFACTS = [
  "inventory_reservations",
  "order_inventory_allocations",
  "clip_webhook_events",
  "order_alerts",
  "recovery_rate_limits",
  "guest_order_verification_challenges",
  "create_clip_order_atomic",
  "attach_clip_checkout_atomic",
  "release_clip_order_atomic",
  "confirm_clip_order_payment_atomic",
  "resolve_order_inventory_issue_atomic",
  "register_clip_webhook_event_atomic",
  "complete_clip_webhook_event_atomic",
  "record_order_alert_atomic",
  "check_recovery_rate_limit_atomic",
  "create_guest_order_verification_challenge_atomic",
  "verify_guest_order_verification_challenge_atomic",
  "assert_service_role_caller",
  "clip_checkout_id",
  "clip_payment_id",
  "clip_payload",
  "idempotency_key",
  "checkout_session_token_hash",
  "checkout_attempt_id",
  "payment_url",
  "payment_expires_at",
  "payment_status_detail",
  "inventory_status",
  "inventory_notes",
  "inventory_resolved_at",
  "inventory_resolved_by",
  "clip_last_synced_at",
  "clip_sync_error",
  "pc-gamer-forge-rtx4070",
  "laptop-asus-rog-strix-g16",
  "monitor-msi-optix-27",
  "ssd-kingston-nv3-2tb",
];

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function readAllCanonicalSql(): { byFile: Record<string, string>; combined: string; combinedCode: string } {
  const byFile: Record<string, string> = {};
  for (const name of EXPECTED_MIGRATIONS) {
    byFile[name] = fs.readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");
  }
  const combined = Object.values(byFile).join("\n");
  const combinedCode = stripSqlComments(combined);
  return { byFile, combined, combinedCode };
}

describe("Coherencia estática entre paquete SQL canónico, types.ts y código (Etapa 4C.3.C)", () => {
  it("mantiene exactamente las 6 migraciones canónicas ordenadas y archiva las 26 originales + esquema legado", () => {
    const activeFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    assert.deepEqual(activeFiles, EXPECTED_MIGRATIONS);

    const archivedLegacyFiles = fs.readdirSync(ARCHIVE_LEGACY_DIR).filter((f) => f.endsWith(".sql"));
    assert.equal(archivedLegacyFiles.length, 26);
    assert.equal(fs.existsSync(ARCHIVE_SCHEMA_FILE), true);
    assert.equal(fs.existsSync(path.join(ROOT, "supabase", "pcforevermx_schema.sql")), false);

    const { byFile } = readAllCanonicalSql();
    for (const [name, content] of Object.entries(byFile)) {
      const code = stripSqlComments(content).trim();
      assert.ok(code.startsWith("BEGIN;"), `${name} debe iniciar con BEGIN;`);
      assert.ok(code.endsWith("COMMIT;"), `${name} debe terminar con COMMIT;`);
    }
  });

  it("elimina definitivamente del paquete SQL activo toda infraestructura CLIP directa, OTP, Resend, buckets excluidos y productos demo", () => {
    const { combinedCode } = readAllCanonicalSql();

    for (const artifact of FORBIDDEN_SQL_ARTIFACTS) {
      assert.equal(
        combinedCode.includes(artifact),
        false,
        `El paquete SQL canónico no debe contener el objeto retirado: ${artifact}`,
      );
    }

    for (const oldCol of LEGACY_REMOVED_FINANCING_COLUMNS) {
      assert.equal(
        new RegExp(`\\b${oldCol}\\b`).test(combinedCode),
        false,
        `La columna renombrada antigua ${oldCol} no debe existir en SQL canónico`,
      );
    }

    assert.equal(combinedCode.includes("videos-productos"), false);
    assert.equal(combinedCode.includes("fichas-tecnicas"), false);
    assert.equal(combinedCode.includes("datasheet_url"), false);
    assert.equal(fs.readFileSync(TYPES_FILE, "utf8").includes("datasheet_url"), false);
    assert.equal(fs.existsSync(path.join(ROOT, "src", "routes", "api", "public", "video.$name.ts")), false);
    assert.equal(combinedCode.includes("INSERT INTO public.products"), false);
  });

  it("alinea las 17 tablas public.*, 5 funciones de precios, 7 RPCs de pedidos, columnas de financiamiento/apartado y 30 columnas de orders entre SQL y types.ts", () => {
    const { combinedCode, byFile } = readAllCanonicalSql();
    const typesSource = fs.readFileSync(TYPES_FILE, "utf8");

    for (const table of EXPECTED_PUBLIC_TABLES) {
      assert.ok(
        new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`).test(combinedCode),
        `Falta CREATE TABLE public.${table} en migraciones canónicas`,
      );
      assert.ok(
        new RegExp(`\\b${table}: \\{`).test(typesSource),
        `Falta la tabla ${table} en src/integrations/supabase/types.ts`,
      );
      assert.ok(
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`).test(combinedCode),
        `Falta ENABLE ROW LEVEL SECURITY para public.${table}`,
      );
    }

    // Ninguna tabla en el esquema `private`
    assert.equal(/CREATE TABLE[^;]*\bprivate\./i.test(combinedCode), false);

    // Columnas comerciales en site_settings (formas de pago y apartado informativo)
    const coreSql = stripSqlComments(byFile["20261208000100_core_auth_and_catalog.sql"]!);
    for (const col of ["enabled_payment_methods", "layaway_enabled", "layaway_info_text"]) {
      assert.ok(new RegExp(`\\b${col}\\b`).test(coreSql), `Falta ${col} en migración 01`);
      assert.ok(new RegExp(`\\b${col}:`).test(typesSource), `Falta ${col} en types.ts`);
    }

    // Columnas de financiamiento en pricing_settings (SQL y types.ts)
    const pricingSql = stripSqlComments(byFile["20261208000200_pricing_financing_and_quotes.sql"]!);
    for (const col of RENAMED_FINANCING_COLUMNS) {
      assert.ok(new RegExp(`\\b${col}\\b`).test(pricingSql), `Falta ${col} en migración 02`);
      assert.ok(new RegExp(`\\b${col}:`).test(typesSource), `Falta ${col} en types.ts`);
    }
    for (const oldCol of LEGACY_REMOVED_FINANCING_COLUMNS) {
      assert.equal(new RegExp(`\\b${oldCol}\\b`).test(typesSource), false, `Quedó ${oldCol} en types.ts`);
    }

    // 5 funciones de precios en SQL y types.ts
    for (const fn of EXPECTED_PRICING_FUNCTIONS) {
      assert.ok(
        new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`).test(pricingSql),
        `Falta función public.${fn} en migración 02`,
      );
      assert.ok(new RegExp(`\\b${fn}: \\{`).test(typesSource), `Falta RPC ${fn} en types.ts`);
    }

    // 30 columnas exactas en orders, 7 RPCs de pedidos y coherencia con ORDER_STATUSES
    const ordersSql = stripSqlComments(byFile["20261208000300_manual_orders.sql"]!);
    for (const col of EXPECTED_ORDER_COLUMNS) {
      assert.ok(new RegExp(`\\b${col}\\b`).test(ordersSql), `Falta columna orders.${col} en migración 03`);
    }
    for (const accCol of [
      "payment_fixed_fee_mxn",
      "payment_channel_snapshot",
      "actual_commission_amount",
      "actual_net_amount",
      "commission_reconciled_at",
    ]) {
      assert.ok(
        new RegExp(`\\b${accCol}\\b`).test(ordersSql),
        `Falta columna order_admin_accounting.${accCol} en migración 03`,
      );
      assert.ok(new RegExp(`\\b${accCol}:`).test(typesSource), `Falta ${accCol} en types.ts`);
    }
    for (const rpc of EXPECTED_MANUAL_ORDER_RPCS) {
      assert.ok(
        new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc}\\(`).test(ordersSql),
        `Falta RPC public.${rpc} en migración 03`,
      );
      assert.ok(new RegExp(`\\b${rpc}: \\{`).test(typesSource), `Falta RPC ${rpc} en types.ts`);
    }
    for (const status of ORDER_STATUSES) {
      assert.ok(ordersSql.includes(`'${status}'`), `Falta estado general '${status}' en migración 03`);
    }

    // Migración incremental 07 (Etapa 7A.8): absorción de comisiones y snapshots en order_admin_accounting
    const absorptionSql = stripSqlComments(
      byFile["20261210000700_commission_absorption_and_snapshots.sql"]!,
    );
    for (const col of [
      "commission_absorption_policies",
      "modality_key_snapshot",
      "original_amount",
      "agreed_final_amount",
      "commission_absorption_mode",
      "merchant_absorption_pct",
      "customer_absorption_pct",
      "customer_absorbed_commission_amount",
      "merchant_absorbed_commission_amount",
    ]) {
      assert.ok(new RegExp(`\\b${col}\\b`).test(absorptionSql), `Falta ${col} en migración 07`);
      assert.ok(new RegExp(`\\b${col}:`).test(typesSource), `Falta ${col} en types.ts`);
    }

    // Migración aditiva 08 (Etapa 7A.8.5 · Fase 3.5.2): archivado de cotizaciones y snapshots de ensambles
    const assemblyProtectionSql = stripSqlComments(
      byFile["20261216000800_assembly_quotes_protection_and_snapshots.sql"]!,
    );
    for (const col of [
      "archived_at",
      "archived_by",
      "schema_version",
      "unit_cost_total_with_iva",
      "line_cost_total_with_iva",
      "line_gross_profit",
      "line_gross_margin_pct",
    ]) {
      assert.ok(new RegExp(`\\b${col}\\b`).test(assemblyProtectionSql), `Falta ${col} en migración 08`);
      assert.ok(new RegExp(`\\b${col}:`).test(typesSource), `Falta ${col} en types.ts`);
    }

    // Storage: únicamente imagenes-productos con public = false
    const storageSql = stripSqlComments(byFile["20261208000500_storage_product_images.sql"]!);
    assert.ok(storageSql.includes("'imagenes-productos'"));
    assert.ok(/\bfalse\b/.test(storageSql));
    assert.equal(storageSql.includes("public = true"), false);
  });

  it("verifica que el seed autorizado (migración 06) incluya 12 categorías, 12 marcas, 20 márgenes, 9 servicios, 0 productos y elimine tarjetas-de-video y gamer", () => {
    const seedSql = stripSqlComments(
      fs.readFileSync(path.join(MIGRATIONS_DIR, "20261208000600_authorized_initial_seed.sql"), "utf8"),
    );

    const catBlock = seedSql.match(/INSERT INTO public\.categories[\s\S]*?ON CONFLICT/i)?.[0] ?? "";
    const brandBlock = seedSql.match(/INSERT INTO public\.brands[\s\S]*?ON CONFLICT/i)?.[0] ?? "";
    const marginBlock = seedSql.match(/INSERT INTO public\.pricing_margins[\s\S]*?ON CONFLICT/i)?.[0] ?? "";
    const serviceBlock = seedSql.match(/INSERT INTO public\.services[\s\S]*?ON CONFLICT/i)?.[0] ?? "";

    const countRows = (block: string) => (block.match(/\n\s*\('/g) ?? []).length;

    assert.equal(countRows(catBlock), 12, "Deben sembrarse exactamente 12 categorías");
    assert.equal(countRows(brandBlock), 12, "Deben sembrarse exactamente 12 marcas");
    assert.equal(countRows(marginBlock), 20, "Deben sembrarse exactamente 20 grupos de márgenes");
    assert.equal(countRows(serviceBlock), 9, "Deben sembrarse exactamente 9 servicios plantilla");
    assert.equal(seedSql.includes("INSERT INTO public.products"), false);
    assert.equal(seedSql.includes("INSERT INTO public.orders"), false);
    assert.equal(seedSql.includes("'tarjetas-de-video'"), false);
    assert.equal(seedSql.includes("'gamer'"), false);
  });

  it("asegura que los scripts de verificación previa y posterior sean 100% de solo lectura", () => {
    const forbiddenWritePattern = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i;

    for (const file of [
      PRE_VERIFY_SQL,
      POST_VERIFY_SQL,
      PRE_VERIFY_07_SQL,
      POST_VERIFY_07_SQL,
      PRE_VERIFY_08_SQL,
      POST_VERIFY_08_SQL,
    ]) {
      assert.equal(fs.existsSync(file), true, `Falta script de verificación ${path.basename(file)}`);
      const withoutComments = stripSqlComments(fs.readFileSync(file, "utf8"));
      const withoutStringLiterals = withoutComments.replace(/'(?:''|[^'])*'/g, "''");
      assert.equal(
        forbiddenWritePattern.test(withoutStringLiterals),
        false,
        `${path.basename(file)} contiene sentencias de escritura y debe ser estrictamente de solo lectura`,
      );
      assert.ok(/\bSELECT\b/i.test(withoutStringLiterals), `${path.basename(file)} debe contener consultas SELECT`);
    }
  });
});
