// Keep unfamiliar carriers as plain text. Tracking numbers belong only in
// a link to the selected carrier, never in a general web search.
export function carrierTrackingUrl(
  carrier: string | null | undefined,
  number: string | null | undefined,
): string | null {
  if (!number?.trim()) return null;
  let trackingParam: string;
  try {
    trackingParam = encodeURIComponent(number);
  } catch {
    // Invalid Unicode in historical text should not prevent the order from rendering.
    return null;
  }
  switch (carrier?.trim().toUpperCase()) {
    case "UPS":
      return `https://www.ups.com/track?tracknum=${trackingParam}`;
    case "USPS":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingParam}`;
    case "FED EX":
    case "FEDEX":
      return `https://www.fedex.com/fedextrack/?trknbr=${trackingParam}`;
    case "DHL":
    case "DHL EXPRESS":
      return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${trackingParam}`;
    default:
      return null;
  }
}
