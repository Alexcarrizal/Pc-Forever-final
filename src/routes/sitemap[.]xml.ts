import { createFileRoute } from "@tanstack/react-router";

import { POSTS } from "@/lib/blog-data";
import { fetchActiveProductSitemapEntriesServer } from "@/lib/firestore-public-rest";
import { buildSitemapXml, canonicalUrl, type SitemapEntry } from "@/lib/seo";

const STATIC_PUBLIC_ROUTES: readonly SitemapEntry[] = [
  { loc: canonicalUrl("/"), changefreq: "daily", priority: "1.0" },
  { loc: canonicalUrl("/catalogo"), changefreq: "daily", priority: "0.9" },
  { loc: canonicalUrl("/servicios"), changefreq: "monthly", priority: "0.7" },
  { loc: canonicalUrl("/blog"), changefreq: "weekly", priority: "0.7" },
  { loc: canonicalUrl("/contacto"), changefreq: "monthly", priority: "0.6" },
];

const SITEMAP_CACHE_TTL_MS = 10 * 60 * 1000;
const SITEMAP_DEGRADED_TTL_MS = 60 * 1000;

type SitemapCacheRecord = {
  xml: string;
  catalogLoaded: boolean;
  expiresAt: number;
};

let cachedSitemap: SitemapCacheRecord | null = null;
let inFlightSitemapBuild: Promise<SitemapCacheRecord> | null = null;

async function generateSitemapRecord(): Promise<SitemapCacheRecord> {
  const entries: SitemapEntry[] = [...STATIC_PUBLIC_ROUTES];

  for (const post of POSTS) {
    const slug = post.slug.trim();
    if (!slug) continue;
    entries.push({
      loc: canonicalUrl(`/blog/${encodeURIComponent(slug)}`),
      lastmod: post.date,
      changefreq: "monthly",
      priority: "0.6",
    });
  }

  let catalogLoaded = true;
  try {
    const activeProducts = await fetchActiveProductSitemapEntriesServer();
    const productEntries: SitemapEntry[] = [];
    for (const product of activeProducts) {
      if (product.is_active !== true) continue;
      if (!product.slug) continue;
      productEntries.push({
        loc: canonicalUrl(`/producto/${encodeURIComponent(product.slug)}`),
        lastmod: product.updated_at_iso ?? product.created_at_iso ?? null,
        changefreq: "weekly",
        priority: "0.8",
      });
    }
    productEntries.sort((a, b) => a.loc.localeCompare(b.loc, "en"));
    entries.push(...productEntries);
  } catch (error) {
    catalogLoaded = false;
    const reason = error instanceof Error ? error.message : "Unknown catalog fetch failure";
    console.error(`Sitemap active products fetch failed: ${reason}`);
  }

  const xml = buildSitemapXml(entries);
  const ttl = catalogLoaded ? SITEMAP_CACHE_TTL_MS : SITEMAP_DEGRADED_TTL_MS;
  return {
    xml,
    catalogLoaded,
    expiresAt: Date.now() + ttl,
  };
}

async function getOrBuildSitemap(): Promise<SitemapCacheRecord> {
  const now = Date.now();
  if (cachedSitemap && cachedSitemap.expiresAt > now) {
    return cachedSitemap;
  }
  if (!inFlightSitemapBuild) {
    inFlightSitemapBuild = generateSitemapRecord()
      .then((record) => {
        cachedSitemap = record;
        return record;
      })
      .finally(() => {
        inFlightSitemapBuild = null;
      });
  }
  return inFlightSitemapBuild;
}

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () => {
        const record = await getOrBuildSitemap();
        return new Response(record.xml, {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": record.catalogLoaded
              ? "public, max-age=900, stale-while-revalidate=3600"
              : "public, max-age=60",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
    },
  },
});
