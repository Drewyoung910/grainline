import Link from "next/link";

export function CaseMessageHistoryStart({
  baseHref,
  isHistoricalPage,
  messageCount,
}: {
  baseHref: string;
  isHistoricalPage: boolean;
  messageCount: number;
}) {
  if (!isHistoricalPage && messageCount < 2) return null;
  return (
    <div className="flex flex-wrap justify-between gap-2 border-b border-neutral-100 px-4 py-3 text-sm">
      {isHistoricalPage ? (
        <>
          <span>Viewing older messages</span>
          <Link href={`${baseHref}#case-thread`} className="underline">Back to latest</Link>
        </>
      ) : (
        <a href="#case-latest-message" className="underline">Jump to latest message</a>
      )}
    </div>
  );
}

export default function CaseMessageHistoryNav({
  baseHref,
  olderCursor,
  anchor = "",
  isHistoricalPage,
}: {
  baseHref: string;
  olderCursor: string | null;
  anchor?: string;
  isHistoricalPage: boolean;
}) {
  if (!olderCursor && !isHistoricalPage) return null;

  return (
    <nav
      aria-label="Case message history"
      className="flex flex-wrap items-center gap-2 border-t border-neutral-100 bg-neutral-50 px-4 py-3"
    >
      {isHistoricalPage ? (
        <Link
          href={baseHref + anchor}
          className="rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        >
          Back to latest
        </Link>
      ) : null}
      {olderCursor ? (
        <Link
          href={`${baseHref}${baseHref.includes("?") ? "&" : "?"}caseBefore=${encodeURIComponent(olderCursor)}${anchor}`}
          className="rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        >
          View older messages
        </Link>
      ) : null}
    </nav>
  );
}
