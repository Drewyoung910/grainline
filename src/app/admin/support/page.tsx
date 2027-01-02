import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { lookupStaffTicket, type TicketLookupResult } from "@/lib/supportTicketLookup";
import TicketLookup from "./TicketLookup";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import Link from "next/link";
import type { Metadata } from "next";
import InlineActionButton from "@/components/InlineActionButton";
import { AdminEmailForm } from "@/components/admin/AdminEmailForm";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import {
  SUPPORT_REQUEST_CLOSURE_EVIDENCE_MAX_CHARS,
  SUPPORT_REQUEST_CLOSURE_EVIDENCE_MIN_CHARS,
  supportRequestEmailNotificationState,
} from "@/lib/supportRequest";
import { setSupportRequestStatus } from "./actions";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels, userStaffEmailRecipient } from "@/lib/userStaffAccess";
import { normalizeEmailAddress } from "@/lib/emailAddressNormalization";
import { inactiveAdminEmailRecipientReason } from "@/lib/adminEmailRecipient";
import {
  readSupportRequestStaffState,
  type SupportRequestStaffRow,
} from "@/lib/supportRequestAccess";
import { isSupportItemId, supportCommissionId } from "@/lib/supportReference";
import { publicListingPath } from "@/lib/publicPaths";
import { ChevronRight } from "@/components/icons";

export const metadata: Metadata = { title: "Support Requests — Admin" };

const ACTIVE_PAGE_SIZE = 50;

type SupportRequestRow = SupportRequestStaffRow & { closureEvidenceBy: { email: string } | null };

const timestamp = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  timeZone: "UTC", timeZoneName: "short",
});

function statusClass(status: string) {
  if (status === "CLOSED") return "border-green-200 bg-green-50 text-green-700";
  if (status === "IN_PROGRESS") return "border-blue-200 bg-blue-50 text-blue-700";
  return "border-amber-200 bg-amber-50 text-amber-700";
}

function kindLabel(kind: string) {
  return kind === "DATA_REQUEST" ? "Data request" : "Support";
}

function isProviderDeletion(request: SupportRequestStaffRow) {
  return request.kind === "DATA_REQUEST" && request.topic === "provider-deletion";
}

function replySubject(request: SupportRequestStaffRow) {
  const reference = ` [Grainline support #${request.id}]`;
  const topic = `Re: ${request.topic}`.replace(/\s+/g, " ").trim();
  return `${topic.slice(0, Math.max(0, 200 - reference.length))}${reference}`;
}

