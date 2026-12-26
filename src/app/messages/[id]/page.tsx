// src/app/messages/[id]/page.tsx
import { auth } from "@clerk/nextjs/server";
import {
  messageInboxReturnPath,
  messageInboxActionPath,
  messageThreadInboxPath,
} from "@/lib/messageInboxNavigation";
import { firstSearchParams } from "@/lib/queryParams";
import { after } from "next/server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect, notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { userClerkActor, userClerkGate } from "@/lib/userIdentityAccess";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { EMAIL_APP_URL } from "@/lib/emailBaseUrl";
import { renderNewMessageEmail } from "@/lib/email";
import { processEmailOutboxJobById } from "@/lib/emailOutbox";
import { processNewlyEnqueuedEmailOutboxJob } from "@/lib/emailOutboxImmediate";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import ActionForm from "@/components/ActionForm";
import ConversationArchiveButton, { type ConversationArchiveResult } from "@/components/ConversationArchiveButton";
import MarkReadClient from "@/components/MarkReadClient";
import ThreadMessages from "@/components/ThreadMessages";
import MessageComposer from "@/components/MessageComposer";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };
import Link from "next/link";
import ThreadCustomOrderButton from "@/components/ThreadCustomOrderButton";
import BlockReportButton from "@/components/BlockReportButton";
import MessageThreadBackLink from "@/components/MessageThreadBackLink";
import { publicListingPath, publicSellerPath } from "@/lib/publicPaths";
import { messagingUnavailableReason } from "@/lib/messageRecipientState";
import { normalizeFormLineBreaks, sanitizeText } from "@/lib/sanitize";
import { codePointLength } from "@/lib/textLength";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  enqueueActorConversationMessageEmail,
  getActorConversation,
  listLatestActorMessages,
  sendActorOrdinaryMessage,
  setActorConversationArchived,
} from "@/lib/conversationMessageAuthority";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { ADMIN_PIN_COOKIE_NAME, verifyAdminPinCookieValue } from "@/lib/adminPin";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { userConversationParticipants } from "@/lib/userRelationshipAccess";
import { sellerConversationParticipantCards } from "@/lib/sellerProfileParticipantAccess";
import { userBlockPairIsBlocked } from "@/lib/blockAccess";
import {
  sellerActorConversationContextListing,
  sellerParticipantConversationListingTarget,
  sellerPublicProfile,
} from "@/lib/sellerProfilePublicAccess";
import { messageRouteId } from "@/lib/messageInputState";
import { isLegacyPublicAttachmentMessageBody } from "@/lib/messageBodies";
import { ChevronRight } from "@/components/icons";
import { avatarInitials } from "@/lib/avatarInitials";
import { getBlockedAccountsFor } from "@/lib/blocks";
import { parsePendingPrivateMessageAttachments } from "@/lib/privateMessageAttachmentInput";
import { privateMessageAttachmentsEnabled, verifyPrivateMessageUpload, sendPrivateMessageAttachment } from "@/lib/privateMessageAttachments";

