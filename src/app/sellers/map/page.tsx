import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Find Makers Near You",
  alternates: { canonical: "https://thegrainline.com/map" },
};

export default function LegacySellersMapPage(): never {
  permanentRedirect("/map");
}
