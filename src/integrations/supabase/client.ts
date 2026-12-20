import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";

export function isPublishableSupabaseKey(value: string): boolean {
  return value.startsWith("sb_publishable_");
}

export function isSecretSupabaseKey(value: string): boolean {
  return value.startsWith("sb_secret_");
}

export function isNewSupabaseApiKey(value: string): boolean {
  return isPublishableSupabaseKey(value) || isSecretSupabaseKey(value);
}

export function assertValidSupabaseUrl(url: string, varName: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`La variable ${varName} no contiene una URL válida de Supabase.`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`La variable ${varName} debe usar HTTPS.`);
  }
  return trimmed;
}

/**
 * Valida que la clave pública corresponda al nuevo formato Publishable de Supabase
 * (sb_publishable_...), evitando claves Legacy (JWT) y bloqueando claves Secret en cliente.
 */
export function assertPublishableSupabaseKey(key: string, varName: string): string {
  const trimmed = key.trim();
  if (isSecretSupabaseKey(trimmed)) {
    throw new Error(
      `Configuración insegura en ${varName}: nunca uses una Secret key (sb_secret_) como clave pública. Usa la Publishable key (sb_publishable_).`,
    );
  }
  if (!isPublishableSupabaseKey(trimmed)) {
    throw new Error(
      `Formato de clave no compatible en ${varName}: utiliza la nueva Publishable key de Supabase (sb_publishable_...) y no una clave Legacy.`,
    );
  }
  return trimmed;
}

export function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    // Las nuevas claves opacas (sb_publishable_ y sb_secret_) no son JWT bearer:
    // sólo deben enviarse en el encabezado `apikey`, preservando el JWT real del usuario
    // cuando exista una sesión autenticada en `Authorization`.
    if (isNewSupabaseApiKey(supabaseKey) && headers.get("Authorization") === `Bearer ${supabaseKey}`) {
      headers.delete("Authorization");
    }

    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

function getSupabasePublicEnv(): { url: string | undefined; anonKey: string | undefined } {
  const procEnv = typeof process !== "undefined" ? process.env : undefined;
  const url =
    import.meta.env["VITE_SUPABASE_URL"]?.trim() ||
    procEnv?.["SUPABASE_URL"]?.trim() ||
    procEnv?.["VITE_SUPABASE_URL"]?.trim();
  const anonKey =
    import.meta.env["VITE_SUPABASE_ANON_KEY"]?.trim() ||
    procEnv?.["SUPABASE_ANON_KEY"]?.trim() ||
    procEnv?.["VITE_SUPABASE_ANON_KEY"]?.trim();
  return { url: url || undefined, anonKey: anonKey || undefined };
}

/**
 * Resuelve y valida la configuración pública de Supabase en manejadores de servidor.
 * Devuelve null únicamente cuando aún no hay credenciales configuradas.
 * Lanza error si las credenciales existen pero tienen formato inválido o Legacy.
 */
export function getSupabasePublicServerConfig(): { url: string; anonKey: string } | null {
  const url = process.env["SUPABASE_URL"]?.trim() || process.env["VITE_SUPABASE_URL"]?.trim();
  const anonKey =
    process.env["SUPABASE_ANON_KEY"]?.trim() || process.env["VITE_SUPABASE_ANON_KEY"]?.trim();

  if (!url && !anonKey) return null;
  if (!url || !anonKey) {
    const missing = [
      ...(!url ? ["SUPABASE_URL"] : []),
      ...(!anonKey ? ["SUPABASE_ANON_KEY"] : []),
    ];
    throw new Error(`Faltan variables de entorno de Supabase: ${missing.join(", ")}.`);
  }

  return {
    url: assertValidSupabaseUrl(url, "SUPABASE_URL"),
    anonKey: assertPublishableSupabaseKey(anonKey, "SUPABASE_ANON_KEY"),
  };
}

export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = getSupabasePublicEnv();
  if (!url || !anonKey) return false;
  try {
    assertValidSupabaseUrl(url, "VITE_SUPABASE_URL");
    assertPublishableSupabaseKey(anonKey, "VITE_SUPABASE_ANON_KEY");
    return true;
  } catch {
    return false;
  }
}

function createSupabaseClient(): SupabaseClient<Database> {
  const { url, anonKey } = getSupabasePublicEnv();

  if (!url || !anonKey) {
    const missing = [
      ...(!url ? ["VITE_SUPABASE_URL"] : []),
      ...(!anonKey ? ["VITE_SUPABASE_ANON_KEY"] : []),
    ];
    const message = `Faltan variables de entorno de Supabase: ${missing.join(", ")}. Configúralas para conectar tu proyecto PCForeverMX.`;
    throw new Error(message);
  }

  const validUrl = assertValidSupabaseUrl(url, "VITE_SUPABASE_URL");
  const validKey = assertPublishableSupabaseKey(anonKey, "VITE_SUPABASE_ANON_KEY");

  return createClient<Database>(validUrl, validKey, {
    global: {
      fetch: createSupabaseFetch(validKey),
    },
    auth: {
      storage: typeof window !== "undefined" ? window.localStorage : undefined,
      persistSession: typeof window !== "undefined",
      autoRefreshToken: typeof window !== "undefined",
    },
  });
}

let _supabase: SupabaseClient<Database> | undefined;

export function getSupabaseClient(): SupabaseClient<Database> | null {
  if (!isSupabaseConfigured()) return null;
  if (!_supabase) _supabase = createSupabaseClient();
  return _supabase;
}

export const supabase = new Proxy({} as SupabaseClient<Database>, {
  get(_, prop, receiver) {
    if (!_supabase) _supabase = createSupabaseClient();
    return Reflect.get(_supabase, prop, receiver);
  },
});
