// src/app/layout.tsx
import "./globals.css";
import Header from "@/components/Header";
import SiteAnnouncement from "@/components/SiteAnnouncement";
import { getSiteAnnouncement } from "@/lib/siteAnnouncement";
import { Providers } from "@/components/Providers";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { getFooterMetros } from "@/lib/footerMetros";
import { Geist, Newsreader } from "next/font/google";
import { Suspense } from "react";
import SiteAnalytics from "@/components/SiteAnalytics";
import PressDepth from "@/components/PressDepth";

// Typefaces from the motion prototype, self-hosted by next/font (no request
// to Google at runtime). Geist for text; Newsreader for headings, with its
// optical-size axis so small headings stay sturdy and large ones stay fine.
const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  display: "swap",
});
const newsreader = Newsreader({
  subsets: ["latin"],
  variable: "--font-newsreader",
  display: "swap",
  axes: ["opsz"],
});

const releaseCommit = [
  process.env.VERCEL_GIT_COMMIT_SHA,
  process.env.GRAINLINE_RELEASE_COMMIT,
].find((commit) => commit && /^[0-9a-f]{40}$/.test(commit));

export const viewport: Viewport = {
  // Older phone browsers color their bars from this; below lg it matches the
  // header and footer cream, and from lg up the page. Safari on iOS 26 reads
  // the pinned header and the body background instead. Never a dark color: it
  // flashed charcoal around the address bar during route changes.
  themeColor: [
    { media: "(max-width: 1023.98px)", color: "#EFEAE0" },
    { media: "(min-width: 1024px)", color: "#F7F5F0" },
  ],
  viewportFit: "cover",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://thegrainline.com"),
  title: {
    default: "Grainline | Handmade Woodworking Marketplace",
    template: "%s | Grainline",
  },
  description:
    "Discover unique handmade woodworking pieces from local artisans. Shop furniture, kitchen items, decor and more from makers near you.",
  keywords: [
    "woodworking",
    "handmade",
    "marketplace",
    "local artisans",
    "wood furniture",
    "custom woodworking",
  ],
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "Grainline",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: "/favicon.png",
    apple: "/icon-192.png",
  },
  formatDetection: {
    telephone: false,
  },
  openGraph: {
    type: "website",
    siteName: "Grainline",
    title: "Grainline | Handmade Woodworking Marketplace",
    description: "Discover unique handmade woodworking pieces from local artisans.",
    images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "Grainline" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Grainline",
    description: "Handmade woodworking marketplace",
    images: ["/og-image.jpg"],
  },
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || undefined,
  },
  robots: { index: true, follow: true },
  ...(releaseCommit
    ? { other: { "grainline-release-commit": releaseCommit } }
    : {}),
};

