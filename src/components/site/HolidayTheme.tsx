import { useEffect, useState, useSyncExternalStore } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { Snowflake, X } from "lucide-react";

import { Button } from "@/components/ui/button";

const SNOW_STORAGE_KEY = "pcforever-holiday-snow";
const BANNER_DISMISSED_KEY = "pcforever-holiday-banner-dismissed";
const SNOW_EVENT = "pcforever-holiday-snow-change";

function readSnowPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(SNOW_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

function subscribeSnow(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  window.addEventListener(SNOW_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(SNOW_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useHolidaySnow() {
  const enabled = useSyncExternalStore(subscribeSnow, readSnowPreference, () => true);

  function toggle() {
    const next = !enabled;
    try {
      window.localStorage.setItem(SNOW_STORAGE_KEY, next ? "on" : "off");
    } catch {
      /* ignore storage restrictions */
    }
    window.dispatchEvent(new Event(SNOW_EVENT));
  }

  return { enabled, toggle };
}

function useIsAdminRoute(): boolean {
  return useRouterState({
    select: (state) => state.location.pathname.startsWith("/admin"),
  });
}

type FlakeSpec = {
  id: number;
  leftPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  isStar: boolean;
};

const SNOWFLAKES: readonly FlakeSpec[] = [
  { id: 1, leftPct: 3, sizePx: 7, durationSec: 13, delaySec: -2, driftPx: 26, opacity: 0.72, isStar: false },
  { id: 2, leftPct: 8, sizePx: 11, durationSec: 17, delaySec: -9, driftPx: -22, opacity: 0.58, isStar: true },
  { id: 3, leftPct: 14, sizePx: 6, durationSec: 11, delaySec: -4, driftPx: 18, opacity: 0.65, isStar: false },
  { id: 4, leftPct: 19, sizePx: 9, durationSec: 15, delaySec: -11, driftPx: -28, opacity: 0.62, isStar: false },
  { id: 5, leftPct: 25, sizePx: 12, durationSec: 19, delaySec: -6, driftPx: 24, opacity: 0.52, isStar: true },
  { id: 6, leftPct: 31, sizePx: 6, durationSec: 12, delaySec: -1, driftPx: -16, opacity: 0.7, isStar: false },
  { id: 7, leftPct: 37, sizePx: 8, durationSec: 16, delaySec: -8, driftPx: 20, opacity: 0.6, isStar: false },
  { id: 8, leftPct: 43, sizePx: 11, durationSec: 18, delaySec: -14, driftPx: -24, opacity: 0.55, isStar: true },
  { id: 9, leftPct: 49, sizePx: 7, durationSec: 13, delaySec: -5, driftPx: 22, opacity: 0.68, isStar: false },
  { id: 10, leftPct: 55, sizePx: 9, durationSec: 15, delaySec: -10, driftPx: -20, opacity: 0.58, isStar: false },
  { id: 11, leftPct: 61, sizePx: 12, durationSec: 20, delaySec: -3, driftPx: 26, opacity: 0.5, isStar: true },
  { id: 12, leftPct: 67, sizePx: 6, durationSec: 11, delaySec: -7, driftPx: -18, opacity: 0.66, isStar: false },
  { id: 13, leftPct: 73, sizePx: 8, durationSec: 16, delaySec: -12, driftPx: 24, opacity: 0.6, isStar: false },
  { id: 14, leftPct: 79, sizePx: 11, durationSec: 18, delaySec: -4, driftPx: -22, opacity: 0.54, isStar: true },
  { id: 15, leftPct: 85, sizePx: 7, durationSec: 14, delaySec: -9, driftPx: 18, opacity: 0.68, isStar: false },
  { id: 16, leftPct: 91, sizePx: 9, durationSec: 16, delaySec: -1, driftPx: -24, opacity: 0.6, isStar: false },
  { id: 17, leftPct: 96, sizePx: 10, durationSec: 19, delaySec: -7, driftPx: 16, opacity: 0.55, isStar: true },
  { id: 18, leftPct: 22, sizePx: 5, durationSec: 10, delaySec: -6, driftPx: 14, opacity: 0.55, isStar: false },
  { id: 19, leftPct: 52, sizePx: 5, durationSec: 12, delaySec: -2, driftPx: -16, opacity: 0.52, isStar: false },
  { id: 20, leftPct: 82, sizePx: 6, durationSec: 13, delaySec: -11, driftPx: 20, opacity: 0.6, isStar: false },
];

/**
 * Barra superior navideña delgada (≤36px, no fija y descartable) con paleta pino y oro champaña.
 */
export function HolidayTopBanner() {
  const isAdminRoute = useIsAdminRoute();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(BANNER_DISMISSED_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  if (isAdminRoute || dismissed) return null;

  return (
    <div className="holiday-no-print relative border-b border-amber-300/30 bg-gradient-to-r from-[#0a2a1f] via-[#133d2e] to-[#0a2a1f] text-amber-50">
      <div className="mx-auto flex min-h-9 max-w-7xl items-center justify-center gap-x-3 gap-y-1 px-10 py-1.5 text-center text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium tracking-wide text-amber-200">
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="size-3.5 shrink-0 text-amber-300"
            fill="currentColor"
          >
            <path d="M8 0.8l1.7 4.7 4.7 1.7-4.7 1.7L8 13.6 6.3 8.9 1.6 7.2l4.7-1.7L8 0.8z" />
          </svg>
          Felices Fiestas en PC Forever
        </span>
        <span aria-hidden="true" className="hidden text-amber-300/50 sm:inline">
          ·
        </span>
        <span className="hidden text-emerald-50/90 sm:inline">
          Equipos y componentes listos para regalar esta Navidad
        </span>
        <span aria-hidden="true" className="text-amber-300/50">
          ·
        </span>
        <Link
          to="/catalogo"
          search={{ ofertas: true }}
          className="whitespace-nowrap font-semibold text-amber-200 underline decoration-amber-300/60 underline-offset-4 transition-colors hover:text-white"
        >
          Ver ofertas
        </Link>
        <button
          type="button"
          onClick={() => {
            setDismissed(true);
            try {
              window.localStorage.setItem(BANNER_DISMISSED_KEY, "1");
            } catch {
              /* ignore */
            }
          }}
          aria-label="Cerrar aviso navideño"
          className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-amber-100/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

type BulbColorKey = "gold" | "red" | "emerald" | "blue";

const BULB_PALETTE: Record<BulbColorKey, { core: string; glow: string; highlight: string }> = {
  gold: { core: "#fbbf24", glow: "#fde047", highlight: "#fffbeb" },
  red: { core: "#ef4444", glow: "#fb7185", highlight: "#fff1f2" },
  emerald: { core: "#10b981", glow: "#34d399", highlight: "#ecfdf5" },
  blue: { core: "#3b82f6", glow: "#60a5fa", highlight: "#eff6ff" },
};

const GARLAND_BULBS: readonly {
  cx: number;
  cy: number;
  key: BulbColorKey;
  delay: string;
  duration: string;
}[] = [
  { cx: 40, cy: 16, key: "gold", delay: "0s", duration: "2.0s" },
  { cx: 120, cy: 19.5, key: "red", delay: "0.55s", duration: "2.3s" },
  { cx: 200, cy: 16, key: "emerald", delay: "1.1s", duration: "1.9s" },
  { cx: 280, cy: 16, key: "blue", delay: "0.25s", duration: "2.2s" },
  { cx: 360, cy: 19.5, key: "gold", delay: "0.85s", duration: "2.05s" },
  { cx: 440, cy: 16, key: "red", delay: "1.45s", duration: "1.95s" },
  { cx: 520, cy: 16, key: "emerald", delay: "0.4s", duration: "2.25s" },
  { cx: 600, cy: 19.5, key: "gold", delay: "1.0s", duration: "2.0s" },
  { cx: 680, cy: 16, key: "blue", delay: "0.15s", duration: "2.15s" },
  { cx: 760, cy: 16, key: "red", delay: "0.75s", duration: "1.9s" },
  { cx: 840, cy: 19.5, key: "gold", delay: "1.35s", duration: "2.2s" },
  { cx: 920, cy: 16, key: "emerald", delay: "0.35s", duration: "2.05s" },
  { cx: 1000, cy: 16, key: "red", delay: "0.95s", duration: "2.3s" },
  { cx: 1080, cy: 19.5, key: "blue", delay: "1.55s", duration: "1.95s" },
  { cx: 1160, cy: 16, key: "gold", delay: "0.5s", duration: "2.1s" },
  { cx: 1240, cy: 16, key: "emerald", delay: "1.15s", duration: "2.0s" },
  { cx: 1320, cy: 19.5, key: "red", delay: "0.1s", duration: "2.2s" },
  { cx: 1400, cy: 16, key: "gold", delay: "0.7s", duration: "1.9s" },
];

/**
 * Guirnalda de luces navideñas colgando bajo el borde inferior del encabezado.
 * No añade altura al encabezado ni bloquea clics.
 */
export function HolidayHeaderLights() {
  const isAdminRoute = useIsAdminRoute();
  if (isAdminRoute) return null;

  return (
    <div
      aria-hidden="true"
      className="holiday-no-print pointer-events-none absolute inset-x-0 top-full h-11 overflow-visible sm:h-12"
    >
      <svg
        viewBox="0 0 1440 46"
        preserveAspectRatio="xMidYMin slice"
        className="h-full w-full overflow-visible"
        fill="none"
      >
        <defs>
          {(Object.entries(BULB_PALETTE) as [BulbColorKey, (typeof BULB_PALETTE)[BulbColorKey]][]).map(
            ([key, palette]) => (
              <radialGradient key={key} id={`holiday-glow-${key}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={palette.highlight} stopOpacity="0.98" />
                <stop offset="32%" stopColor={palette.glow} stopOpacity="0.74" />
                <stop offset="68%" stopColor={palette.core} stopOpacity="0.24" />
                <stop offset="100%" stopColor={palette.core} stopOpacity="0" />
              </radialGradient>
            ),
          )}
        </defs>
        <path
          d="M0 2 Q 120 18 240 2 Q 360 18 480 2 Q 600 18 720 2 Q 840 18 960 2 Q 1080 18 1200 2 Q 1320 18 1440 2"
          stroke="currentColor"
          strokeWidth="1.8"
          className="text-emerald-950/45 dark:text-emerald-200/40"
        />
        {GARLAND_BULBS.map((bulb) => {
          const palette = BULB_PALETTE[bulb.key];
          const timingStyle = {
            animationDelay: bulb.delay,
            animationDuration: bulb.duration,
          };
          return (
            <g key={bulb.cx} transform={`translate(${bulb.cx}, ${bulb.cy})`}>
              {/* Casquillo superior del foco */}
              <rect x="-3.1" y="-9.5" width="6.2" height="5" rx="1.2" fill="#334155" />
              <rect x="-2.2" y="-8.4" width="4.4" height="1.1" rx="0.5" fill="#64748b" />
              {/* Halo luminoso amplio con pulso */}
              <circle
                cx="0"
                cy="2"
                r="16.5"
                fill={`url(#holiday-glow-${bulb.key})`}
                className="holiday-bulb-glow"
                style={timingStyle}
              />
              {/* Cuerpo de vidrio del foco */}
              <ellipse
                cx="0"
                cy="2"
                rx="5.4"
                ry="7.4"
                fill={palette.core}
                className="holiday-bulb-core"
                style={timingStyle}
              />
              {/* Reflejo interno de luz */}
              <ellipse
                cx="-1.6"
                cy="0"
                rx="1.7"
                ry="2.8"
                fill={palette.highlight}
                opacity="0.76"
                className="holiday-bulb-core"
                style={timingStyle}
              />
              {/* Destello estrellado en el pico de brillo */}
              <path
                d="M0 -6.5 L1.2 0.8 L8.5 2 L1.2 3.2 L0 10.5 L-1.2 3.2 L-8.5 2 L-1.2 0.8 Z"
                fill={palette.highlight}
                className="holiday-bulb-sparkle"
                style={timingStyle}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Nieve ambiental ligera con animaciones de solo compositor (transform/opacity).
 * Se desactiva automáticamente en /admin, impresión y prefers-reduced-motion.
 */
export function HolidaySnowfall() {
  const isAdminRoute = useIsAdminRoute();
  const { enabled } = useHolidaySnow();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted || isAdminRoute || !enabled) return null;

  return (
    <div
      aria-hidden="true"
      className="holiday-no-print holiday-snow-layer pointer-events-none fixed inset-0 z-40 overflow-hidden motion-reduce:hidden"
    >
      {SNOWFLAKES.map((flake) => (
        <span
          key={flake.id}
          className="holiday-snowflake absolute -top-6 select-none"
          style={
            {
              left: `${flake.leftPct}%`,
              animationDuration: `${flake.durationSec}s`,
              animationDelay: `${flake.delaySec}s`,
              ["--snow-drift" as string]: `${flake.driftPx}px`,
              ["--snow-opacity" as string]: flake.opacity,
            } as React.CSSProperties
          }
        >
          {flake.isStar ? (
            <svg
              width={flake.sizePx}
              height={flake.sizePx}
              viewBox="0 0 16 16"
              fill="none"
              className="text-sky-400/75 drop-shadow-[0_1px_2px_rgba(15,23,42,0.18)] dark:text-white/85 dark:drop-shadow-[0_0_5px_rgba(255,255,255,0.65)]"
            >
              <path
                d="M8 1v14M1 8h14M3.1 3.1l9.8 9.8M12.9 3.1l-9.8 9.8"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <span
              className="block rounded-full bg-sky-300/80 shadow-[0_0_6px_rgba(56,189,248,0.45)] dark:bg-white/90 dark:shadow-[0_0_8px_rgba(255,255,255,0.7)]"
              style={{ width: flake.sizePx, height: flake.sizePx }}
            />
          )}
        </span>
      ))}
    </div>
  );
}

/**
 * Botón discreto en el encabezado para activar o pausar el efecto de nieve.
 */
export function HolidaySnowToggle() {
  const { enabled, toggle } = useHolidaySnow();

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label={enabled ? "Pausar efecto de nieve" : "Activar efecto de nieve"}
      title={enabled ? "Pausar nieve navideña" : "Activar nieve navideña"}
      aria-pressed={enabled}
    >
      <Snowflake
        className={`size-4 transition-colors ${
          enabled ? "text-sky-500 dark:text-sky-300" : "text-muted-foreground"
        }`}
      />
    </Button>
  );
}

/**
 * Detalle festivo sutil de acebo navideño junto al nombre de la marca.
 */
export function HolidayHollyMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 20"
      className="-ml-1 -mt-3 size-4 shrink-0"
      fill="none"
    >
      <path
        d="M11 11C8 8 4 8.5 2 11.5C5 13 8 14.5 11 12.5Z"
        fill="#15803d"
      />
      <path
        d="M12.5 11C15.5 7.5 19.5 8 22 10.5C19 12.5 16 14 12.5 12.5Z"
        fill="#16a34a"
      />
      <circle cx="11.8" cy="11.5" r="2.1" fill="#dc2626" />
      <circle cx="9.6" cy="13.2" r="1.7" fill="#b91c1c" />
      <circle cx="13.8" cy="13.2" r="1.7" fill="#ef4444" />
    </svg>
  );
}
