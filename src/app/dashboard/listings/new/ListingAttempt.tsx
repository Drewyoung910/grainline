"use client";

import { useState } from "react";

// A server refresh must not replace the identity of a still-open draft.
export default function ListingAttempt({ initial }: { initial: string }) {
  const [attempt] = useState(initial);
  return <input type="hidden" name="listingAttempt" value={attempt} />;
}
