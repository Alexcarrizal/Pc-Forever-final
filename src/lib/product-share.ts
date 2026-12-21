const STORE_ORIGIN = "https://pcforever.com.mx";

export function productShareUrl(slug: string, imageUrl?: string) {
  const url = new URL(`/producto/${encodeURIComponent(slug)}`, STORE_ORIGIN);
  // A photo-specific version prevents reusing the old homepage preview.
  if (imageUrl) {
    let hash = 2166136261;
    for (const char of imageUrl) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    url.searchParams.set("foto", `2-${(hash >>> 0).toString(36)}`);
  }
  return url.href;
}

export function productShareImage(imageUrl?: string) {
  if (typeof imageUrl !== "string") return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed, STORE_ORIGIN);
    if (url.protocol !== "https:") return null;
    if (url.origin === STORE_ORIGIN && url.pathname.startsWith("/api/public/img/")) {
      url.searchParams.set("share", "1");
    }
    return url.href;
  } catch {
    return null;
  }
}