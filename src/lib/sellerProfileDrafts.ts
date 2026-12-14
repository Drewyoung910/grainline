import type { DbUserContextTransactionClient } from "@/lib/dbUserContext";
import { createOwnerSellerFaq, removeOwnerSellerFaq } from "@/lib/sellerFaqAccess";
import { toggleSellerOwnerFeaturedListing } from "@/lib/sellerOwnerPrivateAccess";
import { sanitizeRichText, sanitizeText } from "@/lib/sanitize";
import {
  FAQ_ANSWER_MAX_CHARS,
  FAQ_QUESTION_MAX_CHARS,
  SELLER_FAQ_LIMIT,
  SELLER_FEATURED_LISTING_LIMIT,
} from "@/lib/sellerProfileLimits";

// The shop profile's FAQs and featured listings are drafts in the page until
// Save profile. The form sends what changed, not the whole list, so a change
// made in another window meanwhile is left alone.
const ID = /^[A-Za-z0-9._:-]{1,191}$/u;
const STALE_FORM = "This page is out of date. Reload it and try again.";

type Faq = { question: string; answer: string };

export type SellerProfileDrafts = Readonly<{
  faqsToAdd: Faq[];
  faqIdsToRemove: string[];
  listingsToFeature: string[];
  listingsToUnfeature: string[];
  hiddenBefore: string[];
}>;

/** A draft the database refused. Nothing from that save is kept. */
export class SellerProfileDraftRefusal extends Error {}

function parsed(value: FormDataEntryValue | null): unknown {
  if (typeof value !== "string" || value.length > 200_000) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function idList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  if (!value.every((id): id is string => typeof id === "string" && ID.test(id))) return null;
  return [...new Set(value)];
}

export function readSellerProfileDrafts(
  formData: FormData,
): { ok: true; drafts: SellerProfileDrafts } | { ok: false; error: string } {
  for (const name of ["faqChangesJson", "featuredListingIdsBefore", "featuredHiddenIdsBefore"]) {
    if (formData.getAll(name).length > 1) return { ok: false, error: STALE_FORM };
  }
  const faqsToAdd: Faq[] = [];
  let faqIdsToRemove: string[] = [];
  // A page opened before this form sent drafts has neither field.
  const faqChanges = formData.get("faqChangesJson");
  if (faqChanges !== null) {
    const changes = parsed(faqChanges) as { add?: unknown; remove?: unknown } | null | undefined;
    const remove = idList(changes?.remove, SELLER_FAQ_LIMIT);
    if (!remove || !Array.isArray(changes?.add) || changes.add.length > SELLER_FAQ_LIMIT) {
      return { ok: false, error: STALE_FORM };
    }
    faqIdsToRemove = remove;
    for (const entry of changes.add as Array<Partial<Faq> | null>) {
      if (typeof entry?.question !== "string" || typeof entry.answer !== "string") {
        return { ok: false, error: STALE_FORM };
      }
      const question = sanitizeText(entry.question);
      const answer = sanitizeRichText(entry.answer);
      if (!question || !answer) return { ok: false, error: "Add both a question and an answer to each FAQ." };
      if (Array.from(question).length > FAQ_QUESTION_MAX_CHARS) {
        return { ok: false, error: `Keep each FAQ question to ${FAQ_QUESTION_MAX_CHARS} characters or fewer.` };
      }
      if (Array.from(answer).length > FAQ_ANSWER_MAX_CHARS) {
        return { ok: false, error: `Keep each FAQ answer to ${FAQ_ANSWER_MAX_CHARS.toLocaleString("en-US")} characters or fewer.` };
      }
      faqsToAdd.push({ question, answer });
    }
  }

  let listingsToFeature: string[] = [];
  let listingsToUnfeature: string[] = [];
  const hiddenBefore = idList(parsed(formData.get("featuredHiddenIdsBefore") ?? "[]"), SELLER_FEATURED_LISTING_LIMIT);
  if (!hiddenBefore) return { ok: false, error: STALE_FORM };
  const shownBefore = formData.get("featuredListingIdsBefore");
  if (shownBefore !== null) {
    const before = idList(parsed(shownBefore), 100);
    const chosen = idList(formData.getAll("featuredListingIds"), 100);
    if (!before || !chosen) return { ok: false, error: STALE_FORM };
    if (chosen.length > SELLER_FEATURED_LISTING_LIMIT) {
      return { ok: false, error: `You can feature up to ${SELLER_FEATURED_LISTING_LIMIT} listings.` };
    }
    listingsToFeature = chosen.filter((id) => !before.includes(id));
    listingsToUnfeature = before.filter((id) => !chosen.includes(id));
    if (hiddenBefore.some((id) => before.includes(id) || chosen.includes(id))) {
      return { ok: false, error: STALE_FORM };
    }
  } else if (hiddenBefore.length || formData.has("featuredListingIds")) {
    return { ok: false, error: STALE_FORM };
  }
  return { ok: true, drafts: { faqsToAdd, faqIdsToRemove, listingsToFeature, listingsToUnfeature, hiddenBefore } };
}

