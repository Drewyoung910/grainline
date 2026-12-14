"use client";

import { useState } from "react";

// Keep this draft's identity through server refreshes and React form resets.
// The parent keys this field to the seller, thread and request.
export default function CustomListingAttempt({ initial }: { initial: string }) {
  const [attempt] = useState(initial);
  return <input type="hidden" name="customAttempt" value={attempt} />;
}
