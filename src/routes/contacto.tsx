import { createFileRoute } from "@tanstack/react-router";
import { Clock, Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WHATSAPP_URL } from "@/lib/store-data";

export const Route = createFileRoute("/contacto")({
  head: () => ({
    meta: [
      { title: "Contacto y sucursal | PC Forever México" },
      {
        name: "description",
        content:
          "Escríbenos por WhatsApp, correo o visítanos en nuestra sucursal. Horarios, teléfono y mapa de PC Forever en Chimalhuacán, Estado de México.",
      },
      { property: "og:title", content: "Contacto y sucursal | PC Forever México" },
      {
        property: "og:description",
        content: "Atención por WhatsApp, correo y en tienda. Lun a Vie 9:30 – 20:00.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { property: "og:url", content: "/contacto" },
    ],
    links: [{ rel: "canonical", href: "/contacto" }],
  }),
  component: Contacto,
});

function Contacto() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Estamos cerca</p>
      <h1 className="mt-3 text-4xl font-bold">Contacto</h1>
      <p className="mt-4 max-w-2xl text-muted-foreground">
        Ventas, soporte, facturación o cotizaciones para empresa. Elige el canal que prefieras.
      </p>

      <div className="mt-12 grid gap-10 lg:grid-cols-2">
        <form
          className="surface-card rounded-xl p-6"
          onSubmit={(e) => {
            e.preventDefault();
            toast.success("Mensaje enviado", {
              description: "Te responderemos al correo que registraste.",
            });
            (e.target as HTMLFormElement).reset();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="c-nombre">Nombre</Label>
              <Input id="c-nombre" required maxLength={100} className="mt-2" />
            </div>
            <div>
              <Label htmlFor="c-tel">Teléfono</Label>
              <Input id="c-tel" maxLength={20} className="mt-2" />
            </div>
          </div>
          <div className="mt-4">
            <Label htmlFor="c-email">Correo electrónico</Label>
            <Input id="c-email" type="email" required maxLength={255} className="mt-2" />
          </div>
          <div className="mt-4">
            <Label htmlFor="c-msg">Mensaje</Label>
            <Textarea id="c-msg" rows={6} required maxLength={1000} className="mt-2" />
          </div>
          <Button type="submit" size="lg" className="mt-6 w-full">
            Enviar mensaje
          </Button>
          <Button variant="outline" size="lg" className="mt-3 w-full" asChild>
            <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
              <MessageCircle className="size-4" /> Escribir por WhatsApp
            </a>
          </Button>
        </form>

        <div>
          <ul className="grid gap-4 sm:grid-cols-2">
            {[
              { icon: MapPin, title: "Sucursal", value: "Av. Ignacio Manuel Altamirano 524" },
              { icon: Phone, title: "Teléfono", value: "56 2005 3397" },
              { icon: Mail, title: "Correo", value: "info@pcforever.com.mx" },
              { icon: Clock, title: "Horarios", value: "Lun a Vie 9:30 – 20:00 · Sáb 12:30 – 18:00 · Dom 12:30 – 19:30" },
            ].map((i) => (
              <li key={i.title} className="surface-card rounded-xl p-5">
                <i.icon className="size-5 text-primary" />
                <p className="mt-4 text-sm font-semibold">{i.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{i.value}</p>
              </li>
            ))}
          </ul>
          <div className="mt-6 overflow-hidden rounded-xl border border-border">
            <iframe
              title="Mapa de la sucursal"
              src="https://www.google.com/maps?q=19.4368168,-98.9581719&z=17&output=embed"
              className="h-80 w-full"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
