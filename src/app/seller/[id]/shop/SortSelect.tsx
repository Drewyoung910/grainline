"use client";
import PillSelect from "@/components/PillSelect";
import { publicSellerShopPath } from "@/lib/publicPaths";

const SHOP_SORT_OPTIONS = [
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
  { value: "popular", label: "Most popular" },
] as const;

// The pill is as wide as the chosen label, so its chevron always sits right
// beside it (a native select is as wide as its longest option).
export default function SortSelect({
  currentSort,
  sellerId,
  sellerName,
  category,
  tag,
  status,
}: {
  currentSort: string;
  sellerId: string;
  sellerName: string | null;
  category: string | null;
  tag: string | null;
  status: string | null;
}) {
  const hrefFor = (value: string) => {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (tag) params.set("tag", tag);
    if (status) params.set("status", status);
    params.set("sort", value);
    return `${publicSellerShopPath(sellerId, sellerName)}?${params.toString()}`;
  };

  return (
    <PillSelect
      label="Sort listings"
      prefix="Sort:"
      value={currentSort}
      options={SHOP_SORT_OPTIONS}
      hrefFor={hrefFor}
      className="shrink-0"
    />
  );
}