function RequestCard({
  request,
  checkedAt,
  canViewUsers,
  canSendThroughGrainline,
}: {
  request: SupportRequestRow;
  checkedAt: number;
  canViewUsers: boolean;
  canSendThroughGrainline: boolean;
}) {
  const remaining = request.slaDueAt.getTime() - checkedAt;
  const overdue = request.status !== "CLOSED" && remaining < 0;
  const dueSoon = request.status !== "CLOSED" && remaining >= 0 && remaining <= 86_400_000;
  const providerDeletion = isProviderDeletion(request);
  const commissionId = request.kind === "SUPPORT" && request.topic === "other" && !request.listingId && !request.orderId
    ? supportCommissionId(request.message)
    : null;
  const emailState = providerDeletion
    ? { label: "Internal follow-up", tone: "neutral", message: null }
    : supportRequestEmailNotificationState(request);
  const emailMessageClass =
    emailState.tone === "error"
      ? "border-red-200 bg-red-50 text-red-800"
      : "border-amber-200 bg-amber-50 text-amber-800";
  const needsDataRequestClosureEvidence = request.kind === "DATA_REQUEST" && request.status !== "CLOSED";

  return (
    <article className={`rounded-lg border bg-white p-4 ${overdue ? "border-red-200" : "border-neutral-200"}`}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-neutral-950">{kindLabel(request.kind)}</span>
            <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusClass(request.status)}`}>
              {request.status.replace("_", " ").toLowerCase()}
            </span>
            {overdue && (
              <span className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                overdue
              </span>
            )}
            {dueSoon && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                Due within 24 hours
              </span>
            )}
            <details className="min-w-0 max-w-full text-xs text-neutral-600">
              <summary className="cursor-pointer py-1 underline underline-offset-2" title={request.id}>
                #{request.id.slice(-8)} · Full ticket ID
              </summary>
              <span className="block select-all break-all font-mono">{request.id}</span>
            </details>
          </div>

          <dl className="grid gap-2 text-sm text-neutral-700 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium uppercase text-neutral-500">{providerDeletion ? "Affected account" : "From"}</dt>
              <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{request.name ? `${request.name} <${request.email}>` : request.email}</span>
                {canViewUsers && (
                  <Link
                    href={`/admin/users?q=${encodeURIComponent(request.email)}`}
                    className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-950"
                  >
                    Find user
                  </Link>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase text-neutral-500">Topic</dt>
              <dd>{providerDeletion ? "Provider account deletion" : request.topic}</dd>
            </div>
            {request.orderId && (
              <div>
                <dt className="text-xs font-medium uppercase text-neutral-500">Order ID</dt>
                <dd>
                  {/* Email and order pages show six or eight characters. Only link plausible full IDs. */}
                  {/^[A-Za-z0-9][A-Za-z0-9._:-]{8,79}$/.test(request.orderId) ? (
                    <Link
                      href={`/admin/orders/${request.orderId}`}
                      className="font-mono text-xs font-medium text-neutral-700 underline underline-offset-2 hover:text-neutral-950"
                    >
                      {request.orderId}
                    </Link>
                  ) : (
                    <span className="font-mono text-xs wrap-anywhere">{request.orderId}</span>
                  )}
                </dd>
              </div>
            )}
            {request.listingId && (
              <div>
                <dt className="text-xs font-medium uppercase text-neutral-500">Listing ID</dt>
                <dd>
                  {isSupportItemId(request.listingId) ? (
                    <a
                      href={`${publicListingPath(request.listingId)}?preview=admin`}
                      referrerPolicy="no-referrer"
                      className="font-mono text-xs font-medium text-neutral-700 underline underline-offset-2 hover:text-neutral-950 wrap-anywhere"
                    >
                      {request.listingId}
                    </a>
                  ) : (
                    <span className="font-mono text-xs wrap-anywhere">{request.listingId}</span>
                  )}
                </dd>
              </div>
            )}
            {commissionId && (
              <div>
                <dt className="text-xs font-medium uppercase text-neutral-500">Supplied commission request ID</dt>
                <dd>
                  <a
                    href={`/commission/${commissionId}`}
                    referrerPolicy="no-referrer"
                    className="font-mono text-xs font-medium text-neutral-700 underline underline-offset-2 hover:text-neutral-950 wrap-anywhere"
                  >
                    {commissionId}
                  </a>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs font-medium uppercase text-neutral-500">SLA due</dt>
              <dd><time dateTime={request.slaDueAt.toISOString()}>{timestamp.format(request.slaDueAt)}</time></dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase text-neutral-500">Submitted</dt>
              <dd>{timestamp.format(request.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase text-neutral-500">Email notification</dt>
              <dd>{emailState.label}</dd>
            </div>
          </dl>

          {emailState.message && (
            <p className={`rounded-md border px-3 py-2 text-xs ${emailMessageClass}`}>
              {emailState.message}
            </p>
          )}

          <p className="whitespace-pre-wrap rounded-md bg-neutral-50 px-3 py-2 text-sm leading-6 text-neutral-800">
            {request.message}
          </p>

          {providerDeletion ? (
            <p className="text-sm text-neutral-600">
              This is an internal task. Check for a separate customer request and follow its original deadline.
            </p>
          ) : (
            <div className="border-t border-neutral-100 pt-3">
              <AdminEmailForm
                key={request.id}
                userName={request.name ?? request.email}
                defaultTo={request.email}
                defaultSubject={replySubject(request)}
                lockRecipient
                triggerLabel="Reply"
                contextLabel={`Support request #${request.id}`}
                formTitle={`Reply to ${request.name ?? request.email}`}
                triggerClassName="btn btn-primary btn-sm"
                allowServerSend={canSendThroughGrainline}
                note={
                  // Replies aren't stored on the request: say so, and why the
                  // Grainline send is missing for someone without an account.
                  canSendThroughGrainline
                    ? "Replies aren't saved to this request. Note what you sent before closing it."
                    : canViewUsers
                      ? "This requester has no active Grainline account, so reply from your email app. Replies aren't saved to this request."
                      : "Reply from your email app. Replies aren't saved to this request."
                }
              />
            </div>
          )}

          {request.kind === "DATA_REQUEST" && request.closureEvidence && (
            <div className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-800">
              <div className="mb-1 text-xs font-medium uppercase text-neutral-500">Closure evidence</div>
              <p className="whitespace-pre-wrap leading-6">{request.closureEvidence}</p>
              <p className="mt-2 text-xs text-neutral-500">
                Recorded {request.closureEvidenceAt ? timestamp.format(request.closureEvidenceAt) : "date unavailable"}
                {request.closureEvidenceBy?.email ? ` by ${request.closureEvidenceBy.email}` : ""}
              </p>
            </div>
          )}
        </div>

        <div className={`flex shrink-0 flex-wrap gap-2 lg:flex-col ${needsDataRequestClosureEvidence ? "lg:w-72" : "lg:w-40"}`}>
          {request.status === "OPEN" && (
            <InlineActionButton
              action={setSupportRequestStatus.bind(null, request.id, "IN_PROGRESS")}
              className="btn btn-secondary btn-sm"
              pendingLabel="Saving..."
            >
              In progress
            </InlineActionButton>
          )}
          {request.status === "IN_PROGRESS" && (
            <InlineActionButton
              action={setSupportRequestStatus.bind(null, request.id, "OPEN")}
              className="btn btn-secondary btn-sm"
              pendingLabel="Saving..."
            >
              Reopen
            </InlineActionButton>
          )}
          {request.status !== "CLOSED" && request.kind === "DATA_REQUEST" && (
            <InlineActionButton
              action={setSupportRequestStatus.bind(null, request.id, "CLOSED")}
              className="btn btn-primary btn-sm"
              pendingLabel="Closing..."
              fields={
                <label className="w-full text-xs font-medium text-neutral-700">
                  Closure evidence
                  <textarea
                    name="closureEvidence"
                    required
                    minLength={SUPPORT_REQUEST_CLOSURE_EVIDENCE_MIN_CHARS}
                    maxLength={SUPPORT_REQUEST_CLOSURE_EVIDENCE_MAX_CHARS}
                    rows={5}
                    className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-xs text-neutral-900"
                    placeholder="Record local action, provider action or exception, requester response, owner, completion date, and provider ticket or evidence URL."
                  />
                </label>
              }
            >
              Close data request
            </InlineActionButton>
          )}
          {request.status !== "CLOSED" && request.kind !== "DATA_REQUEST" && (
            <InlineActionButton
              action={setSupportRequestStatus.bind(null, request.id, "CLOSED")}
              className="btn btn-primary btn-sm"
              pendingLabel="Saving..."
            >
              Close
            </InlineActionButton>
          )}
        </div>
      </div>
    </article>
  );
}

