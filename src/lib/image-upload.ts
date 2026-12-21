import { doc, serverTimestamp, setDoc } from "firebase/firestore";

import { assertFirebaseAdmin, db, handleFirestoreError, OperationType } from "@/lib/firebase";

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const IMAGE_FILE_INPUT_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";

const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw input cap
const DIRECT_PASSTHROUGH_MAX_BYTES = 350_000; // Keep small originals untouched
const MAX_STORED_BYTES = 520_000; // Strictly under Firestore rule cap (560,000)
const MAX_STORED_BASE64_LENGTH = 740_000; // Strictly under Firestore rule cap (750,000)

const MIME_TO_EXT: Record<AllowedImageMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

function isAllowedImageMimeType(type: string): type is AllowedImageMimeType {
  return (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(type);
}

function inferMimeType(file: File): AllowedImageMimeType | null {
  const normalized = file.type.trim().toLowerCase();
  if (normalized === "image/jpg") return "image/jpeg";
  if (isAllowedImageMimeType(normalized)) return normalized;

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) return "image/jpeg";
  if (lowerName.endsWith(".png")) return "image/png";
  if (lowerName.endsWith(".webp")) return "image/webp";
  if (lowerName.endsWith(".gif")) return "image/gif";
  return null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("No se pudo leer el archivo de imagen."));
        return;
      }
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error("No se pudo leer el archivo de imagen."));
    reader.readAsDataURL(blob);
  });
}

function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("El archivo no es una imagen válida o está dañado."));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: AllowedImageMimeType,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function renderResizedCanvas(
  img: HTMLImageElement,
  maxDimension: number,
  fillBackground?: string,
): HTMLCanvasElement {
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight, 1));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("El navegador no pudo procesar la imagen.");
  }
  if (fillBackground) {
    ctx.fillStyle = fillBackground;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, width, height);
  return canvas;
}

async function optimizeImageForStorage(
  file: File,
  mimeType: AllowedImageMimeType,
): Promise<{ blob: Blob; contentType: AllowedImageMimeType }> {
  // Keep compact originals untouched (including animated GIFs under the limit)
  if (
    file.size <= DIRECT_PASSTHROUGH_MAX_BYTES ||
    (mimeType === "image/gif" && file.size <= MAX_STORED_BYTES)
  ) {
    return { blob: file, contentType: mimeType };
  }

  const img = await loadImageElement(file);

  // Preserve transparency for PNG when resized PNG already fits comfortably
  if (mimeType === "image/png") {
    const pngCanvas = renderResizedCanvas(img, 1400);
    const pngBlob = await canvasToBlob(pngCanvas, "image/png");
    if (pngBlob && pngBlob.size <= MAX_STORED_BYTES) {
      return { blob: pngBlob, contentType: "image/png" };
    }
  }

  // Re-encode larger photos as crisp JPEG over white background
  const dimensionSteps = [1400, 1080, 840];
  const qualitySteps = [0.86, 0.76, 0.66, 0.56];

  for (const maxDim of dimensionSteps) {
    const jpegCanvas = renderResizedCanvas(img, maxDim, "#ffffff");
    for (const quality of qualitySteps) {
      const jpegBlob = await canvasToBlob(jpegCanvas, "image/jpeg", quality);
      if (jpegBlob && jpegBlob.size <= MAX_STORED_BYTES) {
        return { blob: jpegBlob, contentType: "image/jpeg" };
      }
    }
  }

  throw new Error(
    "La imagen sigue siendo demasiado pesada después de optimizarla. Intenta con una foto más pequeña.",
  );
}

export type UploadedProductImage = {
  id: string;
  url: string;
  contentType: AllowedImageMimeType;
  sizeBytes: number;
};

/**
 * Optimiza y guarda una imagen local en Firestore (`/product_images/{id}`)
 * y devuelve la ruta pública `/api/public/img/{id}.{ext}` lista para productos y banners.
 */
export async function uploadAdminImageFile(file: File): Promise<UploadedProductImage> {
  await assertFirebaseAdmin();

  if (!file || file.size <= 0) {
    throw new Error("El archivo seleccionado está vacío.");
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error("El archivo es demasiado grande (máximo 15 MB).");
  }

  const mimeType = inferMimeType(file);
  if (!mimeType) {
    throw new Error("Solo se admiten imágenes JPG, PNG, WebP o GIF.");
  }

  const { blob, contentType } = await optimizeImageForStorage(file, mimeType);
  const dataBase64 = await blobToBase64(blob);

  if (!dataBase64 || dataBase64.length > MAX_STORED_BASE64_LENGTH || blob.size > MAX_STORED_BYTES) {
    throw new Error("La imagen excede el tamaño máximo permitido. Prueba con un archivo más ligero.");
  }

  const imageId = `img-${crypto.randomUUID()}`;
  const ext = MIME_TO_EXT[contentType];
  const originalName = file.name.trim().slice(0, 200) || null;
  const path = `product_images/${imageId}`;

  try {
    await setDoc(doc(db, "product_images", imageId), {
      id: imageId,
      content_type: contentType,
      data_base64: dataBase64,
      size_bytes: blob.size,
      original_name: originalName,
      created_at: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    id: imageId,
    url: `/api/public/img/${imageId}.${ext}`,
    contentType,
    sizeBytes: blob.size,
  };
}
