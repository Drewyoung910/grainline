/** What other people see for a reviewer or commenter: first name and last initial, never the full account name. */
export function publicReviewerName(name: string | null | undefined, fallback = "Buyer"): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.includes("@"))) return fallback;
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${Array.from(parts[parts.length - 1])[0]}.`;
}
