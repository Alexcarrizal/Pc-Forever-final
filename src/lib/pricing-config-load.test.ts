import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_PRICING } from "@/lib/financing-defaults.server";
import { PricingConfigError } from "@/lib/pricing-admin.shared";
import {
  loadPricingAdminFromClient,
  loadPricingConfigFromClient,
  parsePricingConfigRows,
} from "@/lib/pricing-admin.server";

type QueryResult = { data: unknown; error: unknown };

function createMockSupabase(responses: {
  pricing_settings?: QueryResult | (() => Promise<QueryResult>);
  pricing_settings_rate?: QueryResult | (() => Promise<QueryResult>);
  site_settings?: QueryResult | (() => Promise<QueryResult>);
  pricing_margins?: QueryResult | (() => Promise<QueryResult>);
  categories?: QueryResult | (() => Promise<QueryResult>);
  product_pricing?: QueryResult | (() => Promise<QueryResult>);
}) {
  return {
    from(table: string) {
      let selectedCols = "*";
      const resolve = async (): Promise<QueryResult> => {
        if (table === "pricing_settings" && selectedCols.includes("usd_exchange_rate")) {
          const r = responses.pricing_settings_rate ?? responses.pricing_settings ?? { data: null, error: null };
          return typeof r === "function" ? r() : r;
        }
        const r =
          responses[table as keyof typeof responses] ?? { data: table.endsWith("settings") ? null : [], error: null };
        return typeof r === "function" ? r() : r;
      };

      const chain = {
        select(cols: string) {
          selectedCols = cols;
          return chain;
        },
        order() {
          return resolve();
        },
        maybeSingle() {
          return resolve();
        },
        then(onFulfilled: (v: QueryResult) => unknown, onRejected?: (e: unknown) => unknown) {
          return resolve().then(onFulfilled, onRejected);
        },
      };
      return chain;
    },
  };
}

