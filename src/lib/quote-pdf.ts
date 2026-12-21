import type { AssemblyQuote } from "@/lib/assembly.shared";
import { quoteExpiresAt } from "@/lib/assembly.shared";

const money = (n: number) => new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(n);
const date = (v: string | Date) => new Date(v).toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" });

const NAVY: [number, number, number] = [18, 40, 112];
const RED: [number, number, number] = [214, 24, 28];
const INK: [number, number, number] = [28, 30, 40];
const MUTED: [number, number, number] = [105, 110, 125];
export const QUOTE_DELIVERY_NOTE = "A partir de la confirmación de la existencia de los componentes, la entrega del equipo se hará en un lapso de dos días hábiles.";

/** Términos y condiciones de la cotización (título en negrita + texto). */
export function quoteTerms(validityDays: number): { title: string; body: string }[] {
  return [
    { title: "Vigencia y precios.", body: `Cotización válida por ${validityDays} días naturales, sujeta a disponibilidad de componentes. Los precios incluyen IVA y podrán actualizarse al vencer su vigencia.` },
    { title: "Disponibilidad.", body: "El pedido se confirma al verificar existencias. Cualquier sustitución de componentes o cambio de precio requerirá autorización del cliente." },
    { title: "Tiempo de entrega.", body: "La entrega estimada es de 2 días hábiles a partir de la confirmación de existencia de componentes y del pedido; se avisará cualquier variación." },
    { title: "Pagos y anticipos.", body: "Las condiciones de pago o anticipo se acordarán antes de iniciar el ensamble. Las comisiones o promociones bancarias se informarán antes del cobro." },
    { title: "Garantía.", body: "La cobertura, vigencia y procedimiento de garantía se indicarán en el comprobante de venta o póliza correspondiente, conforme a la legislación aplicable." },
    { title: "Uso y daños.", body: "La garantía no cubre daños por golpes, líquidos, variaciones eléctricas o uso indebido cuando sean la causa comprobada de la falla; se respetan los derechos del consumidor." },
    { title: "Software.", body: "El equipo incluye únicamente el software y las licencias expresamente descritos en la cotización o comprobante de compra." },
    { title: "Cambios y entregas.", body: "Las cancelaciones, cambios y devoluciones se atenderán conforme a la ley. Entrega en local; envíos por Uber, DiDi o paquetería únicamente previo pago confirmado." },
  ];
}

async function loadLogo(url: string): Promise<{ data: string; format: "PNG" | "JPEG" | "WEBP"; w: number; h: number } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
    const format: "PNG" | "JPEG" | "WEBP" =
      data.startsWith("data:image/png") || blob.type === "image/png"
        ? "PNG"
        : data.startsWith("data:image/webp") || blob.type === "image/webp"
          ? "WEBP"
          : "JPEG";
    const img = new Image();
    img.src = data;
    await img.decode();
    return { data, format, w: img.naturalWidth, h: img.naturalHeight };
  } catch {
    return null;
  }
}

