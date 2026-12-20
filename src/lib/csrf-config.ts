export type CsrfRuntimeEnvironment = "development" | "preview" | "production";

const LOCAL_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);
const DEFAULT_DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

function parseExactOrigin(
  rawUrl: string | null | undefined,
  options: { requireHttps?: boolean } = {},
): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("*")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (options.requireHttps && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseExactHttpsOriginFromHost(rawHost: string | null | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || trimmed.includes("*") || trimmed.includes("/") || /\s/.test(trimmed)) {
    return null;
  }
  return parseExactOrigin(`https://${trimmed}`, { requireHttps: true });
}

export function resolveCsrfRuntimeEnvironment(
  env: Record<string, string | undefined> = process.env,
): CsrfRuntimeEnvironment {
  const nodeEnv = env["NODE_ENV"]?.trim().toLowerCase();
  if (nodeEnv === "production") {
    return "production";
  }

  const appUrl = env["APP_URL"]?.trim() || env["PUBLIC_APP_URL"]?.trim() || "";
  const allowedHosts = env["NG_ALLOWED_HOSTS"]?.trim() || "";
  if (
    appUrl.includes(".run.app") ||
    appUrl.startsWith("https://") ||
    allowedHosts.includes(".run.app")
  ) {
    return "preview";
  }

  return "development";
}

/**
 * Calcula los orígenes exactos confiables en servidor para validación CSRF de `/_serverFn/*`.
 * - Nunca utiliza comodines (`*`).
 * - Nunca confía automáticamente en cabeceras HTTP falsificables (`Host`, `X-Forwarded-Host`, `Origin`).
 * - En `production` exige orígenes HTTPS explícitos de configuración del servidor; detrás de proxy TLS,
 *   acepta `APP_PUBLIC_URL` / `APP_URL` / `PUBLIC_APP_URL` / `SITE_URL` aunque `request.url` interno llegue por HTTP.
 * - En `preview` (Google AI Studio / Cloud Run) acepta el origen exacto emitido en variables del
 *   contenedor (`APP_URL`, `PUBLIC_APP_URL`, `NG_ALLOWED_HOSTS` literal).
 */
export function resolveAllowedCsrfOrigins(
  requestUrl: string,
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const mode = resolveCsrfRuntimeEnvironment(env);
  const allowed = new Set<string>();

  const requestOrigin = parseExactOrigin(requestUrl);
  if (requestOrigin) {
    if (mode !== "production" || requestOrigin.startsWith("https://")) {
      allowed.add(requestOrigin);
    }
  }

  const explicitEnvUrls = [
    env["APP_PUBLIC_URL"],
    env["APP_URL"],
    env["PUBLIC_APP_URL"],
    env["SITE_URL"],
    env["VITE_PUBLIC_SITE_URL"],
  ];

  for (const rawUrl of explicitEnvUrls) {
    const exact = parseExactOrigin(rawUrl, {
      requireHttps: mode === "production",
    });
    if (exact) {
      allowed.add(exact);
    }
  }

  // En contenedores de vista previa gestionados por infraestructura (p. ej. Cloud Run / AI Studio),
  // NG_ALLOWED_HOSTS proviene del entorno del servidor (nunca del cliente) y se mapea solo a HTTPS exacto.
  if (mode !== "production") {
    const ngHosts = env["NG_ALLOWED_HOSTS"]?.split(",") ?? [];
    for (const hostEntry of ngHosts) {
      const httpsOrigin = parseExactHttpsOriginFromHost(hostEntry);
      if (httpsOrigin) {
        allowed.add(httpsOrigin);
      }
    }

    for (const devOrigin of DEFAULT_DEV_ORIGINS) {
      allowed.add(devOrigin);
    }

    if (requestOrigin) {
      try {
        const parsedReq = new URL(requestOrigin);
        if (LOCAL_LOOPBACK_HOSTS.has(parsedReq.hostname) && parsedReq.port) {
          allowed.add(`http://localhost:${parsedReq.port}`);
          allowed.add(`http://127.0.0.1:${parsedReq.port}`);
        }
      } catch {
        /* ignore */
      }
    }
  }

  return allowed;
}

export function isAllowedCsrfOrigin(
  candidateOrigin: string | null | undefined,
  requestUrl: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const normalizedCandidate = parseExactOrigin(candidateOrigin);
  if (!normalizedCandidate) return false;
  const allowedOrigins = resolveAllowedCsrfOrigins(requestUrl, env);
  return allowedOrigins.has(normalizedCandidate);
}
