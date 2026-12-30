export type OrderReferenceInput =
  | { kind: "invalid"; reason: "missing" | "duplicate" | "malformed" | "incomplete" | "oversized" }
  | { kind: "suffix"; suffix: string }
  | { kind: "exact"; id: string };

// Supply every value for one field. This classifies spelling only.
// A suffix requires a list of matches. An exact candidate still needs verification.
export function parseOrderReferenceInput(values: readonly unknown[]): OrderReferenceInput {
  if (values.length === 0) return { kind: "invalid", reason: "missing" };
  if (values.length !== 1) return { kind: "invalid", reason: "duplicate" };
  const value = values[0];
  if (typeof value !== "string") return { kind: "invalid", reason: "malformed" };
  const ref = value.trim().replace(/^#/, "");
  if (!ref) return { kind: "invalid", reason: "missing" };
  if (ref.length > 191) return { kind: "invalid", reason: "oversized" };
  if (!/^[A-Za-z0-9._:-]+$/.test(ref)) return { kind: "invalid", reason: "malformed" };

  // A suffix can begin inside a legacy identifier, including on a separator.
  if (ref.length === 6 || ref.length === 8) return { kind: "suffix", suffix: ref.toUpperCase() };
  if (ref.length < 9) return { kind: "invalid", reason: "incomplete" };
  if (!/^[A-Za-z0-9]/.test(ref)) return { kind: "invalid", reason: "malformed" };
  return { kind: "exact", id: ref };
}
