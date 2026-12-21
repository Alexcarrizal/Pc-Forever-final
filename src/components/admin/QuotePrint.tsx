import { useState } from "react";
import { Printer, Download, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { buildQuotePdf, quoteWhatsAppUrl, quoteTerms } from "@/lib/quote-pdf";
import { Button } from "@/components/ui/button";

const LOGO_URL = "/assets/aistudio/image_1aaaab4c.png";
import { quoteDate, quoteMoney } from "./quote-print.helpers";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { quoteExpiresAt, type AssemblyQuote } from "@/lib/assembly.shared";

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function QuotePrint({ quote, onClose }: { quote: AssemblyQuote | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (!quote) return;
    setBusy(true);
    try { saveBlob(await buildQuotePdf(quote, LOGO_URL), `${quote.folio}.pdf`); toast.success("PDF descargado"); }
    catch { toast.error("No se pudo generar el PDF"); }
    finally { setBusy(false); }
  };
  const whatsapp = async () => {
    if (!quote) return;
    const file = new File([await buildQuotePdf(quote, LOGO_URL)], `${quote.folio}.pdf`, { type: "application/pdf" });
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: quote.folio }); return; } catch (e) { if ((e as DOMException).name === "AbortError") return; }
    }
    window.open(quoteWhatsAppUrl(quote), "_blank", "noopener");
  };
  return <Dialog open={!!quote} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="quote-print max-h-[90vh] max-w-3xl overflow-y-auto">
      <DialogTitle className="sr-only">Cotización para el cliente</DialogTitle>
      <DialogDescription className="quote-print-controls">Descarga el PDF o envía la cotización al cliente por WhatsApp.</DialogDescription>
      {quote ? <>
        <div className="quote-print-controls flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => window.print()}><Printer className="size-4" />Imprimir</Button>
          <Button variant="outline" onClick={download} disabled={busy}><Download className="size-4" />Descargar PDF</Button>
          <Button onClick={whatsapp}><MessageCircle className="size-4" />Enviar por WhatsApp</Button>
        </div>
        <article className="quote-document overflow-hidden rounded-lg border border-border">
          <div className="quote-bar h-1.5" />
          <div className="space-y-6 p-6 sm:p-8">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <img src={LOGO_URL} alt="PCForever — Venta, reparación y actualización de computadoras" className="h-24 w-auto object-contain sm:h-28" />
            <div className="quote-navy rounded-md px-5 py-3 text-right">
              <h3 className="text-xl font-bold tracking-wide">COTIZACIÓN</h3>
              <p className="font-mono text-sm font-semibold">{quote.folio}</p>
              <p className="mt-1 text-xs">Fecha: {quoteDate(quote.created_at)}</p>
              <p className="text-xs">Válida hasta: {quoteDate(quoteExpiresAt(quote.created_at, quote.validity_days))}</p></div>
          </header>
          <div className="grid gap-3 sm:grid-cols-2">
            <section className="quote-card rounded-md p-4"><p className="text-[10px] font-bold tracking-widest text-muted-foreground">CLIENTE</p>
              <p className="mt-1 font-semibold break-words">{quote.customer_name}</p>
              {quote.customer_contact ? <p className="text-sm text-muted-foreground break-words">{quote.customer_contact}</p> : null}</section>
            <section className="quote-card rounded-md p-4"><p className="text-[10px] font-bold tracking-widest text-muted-foreground">PROYECTO</p>
              <p className="mt-1 font-semibold break-words">{quote.project_name}</p>
              <p className="text-sm text-muted-foreground">{quote.items.reduce((n, i) => n + i.quantity, 0)} componentes</p></section>
          </div>
          <table className="w-full overflow-hidden rounded-md text-left text-sm">
            <thead className="quote-navy"><tr><th className="px-3 py-2.5 w-8">#</th><th className="px-3 py-2.5">Componente</th><th className="px-3 py-2.5">Descripción</th><th className="px-3 py-2.5 text-right">Cant.</th></tr></thead>
            <tbody>{quote.items.map((item, n) => <tr key={item.key} className="quote-row border-b border-border">
              <td className="px-3 py-2.5 align-top text-muted-foreground">{n + 1}</td><td className="px-3 py-2.5 align-top font-semibold">{item.slot}</td><td className="px-3 py-2.5 break-words">{item.name}{item.sku ? <p className="text-xs text-muted-foreground">SKU: {item.sku}</p> : null}</td><td className="px-3 py-2.5 text-right align-top">{item.quantity}</td>
            </tr>)}</tbody>
          </table>
          <section className="quote-navy ml-auto max-w-xs rounded-md px-5 py-4 text-right">
            <p className="text-xs tracking-wide">TOTAL DEL ENSAMBLE · MXN</p><p className="text-3xl font-bold">{quoteMoney(quote.total)}</p>
            <p className="mt-1 text-xs">IVA incluido</p>
          </section>
          <section><h4 className="quote-title text-sm font-bold">Términos y condiciones</h4>
            <ol className="mt-2 space-y-1.5 text-[11px] leading-snug">
              {quoteTerms(quote.validity_days).map((t, n) => <li key={n}>
                <p className="quote-title font-semibold">{n + 1}. {t.title}</p>
                <p className="text-muted-foreground">{t.body}</p>
              </li>)}
              {quote.notes ? <li><p className="quote-title font-semibold">Notas.</p><p className="whitespace-pre-wrap break-words text-muted-foreground">{quote.notes}</p></li> : null}
            </ol></section>
          </div>
          <footer className="quote-navy px-6 py-3 text-center text-xs">Av. Ignacio Manuel Altamirano 524 · 56 2005 3397 · info@pcforever.com.mx · pcforever.com.mx</footer>
        </article>
      </> : null}
    </DialogContent>
  </Dialog>;
}