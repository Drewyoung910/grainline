// Legacy emails used the final six characters. Keep them available on request.
// A short reference is for comparison only. Links always use the full ID.
export function OrderEmailHint() {
  return (
    <details className="peer mb-4 text-sm text-neutral-600 print:hidden">
      <summary className="tool-toggle min-h-11 pr-2 font-medium">Show numbers from older emails on this page</summary>
      <p className="mt-1">
        Short numbers can repeat. Check the items and date, or open the order from your email.
      </p>
    </details>
  );
}

export function OrderEmailNumber({ orderId, inList = false }: { orderId: string; inList?: boolean }) {
  if (!inList) {
    return (
      <details className="text-sm text-neutral-600 print:hidden">
        <summary className="tool-toggle min-h-11 pr-2 font-medium">Matching an older email?</summary>
        <p>Older emails used #{orderId.slice(-6).toUpperCase()}. Check the items and date too.</p>
      </details>
    );
  }
  return (
    <span data-email-reference="" className="hidden text-xs text-neutral-600">
      Older emails: #{orderId.slice(-6).toUpperCase()}
    </span>
  );
}
