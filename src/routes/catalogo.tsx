import { queryOptions, useQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ProductCard } from "@/components/site/ProductCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { usePublicFinancing } from "@/hooks/usePublicFinancing";
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  DEFAULT_CATALOG_SORT,
  parseMsiSearchParam,
  sanitizeSelectedMsiMonths,
  serializeMsiSearchParam,
  validateCatalogSearch,
  type CatalogSortKey,
  type CatalogUrlSearch,
} from "@/lib/catalog-filters";
import {
  getCatalogFilters,
  listProducts,
  type CatalogCategory,
  type ListProductsInput,
  type ListProductsResult,
} from "@/lib/catalog.functions";
import {
  UNAVAILABLE_PUBLIC_FINANCING,
  formatCurrencyMXN,
  isPublicFinancingVerified,
  type FinancingMsiMonths,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { getPublicFinancingOptions } from "@/lib/financing.functions";
import {
  CATALOG_AVAILABILITY_FILTERS,
  CATALOG_AVAILABILITY_FILTER_LABELS,
  type CatalogAvailabilityFilter,
} from "@/lib/product-availability";
import { formatMXN } from "@/lib/store-data";
import { SITE_LOGO_URL, canonicalUrl } from "@/lib/seo";

const filtersQuery = queryOptions({
  queryKey: ["catalog-filters"],
  queryFn: () => getCatalogFilters(),
  staleTime: 5 * 60_000,
});

const productsQuery = (input: ListProductsInput) =>
  queryOptions<ListProductsResult>({
    queryKey: ["catalog-products", input],
    queryFn: () => listProducts({ data: input }),
    placeholderData: (prev) => prev,
  });

export const Route = createFileRoute("/catalogo")({
  validateSearch: (search: Record<string, unknown>): CatalogUrlSearch =>
    validateCatalogSearch(search),
  loaderDeps: ({ search }) => ({ search }),

  head: () => {
    const title = "Catálogo de computadoras y componentes | PC Forever";
    const description =
      "Filtra por marca, precio y disponibilidad. Laptops, PC gamer, monitores, componentes y accesorios con envío a todo México.";
    const pageUrl = canonicalUrl("/catalogo");
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        {
          property: "og:description",
          content:
            "Búsqueda instantánea y filtros inteligentes por categoría, marca, precio y disponibilidad sobre todo nuestro catálogo.",
        },
        { property: "og:type", content: "website" },
        { property: "og:url", content: pageUrl },
        { property: "og:image", content: SITE_LOGO_URL },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: SITE_LOGO_URL },
      ],
      links: [{ rel: "canonical", href: pageUrl }],
    };
  },
  loader: async ({ context, deps }) => {
    const [filters, financing] = await Promise.all([
      context.queryClient.ensureQueryData(filtersQuery),
      getPublicFinancingOptions().catch(() => UNAVAILABLE_PUBLIC_FINANCING),
    ]);
    const search = deps.search;
    const brand =
      search.marca && filters.brands.includes(search.marca) ? search.marca : "todas";
    const maxPrice =
      search.precioMax != null && search.precioMax < filters.maxPrice
        ? Math.max(1000, search.precioMax)
        : filters.maxPrice;
    const onlyOffers = Boolean(search.ofertas);
    const availability: CatalogAvailabilityFilter = search.disponibilidad ?? "all";
    const sort: CatalogSortKey = search.orden ?? DEFAULT_CATALOG_SORT;
    const page = search.pagina ?? 1;
    const selectedMsiMonths = sanitizeSelectedMsiMonths(parseMsiSearchParam(search.msi), financing);
    const hasAnyNonCategoryFilter = Boolean(
      search.q ||
        brand !== "todas" ||
        search.precioMax != null ||
        onlyOffers ||
        availability !== "all" ||
        selectedMsiMonths.length > 0,
    );
    const hasDefaultCategory = filters.categories.some((c) => c.slug === "computadoras");
    const validCategorySlug =
      search.categoria === "todas" ||
      (search.categoria && filters.categories.some((c) => c.slug === search.categoria))
        ? search.categoria
        : undefined;
    const category =
      validCategorySlug ??
      (hasAnyNonCategoryFilter || !hasDefaultCategory ? "todas" : "computadoras");

    const initialInput: ListProductsInput = {
      q: search.q ?? "",
      category,
      brands: brand === "todas" ? [] : [brand],
      maxPrice,
      availability,
      onlyOffers,
      msiMonths: selectedMsiMonths,
      sort,
      page,
      pageSize: DEFAULT_CATALOG_PAGE_SIZE,
    };
    const initialCatalogPage = await listProducts({ data: initialInput }).catch(() => null);
    return {
      filters,
      financing,
      initialCatalogPage,
      initialCatalogKey: JSON.stringify(initialInput),
    };
  },
  pendingComponent: () => (
    <p
      role="status"
      className="mx-auto max-w-3xl px-4 py-24 text-center text-sm text-muted-foreground"
    >
      Cargando catálogo…
    </p>
  ),
  errorComponent: CatalogUnavailable,
  notFoundComponent: () => (
    <p className="mx-auto max-w-3xl px-4 py-24 text-center text-sm text-muted-foreground">
      Catálogo no disponible.
    </p>
  ),
  component: Catalogo,
});

