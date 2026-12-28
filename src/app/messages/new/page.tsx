import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { canStartConversationWith } from "@/lib/conversationStartState";
import { startConversationForUser } from "@/lib/conversationStartAccess";
import { findActorConversationPair } from "@/lib/conversationMessageAuthority";
import { sellerParticipantConversationListingTarget } from "@/lib/sellerProfilePublicAccess";
import { userRelationshipTargetState } from "@/lib/userRelationshipAccess";
import { messageRouteId } from "@/lib/messageInputState";
import { userBlockPairIsBlocked } from "@/lib/blockAccess";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<{ to?: string | string[]; listing?: string | string[]; workspace?: string | string[] }>;
}) {
  const { to, listing, workspace: rawWorkspace } = await searchParams;
  const targetUserId = messageRouteId(to);
  const requestedListingId = messageRouteId(listing);
  const firstWorkspace = Array.isArray(rawWorkspace) ? rawWorkspace[0] : rawWorkspace;
  const workspace = firstWorkspace === "workshop" || firstWorkspace === "account" ? firstWorkspace : null;
  const inboxHref = workspace ? `/messages?workspace=${workspace}` : "/messages";

  const requested = new URLSearchParams();
  if (targetUserId) requested.set("to", targetUserId);
  if (requestedListingId) requested.set("listing", requestedListingId);
  if (workspace) requested.set("workspace", workspace);
  const requestedPath = requested.size ? `/messages/new?${requested}` : "/messages/new";

  const { userId } = await auth();
  if (!userId) redirect(`/sign-in?redirect_url=${encodeURIComponent(requestedPath)}`);

  const me = await userClerkGate(prisma, userId);
  if (
    !me
    || me.banned
    || me.deletedAt
    || !targetUserId
    || targetUserId === me.id
  ) redirect(inboxHref);
  const confirmationViewerId = userId;
  const conversationTargetUserId = targetUserId;

  const other = await userRelationshipTargetState(prisma, {
    actorId: me.id,
    targetId: conversationTargetUserId,
  });
  if (!other) redirect(inboxHref);

  const pairIsBlocked = await userBlockPairIsBlocked(me.id, other.id);
  if (!canStartConversationWith(me.id, other, pairIsBlocked)) redirect(inboxHref);

  let validListingId: string | null = null;
  let listingTitle: string | null = null;
  if (requestedListingId) {
    const contextListing = await sellerParticipantConversationListingTarget(
      me.id,
      other.id,
      requestedListingId,
    );
    if (contextListing) {
      validListingId = contextListing.id;
      listingTitle = contextListing.title;
    }
  }

  const existing = await findActorConversationPair(me.id, other.id);
  const thread = new URLSearchParams();
  if (validListingId) thread.set("listing", validListingId);
  if (workspace) thread.set("workspace", workspace);
  const listingQuery = thread.size ? `?${thread}` : "";
  if (existing) redirect(`/messages/${existing.id}${listingQuery}`);

  async function startConversation(): Promise<{ ok: boolean; error?: string }> {
    "use server";

    const { userId } = await auth();
    if (!userId) return { ok: false, error: "Sign in to start a conversation." };
    if (userId !== confirmationViewerId) {
      return { ok: false, error: "Your account changed. Refresh before starting this conversation." };
    }
    const currentUser = await userClerkGate(prisma, userId);
    if (!currentUser || currentUser.banned || currentUser.deletedAt) {
      return { ok: false, error: "Your account is not available." };
    }

    const { safeRateLimit, conversationStartRatelimit } = await import("@/lib/ratelimit");
    const rate = await safeRateLimit(conversationStartRatelimit, currentUser.id);
    if (!rate.success) {
      return { ok: false, error: "You're starting conversations too quickly. Please try again later." };
    }

    const result = await startConversationForUser(
      currentUser.id,
      conversationTargetUserId,
      validListingId,
    );
    if (!result.ok) {
      return { ok: false, error: "This conversation is no longer available." };
    }
    redirect(`/messages/${result.conversationId}${listingQuery}`);
  }

  return (
    <main className="min-h-[100svh] bg-[#F7F5F0] px-4 py-10">
      <section className="card-section mx-auto max-w-lg bg-white p-6 sm:p-8">
        <h1 className="font-display text-2xl text-neutral-900">Start a conversation</h1>
        <p className="mt-3 text-sm text-neutral-600">
          {/* With a listing, name the piece rather than the maker's account
              name (their shop name isn't loaded here). */}
          {listingTitle
            ? `Message the maker about ${listingTitle}.`
            : `Message ${other.name || "this Grainline member"}.`}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <ActionForm action={startConversation}>
            <SubmitButton
              pendingLabel="Starting…"
              className="min-h-[44px] rounded-md bg-[#2C1F1A] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3A2A24]"
            >
              Continue to message
            </SubmitButton>
          </ActionForm>
          <Link
            href={inboxHref}
            className="inline-flex min-h-[44px] items-center rounded-md border border-neutral-200 bg-white px-5 py-2.5 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
          >
            Cancel
          </Link>
        </div>
      </section>
    </main>
  );
}
