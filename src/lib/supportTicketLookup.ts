import { withDbUserContext } from "@/lib/dbUserContext";
import { isSupportRequestStatus, type SupportRequestStatusValue } from "@/lib/supportRequestState";
import { isSupportRequestTopic } from "@/lib/supportRequest";

export type TicketSummary = {
  id: string;
  kind: "SUPPORT" | "DATA_REQUEST";
  status: SupportRequestStatusValue;
  topic: string;
  opened: string;
};

export type TicketLookupResult = TicketSummary | "invalid" | "unavailable" | "missing" | null;

export async function lookupStaffTicket(actorId: string, form: FormData): Promise<TicketLookupResult> {
  if (form.get("clear") === "yes") return null;
  const values = form.getAll("ticketId");
  const raw = values.length === 1 ? values[0] : null;
  const id = typeof raw === "string" && raw.length <= 256 ? raw.trim().replace(/^#/, "") : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{8,190}$/.test(id)) return "invalid";

  return withDbUserContext(actorId, async (db) => {
    const rows = await db.$queryRaw<Array<{ ticket: unknown }>>`
      SELECT public.grainline_support_request_staff_by_id(${id}::text) AS ticket
    `;
    if (rows.length !== 1) return "unavailable";
    const ticket = rows[0].ticket;
    if (ticket === null) return "missing";
    if (typeof ticket !== "object" || Array.isArray(ticket)) return "unavailable";
    const { id: found, kind, status, topic, opened } = ticket as Record<string, unknown>;
    if (
      Object.keys(ticket).length !== 5 || found !== id
      || (kind !== "SUPPORT" && kind !== "DATA_REQUEST")
      || typeof status !== "string" || !isSupportRequestStatus(status)
      // Legacy deletion tasks cannot be distinguished from customer requests.
      || topic === "delete"
      || !isSupportRequestTopic(kind === "SUPPORT" ? "support" : "data_request", topic)
      || typeof opened !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(opened)
      || !Number.isFinite(Date.parse(opened)) || new Date(opened).toISOString().slice(0, 10) !== opened
    ) return "unavailable";
    return { id, kind, status, topic, opened };
  });
}
