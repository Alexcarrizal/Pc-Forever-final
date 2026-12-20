/**
 * Cabeceras de seguridad aplicadas a todas las respuestas del servidor.
 *
 * - CSP: mitiga XSS limitando de dónde puede cargarse script/estilo/imagen/conexión.
 * - Permite la vista previa embebida en Google AI Studio y en el propio sitio.
 */

const CSP_DIRECTIVES: Record<string, string[]> = {
  "default-src": ["'self'"],
  // React/TanStack Start inyecta scripts inline de hidratación.
  "script-src": ["'self'", "'unsafe-inline'", "https:"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
  "img-src": ["'self'", "data:", "blob:", "https:"],
  "media-src": ["'self'", "data:", "blob:", "https:"],
  "connect-src": ["'self'", "https:", "wss:"],
  "frame-src": [
    "'self'",
    "https://*.firebaseapp.com",
    "https://*.web.app",
    "https://accounts.google.com",
    "https://apis.google.com",
    "https://*.googleapis.com",
    "https://www.google.com",
    "https://maps.google.com",
    "https://www.youtube.com",
    "https://www.youtube-nocookie.com",
    "https://www.tiktok.com",
    "https://player.vimeo.com",
    "https://www.facebook.com",
    "https://www.instagram.com",
  ],
  "worker-src": ["'self'", "blob:"],
  "manifest-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "upgrade-insecure-requests": [],
};

const CONTENT_SECURITY_POLICY = Object.entries(CSP_DIRECTIVES)
  .map(([directive, values]) => (values.length ? `${directive} ${values.join(" ")}` : directive))
  .join("; ");

const BASE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "cross-origin-opener-policy": "same-origin-allow-popups",
  "cross-origin-resource-policy": "same-site",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

/** Devuelve la respuesta con las cabeceras de seguridad aplicadas. */
export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);

  for (const [name, value] of Object.entries(BASE_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }

  const contentType = headers.get("content-type") ?? "";
  if (contentType.includes("text/html") && !headers.has("content-security-policy")) {
    headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
    headers.delete("x-frame-options");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
