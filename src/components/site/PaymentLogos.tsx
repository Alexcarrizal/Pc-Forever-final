import { Building2, Link2 } from "lucide-react";

function VisaLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 16" className={className} aria-label="Visa" role="img">
      <rect width="48" height="16" rx="2" fill="currentColor" className="text-[#1A1F71]" />
      <text
        x="24"
        y="12"
        textAnchor="middle"
        fill="white"
        fontSize="10"
        fontStyle="italic"
        fontWeight="800"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        VISA
      </text>
    </svg>
  );
}

function MastercardLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 16" className={className} aria-label="Mastercard" role="img">
      <circle cx="18" cy="8" r="6" fill="#EB001B" />
      <circle cx="26" cy="8" r="6" fill="#F79E1B" opacity="0.85" />
      <text
        x="39"
        y="9"
        textAnchor="middle"
        fill="currentColor"
        fontSize="3"
        fontWeight="700"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        mastercard
      </text>
    </svg>
  );
}

const methods = [
  {
    id: "visa",
    label: "Visa",
    Logo: VisaLogo,
  },
  {
    id: "mastercard",
    label: "Mastercard",
    Logo: MastercardLogo,
  },
  {
    id: "transferencia",
    label: "Transferencia",
    Logo: () => <Building2 className="size-5" strokeWidth={1.8} />,
  },
  {
    id: "link-pago",
    label: "Link de pago",
    Logo: () => <Link2 className="size-5" strokeWidth={1.8} />,
  },
];

export function PaymentLogos() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3">
      {methods.map((method) => (
        <div
          key={method.id}
          className="flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-foreground shadow-sm transition-colors hover:border-primary/50 hover:bg-surface"
          title={method.label}
        >
          <method.Logo className="h-4 w-auto" />
          <span className="text-xs font-medium">{method.label}</span>
        </div>
      ))}
    </div>
  );
}