export default async function AdminSupportPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;

  const { page: pageParam } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);
  let supportState = await readSupportRequestStaffState(
    staff.id,
    requestedPage,
    ACTIVE_PAGE_SIZE,
    20,
  );
  const totalPages = Math.max(1, Math.ceil(supportState.activeCount / ACTIVE_PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  if (page !== requestedPage) {
    supportState = await readSupportRequestStaffState(staff.id, page, ACTIVE_PAGE_SIZE, 20);
  }
  // The fallback can see a different queue. Show the count and links for its rows.
  const activeCount = supportState.activeCount;
  // The staff reader accepts at most 1,000 pages. A link past that
  // boundary would be clamped back to this same page.
  const activePages = Math.min(1000, Math.ceil(activeCount / ACTIVE_PAGE_SIZE));
  const staffId = staff.id;
  async function findTicket(_previous: TicketLookupResult, form: FormData): Promise<TicketLookupResult> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect("/");
    const { success } = await safeRateLimit(adminActionRatelimit, userId);
    if (!success) return "unavailable";
    const viewer = await requireAdminPageAccess();
    if (!viewer || viewer.id !== staffId) redirect(page === 1 ? "/admin/support" : `/admin/support?page=${page}`);
    try {
      return await lookupStaffTicket(viewer.id, form);
    } catch {
      return "unavailable";
    }
  }

  const activeRequestRows = supportState.active;
  const recentlyClosedRows = supportState.recent;
  const closureLabels = await userStaffAdminLabels(getOrderStaffReadClient(), {
    actorId: staff.id,
    userIds: [...activeRequestRows, ...recentlyClosedRows]
      .map((request) => request.closureEvidenceById)
      .filter((id): id is string => Boolean(id)),
  });
  const closureLabelById = new Map(closureLabels.map((label) => [label.id, label]));
  const attachClosureLabel = (request: SupportRequestStaffRow): SupportRequestRow => ({
    ...request,
    closureEvidenceBy: request.closureEvidenceById
      ? { email: closureLabelById.get(request.closureEvidenceById)?.email ?? "Unknown" }
      : null,
  });
  const activeRequests = activeRequestRows.map(attachClosureLabel);
  const recentlyClosed = recentlyClosedRows.map(attachClosureLabel);

  // Grainline can only send to an active registered account (the email route
  // refuses anyone else), so only offer it where the requester has one.
  const sendableEmails = new Set<string>();
  if (staff.role === "ADMIN") {
    const emails = [...new Set(
      [...activeRequestRows, ...recentlyClosedRows]
        .filter((request) => !isProviderDeletion(request))
        .map((request) => normalizeEmailAddress(request.email))
        .filter((email): email is string => Boolean(email)),
    )];
    const recipients = await Promise.all(
      emails.map((email) =>
        userStaffEmailRecipient(getOrderStaffReadClient(), { actorId: staff.id, email })
          .then((recipient) => (recipient && !inactiveAdminEmailRecipientReason(recipient) ? email : null))
          .catch(() => null),
      ),
    );
    for (const email of recipients) if (email) sendableEmails.add(email);
  }
  const canSendTo = (request: SupportRequestStaffRow) =>
    staff.role === "ADMIN" && sendableEmails.has(normalizeEmailAddress(request.email) ?? "");

  const checkedAt = Date.now();
  return (
    <main className="mx-auto max-w-7xl">
      <div className="mb-6 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-auto">
          <h1 className="font-display text-2xl font-semibold">Support Requests ({activeCount} open)</h1>
          <p className="mt-1 text-sm text-neutral-500">
            Open support and data requests are sorted by their 45-day deadlines. Times are in UTC.
            {activeCount > activePages * ACTIVE_PAGE_SIZE && (
              <> Only the first {(activePages * ACTIVE_PAGE_SIZE).toLocaleString("en-US")} open requests are available here.</>
            )}
          </p>
          <TicketLookup key={`${staff.id}:${staff.role}:${page}`} findAction={findTicket} />
        </div>
      </div>

      <section className="space-y-3">
        {activeRequests.map((request) => (
          <RequestCard
            key={request.id}
            request={request}
            checkedAt={checkedAt}
            canViewUsers={staff.role === "ADMIN"}
            canSendThroughGrainline={canSendTo(request)}
          />
        ))}
        {activeRequests.length === 0 && (
          <div className="rounded-lg border border-neutral-200 bg-white p-8 text-sm text-neutral-500">
            {activeCount === 0 ? "No open support requests." : (
              <>
                The queue changed.{" "}
                <Link href="/admin/support" prefetch={false} className="underline underline-offset-2">
                  Return to the earliest deadlines
                </Link>
              </>
            )}
          </div>
        )}
      </section>

      {activePages > 1 && activeRequests.length > 0 && (
        <nav className="mt-6 flex items-center justify-center gap-3 text-sm" aria-label="Open support request pagination">
          {page > 1 ? (
            <Link
              href={page === 2 ? "/admin/support" : `/admin/support?page=${page - 1}`}
              className="btn btn-secondary btn-sm"
            >
              ← Previous
            </Link>
          ) : (
            <span className="rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-neutral-500">← Previous</span>
          )}
          <span className="text-neutral-500">Page {page} of {activePages}</span>
          {page < activePages ? (
            <Link
              href={`/admin/support?page=${page + 1}`}
              className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-neutral-500">
              Next
              <ChevronRight size={14} className="shrink-0" />
            </span>
          )}
        </nav>
      )}

      {recentlyClosed.length > 0 && (
        <section className="mt-8 space-y-3">
          <h2 className="text-lg font-semibold text-neutral-950">Recently closed</h2>
          <p className="-mt-2 text-xs text-neutral-500">
            The {recentlyClosed.length} most recently closed requests. Older ones are kept but not listed here.
          </p>
          {recentlyClosed.map((request) => (
            <RequestCard
              key={request.id}
              request={request}
              checkedAt={checkedAt}
              canViewUsers={staff.role === "ADMIN"}
              canSendThroughGrainline={canSendTo(request)}
            />
          ))}
        </section>
      )}
    </main>
  );
}
