// src/app/map/page.tsx
import { prisma } from "@/lib/db";
import { userIdByClerkId } from "@/lib/userIdentityAccess";
import MakersMapExplorer from "@/components/MakersMapExplorer";
import MapNearMeButton from "@/components/MapNearMeButton";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import {
  NEARBY_MAP_ZOOM,
  firstSearchParams,
  parseBoundedDecimalParam,
  parseBoundedPositiveIntParam,
} from "@/lib/queryParams";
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

export default async function AllSellersMapPage({
  searchParams,
}: {
  searchParams: Promise<{ near?: string | string[]; zoom?: string | string[] }>;
}) {
  const { near, zoom } = firstSearchParams(await searchParams);

  const { userId } = await auth();
  let meDbId: string | null = null;
  if (userId) {
    const meRow = await userIdByClerkId(prisma, userId);
    meDbId = meRow?.id ?? null;
  }
  let initialCenter: { lat: number; lng: number } | null = null;

  if (near) {
    const [latStr, lngStr, extra] = near.split(",", 3);
    const lat = parseBoundedDecimalParam(latStr, -90, 90);
    const lng = parseBoundedDecimalParam(lngStr, -180, 180);
    if (extra === undefined && lat !== null && lng !== null) {
      initialCenter = { lat, lng };
    }
  }
  const initialZoom = initialCenter
    ? parseBoundedPositiveIntParam(zoom, NEARBY_MAP_ZOOM, 18)
    : 3;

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
          {near !== undefined && !initialCenter && points.length > 0 && (
            <p role="status" className="mt-1 text-sm text-neutral-700">
              This link has an invalid location. The map opened with all available pins in view.
            </p>
          )}
          {points.length > 0 && (
            <p className="text-sm text-neutral-500 mt-1">
              Move the map and the list follows.
              {points.length === MAP_SELLER_POINT_LIMIT && (
                <> Map search covers up to {MAP_SELLER_POINT_LIMIT} shops. Some nearby makers may be missing.</>
              )}
            </p>
          )}
        </div>
        {points.length > 0 && <MapNearMeButton />}
      </header>

      {points.length > 0 ? (
        <MakersMapExplorer points={points} initialCenter={initialCenter} initialZoom={initialZoom} />
      ) : (
        <section className="rounded-2xl bg-[#EFEAE0]/60 p-6">
          <h2 className="font-display text-xl">No shops to show on this map</h2>
          <p className="mt-2 text-sm text-neutral-600">
            Makers choose whether to appear on the map. You can still browse listings.
          </p>
          <Link href="/browse" prefetch={false} className="btn btn-secondary mt-4">Browse listings</Link>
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
