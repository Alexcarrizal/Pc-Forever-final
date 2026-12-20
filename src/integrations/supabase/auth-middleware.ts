import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { createSupabaseFetch, getSupabasePublicServerConfig } from "./client";

export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const config = getSupabasePublicServerConfig();
    if (!config) {
      throw new Error("Supabase no configurado (SUPABASE_URL, SUPABASE_ANON_KEY).");
    }
    const { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY } = config;

    const request = getRequest();

    if (!request?.headers) {
      throw new Error("Unauthorized: No request headers available");
    }

    const authHeader = request.headers.get("authorization");

    if (!authHeader) {
      throw new Error("Unauthorized: No authorization header provided");
    }

    if (!authHeader.startsWith("Bearer ")) {
      throw new Error("Unauthorized: Only Bearer tokens are supported");
    }

    const token = authHeader.replace("Bearer ", "");
    if (!token || token.split(".").length !== 3) {
      throw new Error("Unauthorized: Invalid token");
    }

    const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: {
        fetch: createSupabaseFetch(SUPABASE_ANON_KEY),
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
      auth: {
        storage: undefined,
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    let userId: string | undefined;
    let claims: Record<string, unknown> = {};

    const claimsRes = await supabase.auth.getClaims(token).catch(() => null);
    if (claimsRes && !claimsRes.error && claimsRes.data?.claims?.sub) {
      userId = claimsRes.data.claims.sub;
      claims = claimsRes.data.claims as Record<string, unknown>;
    } else {
      const { data: userData, error: userError } = await supabase.auth.getUser(token);
      if (userError || !userData?.user?.id) {
        throw new Error("Unauthorized: Invalid token");
      }
      userId = userData.user.id;
      claims = { sub: userData.user.id, email: userData.user.email };
    }

    return next({
      context: {
        supabase,
        userId,
        claims,
      },
    });
  },
);
