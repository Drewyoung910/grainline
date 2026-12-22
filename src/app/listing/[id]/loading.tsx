// src/app/listing/[id]/loading.tsx
import { LISTING_GALLERY_FRAME_HEIGHT, LISTING_PHOTO_TARGET_ATTRIBUTE } from "@/lib/photoMotion";

// Keeps the listing page's layout so nothing moves when the page arrives, and
// so a photo traveling from a listing card has its landing spot right away.
export default function ListingLoading() {
  return (
    <main aria-busy="true" aria-label="Loading listing" className="min-h-[100svh] max-w-[1600px] mx-auto overflow-x-clip px-4 sm:px-6 lg:px-8 pb-16 pt-6">
      <div className="mb-4 flex h-9 items-center" aria-hidden="true">
        <div className="h-4 w-56 max-w-full rounded bg-[#EFEAE0] animate-pulse" />
      </div>
      <div className="grid min-w-0 gap-8 mb-10 lg:grid-cols-2">
        <div className="min-w-0">
          <div
            {...{ [LISTING_PHOTO_TARGET_ATTRIBUTE]: "" }}
            className={`${LISTING_GALLERY_FRAME_HEIGHT} w-full rounded-xl bg-[#EFEAE0] animate-pulse lg:bg-transparent lg:animate-none`}
          />
        </div>
        <div className="space-y-5">
          <div className="h-10 w-2/3 rounded bg-[#EFEAE0] animate-pulse" />
          <div className="h-9 w-32 rounded bg-[#EFEAE0] animate-pulse" />
          <div className="h-12 w-full rounded-md bg-[#EFEAE0] animate-pulse" />
          <div className="h-12 w-full rounded-md bg-[#EFEAE0] animate-pulse" />
          <div className="h-24 w-full rounded bg-[#EFEAE0] animate-pulse" />
        </div>
      </div>
    </main>
  );
}
