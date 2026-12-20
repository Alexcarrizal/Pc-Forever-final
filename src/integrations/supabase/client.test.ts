import { describe, test } from "node:test";
import { strictEqual, throws } from "node:assert";

import {
  assertPublishableSupabaseKey,
  assertValidSupabaseUrl,
  createSupabaseFetch,
} from "@/integrations/supabase/client";
import { assertSecretSupabaseKey } from "@/integrations/supabase/client.server";

describe("Compatibilidad y seguridad de nuevas claves de Supabase (sb_publishable_ y sb_secret_)", () => {
  test("acepta Publishable key (sb_publishable_) y rechaza Legacy JWT o Secret key en cliente público", () => {
    const pub = "sb_publishable_demo_public_key_12345";
    strictEqual(assertPublishableSupabaseKey(pub, "VITE_SUPABASE_ANON_KEY"), pub);

    throws(
      () => assertPublishableSupabaseKey("sb_secret_demo_secret_key_12345", "VITE_SUPABASE_ANON_KEY"),
      /nunca uses una Secret key/,
    );
    throws(
      () => assertPublishableSupabaseKey("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy.sig", "VITE_SUPABASE_ANON_KEY"),
      /Publishable key/,
    );
  });

  test("acepta Secret key (sb_secret_) y rechaza Publishable o Legacy JWT en cliente de servidor", () => {
    const sec = "sb_secret_demo_server_key_67890";
    strictEqual(assertSecretSupabaseKey(sec), sec);

    throws(
      () => assertSecretSupabaseKey("sb_publishable_demo_public_key_12345"),
      /usa la Secret key/,
    );
    throws(
      () => assertSecretSupabaseKey("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy.sig"),
      /Secret key/,
    );
  });

  test("exige URL HTTPS válida de Supabase", () => {
    strictEqual(
      assertValidSupabaseUrl("https://pcforevermx.supabase.co", "SUPABASE_URL"),
      "https://pcforevermx.supabase.co",
    );
    throws(() => assertValidSupabaseUrl("http://pcforevermx.supabase.co", "SUPABASE_URL"), /HTTPS/);
    throws(() => assertValidSupabaseUrl("no-es-url", "SUPABASE_URL"), /URL válida/);
  });

  test("createSupabaseFetch elimina Bearer opaco en sb_publishable_ / sb_secret_ pero preserva JWT real de usuario", async () => {
    const origFetch = globalThis.fetch;
    const seen: { apikey: string | null; authorization: string | null }[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen.push({ apikey: h.get("apikey"), authorization: h.get("authorization") });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    try {
      const pubKey = "sb_publishable_example_key";
      const pubFetch = createSupabaseFetch(pubKey);
      await pubFetch("https://example.supabase.co/rest/v1/products", {
        headers: { Authorization: `Bearer ${pubKey}`, apikey: pubKey },
      });

      const userJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig";
      await pubFetch("https://example.supabase.co/rest/v1/profiles", {
        headers: { Authorization: `Bearer ${userJwt}`, apikey: pubKey },
      });

      const secKey = "sb_secret_example_key";
      const secFetch = createSupabaseFetch(secKey);
      await secFetch("https://example.supabase.co/storage/v1/object/imagenes-productos/foto.webp", {
        headers: { Authorization: `Bearer ${secKey}`, apikey: secKey },
      });

      strictEqual(seen[0]?.apikey, pubKey);
      strictEqual(seen[0]?.authorization, null);
      strictEqual(seen[1]?.apikey, pubKey);
      strictEqual(seen[1]?.authorization, `Bearer ${userJwt}`);
      strictEqual(seen[2]?.apikey, secKey);
      strictEqual(seen[2]?.authorization, null);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
