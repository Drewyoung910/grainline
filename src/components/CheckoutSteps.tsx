export type CheckoutStep<Key extends string> = { key: Key; label: string };

/** The step bar shared by the cart and Buy now, so both checkouts read the same. */
export default function CheckoutSteps<Key extends string>({
  steps,
  current,
  canRevisit,
  onRevisit,
  className = "",
}: {
  steps: readonly CheckoutStep<Key>[];
  current: Key;
  canRevisit?: (key: Key) => boolean;
  onRevisit?: (key: Key) => void;
  className?: string;
}) {
  const index = Math.max(0, steps.findIndex((entry) => entry.key === current));
  return (
    <ol
      className={`relative grid w-full rounded-xl bg-[#EFEAE0] px-1 py-2 text-sm ${className}`}
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
      aria-label="Checkout progress"
    >
      {/* A restrained underline moves between steps. */}
      <li
        role="presentation"
        aria-hidden="true"
        className="pointer-events-none absolute bottom-1 left-1 h-0.5 rounded-full bg-[#2C1F1A] transition-transform duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{
          width: `calc((100% - 0.5rem) / ${steps.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {steps.map((entry) => (
        <li
          key={entry.key}
          aria-current={current === entry.key ? "step" : undefined}
          className={`relative z-[1] px-1 pb-1 text-center transition-colors duration-300 ${
            current === entry.key ? "font-semibold text-neutral-900" : "text-neutral-600"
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
            entry.label
          )}
        </li>
      ))}
    </ol>
  );
}
