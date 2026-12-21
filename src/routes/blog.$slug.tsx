import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { ArrowLeft, CalendarDays, Clock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { BlogPost as BlogPostType } from "@/lib/blog-data";
import { POSTS, formatPostDate, getPost } from "@/lib/blog-data";
import {
  SITE_LOGO_URL,
  buildBlogPostingJsonLd,
  canonicalUrl,
  safeJsonLd,
} from "@/lib/seo";

export const Route = createFileRoute("/blog/$slug")({
  loader: ({ params }) => {
    const post = getPost(params.slug);
    if (!post) throw notFound();
    return post;
  },
  head: ({ loaderData }) => {
    const post = loaderData;
    if (!post) {
      return {
        meta: [
          { title: "Artículo no encontrado | Blog PC Forever" },
          { name: "robots", content: "noindex" },
        ],
      };
    }
    const pageUrl = canonicalUrl(`/blog/${encodeURIComponent(post.slug)}`);
    const title = `${post.title} | Blog PC Forever`;
    return {
      meta: [
        { title },
        { name: "description", content: post.excerpt },
        { property: "og:title", content: post.title },
        { property: "og:description", content: post.excerpt },
        { property: "og:type", content: "article" },
        { property: "og:url", content: pageUrl },
        { property: "og:image", content: SITE_LOGO_URL },
        { property: "article:published_time", content: post.date },
        { property: "article:section", content: post.tag },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: post.title },
        { name: "twitter:description", content: post.excerpt },
        { name: "twitter:image", content: SITE_LOGO_URL },
      ],
      links: [{ rel: "canonical", href: pageUrl }],
      scripts: [
        {
          type: "application/ld+json",
          children: safeJsonLd(buildBlogPostingJsonLd(post)),
        },
      ],
    };
  },
  component: BlogPost,
});

function BlogPost() {
  const post = Route.useLoaderData() as BlogPostType;
  const related = POSTS.filter((p) => p.slug !== post.slug);

  return (
    <article className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <Link
        to="/blog"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary"
      >
        <ArrowLeft className="h-4 w-4" /> Volver al blog
      </Link>

      <Badge variant="outline" className="mt-6 border-primary/40 text-primary">
        {post.tag}
      </Badge>
      <h1 className="mt-4 font-display text-3xl font-bold leading-tight sm:text-4xl">
        {post.title}
      </h1>
      <div className="mt-4 flex items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="h-3.5 w-3.5" /> {formatPostDate(post.date)}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3.5 w-3.5" /> {post.readMinutes} min de lectura
        </span>
      </div>

      <p className="mt-8 text-lg leading-relaxed text-muted-foreground">{post.intro}</p>

      <div className="mt-10 space-y-10">
        {post.sections.map((section) => (
          <section key={section.heading}>
            <h2 className="font-display text-xl font-semibold">{section.heading}</h2>
            {section.paragraphs?.map((text) => (
              <p key={text.slice(0, 32)} className="mt-3 leading-relaxed text-muted-foreground">
                {text}
              </p>
            ))}
            {section.bullets ? (
              <ul className="mt-4 space-y-2">
                {section.bullets.map((item) => (
                  <li key={item} className="flex gap-3 text-muted-foreground">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {section.table ? (
              <div className="surface-card mt-5 overflow-x-auto rounded-xl">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/60 text-left">
                      {section.table.headers.map((h) => (
                        <th key={h} className="px-4 py-3 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {section.table.rows.map((row) => (
                      <tr key={row.join("-")} className="border-b border-border/40 last:border-0">
                        {row.map((cell) => (
                          <td key={cell} className="px-4 py-3 text-muted-foreground">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ))}
      </div>

      <div className="surface-card mt-12 rounded-xl p-6">
        <h2 className="font-display text-lg font-semibold">En resumen</h2>
        <p className="mt-2 text-muted-foreground">{post.takeaway}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Button asChild>
            <Link to="/catalogo">Ver catálogo</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/contacto">Asesoría gratuita</Link>
          </Button>
        </div>
      </div>

      <div className="mt-12">
        <h2 className="font-display text-lg font-semibold">Sigue leyendo</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {related.map((p) => (
            <Link
              key={p.slug}
              to="/blog/$slug"
              params={{ slug: p.slug }}
              className="surface-card hover-lift rounded-xl p-5"
            >
              <p className="text-xs font-semibold uppercase tracking-[0.15em] text-primary">
                {p.tag}
              </p>
              <p className="mt-2 font-semibold leading-snug">{p.title}</p>
              <p className="mt-2 text-sm text-muted-foreground">{p.excerpt}</p>
            </Link>
          ))}
        </div>
      </div>
    </article>
  );
}
