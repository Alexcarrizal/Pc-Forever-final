import { strictEqual, ok } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

const MIGRATION_03_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20261208000300_manual_orders.sql",
);
const MIGRATION_04_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20261208000400_rls_and_least_privilege.sql",
);
const MIGRATION_07_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20261210000700_commission_absorption_and_snapshots.sql",
);
const MIGRATION_08_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20261216000800_assembly_quotes_protection_and_snapshots.sql",
);
const REVERSION_08_PATH = resolve(process.cwd(), "docs/etapa-7a85/03-reversion-migracion-08.sql");
const ISOLATED_PG_TEST_PATH = resolve(
  process.cwd(),
  "docs/etapa-7a85/06-pruebas-reversion-postgresql-354i.sql",
);
const ORDERS_FUNCTIONS_PATH = resolve(process.cwd(), "src/lib/orders.functions.ts");
const ASSEMBLY_GUARD_PATH = resolve(process.cwd(), "src/lib/assembly-order-guard.ts");

function stripSqlLineComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "");
}

function extractCanonicalFunction(sql: string, fullName: string): string {
  const escaped = fullName.replace(/\./g, "\\.");
  const regex = new RegExp(`CREATE OR REPLACE FUNCTION ${escaped}\\s*\\([\\s\\S]*?\\n\\$\\$;`, "m");
  const match = sql.match(regex);
  ok(match, `No se encontró la función canónica ${fullName}`);
  return match[0];
}

