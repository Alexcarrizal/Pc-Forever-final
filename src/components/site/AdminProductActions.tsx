import { Link, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { deleteAdminProductBySlug } from "@/lib/admin.functions";

type Props = {
  slug: string;
  name: string;
  /** Ruta a la que navegar tras eliminar (por ejemplo en la ficha de producto). */
  redirectTo?: string;
};

export function AdminProductActions({ slug, name, redirectTo }: Props) {
  const { isAdmin } = useIsAdmin();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!isAdmin) return null;

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteAdminProductBySlug({ data: { slug } });
      toast.success("Producto eliminado", { description: name });
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-products"] });
      await router.invalidate();
      if (redirectTo) void router.navigate({ to: redirectTo });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No pudimos eliminar el producto");
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  }

  return (
    <>
      <div className="mt-3 flex gap-2 border-t border-dashed border-border pt-3">
        <Button size="sm" variant="secondary" className="flex-1" asChild>
          <Link to="/admin" search={{ producto: slug }}>
            <Pencil className="size-4" /> Editar
          </Link>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          aria-label={`Eliminar ${name}`}
          onClick={() => setConfirming(true)}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar este producto?</AlertDialogTitle>
            <AlertDialogDescription>
              Se eliminará “{name}” del catálogo. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? "Eliminando…" : "Eliminar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
