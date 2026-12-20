import { Package } from "lucide-react";
import { useState } from "react";

import { normalizeOptionalImageRef } from "@/lib/product-normalization";

export function CartItemThumbnail({
  imageUrl,
  name,
  className = "size-16 rounded-md",
  iconClassName = "size-6",
}: {
  imageUrl?: string | null | undefined;
  name: string;
  className?: string;
  iconClassName?: string;
}) {
  const safeSrc = normalizeOptionalImageRef(imageUrl, { strict: true });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(safeSrc && failedSrc !== safeSrc);

  return (
    <div
      className={`grid shrink-0 place-items-center overflow-hidden bg-product-image-bg ${className}`}
    >
      {showImage && safeSrc ? (
        <img
          src={safeSrc}
          alt={name}
          className="product-image-clean size-full object-contain p-1"
          loading="lazy"
          onError={() => setFailedSrc(safeSrc)}
        />
      ) : (
        <Package className={`${iconClassName} text-muted-foreground/65`} aria-hidden />
      )}
    </div>
  );
}