describe("Bloque 3.5.4-I — Reversión integral, verificable y segura de Migración 08", () => {
  const m03Sql = readFileSync(MIGRATION_03_PATH, "utf8");
  const m04Sql = readFileSync(MIGRATION_04_PATH, "utf8");
  const m07Sql = readFileSync(MIGRATION_07_PATH, "utf8");
  const m08Sql = readFileSync(MIGRATION_08_PATH, "utf8");
  const revSql = readFileSync(REVERSION_08_PATH, "utf8");
  const revCodeOnly = stripSqlLineComments(revSql);
  const isolatedPgSql = readFileSync(ISOLATED_PG_TEST_PATH, "utf8");

  describe("1. Transaccionalidad, cero DROP CASCADE y orden estricto de dependencias", () => {
    test("envuelve toda la reversión en una sola transacción BEGIN; ... COMMIT;", () => {
      ok(/^\s*BEGIN;/m.test(revCodeOnly), "Debe iniciar con BEGIN;");
      ok(/\nCOMMIT;\s*$/m.test(revCodeOnly), "Debe cerrar con COMMIT;");

      const beginIdx = revCodeOnly.search(/^\s*BEGIN;/m);
      const commitIdx = revCodeOnly.search(/\nCOMMIT;\s*$/m);
      ok(beginIdx >= 0 && commitIdx > beginIdx);
    });

    test("no contiene ningún DROP ... CASCADE en todo el script de reversión", () => {
      // Eliminar literales de texto de mensajes (RAISE EXCEPTION/NOTICE) pero conservar sentencias SQL y EXECUTE
      const sqlOutsideMessages = revCodeOnly.replace(
        /RAISE\s+(?:EXCEPTION|NOTICE)[\s\S]*?;/gi,
        "/* RAISE */;",
      );
      const dropCascadeMatches = sqlOutsideMessages.match(/\bDROP\b[^;]*\bCASCADE\b/gi) ?? [];
      strictEqual(
        dropCascadeMatches.length,
        0,
        `Se detectaron sentencias prohibidas DROP ... CASCADE: ${dropCascadeMatches.join(" | ")}`,
      );
    });

    test("no ejecuta DELETE FROM ni TRUNCATE sobre datos históricos fuera de las funciones canónicas restauradas", () => {
      // Remover los cuerpos `AS $$ ... $$;` de las 8 funciones restauradas y los mensajes RAISE
      // para auditar únicamente las sentencias SQL directamente ejecutables durante la reversión.
      const withoutRestoredBodies = revCodeOnly
        .replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\n\$\$;/g, "/* RESTORED_FUNCTION */")
        .replace(/RAISE\s+(?:EXCEPTION|NOTICE)[\s\S]*?;/gi, "/* RAISE */;");

      strictEqual(
        /\bDELETE\s+FROM\b/i.test(withoutRestoredBodies),
        false,
        "La reversión jamás debe ejecutar DELETE FROM para forzar el paso",
      );
      strictEqual(
        /\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?(?:public\.|private\.)?[a-z_]/i.test(
          withoutRestoredBodies,
        ),
        false,
        "La reversión jamás debe ejecutar TRUNCATE sobre ninguna tabla",
      );
    });

    test("respeta el orden estricto de dependencias al retirar objetos y restaurar definiciones", () => {
      const posPreval = revSql.indexOf("FASE 1: PREVALIDACIÓN");
      const posDropTriggers = revSql.indexOf("FASE 2: RETIRAR TRIGGERS");
      const posDropPolicies = revSql.indexOf("FASE 3: RETIRAR POLÍTICAS RLS");
      const posRestoreFns = revSql.indexOf("FASE 4: RESTAURAR DEFINICIONES VERBATIM");
      const posDropM08Fns = revSql.indexOf("FASE 5: RETIRAR FUNCIONES EXCLUSIVAS");
      const posDropTables = revSql.indexOf("FASE 6: RETIRAR ÍNDICES Y TABLAS NUEVAS");
      const posRestoreConstraints = revSql.indexOf(
        "FASE 7: RESTAURAR RESTRICCIONES, FKs, ÍNDICES Y COLUMNAS",
      );
      const posRestorePrivs = revSql.indexOf("FASE 8: RESTAURAR MATRIZ EXACTA DE PRIVILEGIOS");
      const posPostCheck = revSql.indexOf("FASE 9: VERIFICACIÓN POSTERIOR OBLIGATORIA");
      const posCommit = revSql.lastIndexOf("COMMIT;");

      ok(posPreval > 0);
      ok(posPreval < posDropTriggers);
      ok(posDropTriggers < posDropPolicies);
      ok(posDropPolicies < posRestoreFns);
      ok(posRestoreFns < posDropM08Fns);
      ok(posDropM08Fns < posDropTables);
      ok(posDropTables < posRestoreConstraints);
      ok(posRestoreConstraints < posRestorePrivs);
      ok(posRestorePrivs < posPostCheck);
      ok(posPostCheck < posCommit);

      // Orden interno estricto de DROP TABLE (FKs sin CASCADE):
      // snapshots -> snapshot_events -> snapshot_history -> accounting_history
      const posDropSnap = revCodeOnly.indexOf(
        "DROP TABLE IF EXISTS public.order_assembly_snapshots;",
      );
      const posDropEvt = revCodeOnly.indexOf(
        "DROP TABLE IF EXISTS public.order_assembly_snapshot_events;",
      );
      const posDropHist = revCodeOnly.indexOf(
        "DROP TABLE IF EXISTS public.order_assembly_snapshot_history;",
      );
      const posDropAccHist = revCodeOnly.indexOf(
        "DROP TABLE IF EXISTS public.order_accounting_history;",
      );
      ok(posDropSnap > 0 && posDropEvt > 0 && posDropHist > 0 && posDropAccHist > 0);
      ok(posDropSnap < posDropHist, "order_assembly_snapshots debe retirarse antes que history");
      ok(
        posDropEvt < posDropHist,
        "order_assembly_snapshot_events debe retirarse antes que history",
      );

      // La clave única compuesta de order_items solo puede retirarse después de order_assembly_snapshots
      const posDropCompUniq = revCodeOnly.indexOf(
        "DROP CONSTRAINT IF EXISTS order_items_id_order_type_quote_unique;",
      );
      ok(posDropSnap < posDropCompUniq);

      // Los índices y restricciones de archived_at/archived_by deben retirarse antes de DROP COLUMN
      const posDropArchIdx1 = revCodeOnly.indexOf(
        "DROP INDEX IF EXISTS public.assembly_quotes_active_total_created_idx;",
      );
      const posDropArchIdx2 = revCodeOnly.indexOf(
        "DROP INDEX IF EXISTS public.assembly_quotes_archived_at_idx;",
      );
      const posDropArchCheck = revCodeOnly.indexOf(
        "DROP CONSTRAINT IF EXISTS assembly_quotes_archive_coherence;",
      );
      const posDropArchByCol = revCodeOnly.indexOf("DROP COLUMN IF EXISTS archived_by;");
      const posDropArchAtCol = revCodeOnly.indexOf("DROP COLUMN IF EXISTS archived_at;");
      ok(posDropArchIdx1 > 0 && posDropArchIdx1 < posDropArchAtCol);
      ok(posDropArchIdx2 > 0 && posDropArchIdx2 < posDropArchAtCol);
      ok(posDropArchCheck > 0 && posDropArchCheck < posDropArchByCol);
      ok(posDropArchByCol > 0 && posDropArchAtCol > 0);
    });
  });

  describe("2. Correspondencia 100% exhaustiva entre Migración 08 y Script de Reversión 03", () => {
    test("todas las tablas creadas por Migración 08 se verifican y retiran en 03-reversion-migracion-08.sql", () => {
      const m08Tables = [
        ...m08Sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_.]+)/gi),
      ].map((m) => m[1]!);

      strictEqual(m08Tables.length, 4, "Migración 08 crea exactamente 4 tablas nuevas");
      for (const tbl of m08Tables) {
        ok(
          revCodeOnly.includes(`DROP TABLE IF EXISTS ${tbl};`),
          `Falta DROP TABLE explícito para ${tbl}`,
        );
        ok(
          revCodeOnly.includes(`to_regclass('${tbl}')`),
          `Falta verificación pre/post para ${tbl}`,
        );
      }
    });

    test("todos los índices creados por Migración 08 (14) se retiran y verifican", () => {
      const m08Indexes = [
        ...m08Sql.matchAll(
          /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_.]+)/gi,
        ),
      ].map((m) => m[1]!);

      strictEqual(m08Indexes.length, 14, "Migración 08 crea exactamente 14 índices nuevos");
      for (const idx of m08Indexes) {
        const bareName = idx.replace(/^public\./, "");
        ok(
          revCodeOnly.includes(`DROP INDEX IF EXISTS public.${bareName};`),
          `Falta DROP INDEX explícito para ${bareName}`,
        );
        ok(
          revCodeOnly.includes(`'public.${bareName}'`),
          `Falta verificación posterior de eliminación para índice ${bareName}`,
        );
      }
    });

    test("todos los triggers creados o reemplazados por Migración 08 (19) están revertidos o restaurados", () => {
      const m08Triggers = [
        ...m08Sql.matchAll(/CREATE\s+TRIGGER\s+([a-z0-9_]+)\s+[\s\S]*?\bON\s+([a-z0-9_.]+)/gi),
      ].map((m) => ({ name: m[1]!, table: m[2]! }));

      strictEqual(
        m08Triggers.length,
        19,
        "Migración 08 define 19 triggers (17 nuevos + 2 reemplazados)",
      );
      const restoredTriggers = new Set([
        "trg_orders_validate_integrity",
        "trg_order_accounting_validate_integrity",
      ]);

      for (const trg of m08Triggers) {
        ok(
          revCodeOnly.includes(`DROP TRIGGER IF EXISTS ${trg.name} ON ${trg.table}`),
          `Falta retiro de trigger ${trg.name} ON ${trg.table}`,
        );
        if (restoredTriggers.has(trg.name)) {
          ok(
            revCodeOnly.includes(`CREATE TRIGGER ${trg.name}`),
            `Falta recreación canónica del trigger ${trg.name}`,
          );
        }
      }
    });

    test("todas las políticas RLS creadas por Migración 08 (4) se retiran explícitamente", () => {
      const m08Policies = [
        ...m08Sql.matchAll(/CREATE\s+POLICY\s+"([^"]+)"\s+ON\s+([a-z0-9_.]+)/gi),
      ].map((m) => ({ name: m[1]!, table: m[2]! }));

      strictEqual(m08Policies.length, 4);
      for (const pol of m08Policies) {
        ok(
          revCodeOnly.includes(`DROP POLICY IF EXISTS "${pol.name}" ON ${pol.table}`),
          `Falta DROP POLICY para "${pol.name}" ON ${pol.table}`,
        );
      }
    });

    test("las 32 funciones de Migración 08 (24 nuevas + 8 reemplazadas) están 100% cubiertas", () => {
      const m08Functions = [
        ...m08Sql.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+([a-z0-9_.]+)\s*\(/gi),
      ].map((m) => m[1]!);

      strictEqual(m08Functions.length, 32);

      const restoredCanonicalFunctions = new Set([
        "private.validate_order_integrity",
        "private.validate_order_accounting_integrity",
        "public.create_manual_order_atomic",
        "public.update_pending_manual_order_atomic",
        "public.confirm_manual_order_payment_atomic",
        "public.cancel_manual_order_atomic",
        "public.transition_manual_order_status_atomic",
        "public.update_order_operational_fields_atomic",
      ]);

      for (const fn of m08Functions) {
        if (restoredCanonicalFunctions.has(fn)) {
          ok(
            revCodeOnly.includes(`CREATE OR REPLACE FUNCTION ${fn}(`),
            `Falta restauración de función canónica ${fn}`,
          );
        } else {
          ok(
            revCodeOnly.includes(`DROP FUNCTION IF EXISTS ${fn}(`),
            `Falta DROP FUNCTION explícito para función exclusiva de M08: ${fn}`,
          );
        }
      }
    });

    test("las 3 llaves foráneas modificadas por M08 se restauran al comportamiento exacto de M03", () => {
      ok(
        /ADD CONSTRAINT order_items_assembly_quote_id_fkey\s+FOREIGN KEY \(assembly_quote_id\)\s+REFERENCES public\.assembly_quotes\(id\)\s+ON DELETE SET NULL;/m.test(
          revCodeOnly,
        ),
      );
      ok(
        /ADD CONSTRAINT order_items_order_id_fkey\s+FOREIGN KEY \(order_id\)\s+REFERENCES public\.orders\(id\)\s+ON DELETE CASCADE;/m.test(
          revCodeOnly,
        ),
      );
      ok(
        /ADD CONSTRAINT order_admin_accounting_order_id_fkey\s+FOREIGN KEY \(order_id\)\s+REFERENCES public\.orders\(id\)\s+ON DELETE CASCADE;/m.test(
          revCodeOnly,
        ),
      );
    });
  });

  describe("3. Recuperación EXACTA byte-por-byte de las 8 funciones canónicas (M03 y M07)", () => {
    const canonicalSources: Array<{ fn: string; sourceName: string; sourceSql: string }> = [
      { fn: "private.validate_order_integrity", sourceName: "Migración 03", sourceSql: m03Sql },
      {
        fn: "private.validate_order_accounting_integrity",
        sourceName: "Migración 07",
        sourceSql: m07Sql,
      },
      { fn: "public.create_manual_order_atomic", sourceName: "Migración 07", sourceSql: m07Sql },
      {
        fn: "public.update_pending_manual_order_atomic",
        sourceName: "Migración 07",
        sourceSql: m07Sql,
      },
      {
        fn: "public.confirm_manual_order_payment_atomic",
        sourceName: "Migración 07",
        sourceSql: m07Sql,
      },
      { fn: "public.cancel_manual_order_atomic", sourceName: "Migración 07", sourceSql: m07Sql },
      {
        fn: "public.transition_manual_order_status_atomic",
        sourceName: "Migración 03",
        sourceSql: m03Sql,
      },
      {
        fn: "public.update_order_operational_fields_atomic",
        sourceName: "Migración 03",
        sourceSql: m03Sql,
      },
    ];

    for (const { fn, sourceName, sourceSql } of canonicalSources) {
      test(`${fn} coincide byte-por-byte con su definición canónica en ${sourceName}`, () => {
        const canonicalDef = extractCanonicalFunction(sourceSql, fn);
        const restoredDef = extractCanonicalFunction(revSql, fn);
        strictEqual(
          restoredDef,
          canonicalDef,
          `La función restaurada ${fn} difiere de la definición canónica en ${sourceName}`,
        );

        // Ninguna función restaurada debe referenciar artefactos exclusivos de Migración 08
        for (const m08Token of [
          "order_assembly_snapshots",
          "order_assembly_snapshot_history",
          "order_assembly_snapshot_events",
          "order_accounting_history",
          "enter_order_rpc_context",
          "is_authorized_order_rpc_context",
          "validate_and_prepare_order_lines_v2",
        ]) {
          strictEqual(
            restoredDef.includes(m08Token),
            false,
            `${fn} no debe contener referencia residual a ${m08Token}`,
          );
        }
      });
    }

    test("la matriz de privilegios restaurados coincide con Migraciones 04 y 07", () => {
      const requiredGrantStatements = [
        "REVOKE ALL ON FUNCTION private.validate_order_integrity() FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION private.validate_order_integrity() TO service_role;",
        "REVOKE ALL ON FUNCTION private.validate_order_accounting_integrity() FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION private.validate_order_accounting_integrity() TO service_role;",
        "REVOKE ALL ON FUNCTION public.create_manual_order_atomic(jsonb, text) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.create_manual_order_atomic(jsonb, text) TO authenticated, service_role;",
        "REVOKE ALL ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.update_pending_manual_order_atomic(uuid, jsonb) TO authenticated, service_role;",
        "REVOKE ALL ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.confirm_manual_order_payment_atomic(uuid, text, text, text) TO authenticated, service_role;",
        "REVOKE ALL ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.cancel_manual_order_atomic(uuid, text, text) TO authenticated, service_role;",
        "REVOKE ALL ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.transition_manual_order_status_atomic(uuid, text, text, text, text, text) TO authenticated, service_role;",
        "REVOKE ALL ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) FROM PUBLIC, anon, authenticated;",
        "GRANT EXECUTE ON FUNCTION public.update_order_operational_fields_atomic(uuid, timestamptz, text, text, text, text, text, numeric, numeric) TO authenticated, service_role;",
      ];

      for (const stmt of requiredGrantStatements) {
        ok(revCodeOnly.includes(stmt), `Falta sentencia de privilegios en 03-reversion: ${stmt}`);
        ok(
          m04Sql.includes(stmt) || m07Sql.includes(stmt),
          `Sentencia de privilegios no respaldada por Migración 04 ni 07: ${stmt}`,
        );
      }
    });
  });

  describe("4. Prevalidación fail-closed, protección de datos y verificación posterior", () => {
    test("bloquea por coordinación código/BD y por cualquier dato histórico en tablas M08 o cotizaciones archivadas", () => {
      ok(revSql.includes("pcforever.confirm_migration_08_code_rollback"));
      ok(revSql.includes("Reversión bloqueada por compatibilidad código/esquema"));
      ok(revSql.includes("Reversión bloqueada por seguridad histórica"));
      ok(revSql.includes("public.order_assembly_snapshots"));
      ok(revSql.includes("public.order_assembly_snapshot_history"));
      ok(revSql.includes("public.order_assembly_snapshot_events"));
      ok(revSql.includes("public.order_accounting_history"));
      ok(revSql.includes("archived_at IS NOT NULL"));
      ok(revSql.includes("archived_by IS NOT NULL"));
      ok(revSql.includes("reconstructed_snapshot_version_id"));
    });

    test("inspecciona integridad referencial, propietarios y pg_depend antes de modificar cualquier objeto", () => {
      ok(revSql.includes("pg_catalog.pg_depend"));
      ok(revSql.includes("pg_catalog.pg_describe_object"));
      ok(revSql.includes("Reversión bloqueada por dependencias externas inesperadas"));
      ok(revSql.includes("ERRCODE = '2BP01'"));
      ok(revSql.includes("pg_catalog.pg_attrdef"));
      ok(revSql.includes("v_orphan_items_orders"));
      ok(revSql.includes("v_orphan_items_quotes"));
      ok(revSql.includes("v_missing_acc_for_orders"));
      ok(revSql.includes("v_incoherent_acc_totals"));
      ok(revSql.includes("v_orphan_inv_reversals"));
      ok(revSql.includes("pg_catalog.pg_has_role"));
    });

    test("captura línea base temporal y verifica 0 pérdida de filas y privilegios efectivos antes de COMMIT", () => {
      ok(revSql.includes("CREATE TEMP TABLE pg_temp._reversion_m08_baseline"));
      ok(revSql.includes("ON COMMIT DROP"));
      ok(revSql.includes("has_table_privilege"));
      ok(revSql.includes("has_sequence_privilege"));
      ok(revSql.includes("has_function_privilege"));
      ok(revSql.includes("pg_catalog.pg_get_functiondef"));
      ok(revSql.includes("v_fk_rec.confdeltype <> 'n'"));
      ok(revSql.includes("v_fk_rec.confdeltype <> 'c'"));
      ok(revSql.includes("(v_trg_rec.tgtype & 16) <> 0"));
      ok(revSql.includes("discrepancia de filas en public.%"));
    });
  });

  describe("5. Compatibilidad de código actual y seguridad del arnés PostgreSQL aislado", () => {
    test("el código de la aplicación conserva intactas las protecciones de Bloques A..H y el contrato v6 / 3.5.4-g", () => {
      const ordersFn = readFileSync(ORDERS_FUNCTIONS_PATH, "utf8");
      const guardSrc = readFileSync(ASSEMBLY_GUARD_PATH, "utf8");

      ok(guardSrc.includes("ASSEMBLY_PROTECTION_STATUS_RPC"));
      ok(guardSrc.includes("get_assembly_history_protection_status"));
      ok(ordersFn.includes("verifyAssemblyOrderProtectionReady"));
      ok(ordersFn.includes("evaluatePreMigration08PendingOrderTransition"));
      ok(ordersFn.includes("ASSEMBLY_SALES_MIGRATION_08_BLOCK_MESSAGE"));
    });

    test("el arnés PostgreSQL aislado 06-pruebas-reversion-postgresql-354i.sql exige entorno desechable y cubre los 8 escenarios", () => {
      ok(isolatedPgSql.includes("app.allow_isolated_pg_tests"));
      ok(isolatedPgSql.includes("ABORTADO POR SEGURIDAD"));
      ok(isolatedPgSql.includes("NUNCA ejecutar contra el proyecto remoto de Supabase"));
      ok(isolatedPgSql.includes("pcforever.confirm_migration_08_code_rollback"));
      ok(isolatedPgSql.includes("ROLLBACK_ISOLATED_TEST_CLEANUP"));
      ok(isolatedPgSql.includes("03-reversion-migracion-08.sql"));
      ok(isolatedPgSql.includes("20261216000800_assembly_quotes_protection_and_snapshots.sql"));
      ok(isolatedPgSql.includes("_tmp_test_dep_snapshots_354i"));
      ok(isolatedPgSql.includes("_tmp_test_dep_archived_354i"));
      ok(isolatedPgSql.includes("confirm_manual_order_payment_atomic"));
      ok(isolatedPgSql.includes("cancel_manual_order_atomic"));
      ok(isolatedPgSql.includes("rpc_version"));
      ok(isolatedPgSql.includes("3.5.4-g"));
    });
  });
});
