import { Link } from "@tanstack/react-router";
import { Clock, Facebook, Instagram, Mail, MapPin, Phone, Youtube } from "lucide-react";

import { PaymentLogos } from "@/components/site/PaymentLogos";
import { CATEGORIES } from "@/lib/store-data";

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-surface">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-2 lg:grid-cols-4">
        <div>
          <span className="font-display text-xl font-bold">
            PC<span className="text-gradient-brand">Forever</span>
          </span>
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted-foreground">
            Venta de equipo de cómputo, componentes y servicio técnico especializado en México desde
            2009.
          </p>
          <div className="mt-6 flex gap-3">
            {[Facebook, Instagram, Youtube].map((Icon, i) => (
              <span
                key={i}
                className="grid size-9 place-items-center rounded-full border border-border text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
              >
                <Icon className="size-4" />
              </span>
            ))}
          </div>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Categorías
          </h3>
          <ul className="mt-5 space-y-3 text-sm">
          {CATEGORIES.slice(0, 6).map((c) => (
            <li key={c.slug}>
              <Link
                to="/catalogo"
                search={{ categoria: c.slug }}
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                {c.name}
              </Link>
            </li>
          ))}
          </ul>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Empresa
          </h3>
          <ul className="mt-5 space-y-3 text-sm">
            <li>
              <Link to="/servicios" className="text-muted-foreground hover:text-foreground">
                Servicios técnicos
              </Link>
            </li>
            <li>
              <Link to="/blog" className="text-muted-foreground hover:text-foreground">
                Blog
              </Link>
            </li>
            <li>
              <Link to="/contacto" className="text-muted-foreground hover:text-foreground">
                Contacto
              </Link>
            </li>
            <li>
              <Link to="/contacto" className="text-muted-foreground hover:text-foreground">
                Facturación
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Contacto
          </h3>
          <ul className="mt-5 space-y-4 text-sm text-muted-foreground">
            <li className="flex gap-3">
              <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
              Av. Ignacio Manuel Altamirano 524
            </li>
            <li className="flex gap-3">
              <Phone className="mt-0.5 size-4 shrink-0 text-primary" />
              56 2005 3397
            </li>
            <li className="flex gap-3">
              <Mail className="mt-0.5 size-4 shrink-0 text-primary" />
              info@pcforever.com.mx
            </li>
            <li className="flex gap-3">
              <Clock className="mt-0.5 size-4 shrink-0 text-primary" />
              Lun a Vie 9:30 – 20:00 · Sáb 12:30 – 18:00 · Dom 12:30 – 19:30
            </li>
          </ul>
        </div>
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:px-6">
          <p>
            © {new Date().getFullYear()} PC Forever México. Todos los derechos reservados.{" "}
            <span className="text-emerald-700 dark:text-amber-300">· Felices Fiestas</span>
          </p>
          <PaymentLogos />
        </div>
      </div>
    </footer>
  );
}
