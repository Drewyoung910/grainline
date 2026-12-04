"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

export default function MessageThreadBackLink({ staffReview }: { staffReview: boolean }) {
  const searchParams = useSearchParams();
  const href = staffReview
    ? "/admin/reports"
    : messageInboxReturnPath(searchParams.get("returnTo"));

  return (
    <Link
      href={href}
      className="inline-flex shrink-0 items-center gap-1 text-sm text-neutral-600 hover:text-neutral-900"
      aria-label={staffReview ? "Back to reports" : "Back to inbox"}
    >
      <span aria-hidden="true" className="text-base">←</span>
      <span className="hidden sm:inline">{staffReview ? "Reports" : "Inbox"}</span>
    </Link>
  );
}
