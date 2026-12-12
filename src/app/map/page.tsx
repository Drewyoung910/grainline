// src/app/map/page.tsx
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import AllSellersMap from "@/components/AllSellersMap";
import { publicSellerPath } from "@/lib/publicPaths";
import MapNearMeButton from "@/components/MapNearMeButton";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { firstSearchParams, parseBoundedDecimalParam, parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { formatCityState } from "@/lib/locationDisplay";
import {
  sellerPublicMapMetros,
  sellerPublicMapPoints,
} from "@/lib/sellerProfilePublicAccess";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";

export const metadata: Metadata = {
  title: { absolute: "Find Local Woodworkers Near You | Grainline Makers Map" },
  description: "Discover handmade woodworking makers in your area. Browse makers by city and find someone local to commission custom furniture, home decor, and more.",
  alternates: { canonical: "https://thegrainline.com/map" },
  openGraph: {
    title: "Find Local Woodworkers Near You | Grainline",
    description: "Discover handmade woodworking makers in your area.",
    type: "website",
    images: defaultOpenGraphImages(),
  },
};

type Point = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  city: string | null;
  state: string | null;
};

const MAP_SELLER_POINT_LIMIT = 500;

const MAP_MAKER_LIST_LIMIT = 60;

export default async function AllSellersMapPage({
  searchParams,
}: {
  searchParams: Promise<{ near?: string; zoom?: string }>;
}) {
  const { near, zoom } = firstSearchParams(await searchParams);

  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  let initialCenter: { lat: number; lng: number } | null = null;
  let initialZoom = 3;

  if (near) {
    const [latStr, lngStr] = near.split(",");
    const lat = parseBoundedDecimalParam(latStr, -90, 90);
    const lng = parseBoundedDecimalParam(lngStr, -180, 180);
    if (lat !== null && lng !== null) {
      initialCenter = { lat, lng };
    }
  }
  if (zoom) {
    initialZoom = parseBoundedPositiveIntParam(zoom, 3, 18);
  }

  const activeMetros = await sellerPublicMapMetros(meDbId);

  // Group child metros under their parents; major metros with no children stand alone
  const majorMetros = activeMetros.filter((m) => !m.parentMetroId);
  const childMetros = activeMetros.filter((m) => m.parentMetroId);
  const childrenByParent = new Map<string, typeof childMetros>();
  for (const c of childMetros) {
    const list = childrenByParent.get(c.parentMetroId!) ?? [];
    list.push(c);
    childrenByParent.set(c.parentMetroId!, list);
  }

  const points: Point[] = (await sellerPublicMapPoints(
    meDbId,
    MAP_SELLER_POINT_LIMIT,
  )).map((seller) => ({
      id: seller.id,
      name: seller.displayName || "Maker",
      lat: seller.publicLat,
      lng: seller.publicLng,
      city: seller.city,
      state: seller.state,
    }));

  return (
    <main className="max-w-[1600px] mx-auto px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold font-display">Makers near you</h1>
          <p className="text-sm text-neutral-500 mt-1">
            Showing {points.length} maker{points.length === 1 ? "" : "s"}.
          </p>
        </div>
        <MapNearMeButton />
      </header>

      <section className="rounded-lg border border-stone-200/60 overflow-hidden">
        {/* Client map; no SSR */}
        <AllSellersMap
          points={points}
          initialCenter={initialCenter}
          initialZoom={initialZoom}
        />
      </section>

      {/* The same makers as a list, for anyone who'd rather read than pan. */}
      {points.length > 0 && (
        <section className="border-t border-neutral-100 pt-6">
          <h2 className="text-sm font-semibold text-neutral-700 mb-4">Makers on the map</h2>
          <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            {[...points]
              .sort((a, b) => a.name.localeCompare(b.name))
              .slice(0, MAP_MAKER_LIST_LIMIT)
              .map((point) => (
                <li key={point.id} className="min-w-0 text-sm">
                  <Link href={publicSellerPath(point.id, point.name)} className="font-medium text-neutral-800 underline-offset-4 hover:underline">
                    {point.name}
                  </Link>
                  {formatCityState(point.city, point.state) && (
                    <span className="text-neutral-500"> · {formatCityState(point.city, point.state)}</span>
                  )}
                </li>
              ))}
          </ul>
          {points.length > MAP_MAKER_LIST_LIMIT && (
            <p className="mt-3 text-xs text-neutral-500">
              And {points.length - MAP_MAKER_LIST_LIMIT} more. Zoom the map or pick a city below.
            </p>
          )}
        </section>
      )}

      {majorMetros.length > 0 && (
        <section className="border-t border-neutral-100 pt-6">
          <h2 className="text-sm font-semibold text-neutral-700 mb-4">Browse makers by city</h2>
          <div className="space-y-4">
            {majorMetros.map((major) => {
              const children = childrenByParent.get(major.id) ?? [];
              return (
                <div key={major.id}>
                  <Link
                    href={`/makers/${major.slug}`}
                    className="text-sm font-medium text-neutral-800 hover:underline"
                  >
                    {formatCityState(major.name, major.state)}
                  </Link>
                  {children.length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-1.5">
                      {children.map((c) => (
                        <Link
                          key={c.id}
                          href={`/makers/${c.slug}`}
                          className="text-xs text-neutral-500 hover:text-neutral-800 hover:underline"
                        >
                          {c.name}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
