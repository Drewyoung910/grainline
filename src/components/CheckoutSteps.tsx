import { useEffect, useLayoutEffect, useRef } from "react";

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
  // Keep labels legible when the modal or cart is narrow relative to the text.
  const cart = steps.length === 4;
  const activeStep = useRef<HTMLLIElement>(null);
  const previous = useRef(current);
  const hadCheckoutFocus = useRef(false);

  useEffect(() => {
    const region = 'main, [role="dialog"]';
    const checkout = activeStep.current?.closest(region);
    if (!checkout) return;
    const trackFocus = () => {
      hadCheckoutFocus.current = document.activeElement?.closest(region) === checkout;
    };
    trackFocus();
    document.addEventListener("focusin", trackFocus);
    return () => document.removeEventListener("focusin", trackFocus);
  }, []);

  useLayoutEffect(() => {
    if (previous.current === current) return;
    previous.current = current;
    // A removed or disabled Continue button leaves focus on the body.
    // Respect an existing focus target, including an embedded payment form.
    if (hadCheckoutFocus.current && document.activeElement === document.body &&
        !document.hidden && document.hasFocus()) {
      // The cart already scrolls its heading. A dialog scrolls independently.
      activeStep.current?.focus({ preventScroll: cart });
    }
  }, [cart, current]);

  const columns = cart ? "grid-cols-2 gap-y-2 @[17rem]:grid-cols-4 @max-[19rem]:text-xs" : "grid-cols-1 gap-y-2 @[15rem]:grid-cols-3";
  const underline = cart ? "@[17rem]:block" : "@[15rem]:block";
  const highlight = cart ? "@max-[17rem]:bg-white" : "@max-[15rem]:bg-white";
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
            ref={current === entry.key ? activeStep : undefined}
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
              entry.label
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
