import { useState } from "react";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  BadgeCheck,
  Cpu,
  Headphones,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Star,
  Truck,
  Wrench,
} from "lucide-react";

import { ProductCard } from "@/components/site/ProductCard";
import { ProductCarousel } from "@/components/site/ProductCarousel";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import heroPc from "@/assets/hero-pc.jpg";
import servicioImg from "@/assets/servicio-tecnico.jpg";
import type { CatalogCategory, CatalogProduct } from "@/lib/catalog.functions";
import { getHomeCatalog } from "@/lib/catalog.functions";
import { POSTS } from "@/lib/blog-data";
import { BRANDS, FAQS, REVIEWS, SERVICES } from "@/lib/store-data";
import { listPublicServices } from "@/lib/services.functions";
import {
  AUTHORIZED_WARRANTY_POLICY,
  SITE_LOGO_URL,
  buildLocalBusinessJsonLd,
  canonicalUrl,
  safeJsonLd,
} from "@/lib/seo";

export const Route = createFileRoute("/")({
  head: () => {
    const title = "PC Forever · Computadoras, laptops y servicio técnico en México";
    const description =
      "Tienda de tecnología en México: computadoras, laptops, componentes, gaming y servicio técnico especializado. Envíos a todo el país.";
    const pageUrl = canonicalUrl("/");
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        {
          property: "og:description",
          content:
            "Equipos, componentes y soporte técnico certificado. Precios en MXN y envío a toda la República.",
        },
        { property: "og:type", content: "website" },
        { property: "og:url", content: pageUrl },
        { property: "og:image", content: SITE_LOGO_URL },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: SITE_LOGO_URL },
      ],
      links: [{ rel: "canonical", href: pageUrl }],
      scripts: [
        {
          type: "application/ld+json",
          children: safeJsonLd(buildLocalBusinessJsonLd()),
        },
      ],
    };
  },
  loader: async () => {
    try {
      return { catalog: await getHomeCatalog(), unavailable: false };
    } catch {
      // A temporary catalog outage must not turn the entire home page into a 500.
      return { catalog: null, unavailable: true };
    }
  },
  errorComponent: () => (
    <p role="alert" className="mx-auto max-w-3xl px-4 py-24 text-center text-sm text-muted-foreground">
      No pudimos cargar la página. Intenta de nuevo en unos minutos.
    </p>
  ),
  notFoundComponent: () => (
    <p className="mx-auto max-w-3xl px-4 py-24 text-center text-sm text-muted-foreground">
      Contenido no disponible.
    </p>
  ),
  component: Home,
});

const BASE_TRUST = [
  { icon: Truck, title: "Envío nacional", desc: "Gratis desde $2,500 MXN" },
  { icon: ShieldCheck, title: "Garantía real", desc: AUTHORIZED_WARRANTY_POLICY },
  { icon: Headphones, title: "Soporte experto", desc: "Asesoría antes y después" },
];

const HERO_VIDEO_URL =
  "https://videos.pexels.com/video-files/5467579/5467579-hd_1920_1080_30fps.mp4";

