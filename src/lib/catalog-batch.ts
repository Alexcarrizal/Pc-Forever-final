/**
 * Helper puro para paginar consultas de catálogo por lotes `.range(from, to)`
 * y evitar el truncamiento silencioso del límite por defecto de PostgREST (1,000 filas).
 */

export const CATALOG_BATCH_SIZE = 1000;
export const MAX_CATALOG_FETCH_ROWS = 10_000;

export type CatalogBatchFetcher<T> = (
  from: number,
  to: number,
) => Promise<{ data: T[] | null; error: { message: string } | null }>;

export type CatalogBatchResult<T> = {
  rows: T[];
  batchesFetched: number;
  truncatedAtCeiling: boolean;
  ceilingLimit: number;
};

/**
 * Recupera todas las filas que cumplen los filtros SQL en lotes de `batchSize`
 * hasta recibir un lote incompleto o alcanzar `maxRows` (protección de memoria).
 */
export async function fetchAllCatalogRows<T>(
  fetchRange: CatalogBatchFetcher<T>,
  options?: {
    batchSize?: number;
    maxRows?: number;
  },
): Promise<CatalogBatchResult<T>> {
  const batchSize = Math.max(1, Math.trunc(options?.batchSize ?? CATALOG_BATCH_SIZE));
  const maxRows = Math.max(batchSize, Math.trunc(options?.maxRows ?? MAX_CATALOG_FETCH_ROWS));

  const rows: T[] = [];
  let batchesFetched = 0;
  let truncatedAtCeiling = false;

  while (rows.length < maxRows) {
    const remaining = maxRows - rows.length;
    const requestedSize = Math.min(batchSize, remaining);
    const from = rows.length;
    const to = from + requestedSize - 1;

    const { data, error } = await fetchRange(from, to);
    if (error) {
      throw new Error(error.message);
    }

    batchesFetched += 1;
    const page = data ?? [];
    rows.push(...page);

    if (page.length < requestedSize) {
      break;
    }

    if (rows.length >= maxRows) {
      truncatedAtCeiling = true;
      break;
    }
  }

  return { rows, batchesFetched, truncatedAtCeiling, ceilingLimit: maxRows };
}
