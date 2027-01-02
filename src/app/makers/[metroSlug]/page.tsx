// src/app/makers/[metroSlug]/page.tsx
// City-level makers/sellers page — e.g. /makers/austin-tx

import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import { notFound } from "next/navigation";
import Link from "next/link";
import MediaImage from "@/components/MediaImage";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import GuildBadge from "@/components/GuildBadge";
import type { GuildLevelValue } from "@/components/GuildBadge";
import { safeJsonLd } from "@/lib/json-ld";
import { publicSellerPath } from "@/lib/publicPaths";
import {
  sellerPublicMetroCount,
  sellerPublicMetroMakers,
  sellerPublicNearbyMetros,
} from "@/lib/sellerProfilePublicAccess";
import { displayUsState, formatCityState } from "@/lib/locationDisplay";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import { ChevronRight } from "@/components/icons";

const BASE_URL = "https://thegrainline.com";

// ---------------------------------------------------------------------------
// generateMetadata
// ---------------------------------------------------------------------------
export async function generateMetadata({
  params,
}: {
  params: Promise<{ metroSlug: string }>;
}): Promise<Metadata> {
  const { metroSlug } = await params;
  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: { id: true, name: true, state: true, parentMetroId: true },
  });
  if (!metro) notFound();

  const makerCount = await sellerPublicMetroCount(null, metro.id, !metro.parentMetroId, true);
  const cityName = formatCityState(metro.name, metro.state);
  const title = `Woodworkers & Furniture Makers in ${cityName} | Grainline`;
  const description = `Meet local woodworkers and furniture makers in ${cityName}. Browse their handcrafted work, read reviews, and commission custom pieces directly.`;

  return {
    title: { absolute: title },
    description,
    robots: makerCount === 0 ? { index: false, follow: true } : undefined,
    alternates: { canonical: `${BASE_URL}/makers/${metroSlug}` },
    openGraph: { title, description, url: `${BASE_URL}/makers/${metroSlug}`, images: defaultOpenGraphImages() },
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default async function MakersMetroPage({
  params,
}: {
  params: Promise<{ metroSlug: string }>;
}) {
  const { metroSlug } = await params;

  const metro = await prisma.metro.findUnique({
    where: { slug: metroSlug },
    select: {
      id: true,
      name: true,
      state: true,
      latitude: true,
      longitude: true,
      parentMetroId: true,
    },
  });
  if (!metro) return notFound();

  const isMajorMetro = !metro.parentMetroId;
  const cityName = formatCityState(metro.name, metro.state);
  const stateLabel = displayUsState(metro.state);
  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  const [sellers, sellerCount, nearbyWithContent] = await Promise.all([
    sellerPublicMetroMakers(meDbId, metro.id, isMajorMetro, 24),
    sellerPublicMetroCount(meDbId, metro.id, isMajorMetro, true),
    sellerPublicNearbyMetros(meDbId, metro.id),
  ]);

  // Counts and cards use separate reads. Keep the visible cards if they disagree.
  const makerCount = Math.max(sellerCount, sellers.length);
  // JSON-LD — LocalBusiness collection
  const localBusinessLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": `Woodworkers & Furniture Makers in ${cityName}`,
    "description": `Local woodworking artisans in ${cityName}`,
    "url": `${BASE_URL}/makers/${metroSlug}`,
    "areaServed": { "@type": "City", "name": metro.name, "containedInPlace": { "@type": "State", "name": stateLabel } },
    "numberOfItems": makerCount,
    "itemListElement": sellers.slice(0, 10).map((s, i) => ({
      "@type": "ListItem",
      "position": i + 1,
      "item": {
        "@type": "LocalBusiness",
        "name": s.displayName,
        "description": s.tagline ?? `Handmade woodworking by ${s.displayName}`,
        "url": `${BASE_URL}${publicSellerPath(s.id, s.displayName)}`,
        "image": s.avatarImageUrl ?? s.ownerImageUrl,
        ...(s.city && s.state ? { "address": { "@type": "PostalAddress", "addressLocality": s.city, "addressRegion": displayUsState(s.state) } } : {}),
        "knowsAbout": "Handmade Woodworking",
      },
    })),
  };

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      { "@type": "ListItem", "position": 1, "name": "Home", "item": BASE_URL },
      { "@type": "ListItem", "position": 2, "name": metro.name, "item": `${BASE_URL}/makers/${metroSlug}` },
    ],
  };

  return (
    <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pb-16 pt-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(localBusinessLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbLd) }} />

      {/* Breadcrumb */}
      <nav className="mb-5 text-sm text-neutral-500">
        <Link href="/" className="hover:underline">Home</Link>
        <span className="mx-2">›</span>
        <span className="text-neutral-500">{stateLabel}</span>
        <span className="mx-2">›</span>
        <span className="text-neutral-800">{metro.name}</span>
      </nav>

      <h1 className="font-display text-3xl font-semibold text-neutral-900 mb-2">
        Woodworkers & Furniture Makers in {cityName}
      </h1>

      {sellers.length > 0 ? (
        <p className="text-neutral-600 text-sm mb-8">
          {makerCount > sellers.length
            ? `Showing ${sellers.length} of ${makerCount} makers in ${cityName}.`
            : `Meet ${makerCount} woodworker${makerCount !== 1 ? "s" : ""} and furniture maker${makerCount !== 1 ? "s" : ""} in ${cityName}.`}{" "}
          Browse their handcrafted work, read reviews, and commission custom pieces directly.
        </p>
      ) : (
        <p className="text-neutral-600 text-sm mb-8">
          Looking for custom woodworking in {cityName}? Post a commission request and woodworkers can reach out.
        </p>
      )}

      {sellers.length === 0 ? (
        <div className="card-section p-8 text-center mb-10">
          <p className="text-neutral-500 mb-4">{makerCount === 0 ? `No makers in ${cityName} yet.` : "Maker profiles changed. Refresh to see the latest list."}</p>
          <Link href="/commission/new" className="btn btn-primary">
            Post a Commission Request
          </Link>
        </div>
      ) : (
        <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 mb-12">
          {sellers.map((seller) => {
            const avatar = seller.avatarImageUrl ?? seller.ownerImageUrl;
            const coverPhoto = seller.bannerImageUrl ?? seller.coverImageUrl;
            const activeCount = seller.activeListingCount;
            return (
              <li key={seller.id} className="card-listing">
                {/* Cover photo from latest listing */}
                <MediaImage src={coverPhoto} alt="" loading="lazy" className="w-full h-36 object-cover" fallbackClassName="w-full h-36 bg-stone-100" />
                <div className="p-4">
                  <div className="flex items-center gap-3 mb-2">
                    <MediaImage src={avatar} alt={seller.displayName} loading="lazy" className="w-10 h-10 rounded-full object-cover flex-none" fallbackClassName="w-10 h-10 rounded-full bg-neutral-200 flex-none" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-sm text-neutral-900 truncate">{seller.displayName}</span>
                        <GuildBadge level={seller.guildLevel as GuildLevelValue} size={22} />
                      </div>
                      {seller.city && seller.state && (
                        <p className="text-xs text-neutral-500">{formatCityState(seller.city, seller.state)}</p>
                      )}
                    </div>
                  </div>
                  {seller.tagline && (
                    <p className="text-xs text-neutral-600 line-clamp-2 mb-3">{seller.tagline}</p>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-neutral-500">
                      {activeCount} active piece{activeCount !== 1 ? "s" : ""}
                    </span>
                    <Link
                      href={publicSellerPath(seller.id, seller.displayName)}
                      className="btn btn-sm btn-primary"
                    >
                      View Shop
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Nearby areas */}
      {nearbyWithContent.length > 0 && (
        <section className="border-t border-neutral-100 pt-8 mb-8">
          <h2 className="text-sm font-semibold text-neutral-700 mb-3">Also see makers in</h2>
          <div className="flex flex-wrap gap-2">
            {nearbyWithContent.map((m) => (
              <Link
                key={m.id}
                href={`/makers/${m.slug}`}
                className="rounded-full bg-[#EFEAE0] px-3 py-1 text-sm font-medium text-neutral-800 hover:bg-[#E3DCCB] transition-colors"
              >
                {m.name}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Map + browse links */}
      <div className="border-t border-neutral-100 pt-8 flex flex-col sm:flex-row sm:items-center gap-4">
        <Link href={`/browse/${metroSlug}`} className="group inline-flex items-center gap-1 text-sm text-neutral-600 hover:underline">
          Browse handmade pieces in {cityName}
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </Link>
        {metro.latitude != null && metro.longitude != null && (
          <Link
            href={`/map?near=${metro.latitude.toFixed(2)},${metro.longitude.toFixed(2)}&zoom=10`}
            className="group inline-flex items-center gap-1 text-sm text-neutral-600 hover:underline"
          >
            View makers on map
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </Link>
        )}
      </div>
    </main>
  );
}
