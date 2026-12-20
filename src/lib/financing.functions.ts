import { queryOptions } from "@tanstack/react-query";

import {
  DEFAULT_MSI_MIN_AMOUNT,
  UNAVAILABLE_PUBLIC_FINANCING,
  type PublicFinancingOptions,
} from "@/lib/financing-public";

export const PUBLIC_FINANCING_QUERY_KEY = ["public-financing"] as const;

export async function getPublicFinancingOptions(): Promise<PublicFinancingOptions> {
  if (typeof window === "undefined") {
    return UNAVAILABLE_PUBLIC_FINANCING;
  }
  return {
    status: "ready",
    msiEnabled: false,
    minAmount: DEFAULT_MSI_MIN_AMOUNT,
    enabledMonths: [],
  };
}

export const publicFinancingQueryOptions = queryOptions({
  queryKey: PUBLIC_FINANCING_QUERY_KEY,
  queryFn: () => getPublicFinancingOptions(),
  staleTime: 60_000,
});