function CatalogUnavailable() {
  const router = useRouter();
  return (
    <section className="mx-auto max-w-3xl px-4 py-24 text-center">
      <h1 className="text-3xl font-bold">Catálogo</h1>
      <p role="alert" className="mt-4 text-sm text-muted-foreground">
        El catálogo no está disponible temporalmente. Tus productos no se han eliminado.
      </p>
      <Button className="mt-6" onClick={() => void router.invalidate()}>
        Volver a intentar
      </Button>
    </section>
  );
}

type FilterControlsState = {
  category: string;
  brand: string;
  maxPrice: number;
  availability: CatalogAvailabilityFilter;
  msiMonths: FinancingMsiMonths[];
  onlyOffers: boolean;
};

type FilterPanelProps = {
  idPrefix: string;
  categories: CatalogCategory[];
  brands: string[];
  catalogMaxPrice: number;
  financing: PublicFinancingOptions;
  isFinancingError: boolean;
  isFetchingFinancing: boolean;
  onRetryFinancing: () => void;
  state: FilterControlsState;
  onCategoryChange: (value: string) => void;
  onBrandChange: (value: string) => void;
  onMaxPriceChange: (value: number) => void;
  onMaxPriceCommit: (value: number) => void;
  onAvailabilityChange: (value: CatalogAvailabilityFilter) => void;
  onToggleMsiMonth: (months: FinancingMsiMonths, checked: boolean) => void;
  onOnlyOffersChange: (checked: boolean) => void;
};

