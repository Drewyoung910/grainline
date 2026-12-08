"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronLeft } from "@/components/icons";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

// Phones show one pane at a time, so the thread needs a way back to the list.
// On desktop the list is always beside the thread, so the link is hidden there
// (staff reviewing a reported thread keep theirs: it returns to the reports).
export default function MessageThreadBackLink({ staffReview }: { staffReview: boolean }) {
  const searchParams = useSearchParams();
  const href = staffReview
    ? "/admin/reports"
    : messageInboxReturnPath(searchParams.get("returnTo"));

  return (
    <Link
      href={href}
      className={`-ml-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-0.5 rounded-full text-sm font-medium text-neutral-700 transition-colors hover:bg-[#F3EFE7] hover:text-neutral-950 ${
        staffReview ? "pr-3" : "lg:hidden"
      }`}
      aria-label={staffReview ? "Back to reports" : "Back to conversations"}
    >
      <ChevronLeft size={20} />
      {staffReview ? <span>Reports</span> : null}
    </Link>
  );
}
