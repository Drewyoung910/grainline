import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { auth } from "@clerk/nextjs/server";
import { listingPublicCatalogCount } from "@/lib/listingPublicCatalogAccess";
import { sellerPublicMarketplaceCounts } from "@/lib/sellerProfilePublicAccess";
import { getPublicActiveMemberCount } from "@/lib/userPublicIdentityAccess";
import PublicPageHeader from "@/components/PublicPageHeader";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = staticPublicPageMetadata({
  title: { absolute: "About Grainline" },
  description: "Grainline is a marketplace connecting buyers with independent woodworking makers across the country.",
  alternates: { canonical: "https://thegrainline.com/about" },
});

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
      <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
        <PublicPageHeader
          eyebrow="About Grainline"
          title="For things made by hand, and meant to stay."
          description="Grainline is a marketplace for handmade woodworking, and only that. You buy straight from the person at the bench, and you can see exactly who that is."
        />

        {/* The story, beside a workshop photograph. */}
        <section className="grid items-center gap-10 py-14 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] md:gap-14 sm:py-20">
          <div className="relative aspect-[4/5] overflow-hidden rounded-3xl bg-[#EFEAE0] md:aspect-[5/6]">
            <Image
              src="/hero-maple-cabinets.jpg"
              alt="Maple cabinet doors in a woodworking shop"
              fill
              sizes="(max-width: 767px) 100vw, 50vw"
              className="object-cover"
            />
          </div>
          <div>
            <h2 className="font-display font-medium text-[clamp(1.9rem,3.4vw,2.6rem)] leading-[1.1] text-neutral-950">
              Why we started
            </h2>
            <div className="mt-5 space-y-4 text-[17px] leading-8 text-neutral-700">
              <p>
                Search almost any big marketplace for a handmade cutting board and you scroll past factory imports
                before you find someone who actually made one. A hand-cut dovetail drawer gets the same treatment as
                a flat-packed one.
              </p>
              <p>
                We built Grainline so woodworking has a home where the craft is the whole point. Makers get a shop that
                shows their work properly and a fair deal. Buyers get pieces with a name, a workshop and a story
                behind them.
              </p>
            </div>
          </div>
        </section>

        {/* Three principles, set as columns rather than cards. */}
        <section className="border-t border-stone-200/80 py-14 sm:py-20">
          <h2 className="font-display font-medium text-[clamp(1.9rem,3.4vw,2.6rem)] leading-[1.1] text-neutral-950">What we stand for</h2>
          <div className="mt-10 grid gap-10 md:grid-cols-3 md:gap-12">
            {PRINCIPLES.map((principle, index) => (
              <div key={principle.title} className="border-t border-[#2C1F1A]/15 pt-6">
                <p className="font-display text-sm text-[#2C1F1A]/60">0{index + 1}</p>
                <h3 className="mt-2 text-lg font-semibold text-neutral-950">{principle.title}</h3>
                <p className="mt-2 leading-7 text-neutral-600">{principle.body}</p>
              </div>
            ))}
          </div>
        </section>

        {showStats && (
          <section aria-label="Grainline in numbers" className="grid grid-cols-3 gap-6 border-t border-stone-200/80 py-12">
            {[
              { value: listingCount, label: "handmade pieces listed" },
              { value: sellerCount, label: "active makers" },
              { value: memberCount, label: "members" },
            ].map((stat) => (
              <div key={stat.label} className="min-w-0">
                <div className="font-display font-medium text-4xl text-neutral-950 sm:text-5xl">{stat.value.toLocaleString("en-US")}</div>
                <div className="mt-1 text-sm text-neutral-500">{stat.label}</div>
              </div>
            ))}
          </section>
        )}
      </main>

      {/* How it works, on the warm band, for both sides of the marketplace. */}
      <section className="bg-[#EFEAE0]">
        <div className="mx-auto grid max-w-6xl gap-12 px-4 py-16 sm:px-6 sm:py-20 md:grid-cols-2 md:gap-16">
          {HOW_IT_WORKS.map((side) => (
            <div key={side.title}>
              <h2 className="font-display font-medium text-3xl text-neutral-950">{side.title}</h2>
              <ol className="mt-6 space-y-5">
                {side.steps.map((step, index) => (
                  <li key={step.title} className="flex gap-4">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#2C1F1A] text-sm font-medium text-[#FBF8F3]">
                      {index + 1}
                    </span>
                    <div>
                      <p className="font-medium text-neutral-950">{step.title}</p>
                      <p className="mt-1 leading-7 text-neutral-600">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-16 text-center sm:px-6 sm:py-20">
        <h2 className="mx-auto max-w-2xl font-display font-medium text-[clamp(2rem,4vw,3rem)] leading-[1.08] text-neutral-950">
          Based in Texas. Open to makers across the country.
        </h2>
        <p className="mx-auto mt-4 max-w-xl leading-7 text-neutral-600">
          Find a piece you will keep for years, or open a shop and show people what you make.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/browse" className="btn btn-primary">
            Browse the Workshop
          </Link>
          <Link href={makerLink} className="btn btn-secondary">
            Become a Maker
          </Link>
        </div>
      </section>
    </div>
  );
}

const PRINCIPLES = [
  {
    title: "The maker comes first",
    body: "Every piece shows who made it, and makers can share where their workshop is and how they work. You can message them before you buy, and many take custom orders.",
  },
  {
    title: "Handmade is the rule",
    body: "Factory goods, drop-shipping and resold imports are not allowed. New listings are reviewed before they go live, and listings that break the rules are removed.",
  },
  {
    title: "Fair to both sides",
    body: "Makers pay a 5% fee on what they sell, plus card costs, with no listing fees or subscription. If an order goes wrong, buyers can open a case, and our team can step in.",
  },
] as const;

const HOW_IT_WORKS = [
  {
    title: "For buyers",
    steps: [
      { title: "Find a piece, or a maker", body: "Browse by category, search, or look for workshops near you on the map." },
      { title: "Talk to the person who made it", body: "Ask about wood, size or finish, or request a custom piece." },
      { title: "Buy with protection", body: "Pay securely through Stripe. If something arrives damaged or wrong, open a case from your order." },
    ],
  },
  {
    title: "For makers",
    steps: [
      { title: "Set up your shop", body: "Tell your story, add your workshop photos and connect Stripe to get paid." },
      { title: "List your work", body: "Sell pieces in stock or made to order. You set the price, policies and shipping." },
      { title: "Get paid and grow", body: "Keep your sales minus a 5% fee and card costs. Earn Guild badges as your shop builds a record." },
    ],
  },
] as const;
