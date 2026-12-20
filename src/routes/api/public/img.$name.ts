import { createFileRoute } from "@tanstack/react-router";

const BUCKET = "imagenes-productos";
const SAFE_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);

function resolveSafeImageMimeType(rawType: string | undefined): string {
  const normalized = (rawType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return SAFE_IMAGE_MIME_TYPES.has(normalized) ? normalized : "image/jpeg";
}

export const Route = createFileRoute("/api/public/img/$name")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const name = params.name;
        if (!name || name.startsWith(".") || name.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(name)) {
          return new Response("Not found", { status: 404 });
        }
        const { isSupabaseAdminConfigured, supabaseAdmin } = await import(
          "@/integrations/supabase/client.server"
        );
        if (!isSupabaseAdminConfigured()) return new Response("Not found", { status: 404 });
        const { data, error } = await supabaseAdmin.storage.from(BUCKET).download(name);
        if (error || !data) return new Response("Not found", { status: 404 });
        const share = new URL(request.url).searchParams.get("share") === "1";
        let bytes = await data.arrayBuffer();
        let contentType = resolveSafeImageMimeType(data.type);
        if (share) {
          try {
            const { resizeShareImage } = await import("@/lib/share-image.server");
            const resized = await resizeShareImage(new Uint8Array(bytes));
            bytes = new Uint8Array(resized).buffer;
            contentType = "image/jpeg";
          } catch (error) {
            // A failed rendition must not prevent the original product photo from loading.
            console.error("Product share image resize failed", error);
          }
        }
        return new Response(bytes, {
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=31536000, immutable",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
    },
  },
});
