import { ProductCard } from "@/components/site/ProductCard";
import type { CatalogProduct } from "@/lib/catalog.functions";
import type { PublicFinancingOptions } from "@/lib/financing-public";

export function ProductCarousel({
  products,
  financing,
}: {
  products: CatalogProduct[];
  financing?: PublicFinancingOptions | undefined;
}) {
  if (products.length === 0) return null;

  if (products.length < 4) {
    return (
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {products.map((p) => (
          <ProductCard key={p.slug} product={p} financing={financing} />
        ))}
      </div>
    );
  }

  // Duplicamos la lista para lograr un desplazamiento infinito sin cortes.
  const loop = [...products, ...products];
  const duration = Math.max(30, products.length * 6);

  return (
    <div
      className="group relative -mx-4 overflow-hidden px-4 sm:mx-0 sm:px-0"
      aria-label="Productos destacados en desplazamiento automático"
    >
      <div
        className="flex w-max animate-marquee gap-5 py-1 group-hover:[animation-play-state:paused]"
        style={{ animationDuration: `${duration}s` }}
      >
        {loop.map((p, i) => (
          <div key={`${p.slug}-${i}`} className="w-[78%] max-w-[300px] shrink-0 sm:w-[300px]">
            <ProductCard product={p} financing={financing} />
          </div>
        ))}
      </div>
    </div>
  );
}
