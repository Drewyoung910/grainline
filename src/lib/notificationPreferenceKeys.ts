export const VALID_IN_APP_PREFERENCE_KEYS = [
  "NEW_MESSAGE", "NEW_ORDER", "ORDER_SHIPPED", "ORDER_DELIVERED",
  "CASE_OPENED", "CASE_MESSAGE", "CASE_RESOLVED", "REFUND_ISSUED",
  "CUSTOM_ORDER_REQUEST", "CUSTOM_ORDER_LINK",
  "VERIFICATION_APPROVED", "VERIFICATION_REJECTED",
  "BACK_IN_STOCK", "NEW_REVIEW", "LOW_STOCK", "NEW_FAVORITE",
  "NEW_BLOG_COMMENT", "BLOG_COMMENT_REPLY",
  "NEW_FOLLOWER", "FOLLOWED_MAKER_NEW_LISTING", "FOLLOWED_MAKER_NEW_BLOG",
  "SELLER_BROADCAST", "COMMISSION_INTEREST",
  "LISTING_APPROVED", "LISTING_REJECTED", "ACCOUNT_WARNING",
  "LISTING_FLAGGED_BY_USER", "PAYMENT_DISPUTE", "PAYOUT_FAILED",
  "REVIEW_REPLY",
] as const;

export const VALID_EMAIL_PREFERENCE_KEYS = [
  "EMAIL_NEW_MESSAGE", "EMAIL_NEW_ORDER",
  "EMAIL_CASE_OPENED", "EMAIL_CASE_MESSAGE", "EMAIL_CASE_RESOLVED", "EMAIL_REFUND_ISSUED",
  "EMAIL_CUSTOM_ORDER",
  "EMAIL_VERIFICATION_APPROVED", "EMAIL_VERIFICATION_REJECTED",
  "EMAIL_BACK_IN_STOCK", "EMAIL_NEW_REVIEW",
  "EMAIL_FOLLOWED_MAKER_NEW_LISTING",
  "EMAIL_SELLER_BROADCAST",
] as const;

export const VALID_PREFERENCE_KEYS = [
  ...VALID_IN_APP_PREFERENCE_KEYS,
  ...VALID_EMAIL_PREFERENCE_KEYS,
] as const;

export type InAppNotificationPreferenceKey = (typeof VALID_IN_APP_PREFERENCE_KEYS)[number];
export type EmailNotificationPreferenceKey = (typeof VALID_EMAIL_PREFERENCE_KEYS)[number];
export type NotificationPreferenceKey = (typeof VALID_PREFERENCE_KEYS)[number];
export type NotificationPreferences = Partial<Record<NotificationPreferenceKey, boolean>>;

// Money, order, Case and account notices. The Terms and settings say these cannot
// be disabled, and for a payout failure or dispute the bell is the only channel.
const ALWAYS_ON_IN_APP_PREFERENCE_KEYS = new Set<string>([
  "NEW_ORDER", "ORDER_SHIPPED", "ORDER_DELIVERED",
  "CASE_OPENED", "CASE_MESSAGE", "CASE_RESOLVED", "REFUND_ISSUED",
  "PAYMENT_DISPUTE", "PAYOUT_FAILED", "ACCOUNT_WARNING",
] satisfies InAppNotificationPreferenceKey[]);

export function isAlwaysOnInAppPreferenceKey(key: string): boolean {
  return ALWAYS_ON_IN_APP_PREFERENCE_KEYS.has(key);
}

const VALID_PREFERENCE_KEY_SET = new Set<string>(VALID_PREFERENCE_KEYS);
const VALID_EMAIL_PREFERENCE_KEY_SET = new Set<string>(VALID_EMAIL_PREFERENCE_KEYS);

export function isValidPreferenceKey(key: string | null | undefined): key is NotificationPreferenceKey {
  return typeof key === "string" && VALID_PREFERENCE_KEY_SET.has(key);
}

export function isValidEmailPreferenceKey(key: string | null | undefined): key is EmailNotificationPreferenceKey {
  return typeof key === "string" && VALID_EMAIL_PREFERENCE_KEY_SET.has(key);
}

export function normalizeNotificationPreferences(value: unknown): NotificationPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};

  const preferences: NotificationPreferences = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (isValidPreferenceKey(key) && typeof enabled === "boolean") {
      preferences[key] = enabled;
    }
  }
  return preferences;
}
