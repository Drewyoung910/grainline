// Both confirmation emails use the last six characters, uppercased.
// A short reference is for comparison only. Links always use the full ID.
export function OrderEmailHint() {
  return (
    <details className="peer mb-4 text-sm text-neutral-600 print:hidden">
      <summary className="cursor-pointer font-medium">Show email order numbers on this page</summary>
      <p className="mt-1">
        Short numbers can repeat. Check the items and date, or open the order from your email.
      </p>
    </details>
  );
}

export function OrderEmailNumber({ orderId, inList = false }: { orderId: string; inList?: boolean }) {
  return (
    <span data-email-reference="" className={inList ? "hidden text-xs text-neutral-600" : "text-sm text-neutral-600"}>
      Email number #{orderId.slice(-6).toUpperCase()}
    </span>
  );
}
