import { test } from "node:test";
import { rejects, deepStrictEqual } from "node:assert";
import { assertAdmin } from "./admin.shared";

test("el control de cotizaciones rechaza a un usuario sin rol administrador", async () => {
  const filters: unknown[] = [];
  const query = {
    select: () => query,
    eq: (field: string, value: string) => { filters.push([field, value]); return query; },
    maybeSingle: async () => ({ data: null, error: null }),
  };
  await rejects(assertAdmin({ userId: "ordinary-user", supabase: { from: () => query } }), /Forbidden/);
  deepStrictEqual(filters, [["user_id", "ordinary-user"], ["role", "admin"]]);
});