function CatalogFilterSections({
  idPrefix,
  categories,
  brands,
  catalogMaxPrice,
  financing,
  isFinancingError,
  isFetchingFinancing,
  onRetryFinancing,
  state,
  onCategoryChange,
  onBrandChange,
  onMaxPriceChange,
  onMaxPriceCommit,
  onAvailabilityChange,
  onToggleMsiMonth,
  onOnlyOffersChange,
}: FilterPanelProps) {
  const sliderMax = Math.max(1000, catalogMaxPrice);
  const clampedPrice = Math.min(Math.max(1000, state.maxPrice), sliderMax);
  const msiVerified = isPublicFinancingVerified(financing);
  const availableMsiTerms =
    msiVerified && financing.msiEnabled ? financing.enabledMonths : [];

  return (
    <div className="space-y-6">
      {/* Categorías */}
      <div>
        <Label
          htmlFor={`${idPrefix}-categoria`}
          className="text-xs uppercase tracking-widest text-muted-foreground"
        >
          Categoría
        </Label>
        <Select value={state.category} onValueChange={onCategoryChange}>
          <SelectTrigger id={`${idPrefix}-categoria`} className="mt-2 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todas">Todas</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.slug} value={c.slug}>
                {c.parentSlug ? `\u00A0\u00A0↳ ${c.name}` : c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Marcas */}
      <div>
        <Label
          htmlFor={`${idPrefix}-marca`}
          className="text-xs uppercase tracking-widest text-muted-foreground"
        >
          Marca
        </Label>
        <Select value={state.brand} onValueChange={onBrandChange}>
          <SelectTrigger id={`${idPrefix}-marca`} className="mt-2 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todas">Todas</SelectItem>
            {brands.map((b) => (
              <SelectItem key={b} value={b}>
                {b}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Precio */}
      <div>
        <Label className="text-xs uppercase tracking-widest text-muted-foreground">
          Precio máximo
        </Label>
        <p className="mt-2 font-display text-lg font-semibold tabular-nums">
          {formatMXN(clampedPrice)}
        </p>
        <Slider
          className="mt-3"
          value={[clampedPrice]}
          min={1000}
          max={sliderMax}
          step={500}
          aria-label="Precio máximo"
          onValueChange={(v) => onMaxPriceChange(v[0] ?? clampedPrice)}
          onValueCommit={(v) => onMaxPriceCommit(v[0] ?? clampedPrice)}
        />
      </div>

      {/* Disponibilidad */}
      <div className="border-t border-border pt-5">
        <Label className="text-xs uppercase tracking-widest text-muted-foreground">
          Disponibilidad
        </Label>
        <RadioGroup
          value={state.availability}
          onValueChange={(v) => onAvailabilityChange(v as CatalogAvailabilityFilter)}
          className="mt-3 gap-2.5"
        >
          {CATALOG_AVAILABILITY_FILTERS.map((opt) => {
            const inputId = `${idPrefix}-disp-${opt}`;
            return (
              <label
                key={opt}
                htmlFor={inputId}
                className="flex cursor-pointer items-center gap-2.5 text-sm"
              >
                <RadioGroupItem value={opt} id={inputId} />
                <span>{CATALOG_AVAILABILITY_FILTER_LABELS[opt]}</span>
              </label>
            );
          })}
        </RadioGroup>
      </div>

      {/* Promociones */}
      <div className="space-y-2.5 border-t border-border pt-5">
        <label
          htmlFor={`${idPrefix}-ofertas`}
          className="flex cursor-pointer items-center gap-2.5 text-sm"
        >
          <Checkbox
            id={`${idPrefix}-ofertas`}
            checked={state.onlyOffers}
            onCheckedChange={(v) => onOnlyOffersChange(Boolean(v))}
          />
          Solo promociones
        </label>
      </div>
    </div>
  );
}

type ActiveFilterTag = {
  key: string;
  label: string;
  onRemove: () => void;
};

function Catalogo() {
  const {
    filters: loaderFilters,
    financing: loaderFinancing,
    initialCatalogPage,
    initialCatalogKey,
  } = Route.useLoaderData();
  const { data: filters = loaderFilters } = useQuery({
    ...filtersQuery,
    initialData: loaderFilters,
  });
  const {
    financing,
    isFinancingError,
    isFetching: isFetchingFinancing,
    retryFinancing,
  } = usePublicFinancing(loaderFinancing);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  const updateSearch = (
    updater: (prev: CatalogUrlSearch) => CatalogUrlSearch,
    options?: { replace?: boolean },
  ) => {
    void navigate({
      search: (prev) => validateCatalogSearch(updater(prev)),
      replace: options?.replace ?? false,
    });
  };

  // Estado derivado de la URL (fuente de verdad persistente y compartible)
  const rawUrlMsiMonths = useMemo(() => parseMsiSearchParam(search.msi), [search.msi]);
  const selectedMsiMonths = useMemo(
    () => sanitizeSelectedMsiMonths(rawUrlMsiMonths, financing),
    [rawUrlMsiMonths, financing],
  );

  const brand =
    search.marca && filters.brands.includes(search.marca) ? search.marca : "todas";
  const maxPrice =
    search.precioMax != null && search.precioMax < filters.maxPrice
      ? Math.max(1000, search.precioMax)
      : filters.maxPrice;
  const onlyOffers = Boolean(search.ofertas);
  const availability: CatalogAvailabilityFilter = search.disponibilidad ?? "all";
  const sort: CatalogSortKey = search.orden ?? DEFAULT_CATALOG_SORT;
  const page = search.pagina ?? 1;

  const hasAnyNonCategoryFilter = Boolean(
    search.q ||
      brand !== "todas" ||
      search.precioMax != null ||
      onlyOffers ||
      availability !== "all" ||
      selectedMsiMonths.length > 0,
  );
  const hasDefaultCategory = filters.categories.some((c) => c.slug === "computadoras");
  const validCategorySlug =
    search.categoria === "todas" ||
    (search.categoria && filters.categories.some((c) => c.slug === search.categoria))
      ? search.categoria
      : undefined;
  const category =
    validCategorySlug ??
    (hasAnyNonCategoryFilter || !hasDefaultCategory ? "todas" : "computadoras");

  // Estado local sincronizado para entradas interactivas fluidas (buscador, slider y panel móvil)
  const [queryInput, setQueryInput] = useState(search.q ?? "");
  const [sliderPrice, setSliderPrice] = useState(maxPrice);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileDraft, setMobileDraft] = useState<FilterControlsState>({
    category,
    brand,
    maxPrice,
    availability,
    msiMonths: selectedMsiMonths,
    onlyOffers,
  });

  useEffect(() => {
    setQueryInput(search.q ?? "");
  }, [search.q]);

  useEffect(() => {
    setSliderPrice(maxPrice);
  }, [maxPrice]);

  // Debounce suave del campo de búsqueda para mantener la URL sincronizada al escribir.
  useEffect(() => {
    const trimmed = queryInput.trim();
    const current = search.q ?? "";
    if (trimmed === current) return;
    const timer = window.setTimeout(() => {
      updateSearch(
        (prev) => ({
          ...prev,
          q: trimmed || undefined,
          pagina: undefined,
        }),
        { replace: true },
      );
    }, 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryInput, search.q]);

  // Limpia silenciosamente parámetros MSI deshabilitados de la URL una vez verificada la config.
  useEffect(() => {
    if (isFinancingError || isFetchingFinancing) return;
    if (rawUrlMsiMonths.length === 0) return;
    const serializedValid = serializeMsiSearchParam(selectedMsiMonths);
    if (serializedValid !== search.msi) {
      updateSearch((prev) => ({ ...prev, msi: serializedValid, pagina: undefined }), {
        replace: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFinancingError, isFetchingFinancing, rawUrlMsiMonths, selectedMsiMonths, search.msi]);

  const openMobileSheet = (open: boolean) => {
    if (open) {
      setMobileDraft({
        category,
        brand,
        maxPrice,
        availability,
        msiMonths: selectedMsiMonths,
        onlyOffers,
      });
    }
    setMobileFiltersOpen(open);
  };

  const applyMobileDraft = () => {
    updateSearch((prev) => ({
      ...prev,
      categoria: mobileDraft.category === "todas" ? "todas" : mobileDraft.category,
      marca: mobileDraft.brand === "todas" ? undefined : mobileDraft.brand,
      precioMax:
        mobileDraft.maxPrice < filters.maxPrice ? mobileDraft.maxPrice : undefined,
      disponibilidad:
        mobileDraft.availability === "all" ? undefined : mobileDraft.availability,
      msi: serializeMsiSearchParam(mobileDraft.msiMonths),
      ofertas: mobileDraft.onlyOffers ? true : undefined,
      pagina: undefined,
    }));
    setMobileFiltersOpen(false);
  };

  const clearAllFilters = () => {
    setQueryInput("");
    setSliderPrice(filters.maxPrice);
    setMobileDraft({
      category: "todas",
      brand: "todas",
      maxPrice: filters.maxPrice,
      availability: "all",
      msiMonths: [],
      onlyOffers: false,
    });
    void navigate({
      search: () => ({ categoria: "todas" }),
      replace: false,
    });
    setMobileFiltersOpen(false);
  };

  const handleDesktopCategory = (value: string) =>
    updateSearch((prev) => ({
      ...prev,
      categoria: value === "todas" ? "todas" : value,
      pagina: undefined,
    }));

  const handleDesktopBrand = (value: string) =>
    updateSearch((prev) => ({
      ...prev,
      marca: value === "todas" ? undefined : value,
      pagina: undefined,
    }));

  const handleDesktopPriceCommit = (value: number) =>
    updateSearch((prev) => ({
      ...prev,
      precioMax: value < filters.maxPrice ? value : undefined,
      pagina: undefined,
    }));

  const handleDesktopAvailability = (value: CatalogAvailabilityFilter) =>
    updateSearch((prev) => ({
      ...prev,
      disponibilidad: value === "all" ? undefined : value,
      pagina: undefined,
    }));

  const handleDesktopToggleMsi = (months: FinancingMsiMonths, checked: boolean) => {
    const next = checked
      ? [...selectedMsiMonths, months]
      : selectedMsiMonths.filter((m) => m !== months);
    updateSearch((prev) => ({
      ...prev,
      msi: serializeMsiSearchParam(next),
      pagina: undefined,
    }));
  };

  const handleDesktopOnlyOffers = (checked: boolean) =>
    updateSearch((prev) => ({
      ...prev,
      ofertas: checked ? true : undefined,
      pagina: undefined,
    }));

  const handleSortChange = (value: CatalogSortKey) =>
    updateSearch((prev) => ({
      ...prev,
      orden: value === DEFAULT_CATALOG_SORT ? undefined : value,
      pagina: undefined,
    }));

  const handlePageChange = (nextPage: number) => {
    updateSearch((prev) => ({
      ...prev,
      pagina: nextPage <= 1 ? undefined : nextPage,
    }));
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const queryInputPayload: ListProductsInput = {
    q: search.q ?? "",
    category,
    brands: brand === "todas" ? [] : [brand],
    maxPrice,
    availability,
    onlyOffers,
    msiMonths: selectedMsiMonths,
    sort,
    page,
    pageSize: DEFAULT_CATALOG_PAGE_SIZE,
  };

  const matchesInitialCatalogKey =
    initialCatalogPage !== null && JSON.stringify(queryInputPayload) === initialCatalogKey;

  const {
    data: catalogPage,
    isFetching,
    isError,
    refetch,
  } = useQuery({
    ...productsQuery(queryInputPayload),
    ...(matchesInitialCatalogKey ? { initialData: initialCatalogPage } : {}),
  });

  const results = catalogPage?.items ?? [];
  const totalCount = catalogPage?.totalCount ?? 0;
  const currentPage = catalogPage?.page ?? page;
  const totalPages = catalogPage?.totalPages ?? 1;
  const pageSize = catalogPage?.pageSize ?? DEFAULT_CATALOG_PAGE_SIZE;
  const showingFrom = totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const showingTo = Math.min(totalCount, currentPage * pageSize);

  // Etiquetas de filtros activos con eliminación individual
  const activeFilterTags = useMemo<ActiveFilterTag[]>(() => {
    const tags: ActiveFilterTag[] = [];
    if (search.q) {
      tags.push({
        key: "q",
        label: `Búsqueda: “${search.q}”`,
        onRemove: () => {
          setQueryInput("");
          updateSearch((prev) => ({ ...prev, q: undefined, pagina: undefined }));
        },
      });
    }
    if (category !== "todas") {
      const catName = filters.categories.find((c) => c.slug === category)?.name ?? category;
      tags.push({
        key: "categoria",
        label: `Categoría: ${catName}`,
        onRemove: () =>
          updateSearch((prev) => ({ ...prev, categoria: "todas", pagina: undefined })),
      });
    }
    if (brand !== "todas") {
      tags.push({
        key: "marca",
        label: `Marca: ${brand}`,
        onRemove: () =>
          updateSearch((prev) => ({ ...prev, marca: undefined, pagina: undefined })),
      });
    }
    if (maxPrice < filters.maxPrice) {
      tags.push({
        key: "precioMax",
        label: `Hasta ${formatMXN(maxPrice)}`,
        onRemove: () => {
          setSliderPrice(filters.maxPrice);
          updateSearch((prev) => ({ ...prev, precioMax: undefined, pagina: undefined }));
        },
      });
    }
    if (availability !== "all") {
      tags.push({
        key: "disponibilidad",
        label: `Disponibilidad: ${CATALOG_AVAILABILITY_FILTER_LABELS[availability]}`,
        onRemove: () =>
          updateSearch((prev) => ({ ...prev, disponibilidad: undefined, pagina: undefined })),
      });
    }
    for (const months of selectedMsiMonths) {
      tags.push({
        key: `msi-${months}`,
        label: `${months} MSI`,
        onRemove: () => handleDesktopToggleMsi(months, false),
      });
    }
    if (onlyOffers) {
      tags.push({
        key: "ofertas",
        label: "Solo promociones",
        onRemove: () =>
          updateSearch((prev) => ({ ...prev, ofertas: undefined, pagina: undefined })),
      });
    }
    return tags;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    search.q,
    category,
    brand,
    maxPrice,
    filters.categories,
    filters.maxPrice,
    availability,
    selectedMsiMonths,
    onlyOffers,
  ]);

  const activeFiltersCount = activeFilterTags.length;

  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Tienda</p>
          <h1 className="mt-2 text-3xl font-bold">Catálogo</h1>
        </div>
        <Badge variant="outline" className="shrink-0 tabular-nums">
          {isFetching
            ? "Buscando…"
            : `${totalCount} ${totalCount === 1 ? "producto" : "productos"}`}
        </Badge>
      </header>

      <div className="mt-10 grid gap-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Filtros en computadora */}
        <aside
          aria-label="Filtros del catálogo"
          className="surface-card hidden h-fit rounded-xl p-5 lg:block"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <SlidersHorizontal className="size-4 text-primary" /> Filtros
            </p>
            {activeFiltersCount > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={clearAllFilters}
              >
                Limpiar
              </Button>
            ) : null}
          </div>

          <div className="mt-6">
            <CatalogFilterSections
              idPrefix="desktop"
              categories={filters.categories}
              brands={filters.brands}
              catalogMaxPrice={filters.maxPrice}
              financing={financing}
              isFinancingError={isFinancingError}
              isFetchingFinancing={isFetchingFinancing}
              onRetryFinancing={() => void retryFinancing()}
              state={{
                category,
                brand,
                maxPrice: sliderPrice,
                availability,
                msiMonths: selectedMsiMonths,
                onlyOffers,
              }}
              onCategoryChange={handleDesktopCategory}
              onBrandChange={handleDesktopBrand}
              onMaxPriceChange={setSliderPrice}
              onMaxPriceCommit={handleDesktopPriceCommit}
              onAvailabilityChange={handleDesktopAvailability}
              onToggleMsiMonth={handleDesktopToggleMsi}
              onOnlyOffersChange={handleDesktopOnlyOffers}
            />
          </div>
        </aside>

        {/* Resultados */}
        <div className="min-w-0">
          <div className="surface-card flex flex-wrap items-center gap-3 rounded-xl p-3">
            {/* Botón de panel móvil */}
            <Sheet open={mobileFiltersOpen} onOpenChange={openMobileSheet}>
              <SheetTrigger asChild>
                <Button type="button" variant="outline" className="gap-2 lg:hidden">
                  <SlidersHorizontal className="size-4" />
                  Filtros
                  {activeFiltersCount > 0 ? (
                    <Badge className="ml-0.5 h-5 min-w-5 justify-center px-1.5 text-[11px]">
                      {activeFiltersCount}
                    </Badge>
                  ) : null}
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="flex w-full max-w-sm flex-col bg-surface p-0">
                <SheetHeader className="border-b border-border px-5 py-4 text-left">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <SlidersHorizontal className="size-4 text-primary" /> Filtros del catálogo
                  </SheetTitle>
                  <SheetDescription>
                    Combina categoría, marca, precio y disponibilidad.
                  </SheetDescription>
                </SheetHeader>
                <div className="flex-1 overflow-y-auto px-5 py-5">
                  <CatalogFilterSections
                    idPrefix="mobile"
                    categories={filters.categories}
                    brands={filters.brands}
                    catalogMaxPrice={filters.maxPrice}
                    financing={financing}
                    isFinancingError={isFinancingError}
                    isFetchingFinancing={isFetchingFinancing}
                    onRetryFinancing={() => void retryFinancing()}
                    state={mobileDraft}
                    onCategoryChange={(v) => setMobileDraft((d) => ({ ...d, category: v }))}
                    onBrandChange={(v) => setMobileDraft((d) => ({ ...d, brand: v }))}
                    onMaxPriceChange={(v) => setMobileDraft((d) => ({ ...d, maxPrice: v }))}
                    onMaxPriceCommit={(v) => setMobileDraft((d) => ({ ...d, maxPrice: v }))}
                    onAvailabilityChange={(v) =>
                      setMobileDraft((d) => ({ ...d, availability: v }))
                    }
                    onToggleMsiMonth={(months, checked) =>
                      setMobileDraft((d) => ({
                        ...d,
                        msiMonths: checked
                          ? Array.from(new Set([...d.msiMonths, months])).sort((a, b) => a - b)
                          : d.msiMonths.filter((m) => m !== months),
                      }))
                    }
                    onOnlyOffersChange={(v) => setMobileDraft((d) => ({ ...d, onlyOffers: v }))}
                  />
                </div>
                <SheetFooter className="border-t border-border px-5 py-4 sm:flex-row">
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1"
                    onClick={clearAllFilters}
                  >
                    Limpiar filtros
                  </Button>
                  <Button type="button" className="flex-1" onClick={applyMobileDraft}>
                    Aplicar filtros
                  </Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>

            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Búsqueda instantánea…"
                className="pl-9"
                aria-label="Buscar productos"
              />
            </div>

            <Select value={sort} onValueChange={(v) => handleSortChange(v as CatalogSortKey)}>
              <SelectTrigger className="w-44 shrink-0" aria-label="Ordenar productos">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="vendidos">Más vendidos</SelectItem>
                <SelectItem value="nuevos">Más nuevos</SelectItem>
                <SelectItem value="mayor">Mayor precio</SelectItem>
                <SelectItem value="menor">Menor precio</SelectItem>
                <SelectItem value="ofertas">Ofertas</SelectItem>
              </SelectContent>
            </Select>

            <div className="flex shrink-0 gap-1">
              <Button
                variant={view === "grid" ? "default" : "ghost"}
                size="icon"
                onClick={() => setView("grid")}
                aria-label="Vista de cuadrícula"
              >
                <LayoutGrid className="size-4" />
              </Button>
              <Button
                variant={view === "list" ? "default" : "ghost"}
                size="icon"
                onClick={() => setView("list")}
                aria-label="Vista de lista"
              >
                <List className="size-4" />
              </Button>
            </div>
          </div>

          {/* Barra de filtros activos y resumen de conteo */}
          {activeFilterTags.length > 0 || totalCount > 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {activeFilterTags.map((tag) => (
                  <Badge
                    key={tag.key}
                    variant="secondary"
                    className="gap-1.5 py-1 pl-2.5 pr-1.5 text-xs font-medium"
                  >
                    <span>{tag.label}</span>
                    <button
                      type="button"
                      onClick={tag.onRemove}
                      aria-label={`Quitar filtro ${tag.label}`}
                      className="rounded-sm p-0.5 transition-colors hover:bg-background/70"
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
                {activeFilterTags.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={clearAllFilters}
                  >
                    Limpiar todos
                  </Button>
                ) : null}
              </div>
              {totalCount > 0 ? (
                <p className="text-xs tabular-nums text-muted-foreground">
                  Mostrando {showingFrom}–{showingTo} de {totalCount}
                </p>
              ) : null}
            </div>
          ) : null}

          {catalogPage?.truncatedAtCeiling ? (
            <div
              role="status"
              className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
              <p className="leading-relaxed">
                Mostrando hasta {(catalogPage.ceilingLimit ?? 10_000).toLocaleString("es-MX")}{" "}
                productos evaluados por consulta. Si buscas un artículo específico, refina los
                filtros por categoría, marca, precio o búsqueda para ver todos los resultados
                exactos.
              </p>
            </div>
          ) : null}

          {isError ? (
            <div className="mt-16 text-center">
              <p role="alert" className="text-sm text-muted-foreground">
                No pudimos cargar los productos. Inténtalo nuevamente en unos momentos.
              </p>
              <Button className="mt-4" variant="outline" onClick={() => void refetch()}>
                Volver a intentar
              </Button>
            </div>
          ) : isFetching && results.length === 0 ? (
            <p role="status" className="mt-16 text-center text-sm text-muted-foreground">
              Buscando productos…
            </p>
          ) : results.length === 0 ? (
            <div className="surface-card mt-10 rounded-xl p-10 text-center">
              <p className="text-sm text-muted-foreground">
                {filters.categories.length === 0 && !search.q && activeFiltersCount === 0
                  ? "El catálogo está vacío por el momento. Pronto agregaremos nuevos productos."
                  : "No encontramos productos que cumplan con todos los filtros seleccionados."}
              </p>
              {activeFiltersCount > 0 ? (
                <Button type="button" variant="outline" className="mt-4" onClick={clearAllFilters}>
                  Limpiar filtros
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div
                className={
                  view === "grid"
                    ? "mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3"
                    : "mt-6 flex flex-col gap-4"
                }
              >
                {results.map((p) => (
                  <ProductCard
                    key={p.slug}
                    product={p}
                    list={view === "list"}
                    financing={financing}
                  />
                ))}
              </div>

              {/* Paginación coherente posterior al filtrado completo */}
              {totalPages > 1 ? (
                <nav
                  aria-label="Paginación del catálogo"
                  className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-6"
                >
                  <p className="text-xs tabular-nums text-muted-foreground">
                    Página {currentPage} de {totalPages}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentPage <= 1 || isFetching}
                      onClick={() => handlePageChange(currentPage - 1)}
                    >
                      <ChevronLeft className="size-4" /> Anterior
                    </Button>
                    {Array.from({ length: totalPages }, (_, idx) => idx + 1)
                      .filter(
                        (p) =>
                          p === 1 ||
                          p === totalPages ||
                          Math.abs(p - currentPage) <= 1,
                      )
                      .map((p, idx, arr) => {
                        const prevPage = arr[idx - 1];
                        const showEllipsis = prevPage !== undefined && p - prevPage > 1;
                        return (
                          <span key={p} className="flex items-center gap-1.5">
                            {showEllipsis ? (
                              <span className="px-1 text-xs text-muted-foreground">…</span>
                            ) : null}
                            <Button
                              type="button"
                              variant={p === currentPage ? "default" : "outline"}
                              size="sm"
                              className="min-w-8 px-2.5 tabular-nums"
                              aria-current={p === currentPage ? "page" : undefined}
                              disabled={isFetching}
                              onClick={() => handlePageChange(p)}
                            >
                              {p}
                            </Button>
                          </span>
                        );
                      })}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={currentPage >= totalPages || isFetching}
                      onClick={() => handlePageChange(currentPage + 1)}
                    >
                      Siguiente <ChevronRight className="size-4" />
                    </Button>
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
