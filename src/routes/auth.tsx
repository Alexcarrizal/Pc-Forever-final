import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/hooks/useAuth";
import { isBootstrapAdminUser, signInWithGoogle } from "@/lib/firebase";

const REDIRECT_KEY = "pcforever:auth-redirect";

function safePath(value: string | null | undefined) {
  if (!value) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  return value;
}

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Iniciar sesión · PC Forever" },
      {
        name: "description",
        content:
          "Accede a tu cuenta PC Forever para seguir tus pedidos, guardar favoritos y agilizar tu compra.",
      },
      { property: "og:title", content: "Iniciar sesión · PC Forever" },
      {
        property: "og:description",
        content: "Entra a tu cuenta y gestiona tus pedidos y servicios en PC Forever.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  validateSearch: (
    search: Record<string, unknown>,
  ): { redirect?: string } =>
    typeof search["redirect"] === "string" ? { redirect: search["redirect"] } : {},
  component: AuthPage,
});

function mapFirebaseAuthError(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
    return "Se cerró la ventana de acceso antes de completar el inicio de sesión. Intenta de nuevo y espera a que la ventana se cierre automáticamente.";
  }
  if (code === "auth/popup-blocked") {
    return "Tu navegador bloqueó la ventana emergente de Google. Permite ventanas emergentes para este sitio e intenta de nuevo.";
  }
  if (code === "auth/unauthorized-domain") {
    return "Este dominio no está autorizado en Firebase Authentication. Abre la aplicación desde su URL autorizada.";
  }
  if (code === "auth/network-request-failed") {
    return "No pudimos conectarnos con el servidor de autenticación. Verifica tu conexión a internet.";
  }
  return "No pudimos iniciar sesión con Google. Intenta de nuevo.";
}

function AuthPage() {
  const { redirect } = Route.useSearch();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (loading || !user) return;
    const stored =
      typeof window !== "undefined" ? window.sessionStorage.getItem(REDIRECT_KEY) : null;
    const defaultTarget = isBootstrapAdminUser(user) ? "/admin" : "/cuenta";
    const target = safePath(redirect) ?? safePath(stored) ?? defaultTarget;
    window.sessionStorage.removeItem(REDIRECT_KEY);
    if (target.includes("?")) {
      window.location.replace(target);
      return;
    }
    void navigate({ to: target, replace: true });
  }, [loading, user, redirect, navigate]);

  async function handleGoogle() {
    setErrorMsg(null);
    setSigningIn(true);
    try {
      const target = safePath(redirect);
      if (target) window.sessionStorage.setItem(REDIRECT_KEY, target);
      await signInWithGoogle();
      toast.success("Sesión iniciada correctamente");
    } catch (err) {
      console.error("Google sign-in error:", err);
      const msg = mapFirebaseAuthError(err);
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md items-center px-4 py-16">
      <Card className="w-full border-border bg-surface">
        <CardHeader className="text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-xl bg-gradient-brand font-display text-base font-bold text-primary-foreground">
            PF
          </span>
          <CardTitle className="mt-4 font-display text-2xl">Accede a tu cuenta</CardTitle>
          <CardDescription>
            Gestiona tus pedidos, servicios y compras en PC Forever con tu cuenta de Google.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {errorMsg ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs leading-relaxed text-destructive"
            >
              {errorMsg}
            </p>
          ) : null}

          <Button
            type="button"
            className="w-full"
            size="lg"
            onClick={handleGoogle}
            disabled={signingIn || loading}
          >
            {signingIn || loading ? <Loader2 className="size-4 animate-spin" /> : null}
            Continuar con Google
          </Button>

          <p className="rounded-lg border border-border bg-muted/40 p-3 text-center text-xs leading-relaxed text-muted-foreground">
            Si eres administrador de PC Forever, inicia sesión con tu cuenta de Google autorizada para acceder al panel en{" "}
            <span className="font-medium text-foreground">/admin</span>.
          </p>

          <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="size-4" />
            Autenticación segura con Firebase Auth.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