export function hasSellerProfileDrafts(drafts: SellerProfileDrafts) {
  return drafts.faqsToAdd.length + drafts.faqIdsToRemove.length
    + drafts.listingsToFeature.length + drafts.listingsToUnfeature.length > 0;
}

/**
 * Saves the drafts inside the profile's own transaction, so one refusal keeps
 * everything as it was. FAQs go first: their database operation locks the
 * account before the shop, the order account deletion also uses.
 */
export async function saveSellerProfileDrafts(
  tx: DbUserContextTransactionClient,
  input: {
    sellerProfileId: string;
    drafts: SellerProfileDrafts;
    saved: { faqs: ReadonlyArray<Faq & { id: string }>; featuredListingIds: readonly string[]; eligibleListingIds: readonly string[] };
  },
) {
  const { drafts, saved, sellerProfileId } = input;
  for (const faqId of drafts.faqIdsToRemove) await removeOwnerSellerFaq(tx, faqId);
  const kept: Faq[] = saved.faqs.filter((faq) => !drafts.faqIdsToRemove.includes(faq.id));
  for (const { question, answer } of drafts.faqsToAdd) {
    // A repeat of a save whose answer never came back.
    if (kept.some((faq) => faq.question === question && faq.answer === answer)) continue;
    const result = await createOwnerSellerFaq(tx, question, answer);
    if (result.resultStatus === "LIMIT_REACHED") {
      throw new SellerProfileDraftRefusal(`You can add up to ${SELLER_FAQ_LIMIT} FAQs. Remove one to add another.`);
    }
    kept.push({ question, answer });
  }

  const featured = new Set(saved.featuredListingIds);
  const eligible = new Set(saved.eligibleListingIds);
  const removals = drafts.listingsToUnfeature.filter(id => featured.has(id));
  const additions = drafts.listingsToFeature.filter(id => !featured.has(id));
  if (drafts.listingsToFeature.some(id => !eligible.has(id))) {
    throw new SellerProfileDraftRefusal("A listing you chose is no longer available to feature. Reload the page and try again.");
  }
  // Never sacrifice a concurrent pick to free a slot. Count a hidden slot
  // as available only if it was hidden when this editor opened as well.
  const retained = [...featured].filter(id =>
    !removals.includes(id) && (eligible.has(id) || !drafts.hiddenBefore.includes(id)));
  if (additions.length && retained.length + additions.length > SELLER_FEATURED_LISTING_LIMIT) {
    throw new SellerProfileDraftRefusal("Your featured listings changed in another window. Reload the page and try again.");
  }
  const toggle = async (listingId: string, wanted: boolean) => {
    const result = await toggleSellerOwnerFeaturedListing(tx, { sellerProfileId, listingId });
    if (!result.applied) {
      throw new SellerProfileDraftRefusal("One of the listings you chose can't be featured right now. Reload the page and try again.");
    }
    if (result.featured !== wanted) {
      throw new SellerProfileDraftRefusal("Your featured listings changed in another window. Reload the page and try again.");
    }
  };

  // Every successful SQL toggle prunes ALL unavailable IDs. Trying to remove
  // a second pruned ID would be interpreted as an attempt to add it back.
  const visibleRemovals = removals.filter(id => eligible.has(id));
  if (!visibleRemovals.length && !additions.length && removals.length) {
    await toggle(removals[0], false);
  }
  for (const id of visibleRemovals) await toggle(id, false);
  for (const id of additions) await toggle(id, true);
}