async function FooterCityLinks() {
  const metros = await getFooterMetros().catch(() => []);
  if (metros.length === 0) return null;
  return (
    <div className="border-t border-stone-300/60 pt-6 pb-6 mb-6">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 mb-3">Browse by city</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {metros.map((metro) => (
          <Link key={metro.slug} href={`/browse/${metro.slug}`} className="text-neutral-600 hover:text-neutral-900 hover:underline">{metro.name}</Link>
        ))}
      </div>
    </div>
  );
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const announcement = getSiteAnnouncement();
  return (
    <html lang="en" className={`${geist.variable} ${newsreader.variable} bg-[#EFEAE0] lg:bg-[#F7F5F0]`}>
      <body className="min-h-[100dvh] flex flex-col bg-[#EFEAE0] text-neutral-900 lg:bg-[#F7F5F0]">
        <a href="#main-content" className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:left-2 focus-visible:z-[9999] focus-visible:bg-[#2C1F1A] focus-visible:text-white focus-visible:px-4 focus-visible:py-2 focus-visible:rounded-md focus-visible:text-sm">
          Skip to content
        </a>
        <Providers>
          {/* No Suspense here: the header reads the query string through
              SearchParamsListener, so it renders in the first HTML flush
              instead of appearing after paint and shifting the page. */}
          <Header />
          {announcement && <SiteAnnouncement notice={announcement} />}
          <div id="main-content" tabIndex={-1} className="flex-1 bg-[#F7F5F0] outline-none">
            {children}
          </div>
          <footer data-site-footer className="bg-[#EFEAE0] border-t border-stone-200/60 text-neutral-700 pt-14 pb-8 px-4 sm:px-6 lg:px-8 text-sm">
            <div className="max-w-[1600px] mx-auto">
              {/* Top row: logo + 4-column nav. Stacks on mobile, grid on md+. */}
              <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-5 gap-8 mb-10">
                {/* Logo + tagline column (full width on mobile, single col md+) */}
                <div className="col-span-2 sm:col-span-2 md:col-span-1 space-y-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/logo-espresso.svg" alt="Grainline" className="h-6 w-auto opacity-80" />
                  <p className="text-xs text-neutral-500 leading-relaxed max-w-[200px]">
                    Distinctive woodwork from independent makers near and far.
                  </p>
                </div>

                {/* Shop */}
                <nav aria-label="Shop">
                  <h2 className="font-semibold text-neutral-900 text-sm mb-3">Shop</h2>
                  <ul className="space-y-2 text-[13px]">
                    <li><Link href="/browse" className="text-neutral-600 hover:text-neutral-900 hover:underline">Browse all</Link></li>
                    <li><Link href="/why-grainline" className="text-neutral-600 hover:text-neutral-900 hover:underline">Why Grainline</Link></li>
                    <li><Link href="/commission" className="text-neutral-600 hover:text-neutral-900 hover:underline">Commission a piece</Link></li>
                    <li><Link href="/map" className="text-neutral-600 hover:text-neutral-900 hover:underline">Find makers near you</Link></li>
                    <li><Link href="/blog" className="text-neutral-600 hover:text-neutral-900 hover:underline">Stories from the workshop</Link></li>
                  </ul>
                </nav>

                {/* Sell */}
                <nav aria-label="Sell">
                  <h2 className="font-semibold text-neutral-900 text-sm mb-3">Sell</h2>
                  <ul className="space-y-2 text-[13px]">
                    <li><Link href="/why-sell-on-grainline" className="text-neutral-600 hover:text-neutral-900 hover:underline">Why sell on Grainline</Link></li>
                    <li><Link href="/become-a-maker" className="text-neutral-600 hover:text-neutral-900 hover:underline">Become a maker</Link></li>
                    <li><Link href="/seller-handbook" className="text-neutral-600 hover:text-neutral-900 hover:underline">Seller handbook</Link></li>
                    <li><Link href="/seller-handbook#fees" className="text-neutral-600 hover:text-neutral-900 hover:underline">Fees &amp; payouts</Link></li>
                    <li><Link href="/seller-handbook#guild" className="text-neutral-600 hover:text-neutral-900 hover:underline">Guild verification</Link></li>
                  </ul>
                </nav>

                {/* Help */}
                <nav aria-label="Help">
                  <h2 className="font-semibold text-neutral-900 text-sm mb-3">Help</h2>
                  <ul className="space-y-2 text-[13px]">
                    <li><Link href="/support" className="text-neutral-600 hover:text-neutral-900 hover:underline">Contact support</Link></li>
                    <li><Link href="/help/shipping-and-returns" className="text-neutral-600 hover:text-neutral-900 hover:underline">Shipping &amp; returns</Link></li>
                    <li><Link href="/help/trust-and-safety" className="text-neutral-600 hover:text-neutral-900 hover:underline">Trust &amp; safety</Link></li>
                    <li><Link href="/accessibility" className="text-neutral-600 hover:text-neutral-900 hover:underline">Accessibility</Link></li>
                  </ul>
                </nav>

                {/* About / Legal */}
                <nav aria-label="Grainline">
                  <h2 className="font-semibold text-neutral-900 text-sm mb-3">Grainline</h2>
                  <ul className="space-y-2 text-[13px]">
                    <li><Link href="/about" className="text-neutral-600 hover:text-neutral-900 hover:underline">About</Link></li>
                    <li><Link href="/terms" className="text-neutral-600 hover:text-neutral-900 hover:underline">Terms of Service</Link></li>
                    <li><Link href="/privacy" className="text-neutral-600 hover:text-neutral-900 hover:underline">Privacy Policy</Link></li>
                    <li><Link href="/legal/data-request" className="text-neutral-600 hover:text-neutral-900 hover:underline">Data request</Link></li>
                  </ul>
                </nav>
              </div>

              {/* Browse by City — only when metros have content */}
              <Suspense fallback={null}><FooterCityLinks /></Suspense>

              {/* Bottom bar — copyright + trust note */}
              <div className="border-t border-stone-300/60 pt-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-neutral-500">
                <p>&copy; {new Date().getFullYear()} Grainline LLC. All rights reserved.</p>
                <p>Woodwork with a maker&apos;s name on it.</p>
              </div>
            </div>
          </footer>
        </Providers>
        <PressDepth />
        <SiteAnalytics />
      </body>
    </html>
  );
}
