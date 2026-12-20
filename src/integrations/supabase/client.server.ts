// Cliente Supabase solo para servidor con Secret key (sb_secret_..., omite RLS).
// SEGURIDAD: Usar únicamente en manejadores de servidor confiables, nunca exponer al frontend.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import {
  assertValidSupabaseUrl,
  createSupabaseFetch,
  isPublishableSupabaseKey,
  isSecretSupabaseKey,
} from "./client";

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new Error("El cliente administrador de Supabase solo puede ejecutarse en el servidor.");
  }
}

export function assertSecretSupabaseKey(key: string): string {
  const trimmed = key.trim();
  if (isPublishableSupabaseKey(trimmed)) {
    throw new Error(
      "Configuración inválida en SUPABASE_SERVICE_ROLE_KEY: usa la Secret key de Supabase (sb_secret_...), no la Publishable key.",
    );
  }
  if (!isSecretSupabaseKey(trimmed)) {
    throw new Error(
      "Formato no compatible en SUPABASE_SERVICE_ROLE_KEY: utiliza la nueva Secret key de Supabase (sb_secret_...) y no una clave Legacy.",
    );
  }
  return trimmed;
}

function getSupabaseAdminEnv(): { url: string | undefined; secretKey: string | undefined } {
  assertServerRuntime();
  const url = process.env["SUPABASE_URL"]?.trim() || process.env["VITE_SUPABASE_URL"]?.trim();
  const secretKey = process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  return { url: url || undefined, secretKey: secretKey || undefined };
}

export function isSupabaseAdminConfigured(): boolean {
  if (typeof window !== "undefined") return false;
  const { url, secretKey } = getSupabaseAdminEnv();
  if (!url || !secretKey) return false;
  try {
    assertValidSupabaseUrl(url, "SUPABASE_URL");
    assertSecretSupabaseKey(secretKey);
    return true;
  } catch {
    return false;
  }
}

function createSupabaseAdminClient(): SupabaseClient<Database> {
  const { url, secretKey } = getSupabaseAdminEnv();

  if (!url || !secretKey) {
    const missing = [
      ...(!url ? ["SUPABASE_URL"] : []),
      ...(!secretKey ? ["SUPABASE_SERVICE_ROLE_KEY"] : []),
    ];
    const message = `Faltan variables de entorno de servidor de Supabase: ${missing.join(", ")}.`;
    console.error(`[Supabase] ${message}`);
    throw new Error(message);
  }

  const validUrl = assertValidSupabaseUrl(url, "SUPABASE_URL");
  const validSecretKey = assertSecretSupabaseKey(secretKey);

  return createClient<Database>(validUrl, validSecretKey, {
    global: {
      fetch: createSupabaseFetch(validSecretKey),
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

let _supabaseAdmin: SupabaseClient<Database> | undefined;
let _cachedConfigFingerprint: string | undefined;

function getAdminClient(): SupabaseClient<Database> {
  const { url, secretKey } = getSupabaseAdminEnv();
  const fingerprint = `${url ?? ""}:${secretKey ? secretKey.slice(0, 12) + ":" + secretKey.length : ""}`;
  if (!_supabaseAdmin || _cachedConfigFingerprint !== fingerprint) {
    _supabaseAdmin = createSupabaseAdminClient();
    _cachedConfigFingerprint = fingerprint;
  }
  return _supabaseAdmin;
}

export const supabaseAdmin = new Proxy({} as SupabaseClient<Database>, {
  get(_, prop, receiver) {
    return Reflect.get(getAdminClient(), prop, receiver);
  },
});
