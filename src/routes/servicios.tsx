import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, ShieldCheck, Wrench } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import servicioImg from "@/assets/servicio-tecnico.jpg";
import { SERVICES } from "@/lib/store-data";
import { listPublicServices } from "@/lib/services.functions";
import { SITE_LOGO_URL, canonicalUrl } from "@/lib/seo";

export const Route = createFileRoute("/servicios")({
  head: () => {
    const title = "Servicio técnico de computadoras en México | PC Forever";
    const description =
      "Mantenimiento preventivo y correctivo, cambio de SSD y RAM, instalación de Windows, recuperación de datos y armado de PC gamer. Diagnóstico sin costo.";
    const pageUrl = canonicalUrl("/servicios");
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: "Servicio técnico de computadoras | PC Forever" },
        {
          property: "og:description",
          content: "Taller propio, refacciones originales y reporte por escrito de cada intervención.",
        },
        { property: "og:type", content: "website" },
        { property: "og:url", content: pageUrl },
        { property: "og:image", content: SITE_LOGO_URL },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "Servicio técnico de computadoras | PC Forever" },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: SITE_LOGO_URL },
      ],
      links: [{ rel: "canonical", href: pageUrl }],
    };
  },
  component: Servicios,
});

function Servicios() {
  const servicesQuery = useQuery({
    queryKey: ["public-services"],
    queryFn: () => listPublicServices(),
    placeholderData: SERVICES,
  });
  const services = servicesQuery.data ?? SERVICES;
  const [servicio, setServicio] = useState(SERVICES[0]!.slug);

  return (
    <div>
      <section className="relative overflow-hidden border-b border-border">
        <div className="absolute inset-0" style={{ background: "var(--gradient-hero)" }} aria-hidden />
        <div className="relative mx-auto grid max-w-7xl gap-10 px-4 py-20 sm:px-6 lg:grid-cols-2 lg:items-center">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Taller</p>
            <h1 className="mt-3 text-4xl font-bold leading-tight sm:text-5xl">
              Servicio técnico <span className="text-gradient-brand">especializado</span>
            </h1>
            <p className="mt-6 max-w-xl text-muted-foreground">
              Diagnóstico sin costo, refacciones originales y respaldo de tu información antes de
              cualquier intervención. Atendemos particulares y empresas.
            </p>
            <div className="mt-8 flex flex-wrap gap-6 text-sm">
              <span className="flex items-center gap-2">
                <Clock className="size-4 text-primary" /> 24 h de respuesta promedio
              </span>
              <span className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-primary" /> 90 días de garantía en mano de obra
              </span>
            </div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-border shadow-[var(--shadow-elevated)]">
            <img
              src={servicioImg}
              alt="Técnico reparando una tarjeta madre"
              width={1200}
              height={900}
              loading="lazy"
              className="h-full w-full object-cover"
            />
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <h2 className="text-2xl font-bold sm:text-3xl">Todos nuestros servicios</h2>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((s) => (
            <article key={s.slug} className="surface-card hover-lift rounded-xl p-6">
              <span className="grid size-10 place-items-center rounded-lg bg-primary/10 text-primary">
                <Wrench className="size-5" />
              </span>
              <h3 className="mt-5 font-display text-lg font-semibold">{s.name}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{s.desc}</p>
              <p className="mt-5 text-sm font-semibold text-primary">{s.price}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto grid max-w-7xl gap-12 px-4 py-20 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div>
            <h2 className="text-2xl font-bold sm:text-3xl">Solicita tu servicio</h2>
            <p className="mt-4 text-muted-foreground">
              Cuéntanos qué le pasa a tu equipo y te contactamos con un diagnóstico estimado y
              tiempos reales de entrega.
            </p>
            <ul className="mt-8 space-y-3 text-sm text-muted-foreground">
              {[
                "Respondemos el mismo día hábil",
                "Diagnóstico sin costo en taller",
                "Presupuesto autorizado antes de reparar",
                "Recolección a domicilio en CDMX y área metropolitana",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <form
            className="surface-card rounded-xl p-6"
            onSubmit={(e) => {
              e.preventDefault();
              toast.success("Solicitud enviada", {
                description: "Un asesor te contactará en menos de 24 horas hábiles.",
              });
              (e.target as HTMLFormElement).reset();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="nombre">Nombre completo</Label>
                <Input id="nombre" name="nombre" required maxLength={100} className="mt-2" />
              </div>
              <div>
                <Label htmlFor="telefono">Teléfono</Label>
                <Input id="telefono" name="telefono" required maxLength={20} className="mt-2" />
              </div>
            </div>
            <div className="mt-4">
              <Label htmlFor="email">Correo electrónico</Label>
              <Input id="email" name="email" type="email" required maxLength={255} className="mt-2" />
            </div>
            <div className="mt-4">
              <Label htmlFor="servicio">Servicio requerido</Label>
              <Select value={servicio} onValueChange={setServicio}>
                <SelectTrigger id="servicio" className="mt-2 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {services.map((s) => (
                    <SelectItem key={s.slug} value={s.slug}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="mt-4">
              <Label htmlFor="detalle">Describe la falla</Label>
              <Textarea id="detalle" name="detalle" rows={5} maxLength={1000} className="mt-2" />
            </div>
            <Button type="submit" size="lg" className="mt-6 w-full">
              Enviar solicitud
            </Button>
          </form>
        </div>
      </section>
    </div>
  );
}
