import { MessageCircle } from "lucide-react";

import { WHATSAPP_URL } from "@/lib/store-data";

export function WhatsAppFab() {
  return (
    <a
      href={WHATSAPP_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Escríbenos por WhatsApp"
      className="fixed bottom-6 right-6 z-50 grid size-14 place-items-center rounded-full bg-gradient-brand text-primary-foreground shadow-[var(--shadow-elevated)] transition-transform hover:scale-105"
    >
      <MessageCircle className="size-6" />
    </a>
  );
}
