export default function AdminQueueBadge({ count, mobile = false, cap = mobile }: {
  count: number | undefined;
  mobile?: boolean;
  cap?: boolean;
}) {
  if (count === 0) return null;
  const unavailable = count === undefined;

  return (
    <span
      className={mobile
        ? "absolute right-1 top-1 min-w-[14px] rounded-full bg-amber-100 px-1 text-center text-[9px] font-bold leading-4 text-amber-900"
        : "inline-flex items-center rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800"}
      title={unavailable ? "Count unavailable. Open the queue to check." : undefined}
    >
      {unavailable ? (
        <>
          <span aria-hidden="true">?</span>
          <span className="sr-only">Count unavailable. Open the queue to check.</span>
        </>
      ) : cap && count > 99 ? "99+" : count}
    </span>
  );
}
