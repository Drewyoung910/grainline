// A client secret has the same prefix as the ID, but must never reach a URL.
export function isCheckoutSessionId(value: unknown): value is string {
  return typeof value === "string" && /^cs_[A-Za-z0-9_]{1,252}$/.test(value) && !value.includes("_secret_");
}

export function clientSecretMatchesSession(
  sessionId: string,
  clientSecret: unknown,
): clientSecret is string {
  if (!isCheckoutSessionId(sessionId) || typeof clientSecret !== "string" || clientSecret.length > 1024)
    return false;
  const prefix = `${sessionId}_secret_`;
  if (!clientSecret.startsWith(prefix)) return false;
  const suffix = clientSecret.slice(prefix.length);
  return (
    suffix.length > 0 && /^(?:[A-Za-z0-9_]|%[0-9A-Fa-f]{2})+$/.test(suffix)
  );
}

export function isCheckoutFormReply(value: unknown): value is {
  sessionId: string; clientSecret: string; reused?: boolean;
} {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return data.code === undefined && data.error === undefined &&
    data.completedSessionId == null && data.processingSessionId == null && data.cancellationSessionId == null &&
    (data.reused === undefined || typeof data.reused === "boolean") &&
    isCheckoutSessionId(data.sessionId) && clientSecretMatchesSession(data.sessionId, data.clientSecret);
}
