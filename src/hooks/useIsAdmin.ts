import { useQuery } from "@tanstack/react-query";

import { getMyRoles } from "@/lib/admin.functions";
import { useAuth } from "@/hooks/useAuth";

export function useIsAdmin() {
  const { user, loading, authReady } = useAuth();

  const query = useQuery({
    queryKey: ["my-roles", user?.uid ?? null],
    queryFn: () => getMyRoles(),
    enabled: authReady && Boolean(user),
    staleTime: 60_000,
  });

  return {
    isAdmin: query.data?.isAdmin ?? false,
    roles: query.data?.roles ?? [],
    loading: loading || !authReady || (Boolean(user) && query.isLoading),
  };
}