describe("Bloque 3 (M3) — Validación estricta en loadConfig y getPricingAdmin", () => {
  it("1. Carga configuración existente y válida sin recurrir a valores predeterminados", async () => {
    const sb = createMockSupabase({
      pricing_settings: {
        data: {
          rounding: "ten",
          min_margin: 12,
          card_fee: 3.6,
          payment_fee: 3.6,
          payment_fee_iva: 16,
          msi_enabled: true,
          msi_min_amount: 500,
          msi_rates: { 3: 4.57, 6: 7.57, 9: 11.07, 12: 12.77, 18: 19.27, 24: 27.17 },
          other_fee: 1.5,
          green_threshold: 28,
          yellow_threshold: 16,
          wholesale_mode: "margin",
        },
        error: null,
      },
      site_settings: {
        data: {
          transfer_enabled: true,
          transfer_discount: 4,
          wholesale_enabled: true,
          wholesale_discount: 7,
          wholesale_min_qty: 5,
          msi_enabled_months: [3, 6, 12],
        },
        error: null,
      },
    });

    const result = await loadPricingConfigFromClient(sb);
    assert.equal(result.state, "valid");
    assert.deepEqual(result.missingTables, []);
    assert.equal(result.config.rounding, "ten");
    assert.equal(result.config.min_margin, 12);
    assert.equal(result.config.wholesale_mode, "margin");
    assert.equal(result.config.transfer_enabled, true);
    assert.equal(result.config.transfer_discount, 4);
    assert.deepEqual(result.config.msi_enabled_months, [3, 6, 12]);
  });

  it("2. Distingue configuración inexistente (data=null sin error) y aplica DEFAULT_PRICING de forma legítima", async () => {
    const sb = createMockSupabase({
      pricing_settings: { data: null, error: null },
      site_settings: { data: null, error: null },
    });

    const result = await loadPricingConfigFromClient(sb);
    assert.equal(result.state, "missing");
    assert.deepEqual(result.missingTables, ["pricing_settings", "site_settings"]);
    assert.deepEqual(result.config, DEFAULT_PRICING);
  });

  it("3. Clasifica errores de conexión sin devolver jamás DEFAULT_PRICING", async () => {
    const sbNetworkThrow = createMockSupabase({
      pricing_settings: async () => {
        throw new TypeError("fetch failed: ECONNREFUSED");
      },
    });
    await assert.rejects(
      () => loadPricingConfigFromClient(sbNetworkThrow),
      (err: unknown) => {
        assert.ok(err instanceof PricingConfigError);
        assert.equal(err.kind, "connection");
        assert.match(err.message, /Error de conexión/i);
        return true;
      },
    );

    const sbTimeout = createMockSupabase({
      pricing_settings: { data: null, error: null },
      site_settings: { data: null, error: { code: "08006", message: "connection failure" } },
    });
    await assert.rejects(
      () => loadPricingConfigFromClient(sbTimeout),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "connection" && err.source === "site_settings",
    );
  });

  it("4. Clasifica errores de permisos (RLS / 42501 / 403) en lugar de degradar a valores por defecto", async () => {
    const sb = createMockSupabase({
      pricing_settings: {
        data: null,
        error: { code: "42501", message: "permission denied for table pricing_settings", status: 403 },
      },
      site_settings: { data: null, error: null },
    });

    await assert.rejects(
      () => loadPricingConfigFromClient(sb),
      (err: unknown) =>
        err instanceof PricingConfigError &&
        err.kind === "permission" &&
        err.source === "pricing_settings",
    );
  });

  it("5. Clasifica errores de consulta SQL en pricing_settings, site_settings y cats.error en getPricingAdmin", async () => {
    const sbQueryErr = createMockSupabase({
      pricing_settings: { data: null, error: null },
      site_settings: { data: null, error: { code: "42703", message: "column msi_enabled_months does not exist" } },
    });
    await assert.rejects(
      () => loadPricingConfigFromClient(sbQueryErr),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "query" && err.source === "site_settings",
    );

    // Regresión específica M3: getPricingAdmin ahora valida cats.error
    const sbCatsErr = createMockSupabase({
      pricing_settings: { data: null, error: null },
      pricing_settings_rate: { data: { usd_exchange_rate: 19.5, exchange_rate_updated_at: null }, error: null },
      site_settings: { data: null, error: null },
      pricing_margins: { data: [], error: null },
      categories: { data: null, error: { code: "42P01", message: "relation categories does not exist" } },
      product_pricing: { data: [], error: null },
    });

    await assert.rejects(
      () => loadPricingAdminFromClient(sbCatsErr),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "query" && err.source === "categories",
    );
  });

  it("6. Rechaza datos inválidos o corruptos almacenados en BD en lugar de ocultarlos", () => {
    assert.throws(
      () => parsePricingConfigRows({ rounding: "invalido" }, null),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "invalid_data",
    );

    assert.throws(
      () => parsePricingConfigRows({ green_threshold: 10, yellow_threshold: 25 }, null),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "invalid_data",
    );

    assert.throws(
      () => parsePricingConfigRows(null, { msi_enabled_months: [3, 7] }),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "invalid_data",
    );

    assert.throws(
      () => parsePricingConfigRows({ payment_fee: -5 }, null),
      (err: unknown) => err instanceof PricingConfigError && err.kind === "invalid_data",
    );
  });

  it("expone categoryParents en loadPricingAdminFromClient cuando todas las consultas son válidas", async () => {
    const sb = createMockSupabase({
      pricing_settings: { data: null, error: null },
      pricing_settings_rate: { data: { usd_exchange_rate: 19.8, exchange_rate_updated_at: "2026-12-08T10:00:00Z" }, error: null },
      site_settings: { data: null, error: null },
      pricing_margins: { data: [{ id: "m1", name: "Otros", margin: 30, wholesale_margin: null, sort_order: 1 }], error: null },
      categories: {
        data: [
          { id: "c1", name: "Componentes", parent_id: null, pricing_margin_id: "m1" },
          { id: "c2", name: "Sub", parent_id: "c1", pricing_margin_id: null },
        ],
        error: null,
      },
      product_pricing: { data: [], error: null },
    });

    const loaded = await loadPricingAdminFromClient(sb);
    assert.equal(loaded.exchangeRate.rate, 19.8);
    assert.equal(loaded.categoryParents?.["c2"], "c1");
    assert.equal(loaded.categoryMargins["c1"], "m1");
  });
});
