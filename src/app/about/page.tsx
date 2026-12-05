import type { Metadata } from "next";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { listingPublicCatalogCount } from "@/lib/listingPublicCatalogAccess";
import { sellerPublicMarketplaceCounts } from "@/lib/sellerProfilePublicAccess";
import { getPublicActiveMemberCount } from "@/lib/userPublicIdentityAccess";
import PublicPageHeader from "@/components/PublicPageHeader";

export const metadata: Metadata = {
  title: { absolute: "About Grainline" },
  description: "Grainline is a marketplace connecting buyers with independent woodworking makers across the country.",
  alternates: { canonical: "https://thegrainline.com/about" },
};

export default async function AboutPage() {
  const { userId } = await auth();
  const makerLink = userId ? "/dashboard" : "/sign-up";

  const [listingCount, marketplaceCounts, memberCount] = await Promise.all([
    listingPublicCatalogCount(null, {}),
    sellerPublicMarketplaceCounts(),
    getPublicActiveMemberCount(),
  ]);
  const sellerCount = marketplaceCounts.activeSellerCount;
  // Same rule as the homepage: tiny pre-launch totals read as an empty shop.
  const showStats = sellerCount >= 25 && listingCount >= 100;

  return (
    <div className="min-h-[100svh]">
      <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6 sm:py-16">
        <PublicPageHeader
          eyebrow="About Grainline"
          title="For things made by hand, and meant to stay."
          description="Grainline brings original furniture, kitchen pieces, decor, toys, and more into one marketplace built around the people who make them."
        />

        {showStats && (
          <div className="my-10 grid grid-cols-3 gap-3 rounded-2xl border border-stone-200/70 bg-white/70 p-5 sm:gap-6 sm:p-7">
            <div className="min-w-0">
              <div className="text-3xl font-bold text-neutral-900">{listingCount.toLocaleString("en-US")}</div>
              <div className="text-sm text-stone-500 mt-1">handmade pieces listed</div>
            </div>
            <div className="min-w-0">
              <div className="text-3xl font-bold text-neutral-900">{sellerCount.toLocaleString("en-US")}</div>
              <div className="text-sm text-stone-500 mt-1">active makers</div>
            </div>
            <div className="min-w-0">
              <div className="text-3xl font-bold text-neutral-900">{memberCount.toLocaleString("en-US")}</div>
              <div className="text-sm text-stone-500 mt-1">members</div>
            </div>
          </div>
        )}

        <div className={`mb-10 grid gap-4 md:grid-cols-2 ${showStats ? "" : "mt-8"}`}>
          <section className="card-section p-6 md:col-span-2 sm:p-8">
            <h2 className="text-2xl font-display font-semibold text-neutral-900 mb-2">Why Grainline exists</h2>
            <p className="text-neutral-600 leading-relaxed">
              Most online marketplaces treat woodworking like any other product category, lost between mass-produced furniture and factory goods. We built Grainline specifically for the woodworking community, with features that matter: local maker maps, made-to-order workflows, and Guild badges that confirm a maker&apos;s complete profile and good standing on Grainline.
            </p>
          </section>
          <section className="card-section p-6">
            <h2 className="text-2xl font-display font-semibold text-neutral-900 mb-2">For makers</h2>
            <p className="text-neutral-600 leading-relaxed">
              We charge a simple 5% fee on sales, with no listing fees and no subscription. You set your own policies, prices, and shipping. Guild badges show buyers which shops have a complete profile and good standing here.
            </p>
          </section>
          <section className="card-section p-6">
            <h2 className="text-2xl font-display font-semibold text-neutral-900 mb-2">For buyers</h2>
            <p className="text-neutral-600 leading-relaxed">
              Browse by category, filter by location, or search for a specific piece. Contact a maker directly about custom work. If something goes wrong with an eligible order, our case system connects you with the maker and our team.
            </p>
          </section>
        </div>

        <div className="flex flex-wrap gap-3">
          <Link
            href="/browse"
            className="btn btn-primary"
          >
            Browse the Workshop
          </Link>
          <Link
            href={makerLink}
            className="btn btn-secondary"
          >
            Become a Maker
          </Link>
        </div>
      </main>
    </div>
  );
}
