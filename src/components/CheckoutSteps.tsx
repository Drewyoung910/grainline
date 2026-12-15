export type CheckoutStep<Key extends string> = { key: Key; label: string };

/** The step bar shared by the cart and Buy now, so both checkouts read the same. */
export default function CheckoutSteps<Key extends string>({
  steps,
  current,
  currentDetail,
  canRevisit,
  onRevisit,
  className = "",
}: {
  steps: readonly CheckoutStep<Key>[];
  current: Key;
  currentDetail?: string;
  canRevisit?: (key: Key) => boolean;
  onRevisit?: (key: Key) => void;
  className?: string;
}) {
  const index = Math.max(0, steps.findIndex((entry) => entry.key === current));
  // Keep labels legible when the modal or cart is narrow relative to the text.
  const cart = steps.length === 4;
  const columns = cart ? "grid-cols-2 @[19rem]:grid-cols-4" : "grid-cols-1 @[15rem]:grid-cols-3";
  const underline = cart ? "@[19rem]:block" : "@[15rem]:block";
  const highlight = cart ? "@max-[19rem]:bg-white" : "@max-[15rem]:bg-white";
  return (
    <div className={`@container w-full ${className}`}>
      <ol
        className={`relative grid w-full rounded-xl bg-[#EFEAE0] px-1 py-2 text-sm ${columns}`}
        aria-label="Checkout progress"
      >
        {/* A restrained underline moves between steps. */}
        <li
          role="presentation"
          aria-hidden="true"
          className={`pointer-events-none absolute hidden ${underline} bottom-1 left-1 h-0.5 rounded-full bg-[#2C1F1A] transition-transform duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none`}
          style={{
            width: `calc((100% - 0.5rem) / ${steps.length})`,
            transform: `translateX(${index * 100}%)`,
          }}
        />
        {steps.map((entry) => (
          <li
            key={entry.key}
            aria-current={current === entry.key ? "step" : undefined}
            tabIndex={current === entry.key ? -1 : undefined}
            className={`relative z-[1] min-w-0 rounded-md pb-1 [overflow-wrap:anywhere] text-center transition-colors duration-300 ${
              current === entry.key ? `font-semibold text-neutral-900 ${highlight}` : "text-neutral-600"
            }`}
          >
            {onRevisit && canRevisit?.(entry.key) ? (
              <button
                type="button"
                onClick={() => onRevisit(entry.key)}
                className="rounded-md px-1 underline-offset-4 hover:text-neutral-900 hover:underline"
              >
                {entry.label}
              </button>
            ) : (
              <>
                {entry.label}
                {current === entry.key && currentDetail && <span className="sr-only"> {currentDetail}</span>}
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