export async function buildQuotePdf(quote: AssemblyQuote, logoUrl?: string): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, M = 15;
  const logo = logoUrl ? await loadLogo(logoUrl) : null;
  // Top accent bars
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 4, "F");
  doc.setFillColor(...RED); doc.rect(0, 4, W, 1.2, "F");
  // Logo
  const maxLogoW = 96;
  const logoH = 30;
  if (logo && logo.w > 0 && logo.h > 0) {
    const ratio = logo.w / logo.h;
    const drawW = Math.min(maxLogoW, ratio * logoH);
    const drawH = drawW / ratio;
    doc.addImage(logo.data, logo.format, M, 11 + (logoH - drawH) / 2, drawW, drawH);
  }
  // Quote box
  doc.setFillColor(...NAVY); doc.roundedRect(122, 11, 73, 30, 2, 2, "F");
  doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold"); doc.setFontSize(16);
  doc.text("COTIZACIÓN", 190, 20, { align: "right" });
  doc.setFontSize(10); doc.text(quote.folio, 190, 26, { align: "right" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text(`Fecha: ${date(quote.created_at)}`, 190, 32, { align: "right" });
  doc.text(`Válida hasta: ${date(quoteExpiresAt(quote.created_at, quote.validity_days))}`, 190, 37, { align: "right" });
  // Info cards
  const y0 = 50;
  const card = (x: number, w: number, label: string, title: string, sub?: string) => {
    doc.setFillColor(244, 246, 251); doc.roundedRect(x, y0, w, 22, 2, 2, "F");
    doc.setFillColor(...RED); doc.rect(x, y0, 1.2, 22, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...MUTED); doc.text(label, x + 5, y0 + 6);
    doc.setFontSize(11); doc.setTextColor(...INK); doc.text(doc.splitTextToSize(title, w - 9)[0] ?? "", x + 5, y0 + 13);
    if (sub) { doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...MUTED); doc.text(doc.splitTextToSize(sub, w - 9)[0] ?? "", x + 5, y0 + 18.5); }
  };
  card(M, 88, "CLIENTE", quote.customer_name, quote.customer_contact || undefined);
  card(M + 92, 88, "PROYECTO", quote.project_name, `${quote.items.reduce((n, i) => n + i.quantity, 0)} componentes`);
  autoTable(doc, {
    startY: y0 + 30,
    head: [["#", "Componente", "Descripción", "Cant."]],
    body: quote.items.map((i, n) => [String(n + 1), i.slot, i.sku ? `${i.name}\nSKU: ${i.sku}` : i.name, String(i.quantity)]),
    theme: "plain",
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 8.5 },
    alternateRowStyles: { fillColor: [247, 248, 252] },
    styles: { fontSize: 9, cellPadding: 3, textColor: INK, valign: "middle" },
    columnStyles: { 0: { cellWidth: 9, textColor: MUTED }, 1: { cellWidth: 42, fontStyle: "bold" }, 3: { halign: "right", cellWidth: 16 } },
    margin: { left: M, right: M },
  });
  let y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 8;
  doc.setDrawColor(...RED); doc.setLineWidth(0.6); doc.line(M, y - 3, W - M, y - 3);
  // Total box
  doc.setFillColor(...NAVY); doc.roundedRect(118, y, 77, 22, 2, 2, "F");
  doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text("TOTAL DEL ENSAMBLE · MXN", 190, y + 7, { align: "right" });
  doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.text(money(quote.total), 190, y + 15, { align: "right" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.text("IVA incluido", 190, y + 19.5, { align: "right" });
  y += 32;
  doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...NAVY); doc.text("Términos y condiciones", M, y);
  const terms = [...quoteTerms(quote.validity_days), ...(quote.notes ? [{ title: "Notas.", body: quote.notes }] : [])];
  y += 4.5;
  terms.forEach((t, n) => {
    const l = doc.splitTextToSize(t.body, W - 2 * M);
    if (y + l.length * 3 + 5.5 > 278) { doc.addPage(); y = 20; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(7); doc.setTextColor(...NAVY);
    doc.text(`${n + 1}. ${t.title}`, M, y);
    doc.setFont("helvetica", "normal"); doc.setTextColor(...INK);
    doc.text(l, M, y + 3); y += l.length * 3 + 5.5;
  });
  // Footer
  doc.setFillColor(...NAVY); doc.rect(0, 284, W, 13, "F");
  doc.setTextColor(255, 255, 255); doc.setFontSize(8);
  doc.text("Av. Ignacio Manuel Altamirano 524   ·   56 2005 3397   ·   info@pcforever.com.mx   ·   pcforever.com.mx", W / 2, 291.5, { align: "center" });
  return doc.output("blob");
}

export function quoteWhatsAppText(quote: AssemblyQuote) {
  const lines = quote.items.map(i => `• ${i.slot}: ${i.name}${i.quantity > 1 ? ` (x${i.quantity})` : ""}`);
  return [`*Cotización PCForever ${quote.folio}*`, quote.project_name, `Cliente: ${quote.customer_name}`, "", ...lines, "",
    `*Total: ${money(quote.total)} MXN*`,
    `Válida hasta: ${date(quoteExpiresAt(quote.created_at, quote.validity_days))}`, "", QUOTE_DELIVERY_NOTE, "", "PCForever · 56 2005 3397 · pcforever.com.mx"].join("\n");
}

/** Extracts a Mexican WhatsApp number (52 + 10 digits) from free contact text. */
export function whatsappNumber(contact: string): string | null {
  const digits = contact.replace(/\D/g, "");
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 12 && digits.startsWith("52")) return digits;
  if (digits.length === 13 && digits.startsWith("521")) return `52${digits.slice(3)}`;
  return null;
}

export function quoteWhatsAppUrl(quote: AssemblyQuote) {
  const n = whatsappNumber(quote.customer_contact ?? "");
  return `https://wa.me/${n ?? ""}?text=${encodeURIComponent(quoteWhatsAppText(quote))}`;
}
