import { useQuery } from "@tanstack/react-query";

import {
  EMPTY_PUBLIC_FINANCING,
  UNAVAILABLE_PUBLIC_FINANCING,
  type PublicFinancingOptions,
} from "@/lib/financing-public";
import { getPublicFinancingOptions, PUBLIC_FINANCING_QUERY_KEY } from "@/lib/financing.functions";

/**
 * Obtiene la configuración pública vigente de financiamiento (MSI) desde Supabase
 * sin exponer tasas privadas ni parámetros administrativos.
 *
 * Si la lectura falla (`status === "error"`), oculta ofertas MSI no verificadas
 * y expone `isFinancingError` y `retryFinancing` para reintentar sin bloquear la tienda.
 */
export function usePublicFinancing(initialData?: PublicFinancingOptions) {
  const hasVerifiedInitial = Boolean(initialData && initialData.status !== "error");

  const query = useQuery({
    queryKey: PUBLIC_FINANCING_QUERY_KEY,
    queryFn: () => getPublicFinancingOptions(),
    staleTime: 60_000,
    ...(hasVerifiedInitial && initialData ? { initialData } : {}),
  });

  const financing: PublicFinancingOptions = query.isError
    ? UNAVAILABLE_PUBLIC_FINANCING
    : (query.data ?? initialData ?? EMPTY_PUBLIC_FINANCING);

  const isFinancingError = query.isError || financing.status === "error";

  return {
    ...query,
    financing,
    isFinancingError,
    retryFinancing: () => query.refetch(),
  };
}