export default async function ThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    listing?: string | string[];
    returnTo?: string | string[];
    workspace?: string | string[];
  }>;
}) {
  const [{ id }, queryParams] = await Promise.all([params, searchParams]);
  const {
    listing: requestedListingParam,
    returnTo: requestedReturnTo,
    workspace: requestedWorkspace,
  } = firstSearchParams(queryParams);
  if (!messageRouteId(id)) return notFound();

  const requestedListingId = messageRouteId(requestedListingParam?.trim());
  const threadInbox = messageThreadInboxPath(
    requestedReturnTo,
    requestedWorkspace,
  );
  const threadQuery = new URLSearchParams();
  if (requestedListingId) threadQuery.set("listing", requestedListingId);
  if (threadInbox !== "/messages") threadQuery.set("returnTo", threadInbox);
  const threadQueryString = threadQuery.toString();
  const threadPath = `/messages/${id}${threadQueryString ? `?${threadQueryString}` : ""}`;
  const signInPath = `/sign-in?${new URLSearchParams({ redirect_url: threadPath })}`;

  const { userId, sessionId } = await auth();
  if (!userId) redirect(signInPath);

  const me = await userClerkGate(prisma, userId);
  if (!me) redirect(signInPath);

  const conversation = await getActorConversation(me.id, id);
  if (!conversation) return notFound();
  const isParticipant = conversation.userAId === me.id || conversation.userBId === me.id;
  let canStaffReviewThread = false;
  if (!isParticipant) {
    const isActiveStaff =
      !me.banned &&
      !me.deletedAt &&
      (me.role === "ADMIN" || me.role === "EMPLOYEE");
    const cookieStore = await cookies();
    canStaffReviewThread = isActiveStaff && await verifyAdminPinCookieValue(
      cookieStore.get(ADMIN_PIN_COOKIE_NAME)?.value,
      userId,
      sessionId,
    );
    if (!canStaffReviewThread) return notFound();
  }
  const conversationUsers = await userConversationParticipants(prisma, {
    actorId: me.id,
    conversationId: conversation.id,
  });
  const userById = new Map(conversationUsers.map((user) => [user.id, user]));
  const userA = userById.get(conversation.userAId);
  const userB = userById.get(conversation.userBId);
  if (!userA || !userB) return notFound();
  const contextListing = conversation.contextListingId
    ? await sellerActorConversationContextListing(me.id, conversation.id)
    : null;
  const convo = {
    ...conversation,
    userA,
    userB,
    contextListing,
  };
  const isStaffReviewMode = canStaffReviewThread && !isParticipant;
  const other = isParticipant ? (convo.userAId === me.id ? convo.userB : convo.userA) : null;

  const composerContextListing = other && requestedListingId
    ? await sellerParticipantConversationListingTarget(
        me.id,
        other.id,
        requestedListingId,
      )
    : null;

  // A block in either direction keeps the history readable but stops new
  // messages, so the composer and custom-order controls are hidden instead
  // of failing after someone types. The menu shows Unblock when this viewer
  // made the block.
  const pairBlocked = isParticipant && other ? await userBlockPairIsBlocked(me.id, other.id) : false;
  const viewerBlockedOther = pairBlocked && other
    ? (await getBlockedAccountsFor(me.id)).some((block) => block.blockedId === other.id)
    : false;
  const otherUnavailableReason = isParticipant
    ? messagingUnavailableReason(other)
      ?? (pairBlocked
        ? viewerBlockedOther
          ? "You blocked this person. Unblock them from the menu to send messages again."
          : "You can't send messages in this conversation."
        : null)
    : null;

  // Check if the other participant is a seller (display name overrides
  // account name so threads with makers show the shop name, not the
  // person's legal name).
  const otherSellerProfile = other
    ? (await sellerConversationParticipantCards(me.id, [other.id]))[0] ?? null
    : null;

  const participantLabel = isStaffReviewMode
    ? `${convo.userA.name || "User"} ↔ ${convo.userB.name || "User"}`
    : otherSellerProfile?.displayName || other?.name || "User";

  // The request route also refuses makers on vacation or not taking new
  // orders. The participant card doesn't carry those, so read the public
  // profile, and only when the button would otherwise show.
  const customOrderCandidate = !!(isParticipant && otherSellerProfile?.acceptsCustomOrders && !otherUnavailableReason);
  const otherPublicProfile = customOrderCandidate && otherSellerProfile
    ? await sellerPublicProfile(me.id, otherSellerProfile.sellerProfileId).catch(() => null)
    : null;
  const showCustomOrderButton = !!(
    customOrderCandidate
    && otherPublicProfile
    && !otherPublicProfile.vacationMode
    && otherPublicProfile.acceptingNewOrders !== false
  );

  // Avatar priority: custom seller avatar first, Clerk imageUrl fallback
  const otherAvatarUrl = otherSellerProfile?.avatarImageUrl ?? other?.imageUrl ?? null;

  // When the other party has a public seller profile, the header avatar +
  // name link to that shop. Otherwise no link.
  const sellerProfileHref = !otherUnavailableReason &&
    otherSellerProfile?.sellerProfileId &&
    otherSellerProfile.displayName &&
    otherSellerProfile.chargesEnabled &&
    otherSellerProfile.stripeAccountSupported
    ? publicSellerPath(otherSellerProfile.sellerProfileId, otherSellerProfile.displayName)
    : null;

  const messageRows = await listLatestActorMessages(me.id, conversation, 201);
  const hasMoreMessagesBefore = messageRows.length > 200;
  const messages = messageRows.slice(-200);

  // --- Server actions --------------------------------------------------------
  // A different account can also be a participant in this same thread.
  const threadViewerId = userId;

  async function sendMessage(_prev: unknown, formData: FormData) {
    "use server";

    const { userId } = await auth();
    if (!userId) return { ok: false, error: "Sign in again to send your message." };
    if (userId !== threadViewerId) return { ok: false, error: "Your account changed. Your message was not sent. Refresh before trying again." };

    const me = await userClerkActor(prisma, userId);
    if (!me) return { ok: false, error: "We couldn’t verify your account. Your message was not sent." };
    if (me.banned || me.deletedAt) return { ok: false, error: "Your account has been suspended." };

    // Rate limit: 30 messages per 5 minutes
    const { safeRateLimit, messageRatelimit } = await import("@/lib/ratelimit");
    const { success: rlOk } = await safeRateLimit(messageRatelimit, me.id);
    if (!rlOk) return { ok: false, error: "You're sending messages too quickly. Please wait a moment." };

    const rawBody = normalizeFormLineBreaks(String(formData.get("body") ?? "")).trim();
    // Never shorten a message silently: say so and let the sender trim it.
    if (codePointLength(rawBody) > 2000) {
      return { ok: false, error: "Messages can be up to 2,000 characters. Please shorten it and try again." };
    }
    const body = sanitizeText(rawBody);
    // A single glyph such as ½ can expand to several characters on save.
    if (codePointLength(body) > 2000) {
      return { ok: false, error: "Some symbols expand when saved. Please shorten your message to fit 2,000 characters." };
    }
    if (rawBody && !body) {
      return { ok: false, error: "Your text couldn’t be saved. Edit or clear it before sending." };
    }
    const submittedContextListingId = String(formData.get("contextListingId") ?? "").trim();
    if (submittedContextListingId && !messageRouteId(submittedContextListingId)) {
      return { ok: false, error: "The listing context is invalid." };
    }
    const attachments = parsePendingPrivateMessageAttachments(String(formData.get("attachments") ?? ""));
    if (!attachments || (attachments.length > 0 && !privateMessageAttachmentsEnabled()))
      return { ok: false, error: "These attachments are unavailable. Remove them and try again." };
    if (isLegacyPublicAttachmentMessageBody(body)) {
      return { ok: false, error: "Private message attachments are temporarily unavailable." };
    }
    if (!body && attachments.length === 0) {
      return { ok: false, error: "Write a message or attach an image." };
    }

    // Profanity check (log-only)
    if (body) {
      const { containsProfanity } = await import("@/lib/profanity");
      const p = containsProfanity(body);
      if (p.flagged) {
        captureProfanityFlag({
          source: "message_thread_send",
          matchCount: p.matches.length,
          extra: { clerkUserId: userId, conversationId: id },
        });
      }
    }

    // Validate participation before upload checks, then re-check inside the
    // write transaction so blocks/account-state changes cannot race the send.
    const c = await getActorConversation(me.id, id);
    if (
      !c
      || (c.userAId !== me.id && c.userBId !== me.id)
    ) return { ok: false, error: "This conversation is unavailable. Your message was not sent." };

    const recipientId = c.userAId === me.id ? c.userBId : c.userAId;
    const currentParticipants = await userConversationParticipants(prisma, {
      actorId: me.id,
      conversationId: c.id,
    });
    const recipient = currentParticipants.find((participant) => participant.id === recipientId);
    const unavailableReason = messagingUnavailableReason(recipient);
    if (unavailableReason) return { ok: false, error: unavailableReason };

    // Block check — reject if either user has blocked the other
    if (await userBlockPairIsBlocked(me.id, recipientId)) {
      return { ok: false, error: "Messaging is unavailable for this conversation." };
    }

    const verifiedUploads: Array<{ id: string; name: string | null }> = [];
    try {
      for (const [index, attachment] of attachments.entries()) {
        const uploadId = await verifyPrivateMessageUpload(me.id, userId, id, attachment.key);
        if (!uploadId) return { ok: false, error: `Image ${index + 1} of ${attachments.length} expired or may already have been sent. Check the conversation before removing or reattaching it.` };
        verifiedUploads.push({ id: uploadId, name: attachment.name });
      }
    } catch {
      logServerError(new Error("Private message images could not be verified"), { source: "private_message_attachment_verification" });
      return { ok: false, error: "Images could not be verified. Your message was not sent. Please try again." };
    }

    let senderEmailName = me.name ?? "Someone";
    let senderNameKind: "shop" | "profile" | undefined;
    try {
      const senderShop = await sellerOwnerCore(me.id);
      senderEmailName = senderShop?.displayName ?? senderEmailName;
      senderNameKind = senderShop?.displayName ? "shop" : me.name ? "profile" : undefined;
    } catch (error) {
      // A failed owner projection must not fall back to a maker's private
      // account name. Keep delivery recoverable with a neutral label.
      senderEmailName = "Someone";
      logServerError(error, {
        source: "message_thread_email_sender_name",
        level: "warning",
        extra: { conversationId: id },
      });
    }

    let committed: {
      recipientId: string;
      notificationMessageId: string;
      emailOutbox: Awaited<ReturnType<typeof enqueueActorConversationMessageEmail>> | null;
    };
    try {
      committed = await prisma.$transaction(async (tx) => {
        const createdText = body ? await sendActorOrdinaryMessage(
          me.id,
          id,
          {
            body,
            kind: null,
            contextListingId: submittedContextListingId || null,
          },
          tx,
        ) : null;
        if (createdText && createdText.recipientId !== recipientId) {
          throw new TypeError(
            "ordinary-message write RPC changed the validated recipient",
          );
        }
        let notificationMessageId = createdText?.messageId ?? null;
        for (const upload of verifiedUploads) {
          const sent = await sendPrivateMessageAttachment(tx, me.id, id, upload.id, upload.name, submittedContextListingId || null);
          if (sent.recipientId !== recipientId) throw new TypeError("Private attachment recipient changed");
          notificationMessageId ??= sent.messageId;
        }
        if (!notificationMessageId) throw new TypeError("No message was persisted");
        const recipientUser = await userEmailDeliveryRecipient(tx, {
          userId: recipientId,
          preferenceKey: "EMAIL_NEW_MESSAGE",
        });
        let emailOutbox = null;
        if (recipientUser) {
          const renderedEmail = renderNewMessageEmail({
            recipientEmail: recipientUser.email,
            recipientName: recipientUser.name ?? "there",
            senderName: senderEmailName,
            senderNameKind,
            conversationUrl: new URL(`/messages/${id}`, EMAIL_APP_URL).toString(),
          });
          emailOutbox = await enqueueActorConversationMessageEmail(
            me.id,
            notificationMessageId,
            {
              recipientEmail: renderedEmail.to,
              subject: renderedEmail.subject,
              html: renderedEmail.html,
            },
            tx,
          );
        }
        return {
          recipientId,
          notificationMessageId,
          emailOutbox,
        };
      }, { isolationLevel: "ReadCommitted" });
    } catch (error) {
      const sqlState = getPrismaRawSqlState(error);
      if (sqlState === "42883") {
        // A missing release dependency rolls the transaction back. Never
        // pretend the message was sent or retry outside its atomic outbox.
        logServerError(error, { source: "message_thread_release_dependency" });
        return { ok: false, error: "Messaging is temporarily unavailable. Your message was not sent; please keep your draft and try again later." };
      }
      if (
        sqlState === "22023"
        || sqlState === "42501"
        || sqlState === "40001"
      ) {
        return { ok: false, error: "Messaging is unavailable." };
      }
      throw error;
    }
    const {
      recipientId: committedRecipientId,
      notificationMessageId: committedNotificationMessageId,
      emailOutbox: committedEmailOutbox,
    } = committed;

    // Notify recipient
    await createNotification({
      userId: committedRecipientId,
      type: "NEW_MESSAGE",
      // Same name as the email: the sender's shop name when they have one.
      title: `${senderEmailName} sent you a message`,
      body: body || "Sent an attachment",
      link: `/messages/${id}`,
      relatedUserId: me.id,
      sourceType: NOTIFICATION_SOURCE_TYPES.MESSAGE,
      sourceId: committedNotificationMessageId,
    });

    // The message and its email job are durable. A slow provider should not
    // leave the sender waiting to learn whether to resend the message.
    if (committedEmailOutbox?.created && committedEmailOutbox.job) {
      after(async () => {
        await processNewlyEnqueuedEmailOutboxJob(
          committedEmailOutbox,
          processEmailOutboxJobById,
        );
      });
    }

    return { ok: true };
  }

  async function archiveThread(_prev: unknown, _formData: FormData): Promise<ConversationArchiveResult> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect(signInPath);
    if (userId !== threadViewerId) return { ok: false, error: "Your account changed. Refresh before changing this conversation." };
    const me = await userClerkGate(prisma, userId);
    if (!me) redirect(signInPath);
    if (me.banned || me.deletedAt) return { ok: false, error: "Your account can't change conversations right now." };
    const { conversationStateRatelimit, safeRateLimit } = await import("@/lib/ratelimit");
    const { success } = await safeRateLimit(conversationStateRatelimit, me.id);
    if (!success) return { ok: false, error: "Too many changes in a short time. Try again in a minute." };

    try {
      if (!(await setActorConversationArchived(me.id, id, true))) {
        return { ok: false, error: "This conversation is no longer available." };
      }
    } catch (error) {
      const sqlState = getPrismaRawSqlState(error);
      if (sqlState === "22023" || sqlState === "42501") {
        return { ok: false, error: "This conversation can't be changed right now." };
      }
      throw error;
    }

    revalidatePath("/messages", "layout");
    return { ok: true, href: messageInboxActionPath(threadInbox, true) };
  }

  async function unarchiveThread(_prev: unknown, _formData: FormData): Promise<ConversationArchiveResult> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect(signInPath);
    if (userId !== threadViewerId) return { ok: false, error: "Your account changed. Refresh before changing this conversation." };
    const me = await userClerkGate(prisma, userId);
    if (!me) redirect(signInPath);
    if (me.banned || me.deletedAt) return { ok: false, error: "Your account can't change conversations right now." };
    const { conversationStateRatelimit, safeRateLimit } = await import("@/lib/ratelimit");
    const { success } = await safeRateLimit(conversationStateRatelimit, me.id);
    if (!success) return { ok: false, error: "Too many changes in a short time. Try again in a minute." };

    try {
      if (!(await setActorConversationArchived(me.id, id, false))) {
        return { ok: false, error: "This conversation is no longer available." };
      }
    } catch (error) {
      const sqlState = getPrismaRawSqlState(error);
      if (sqlState === "22023" || sqlState === "42501") {
        return { ok: false, error: "This conversation can't be changed right now." };
      }
      throw error;
    }

    revalidatePath("/messages", "layout");
    return { ok: true, href: messageInboxActionPath(threadInbox, false) };
  }
  // ---------------------------------------------------------------------------

  const ctx = convo.contextListing;
  const ctxImg = ctx?.photoUrl ?? null;
  const contextListingHref = ctx?.canViewDetail
    ? publicListingPath(ctx.id, ctx.title)
    : null;
  const archivedForMe =
    isParticipant ? (convo.userAId === me.id ? convo.archivedAAt : convo.archivedBAt) ?? null : null;
  const messageComposerFormId = `message-composer-${convo.id}`;

  return (
    <main data-messages-app className="h-[calc(100svh-var(--site-header-offset))] min-h-0 w-full max-w-full overflow-x-clip bg-[#F7F5F0] lg:h-full">
      <div className="flex h-full w-full min-w-0 flex-col">
        {isParticipant && <MarkReadClient id={id} viewerId={userId} />}

        {/* Compact chat header — single row with all actions inline. Edge-to-edge
            on mobile, contained on desktop. */}
        <header className="sticky top-0 z-10 shrink-0 border-b border-stone-200/70 bg-white/95 px-3 py-2.5 backdrop-blur-sm sm:px-5 sm:py-3">
          <div className="flex items-center gap-3 min-w-0">
            <MessageThreadBackLink staffReview={isStaffReviewMode} />

            {sellerProfileHref ? (
              <Link
                href={sellerProfileHref}
                className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0] text-xs font-semibold text-neutral-700 transition-opacity hover:opacity-85"
                aria-label={`Visit ${participantLabel}'s shop`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {otherAvatarUrl ? <img src={otherAvatarUrl} alt="" className="h-full w-full object-cover" /> : <span aria-hidden="true">{avatarInitials(participantLabel, "?")}</span>}
              </Link>
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0] text-xs font-semibold text-neutral-700">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {otherAvatarUrl ? <img src={otherAvatarUrl} alt="" className="h-full w-full object-cover" /> : <span aria-hidden="true">{avatarInitials(participantLabel, "?")}</span>}
              </div>
            )}

            <div className="min-w-0 flex-1">
              {sellerProfileHref ? (
                <Link
                  href={sellerProfileHref}
                  className="block truncate font-semibold text-neutral-900 underline-offset-4 hover:underline"
                >
                  {participantLabel}
                </Link>
              ) : (
                <div className="font-semibold truncate text-neutral-900">{participantLabel}</div>
              )}
              {(isStaffReviewMode || archivedForMe) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  {isStaffReviewMode ? (
                    <span className="rounded-full bg-blue-100 px-2 py-[2px] text-[11px] text-blue-800 font-medium">
                      Staff review
                    </span>
                  ) : null}
                  {archivedForMe ? (
                    <span className="rounded-full bg-[#EFEAE0] px-2 py-[2px] text-[11px] text-neutral-700">
                      Archived
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            {/* Keep the request draft and send lock on one form across screen sizes. */}
            <div className="flex shrink-0 items-center sm:gap-1.5">
              {showCustomOrderButton && other && (
                <ThreadCustomOrderButton
                  key={JSON.stringify([userId, other.id])}
                  viewerId={userId}
                  sellerUserId={other.id}
                  sellerName={otherSellerProfile?.displayName ?? other.name ?? "Maker"}
                />
              )}
              <div className="hidden items-center gap-1.5 sm:flex">
                {isParticipant && (
                  <ConversationArchiveButton archived={Boolean(archivedForMe)} archiveAction={archiveThread} unarchiveAction={unarchiveThread} />
                )}
                {isParticipant && other && other.id !== me.id && (
                  <BlockReportButton
                    key={JSON.stringify([userId, other.id, id])}
                    viewerId={userId}
                    targetUserId={other.id}
                    targetName={otherSellerProfile?.displayName ?? other.name ?? "this user"}
                    initialBlocked={viewerBlockedOther}
                    targetType="MESSAGE_THREAD"
                    targetId={id}
                    appearance="button"
                  />
                )}
              </div>
              <div className="flex items-center sm:hidden">
                {isParticipant && (
                  <ConversationArchiveButton archived={Boolean(archivedForMe)} archiveAction={archiveThread} unarchiveAction={unarchiveThread} compact />
                )}
                {isParticipant && other && other.id !== me.id && (
                  <BlockReportButton
                    key={JSON.stringify([userId, other.id, id])}
                    viewerId={userId}
                    targetUserId={other.id}
                    targetName={otherSellerProfile?.displayName ?? other.name ?? "this user"}
                    initialBlocked={viewerBlockedOther}
                    targetType="MESSAGE_THREAD"
                    targetId={id}
                  />
                )}
              </div>
            </div>
          </div>
        </header>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 pt-3">
          {otherUnavailableReason ? (
            <div className="mx-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200 sm:mx-6">
              {otherUnavailableReason}
            </div>
          ) : null}

          {ctx && contextListingHref ? (
            <Link
              href={contextListingHref}
              className="group mx-4 flex min-w-0 shrink-0 items-center gap-3 rounded-xl bg-[#F7F5F0] p-2.5 ring-1 ring-stone-200/70 transition-colors hover:bg-[#F3EFE7] sm:mx-6"
            >
              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-[#EFEAE0]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {ctxImg ? <img src={ctxImg} alt="" className="h-full w-full object-cover" /> : null}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-neutral-900">{ctx.title}</div>
                <div className="text-sm text-neutral-600">
                  {formatCurrencyCents(ctx.priceCents, ctx.currency ?? DEFAULT_CURRENCY)}
                </div>
              </div>
              <div className="ml-auto inline-flex shrink-0 items-center gap-1 pr-1 text-sm font-medium text-neutral-700 group-hover:text-neutral-950">
                View listing
                <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </div>
            </Link>
          ) : ctx ? (
            <div className="mx-4 flex min-w-0 shrink-0 items-center gap-3 rounded-xl bg-[#F7F5F0] p-2.5 ring-1 ring-stone-200/70 sm:mx-6">
              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-[#EFEAE0]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {ctxImg ? <img src={ctxImg} alt="" className="h-full w-full object-cover" /> : null}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-neutral-900">{ctx.title}</div>
                <div className="text-sm text-neutral-600">
                  {formatCurrencyCents(ctx.priceCents, ctx.currency ?? DEFAULT_CURRENCY)}
                </div>
              </div>
            </div>
          ) : null}

          {/* Scrollable thread */}
          <ThreadMessages
            key={JSON.stringify([me.id, convo.id])}
            convoId={convo.id}
            viewerId={userId}
            meId={me.id}
            initial={messages}
            initialHasMoreBefore={hasMoreMessagesBefore}
            otherUser={{ imageUrl: other?.imageUrl, avatarImageUrl: otherSellerProfile?.avatarImageUrl, name: other?.name }}
            refreshEventFormId={messageComposerFormId}
            liveUpdates={!isStaffReviewMode}
            canCreateCustomListings={isParticipant && !otherUnavailableReason}
            reviewParticipants={isStaffReviewMode ? [
              {
                id: convo.userA.id,
                authorLabel: `${convo.userA.name || "User"} · Participant A`,
                imageUrl: convo.userA.imageUrl,
                align: "left",
              },
              {
                id: convo.userB.id,
                authorLabel: `${convo.userB.name || "User"} · Participant B`,
                imageUrl: convo.userB.imageUrl,
                align: "right",
              },
            ] : undefined}
          />
        </div>

        {/* Sticky composer at the bottom edge — rounded top on desktop only */}
        {isParticipant && !otherUnavailableReason ? (
          <ActionForm
            key={JSON.stringify([me.id, convo.id])}
            id={messageComposerFormId}
            action={sendMessage}
            // The sent message appearing in the thread is the confirmation.
            successToast={null}
            connectionErrorMessage={{
              offline: "You’re offline. We couldn’t confirm the send. When you reconnect, check the conversation before sending again.",
              unconfirmed: "We couldn’t confirm the send. Check the conversation before sending again.",
            }}
            className="w-full min-w-0 max-w-full max-h-[60%] shrink-0 overflow-y-auto overscroll-contain scrollbar-hidden"
          >
            <MessageComposer
              conversationId={convo.id}
              attachmentsEnabled={privateMessageAttachmentsEnabled()}
              viewerId={userId}
              successEventFormId={messageComposerFormId}
              contextListing={composerContextListing}
              // Drop only the listing: keep the way back to the inbox view.
              clearContextHref={clearListingContextHref(convo.id, threadInbox)}
            />
          </ActionForm>
        ) : null}
      </div>
    </main>
  );
}

function clearListingContextHref(conversationId: string, returnTo: string | undefined) {
  const inbox = messageInboxReturnPath(returnTo);
  if (inbox === "/messages") return `/messages/${conversationId}`;
  return `/messages/${conversationId}?${new URLSearchParams({ returnTo: inbox })}`;
}
