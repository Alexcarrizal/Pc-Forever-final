import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { LogOut, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { signOutFirebase } from "@/lib/firebase";
import { getMyProfile, updateMyProfile } from "@/lib/profile.functions";
import { getMyOrders } from "@/lib/orders.functions";
import { ORDER_STATUS_LABEL } from "@/lib/orders.shared";
import { formatMXN } from "@/lib/store-data";
import { useAuth } from "@/hooks/useAuth";
import { useIsAdmin } from "@/hooks/useIsAdmin";

export const Route = createFileRoute("/_authenticated/cuenta")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Mi cuenta · PC Forever" },
      {
        name: "description",
        content: "Administra tus datos, pedidos y servicios técnicos desde tu cuenta PC Forever.",
      },
      { property: "og:title", content: "Mi cuenta · PC Forever" },
      {
        property: "og:description",
        content: "Panel de cliente PC Forever: datos personales, pedidos y servicios.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AccountPage,
});

function AccountPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, authReady, displayName, avatarUrl } = useAuth();
  const { isAdmin } = useIsAdmin();
  const [name, setName] = useState("");

  const profileQuery = useQuery({
    queryKey: ["profile", user?.uid ?? null],
    queryFn: () => getMyProfile(),
    enabled: authReady && Boolean(user),
  });

  const ordersQuery = useQuery({
    queryKey: ["my-orders", user?.uid ?? null],
    queryFn: () => getMyOrders(),
    enabled: authReady && Boolean(user),
  });

  useEffect(() => {
    if (profileQuery.data?.full_name) setName(profileQuery.data.full_name);
    else if (displayName && !name) setName(displayName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileQuery.data, displayName]);

  const mutation = useMutation({
    mutationFn: (full_name: string) => updateMyProfile({ data: { full_name } }),
    onSuccess: () => {
      toast.success("Perfil actualizado");
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
    },
    onError: () => toast.error("No pudimos guardar tus cambios"),
  });

  async function handleSignOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await signOutFirebase();
    void navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar className="size-14">
            {avatarUrl ? <AvatarImage src={avatarUrl} alt={displayName ?? "Avatar"} /> : null}
            <AvatarFallback>{(displayName ?? "PF").slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">Mi cuenta</h1>
            <p className="text-sm text-muted-foreground">{user?.email}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin ? (
            <Button asChild>
              <Link to="/admin">
                <ShieldCheck className="size-4" />
                Panel administrador
              </Link>
            </Button>
          ) : null}
          <Button variant="outline" onClick={handleSignOut}>
            <LogOut className="size-4" />
            Cerrar sesión
          </Button>
        </div>
      </div>

      <Card className="mt-8 border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Datos personales</CardTitle>
          <CardDescription>Así te identificamos en tus pedidos y servicios.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="full_name">Nombre completo</Label>
            <Input
              id="full_name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              placeholder="Tu nombre"
            />
          </div>
          <Button
            onClick={() => mutation.mutate(name)}
            disabled={mutation.isPending || name.trim().length === 0}
          >
            {mutation.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            Guardar cambios
          </Button>
        </CardContent>
      </Card>

      <Card className="mt-6 border-border bg-surface">
        <CardHeader>
          <CardTitle className="font-display text-lg">Mis pedidos</CardTitle>
          <CardDescription>Historial de tus pedidos registrados.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {ordersQuery.isLoading ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : (ordersQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">Todavía no tienes pedidos.</p>
          ) : (
            (ordersQuery.data ?? []).map((order) => (
              <div key={order.id} className="rounded-lg border border-border p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{order.order_number}</span>
                  <span className="text-xs font-medium text-primary">
                    {ORDER_STATUS_LABEL[order.status] ?? order.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {new Date(order.created_at).toLocaleString("es-MX")} ·{" "}
                  {order.items.map((i) => `${i.qty} x ${i.name}`).join(" · ")}
                </p>
                <p className="mt-1 font-display text-base font-bold">
                  {formatMXN(Number(order.total))}
                </p>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