function Home() {
  const router = useRouter();
  const [heroVideoError, setHeroVideoError] = useState(false);
  const servicesQuery = useQuery({
    queryKey: ["public-services"],
    queryFn: () => listPublicServices(),
    placeholderData: SERVICES,
  });
  const services = servicesQuery.data ?? SERVICES;
  const { catalog, unavailable } = Route.useLoaderData();
  const trustItems = BASE_TRUST;
  const categories: CatalogCategory[] = catalog?.categories ?? [];
  const destacados: CatalogProduct[] = catalog?.destacados ?? [];
  const ofertas: CatalogProduct[] = catalog?.ofertas ?? [];

  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden border-b border-border bg-neutral-950">
        <img
          src={heroPc}
          alt=""
          aria-hidden
          className="absolute inset-0 size-full object-cover"
        />
        {!heroVideoError ? (
          <video
            autoPlay
            loop
            muted
            playsInline
            preload="metadata"
            poster={heroPc}
            aria-hidden="true"
            tabIndex={-1}
            disablePictureInPicture
            onError={() => setHeroVideoError(true)}
            className="pointer-events-none absolute inset-0 size-full object-cover motion-reduce:hidden"
          >
            <source src={HERO_VIDEO_URL} type="video/mp4" />
          </video>
        ) : null}
        <div className="hero-scrim absolute inset-0" aria-hidden />
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-background via-background/35 to-transparent"
          aria-hidden
        />

        <div className="relative mx-auto max-w-7xl px-4 py-24 sm:px-6 lg:py-36">
          <div className="animate-rise max-w-2xl">
            <p className="hero-ink inline-flex items-center gap-2 text-sm font-semibold tracking-wide text-amber-200">
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="size-3.5 shrink-0 text-amber-300"
                fill="currentColor"
              >
                <path d="M8 0.8l1.7 4.7 4.7 1.7-4.7 1.7L8 13.6 6.3 8.9 1.6 7.2l4.7-1.7L8 0.8z" />
              </svg>
              Temporada Navideña · Nueva generación de equipos disponible
            </p>
            <h1 className="hero-ink mt-4 text-balance text-4xl font-bold leading-[1.06] sm:text-5xl lg:text-6xl">
              Tecnología <span className="hero-accent-text">a tu alcance</span>
            </h1>
            <p className="hero-ink-muted mt-6 max-w-xl text-base leading-relaxed sm:text-lg">
              Reparación y Venta de computadoras de oficina, computadoras gamer, Mini pcs, Laptops, equipos de uso etc. Venta de accesorios y consumibles. Asesoría gratis.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Button size="lg" className="shadow-lg shadow-black/30" asChild>
                <Link to="/catalogo">
                  Comprar ahora <ArrowRight className="size-4" />
                </Link>
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="hero-ink border-white/40 bg-black/45 backdrop-blur-sm hover:bg-black/65 hover:text-white"
                asChild
              >
                <Link to="/catalogo">Ver promociones</Link>
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="hero-ink border-white/25 bg-black/30 backdrop-blur-sm hover:bg-black/55 hover:text-white"
                asChild
              >
                <Link to="/servicios">Solicitar cotización</Link>
              </Button>
            </div>
            <dl className="mt-12 grid max-w-lg grid-cols-3 gap-6 border-t border-white/25 pt-8 tabular-nums">
              <div>
                <dt className="hero-ink font-display text-2xl font-bold">16 años</dt>
                <dd className="hero-ink-muted text-xs">en el mercado mexicano</dd>
              </div>
              <div>
                <dt className="hero-ink font-display text-2xl font-bold">+18,000</dt>
                <dd className="hero-ink-muted text-xs">equipos entregados</dd>
              </div>
              <div>
                <dt className="hero-ink font-display text-2xl font-bold">4.9/5</dt>
                <dd className="hero-ink-muted text-xs">calificación promedio</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>


      {/* Trust bar */}
      <section className="border-b border-border bg-surface">
        <div
          className={`mx-auto grid max-w-7xl gap-6 px-4 py-8 sm:grid-cols-2 sm:px-6 ${
            trustItems.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"
          }`}
        >
          {trustItems.map((t) => (
            <div key={t.title} className="flex min-w-0 items-center justify-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                <t.icon className="size-5" />
              </span>
              <p className="truncate text-sm font-semibold">{t.title}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Categorías */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <SectionHead
          eyebrow="Catálogo"
          title="Categorías principales"
          action={{ to: "/catalogo", label: "Ver todo el catálogo" }}
        />
        {unavailable ? (
          <div role="status" className="mt-8 flex flex-wrap items-center gap-4 border-y border-border py-6">
            <p className="text-sm text-muted-foreground">
              El catálogo no está disponible temporalmente. Puedes contactarnos para consultar productos y precios.
            </p>
            <Button variant="outline" onClick={() => void router.invalidate()}>
              <RefreshCw className="size-4" /> Reintentar
            </Button>
            <Button variant="secondary" asChild><Link to="/contacto">Contactar</Link></Button>
          </div>
        ) : null}
        {!unavailable && categories.length === 0 ? (
          <p className="mt-8 text-sm text-muted-foreground">
            Aún no hay categorías publicadas en el catálogo.
          </p>
        ) : (
          <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {categories.map((c) => (
              <Link
                key={c.slug}
                to="/catalogo"
                search={{ categoria: c.slug }}
                className="surface-card hover-lift group flex flex-col justify-between rounded-xl p-5"
              >
                <span className="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Cpu className="size-4" />
                </span>
                <div className="mt-8">
                  <p className="font-display text-sm font-semibold">{c.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{c.desc}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Destacados */}
      <section className="border-y border-border bg-surface/40">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
          <SectionHead
            eyebrow="Recién llegados"
            title="Productos destacados"
            action={{ to: "/catalogo", label: "Ver más productos" }}
          />
          <div className="mt-10">
            {destacados.length > 0 ? (
              <ProductCarousel products={destacados} />
            ) : (
              <p className="text-sm text-muted-foreground">
                No hay productos destacados por el momento.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Ofertas */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <SectionHead
          eyebrow="Especial de Navidad"
          title="Ofertas de la semana"
          action={{ to: "/catalogo", label: "Ver promociones" }}
        />
        {ofertas.length > 0 ? (
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {ofertas.map((p) => (
              <ProductCard key={p.slug} product={p} />
            ))}
          </div>
        ) : (
          <p className="mt-8 text-sm text-muted-foreground">
            No hay ofertas activas por el momento.
          </p>
        )}
      </section>

      {/* Marcas */}
      <section className="overflow-hidden border-y border-border bg-surface py-5 sm:py-10">
        <div className="flex w-max animate-marquee items-center gap-8 px-6 sm:gap-14">
          {[...BRANDS, ...BRANDS].map((b, i) => (
            <span
              key={`${b}-${i}`}
              className="font-display text-sm font-bold tracking-tight text-muted-foreground sm:text-lg"
            >
              {b}
            </span>
          ))}
        </div>
      </section>

      {/* Servicios */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="grid gap-12 lg:grid-cols-2 lg:items-center">
          <div>
            <SectionHead eyebrow="Taller propio" title="Servicio técnico especializado" />
            <p className="mt-6 max-w-xl text-muted-foreground">
              Diagnóstico sin costo, refacciones originales y reporte por escrito de cada
              intervención. Trabajamos con particulares, empresas y escuelas.
            </p>
            <ul className="mt-8 space-y-3">
              {services.slice(0, 4).map((s) => (
                <li key={s.slug} className="surface-card flex items-start gap-3 rounded-lg p-4">
                  <Wrench className="mt-0.5 size-4 shrink-0 text-primary" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{s.name}</p>
                    <p className="text-xs text-muted-foreground">{s.desc}</p>
                  </div>
                  <span className="ml-auto shrink-0 text-xs font-semibold text-primary">
                    {s.price}
                  </span>
                </li>
              ))}
            </ul>
            <Button className="mt-8" asChild>
              <Link to="/servicios">
                Ver todos los servicios <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
          <div className="overflow-hidden rounded-2xl border border-border">
            <ServiceImage />
          </div>
        </div>
      </section>

      {/* Opiniones */}
      <section className="border-y border-border bg-surface/40">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
          <SectionHead eyebrow="Clientes" title="Lo que dicen de nosotros" />
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {REVIEWS.map((r) => (
              <figure key={r.name} className="surface-card rounded-xl p-6">
                <div className="flex gap-1 text-primary">
                  {Array.from({ length: r.rating }).map((_, i) => (
                    <Star key={i} className="size-4 fill-primary" />
                  ))}
                </div>
                <blockquote className="mt-4 text-sm leading-relaxed text-muted-foreground">
                  “{r.text}”
                </blockquote>
                <figcaption className="mt-5 border-t border-border pt-4">
                  <p className="text-sm font-semibold">{r.name}</p>
                  <p className="text-xs text-muted-foreground">{r.role}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </section>

      {/* Blog */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <SectionHead
          eyebrow="Blog"
          title="Guías y comparativas"
          action={{ to: "/blog", label: "Ver el blog" }}
        />
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {POSTS.map((p) => (
            <Link
              key={p.slug}
              to="/blog/$slug"
              params={{ slug: p.slug }}
              className="surface-card hover-lift rounded-xl p-6"
            >
              <Badge variant="outline" className="rounded-sm border-primary/40 text-primary">
                {p.tag}
              </Badge>
              <h3 className="mt-4 font-display text-lg font-semibold leading-snug">{p.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{p.excerpt}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* FAQ + mapa */}
      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto grid max-w-7xl gap-12 px-4 py-20 sm:px-6 lg:grid-cols-2">
          <div>
            <SectionHead eyebrow="Ayuda" title="Preguntas frecuentes" />
            <Accordion type="single" collapsible className="mt-8">
              {FAQS.map((f) => (
                <AccordionItem key={f.q} value={f.q}>
                  <AccordionTrigger className="text-left text-sm font-semibold">
                    {f.q}
                  </AccordionTrigger>
                  <AccordionContent className="text-sm text-muted-foreground">{f.a}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
          <div>
            <SectionHead eyebrow="Visítanos" title="Sucursal Estado de México" />
            <div className="mt-8 overflow-hidden rounded-xl border border-border">
              <iframe
                title="Ubicación de la tienda"
                src="https://www.google.com/maps?q=19.4368168,-98.9581719&z=17&output=embed"
                className="h-72 w-full"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </div>
            <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
              <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
              Av. Ignacio Manuel Altamirano 524 · Lun a Vie 9:30 – 20:00 · Sáb 12:30 – 18:00 · Dom 12:30 – 19:30
            </p>
            <Button variant="secondary" className="mt-6" asChild>
              <Link to="/contacto">
                <BadgeCheck className="size-4" /> Contactar a un asesor
              </Link>
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}

function ServiceImage() {
  return (
    <img
      src={servicioImg}
      alt="Técnico reparando una tarjeta madre en el taller"
      width={1200}
      height={900}
      loading="lazy"
      className="h-full w-full object-cover"
    />
  );
}

function SectionHead({
  eyebrow,
  title,
  action,
}: {
  eyebrow: string;
  title: string;
  action?: { to: "/catalogo" | "/servicios" | "/blog"; label: string };
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">{eyebrow}</p>
        <h2 className="mt-2 text-2xl font-bold sm:text-3xl">{title}</h2>
      </div>
      {action ? (
        <Link
          to={action.to}
          className="shrink-0 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          {action.label}
        </Link>
      ) : null}
    </div>
  );
}
