import { redirect } from "next/navigation";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function InventoryPage() {
  // Inventory controls, status counts and bounded pagination now live together
  // on the canonical Listings page. Keep old notifications and bookmarks useful
  // without maintaining a second, silently capped view of the same stock.
  redirect("/dashboard/listings?status=stock");
}
