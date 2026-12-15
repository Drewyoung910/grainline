// Keep a single staff decision unambiguous. Files, duplicate fields and
// NULs must not be coerced, silently selected or stripped from the record.
export function staffText(form: FormData, field: string): string | null {
  const values = form.getAll(field);
  const value = values[0];
  if (values.length !== 1 || typeof value !== "string" || value.includes("\0")) return null;
  return value.trim();
}
