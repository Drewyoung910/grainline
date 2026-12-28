// A public ID is an editable hint only. Keep it out of requests for /support.
function validId(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/u.test(value) && !value.includes("--");
}

export function supportReferenceHref(kind: "listingId" | "commissionId", id: string | null) {
  return id && validId(id) ? `/support#topic=other&${kind}=${id}` : "/support#topic=other";
}

// Only on mount. A restored form or a draft begun before hydration wins.
export function seedSupportReference(form: HTMLFormElement, hash: string) {
  const match = /^#topic=other(?:&(listingId|commissionId)=([^&]+))?$/u.exec(hash);
  if (!match || (match[1] && !validId(match[2]))) return "";

  const topic = form.querySelector<HTMLSelectElement>('select[name="topic"]');
  const listing = form.querySelector<HTMLInputElement>('input[name="listingId"]');
  const message = form.querySelector<HTMLTextAreaElement>('textarea[name="message"]');
  if (!topic || !listing || !message) return "";
  const line = match[1] === "commissionId" ? `Commission request ID ${match[2]}` : "";
  // A browser may restore the seeded text before React hydrates after Back.
  if (line && message.value.split("\n", 1)[0] === line) return line;
  if (topic.value !== "order") return "";
  const draft = new FormData(form);
  if (["orderId", "listingId", "message"].some(key => draft.get(key))) return "";
  for (const key of ["name", "email"]) {
    if (!draft.get(key)) continue;
    if (typeof CSS === "undefined" || !CSS.supports("selector(:autofill)")
      || !form.querySelector(`input[name="${key}"]`)?.matches(":autofill")) return "";
  }

  topic.value = "other";
  if (match[1] === "listingId") listing.value = match[2];
  if (line) message.value = line + "\n\n";
  return line;
}
