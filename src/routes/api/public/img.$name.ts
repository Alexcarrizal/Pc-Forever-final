import { Buffer } from "node:buffer";
import { createFileRoute } from "@tanstack/react-router";
import { doc, getDoc } from "firebase/firestore";

import { db } from "@/lib/firebase";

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

function extractFirestoreImageId(name: string): string | null {
  const stripped = name.replace(/\.(jpe?g|png|webp|gif|avif)$/i, "");
  if (!stripped || stripped.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(stripped)) {
    return null;
  }
  return stripped;
}

async function loadImageFromFirestore(
  name: string,
): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  const docId = extractFirestoreImageId(name);
  if (!docId) return null;
  try {
    const snap = await getDoc(doc(db, "product_images", docId));
    if (!snap.exists()) return null;
    const data = snap.data();
    const base64 = typeof data["data_base64"] === "string" ? data["data_base64"] : "";
    if (!base64) return null;
    const buf = Buffer.from(base64, "base64");
    const bytes = new Uint8Array(buf).buffer;
    const contentType = resolveSafeImageMimeType(
      typeof data["content_type"] === "string" ? data["content_type"] : undefined,
    );
    return { bytes, contentType };
  } catch (error) {
    console.error("Firestore image lookup failed", error);
    return null;
  }
}

export const Route = createFileRoute("/api/public/img/$name")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const name = params.name;
        if (!name || name.startsWith(".") || name.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(name)) {
          return new Response("Not found", { status: 404 });
        }

        let resolved = await loadImageFromFirestore(name);

        if (!resolved) {
          const { isSupabaseAdminConfigured, supabaseAdmin } = await import(
            "@/integrations/supabase/client.server"
          );
          if (isSupabaseAdminConfigured()) {
            const { data, error } = await supabaseAdmin.storage.from(BUCKET).download(name);
            if (!error && data) {
              resolved = {
                bytes: await data.arrayBuffer(),
                contentType: resolveSafeImageMimeType(data.type),
              };
            }
          }
        }

        if (!resolved) {
          return new Response("Not found", { status: 404 });
        }

        const share = new URL(request.url).searchParams.get("share") === "1";
        let bytes = resolved.bytes;
        let contentType = resolved.contentType;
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
