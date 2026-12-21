import { Link, useNavigate } from "@tanstack/react-router";
import { Menu, Search, ShieldCheck, User } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useAuth } from "@/hooks/useAuth";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { CartSheet } from "@/components/site/CartSheet";
import { ThemeToggle } from "@/components/site/ThemeToggle";
import {
  HolidayHeaderLights,
  HolidayHollyMark,
  HolidaySnowToggle,
} from "@/components/site/HolidayTheme";



const NAV = [
  { to: "/catalogo", label: "Catálogo" },
  { to: "/servicios", label: "Servicios técnicos" },
  { to: "/blog", label: "Blog" },
  { to: "/contacto", label: "Contacto" },
] as const;

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const navigate = useNavigate();
  const { user, displayName, avatarUrl } = useAuth();
  const { isAdmin } = useIsAdmin();



  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6">
        <Link to="/" className="flex shrink-0 items-center gap-2">
          <img
            src="/favicon.png"
            alt="PC Forever"
            width={40}
            height={40}
            className="h-9 w-auto object-contain drop-shadow-none dark:brightness-110 dark:contrast-110"
          />

          <span className="font-display text-lg font-bold tracking-tight">
            PC<span className="text-gradient-brand">Forever</span>
          </span>
          <HolidayHollyMark />
        </Link>

        <nav className="ml-4 hidden items-center gap-6 lg:flex">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              activeProps={{ className: "text-foreground" }}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          <form
            className="relative hidden min-w-0 md:block"
            onSubmit={(e) => {
              e.preventDefault();
              const term = search.trim();
              if (!term) return;
              void navigate({ to: "/catalogo", search: { q: term } });
            }}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar productos, marcas o SKU"
              className="h-9 w-56 rounded-full border-border bg-surface pl-9 lg:w-72"
              aria-label="Buscar en el catálogo"
            />
          </form>
          <HolidaySnowToggle />
          <ThemeToggle />
          {isAdmin ? (
            <Button
              variant="secondary"
              size="sm"
              className="gap-1.5"
              asChild
              aria-label="Panel administrador"
              title="Panel administrador"
            >
              <Link to="/admin">
                <ShieldCheck className="size-4 text-primary" />
                <span className="hidden sm:inline">Admin</span>
              </Link>
            </Button>
          ) : null}
          {user ? (
            <Button variant="ghost" size="icon" asChild aria-label="Mi cuenta">
              <Link to="/cuenta">
                <Avatar className="size-7">
                  {avatarUrl ? <AvatarImage src={avatarUrl} alt={displayName ?? "Mi cuenta"} /> : null}
                  <AvatarFallback className="text-[11px]">
                    {(displayName ?? "PF").slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              </Link>
            </Button>
          ) : (
            <Button variant="ghost" size="icon" asChild aria-label="Iniciar sesión">
              <Link to="/auth">
                <User className="size-5" />
              </Link>
            </Button>
          )}

          <CartSheet />
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menú">
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-72 bg-surface">
              <nav className="mt-10 flex flex-col gap-1">
                {NAV.map((item) => (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setOpen(false)}
                    className="rounded-md px-3 py-3 text-base font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    {item.label}
                  </Link>
                ))}
                {isAdmin ? (
                  <Link
                    to="/admin"
                    onClick={() => setOpen(false)}
                    className="mt-2 flex items-center gap-2 rounded-md bg-primary/10 px-3 py-3 text-base font-semibold text-primary transition-colors hover:bg-primary/20"
                  >
                    <ShieldCheck className="size-4" />
                    Panel administrador
                  </Link>
                ) : null}
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
      <HolidayHeaderLights />
    </header>
  );
}
