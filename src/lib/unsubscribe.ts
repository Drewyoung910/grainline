import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  emailSuppressionAddressKeys,
} from "@/lib/emailSuppression";
import {
  applyEmailUnsubscribe,
  newsletterTokenSuperseded,
} from "@/lib/emailServiceAccess";
import {
  VALID_EMAIL_PREFERENCE_KEYS,
} from "@/lib/notificationPreferenceKeys";
import { isOptionalEmailPreferenceKey } from "@/lib/emailPreferencePolicy";
import { normalizeUnsubscribeEmail } from "@/lib/unsubscribeToken";
import {
  disableUserSignedUnsubscribeEmailPreferences,
  userSignedUnsubscribeTokenSuperseded,
} from "@/lib/userSignedUnsubscribeAccess";

export {
  buildUnsubscribeUrl,
  createUnsubscribeToken,
  normalizeUnsubscribeEmail,
  verifyUnsubscribeToken,
} from "@/lib/unsubscribeToken";

const EMAIL_PREFS_TO_DISABLE = VALID_EMAIL_PREFERENCE_KEYS.filter(
  isOptionalEmailPreferenceKey,
);
type UnsubscribeReadClient = Pick<Prisma.TransactionClient, "$queryRaw">;

// Thrown inside the unsubscribe transaction when a newer opt-in committed
// after the link was checked; the whole unsubscribe rolls back.
export class StaleUnsubscribeTokenError extends Error {
  constructor() {
    super("Unsubscribe link superseded by a newer email choice");
    this.name = "StaleUnsubscribeTokenError";
  }
}

export async function unsubscribeTokenSuperseded(
  email: string,
  issuedAtValue: string | number | null,
  client: UnsubscribeReadClient = prisma,
): Promise<boolean> {
  const normalized = normalizeUnsubscribeEmail(email);
  const issuedAt =
    typeof issuedAtValue === "number" ? issuedAtValue : Number(issuedAtValue);
  if (!normalized || !Number.isSafeInteger(issuedAt) || issuedAt <= 0)
    return true;

  const suppressionEmailKeys = emailSuppressionAddressKeys(normalized);
  const emails =
    suppressionEmailKeys.length > 0 ? suppressionEmailKeys : [normalized];
  if (await userSignedUnsubscribeTokenSuperseded(client, {
    suppressionKeys: emails,
    issuedAt: new Date(issuedAt),
  })) return true;

  const [newerCurrentEmailClaim] = await client.$queryRaw<{ superseded: boolean }[]>`
    SELECT public.grainline_user_email_address_newer_current_claim(
      ${suppressionEmailKeys}::text[],
      ${new Date(issuedAt)}::timestamp
    ) AS "superseded"
  `;
  if (typeof newerCurrentEmailClaim?.superseded !== "boolean") return true;
  if (newerCurrentEmailClaim.superseded) return true;

  return newsletterTokenSuperseded(client, {
    email: normalized,
    issuedAt: new Date(issuedAt),
  });
}

export async function unsubscribeEmail(
  email: string,
  options: { issuedAt?: string | number | null } = {},
): Promise<{ ok: boolean; userUpdated: boolean; newsletterUpdated: number }> {
  const normalized = normalizeUnsubscribeEmail(email);
  if (!normalized)
    return { ok: false, userUpdated: false, newsletterUpdated: 0 };
  const suppressionEmailKeys = emailSuppressionAddressKeys(normalized);
  const emails =
    suppressionEmailKeys.length > 0 ? suppressionEmailKeys : [normalized];
  let userUpdated = false;
  let newsletterUpdated = 0;

  await prisma.$transaction(async (tx) => {
    // Acquire the shared address fence before any unsubscribe mutation. The
    // transaction holds it through newsletter and suppression updates.
    const usersUpdated = await disableUserSignedUnsubscribeEmailPreferences(
      tx,
      emails,
    );
    userUpdated = usersUpdated > 0;

    newsletterUpdated = await applyEmailUnsubscribe(tx, {
      email: normalized,
      disabledPreferences: EMAIL_PREFS_TO_DISABLE,
    });

    // The link was checked before this transaction. An opt-in that committed
    // in between is visible now; one still waiting is queued behind the
    // locks taken above and lands after this commit. Refuse a stale link
    // here so it cannot overwrite the newer choice.
    if (
      options.issuedAt !== undefined
      && (await unsubscribeTokenSuperseded(normalized, options.issuedAt, tx))
    ) {
      throw new StaleUnsubscribeTokenError();
    }
  });

  return { ok: true, userUpdated, newsletterUpdated };
}
