// PostgreSQL "undefined function" (42883): a reviewed database release that
// adds the called function has not been applied yet. Callers fall back to the
// predecessor behavior instead of failing the page.
export function isMissingDatabaseFunction(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const record = error as {
    code?: unknown;
    meta?: { code?: unknown; driverAdapterError?: { cause?: { code?: unknown } } };
    message?: unknown;
  };
  if (
    record.code === "42883"
    || record.meta?.code === "42883"
    || record.meta?.driverAdapterError?.cause?.code === "42883"
  ) return true;
  return typeof record.message === "string"
    && /function public\.grainline_\w+\([^)]*\) does not exist/.test(record.message);
}
