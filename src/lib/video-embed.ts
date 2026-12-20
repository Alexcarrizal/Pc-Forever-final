/**
 * Convierte un enlace externo de video (YouTube, TikTok, Facebook, Instagram o Vimeo)
 * en su URL segura para embeber en la página pública del producto.
 */
export type VideoSource = { kind: "embed"; src: string } | null;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function resolveVideoSource(value?: string | null): VideoSource {
  const url = (value ?? "").trim();
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname.split("/").filter(Boolean);

  if (host === "youtu.be") {
    const id = segments[0];
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id)
      ? { kind: "embed", src: `https://www.youtube.com/embed/${id}` }
      : null;
  }

  if (hostMatches(host, "youtube.com")) {
    let id = parsed.searchParams.get("v");
    if (!id && segments.length >= 2 && ["embed", "shorts", "live", "v"].includes(segments[0] ?? "")) {
      id = segments[1] ?? null;
    }
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id)
      ? { kind: "embed", src: `https://www.youtube.com/embed/${id}` }
      : null;
  }

  if (hostMatches(host, "tiktok.com")) {
    const id =
      parsed.pathname.match(/\/video\/(\d+)/)?.[1] ??
      parsed.pathname.match(/\/embed\/v2\/(\d+)/)?.[1] ??
      parsed.pathname.match(/\/v\/(\d+)/)?.[1];
    return id ? { kind: "embed", src: `https://www.tiktok.com/embed/v2/${id}` } : null;
  }

  if (hostMatches(host, "vimeo.com")) {
    const id = [...segments].reverse().find((seg) => /^\d+$/.test(seg));
    return id ? { kind: "embed", src: `https://player.vimeo.com/video/${id}` } : null;
  }

  if (hostMatches(host, "facebook.com") || host === "fb.watch" || hostMatches(host, "fb.com")) {
    return {
      kind: "embed",
      src: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false`,
    };
  }

  if (hostMatches(host, "instagram.com")) {
    const type = segments[0];
    const code = segments[1];
    if (type && code && ["reel", "reels", "p", "tv"].includes(type) && /^[A-Za-z0-9_-]+$/.test(code)) {
      const normalizedType = type === "reels" ? "reel" : type;
      return {
        kind: "embed",
        src: `https://www.instagram.com/${normalizedType}/${code}/embed`,
      };
    }
    return null;
  }

  return null;
}

export function isSupportedExternalVideoUrl(value?: string | null): boolean {
  return resolveVideoSource(value) !== null;
}
