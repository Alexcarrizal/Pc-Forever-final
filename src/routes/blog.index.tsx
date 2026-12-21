import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, CalendarDays, Clock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { POSTS, formatPostDate } from "@/lib/blog-data";
import { SITE_LOGO_URL, canonicalUrl } from "@/lib/seo";

export const Route = createFileRoute("/blog/")({
  head: () => {
    const title = "Blog de tecnología: guías y comparativas | PC Forever";
    const description =
      "Guías de compra, comparativas de hardware, noticias y tutoriales escritos por los técnicos de PC Forever México.";
    const pageUrl = canonicalUrl("/blog");
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: "Blog de tecnología | PC Forever" },
        {
          property: "og:description",
          content: "Comparativas de GPU, mantenimiento de PC y guías de compra sin tecnicismos.",
        },
        { property: "og:type", content: "website" },
        { property: "og:url", content: pageUrl },
        { property: "og:image", content: SITE_LOGO_URL },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Blog de tecnología | PC Forever" },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: SITE_LOGO_URL },
      ],
      links: [{ rel: "canonical", href: pageUrl }],
    };
  },
  component: Blog,
});

function Blog() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Contenido</p>
      <h1 className="mt-3 text-4xl font-bold">Blog</h1>
      <p className="mt-4 max-w-2xl text-muted-foreground">
        Guías, comparativas, noticias y tutoriales para elegir mejor tu próximo equipo.
      </p>

      <div className="mt-12 grid gap-5 md:grid-cols-3">
        {POSTS.map((p) => (
          <article key={p.slug} className="surface-card hover-lift flex flex-col rounded-xl p-6">
            <Badge variant="outline" className="w-fit border-primary/40 text-primary">
              {p.tag}
            </Badge>
            <h2 className="mt-4 font-display text-lg font-semibold leading-snug">
              <Link to="/blog/$slug" params={{ slug: p.slug }} className="hover:text-primary">
                {p.title}
              </Link>
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">{p.excerpt}</p>
            <div className="mt-4 flex items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <CalendarDays className="h-3.5 w-3.5" /> {formatPostDate(p.date)}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> {p.readMinutes} min
              </span>
            </div>
            <Link
              to="/blog/$slug"
              params={{ slug: p.slug }}
              className="mt-5 inline-flex items-center gap-1 text-sm font-semibold text-primary"
            >
              Leer artículo <ArrowRight className="h-4 w-4" />
            </Link>
          </article>
        ))}
      </div>
    </div>
  );
}
