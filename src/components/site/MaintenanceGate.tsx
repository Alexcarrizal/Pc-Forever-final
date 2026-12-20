import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { Construction } from "lucide-react";
import type { ReactNode } from "react";

import { useIsAdmin } from "@/hooks/useIsAdmin";
import { getSiteSettings } from "@/lib/site-settings.functions";

const ALLOWED_PREFIXES = ["/auth", "/admin", "/cuenta"];

export function MaintenanceGate({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { isAdmin, loading: adminLoading } = useIsAdmin();

  const settings = useQuery({
    queryKey: ["site-settings"],
    queryFn: () => getSiteSettings(),
    staleTime: 30_000,
  });

  const exempt = ALLOWED_PREFIXES.some((p) => pathname.startsWith(p));
  const maintenance = settings.data?.maintenance_mode ?? false;

  if (!maintenance || exempt) return <>{children}</>;
  if (adminLoading || settings.isLoading) return null;
  if (isAdmin) return <>{children}</>;

  return (
    <div className="grid min-h-screen place-items-center bg-background px-4 py-20 text-center">
      <div className="max-w-xl">
        <Construction className="mx-auto size-14 text-primary" />
        <h1 className="mt-6 font-display text-3xl font-bold tracking-tight sm:text-4xl">
          {settings.data?.maintenance_title}
        </h1>
        <p className="mt-3 text-muted-foreground">{settings.data?.maintenance_message}</p>
        <Link
          to="/auth"
          className="mt-8 inline-flex items-center justify-center rounded-md border border-input px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent"
        >
          Acceso administrador
        </Link>
      </div>
    </div>
  );
}
