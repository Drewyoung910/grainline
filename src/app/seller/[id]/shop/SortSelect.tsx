"use client";
import { useRouter } from "next/navigation";
import { publicSellerShopPath } from "@/lib/publicPaths";
import { ChevronDown } from "@/components/icons";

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
  const router = useRouter();

  const onChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (tag) params.set("tag", tag);
    if (status) params.set("status", status);
    params.set("sort", e.target.value);
    router.push(`${publicSellerShopPath(sellerId, sellerName)}?${params.toString()}`);
  };

  return (
    <span className="relative shrink-0">
      <select
        value={currentSort}
        onChange={onChange}
        className="h-9 appearance-none rounded-full border border-neutral-200 bg-white py-0 pl-3 pr-9 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 pointer-coarse:min-h-11"
        aria-label="Sort listings"
      >
        <option value="newest">Newest</option>
        <option value="price_asc">Price: Low to High</option>
        <option value="price_desc">Price: High to Low</option>
        <option value="popular">Most Popular</option>
      </select>
      <ChevronDown
        size={15}
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500"
      />
    </span>
  );
}
