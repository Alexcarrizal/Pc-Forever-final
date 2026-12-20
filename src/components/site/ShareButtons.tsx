import { Facebook, Instagram, Link2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { productShareUrl } from "@/lib/product-share";

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.9 2.9 0 0 1-2.88 2.5 2.9 2.9 0 0 1-2.89-2.89 2.9 2.9 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34V8.69a8.18 8.18 0 0 0 4.78 1.52V6.75a4.85 4.85 0 0 1-1.01-.06Z" />
    </svg>
  );
}

async function copyProductLink(network: string, url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Enlace copiado", {
      description: `Pégalo en tu publicación o mensaje de ${network}.`,
    });
  } catch {
    toast.info("Copia este enlace", { description: url });
  }
}

export function ShareButtons({ productName, slug, imageUrl }: { productName: string; slug: string; imageUrl?: string | undefined }) {
  const shareUrl = productShareUrl(slug, imageUrl);
  const shareFacebook = () => {
    const url = encodeURIComponent(shareUrl);
    const quote = encodeURIComponent(`${productName} — PC Forever`);
    window.open(
      `https://www.facebook.com/sharer/sharer.php?u=${url}&quote=${quote}`,
      "_blank",
      "noopener,noreferrer,width=640,height=560",
    );
  };

  const buttonClass =
    "flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-border px-1 py-2.5 text-xs sm:gap-2 sm:px-3 sm:text-sm font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground";

  return (
    <div className="mt-3">
      <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Link2 className="size-3.5" /> Compartir este producto
      </p>
      <div className="flex gap-2">
        <Button variant="outline" type="button" onClick={shareFacebook} className={buttonClass} aria-label="Compartir en Facebook">
          <Facebook className="size-4 text-primary" />
          Facebook
        </Button>
        <Button variant="outline"
          type="button"
          onClick={() => copyProductLink("TikTok", shareUrl)}
          className={buttonClass}
          aria-label="Copiar enlace para TikTok"
        >
          <TikTokIcon className="size-4" />
          TikTok
        </Button>
        <Button variant="outline"
          type="button"
          onClick={() => copyProductLink("Instagram", shareUrl)}
          className={buttonClass}
          aria-label="Copiar enlace para Instagram"
        >
          <Instagram className="size-4 text-primary" />
          Instagram
        </Button>
      </div>
    </div>
  );
}
