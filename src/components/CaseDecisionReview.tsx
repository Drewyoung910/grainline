import type { CaseMessagePageRow } from "@/lib/caseMessagePageResult";
import type { CaseReadRow } from "@/lib/caseReadResult";

export default function CaseDecisionReview({
  record,
  message,
}: {
  record: Pick<CaseReadRow, "status" | "resolution" | "resolvedAt">;
  message: Pick<CaseMessagePageRow, "id" | "authorKind" | "createdAt">;
}) {
  // Both staff finalizers stamp the decision and its generated message together.
  // A seller refund or an earlier decision on a reopened case can also appear here.
  if (
    record.status !== "RESOLVED" || !record.resolution ||
    message.authorKind !== "STAFF" ||
    !message.id.startsWith("case_resolution_message_") ||
    record.resolvedAt?.getTime() !== message.createdAt.getTime()
  ) return null;

  return (
    <p className="text-sm text-neutral-700">
      Either party may request one re-review of Grainline&apos;s decision. Email{" "}
      <a href="mailto:legal@thegrainline.com" className="underline">legal@thegrainline.com</a>{" "}
      within 7 calendar days of the decision with new evidence or information Grainline
      hasn&apos;t considered.
    </p>
  );
}
