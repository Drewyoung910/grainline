import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

function openingTagWith(text, marker) {
  const markerIndex = text.indexOf(marker);
  assert.notEqual(markerIndex, -1, `expected ${marker}`);
  const start = text.lastIndexOf("<", markerIndex);
  const end = text.indexOf(">", markerIndex);
  assert.ok(start >= 0 && end > markerIndex, `expected an opening tag around ${marker}`);
  return text.slice(start, end + 1);
}

describe("homepage hero and header contracts", () => {
  it("keeps the dark photo fade in the scrolling hero, outside native chrome sampling", () => {
    const home = source("src/app/page.tsx");
    const header = source("src/components/Header.tsx");
    // A source-layer guard, not acceptance of Safari's native browser chrome.
    assert.match(home, /hidden lg:block h-\[calc\(var\(--site-header-offset\)\*1\.5\)\][^\"]*from-\[#1c1410\]\/55/);
    assert.doesNotMatch(header, /from-\[#1c1410\]\/55|h-\[150%\]/);
  });
  it("ships one optimized local cabinet photograph as the decorative hero", () => {
    const home = source("src/app/page.tsx");
    const nextConfig = source("next.config.ts");
    const asset = statSync("public/hero-maple-cabinets.jpg");

    assert.ok(asset.size > 100_000, "hero asset should contain the full-resolution photograph");
    assert.ok(asset.size < 1_500_000, "hero asset should stay reasonably compressed before Next image optimization");
    assert.equal((home.match(/src="\/hero-maple-cabinets\.jpg"/g) ?? []).length, 1);
    assert.match(home, /import Image from "next\/image"/);
    assert.match(home, /src="\/hero-maple-cabinets\.jpg"[\s\S]*alt=""[\s\S]*aria-hidden="true"[\s\S]*fill[\s\S]*preload[\s\S]*quality=\{88\}[\s\S]*sizes="\(max-width: 639px\) 150vw, 100vw"/);
    assert.match(nextConfig, /images:\s*\{[\s\S]*qualities: \[75, 88\]/);
    assert.match(home, /object-\[43%_58%\][\s\S]*sm:object-\[26%_58%\][\s\S]*md:object-\[35%_58%\][\s\S]*lg:object-\[center_58%\]/);
    assert.match(home, /h-\[clamp\(480px,68svh,600px\)\]/);
    assert.match(home, /sm:h-\[clamp\(600px,78svh,760px\)\]/);
    assert.ok(home.includes("rgba(44,31,26,0.78)_0%,rgba(44,31,26,0.62)_44%,rgba(44,31,26,0.24)_76%,rgba(44,31,26,0.04)_100%"));
    assert.ok(home.includes("lg:bg-[linear-gradient(90deg,rgba(44,31,26,0.78)_0%,rgba(44,31,26,0.60)_28%,rgba(44,31,26,0.18)_48%,rgba(44,31,26,0)_66%)]"));
    assert.ok(home.includes("rgba(44,31,26,0.12)_0%,rgba(44,31,26,0)_24%,rgba(44,31,26,0)_82%,rgba(44,31,26,0.10)_100%"));
    assert.doesNotMatch(home, /rgba\(10,16,15|rgba\(6,10,9/);
    assert.match(home, /text-\[clamp\(2\.125rem,10\.5vw,4rem\)\]/);
    assert.match(home, /sm:text-\[clamp\(3\.5rem,7vw,4\.75rem\)\]/);
    assert.match(home, /lg:text-\[clamp\(4rem,5vw,5\.25rem\)\]/);
    assert.doesNotMatch(home, /11\.5vw|5\.75rem/);
    assert.doesNotMatch(home, /HeroMosaic|mosaicListings|heroCollagePhotos/);
  });

  it("keeps one header: clear over the homepage photo from lg up, frosted paper elsewhere, solid footer cream on phones", () => {
    const header = source("src/components/Header.tsx");
    const globals = source("src/app/globals.css");

    assert.match(header, /const isHome = pathname === "\/"/);
    // Clear only at the top; frost as soon as scrolling begins. A small
    // hysteresis keeps elastic mobile scrolling from flickering the state.
    assert.match(header, /const clear = isHome && !scrolled;/);
    assert.match(header, /const offset = Math\.max\(0, window\.scrollY\)/);
    assert.match(header, /wasAwayFromTop \? offset > 0 : offset > 1/);
    assert.doesNotMatch(header, /querySelector<HTMLElement>\("\[data-home-hero\]"\)/);
    assert.match(header, /isHome && headerAnimates/);
    assert.match(header, /window\.addEventListener\("scroll", onScroll, \{ passive: true \}\)/);
    assert.doesNotMatch(header, /transition-\[padding\]/);
    assert.match(header, /className="mx-auto flex max-w-\[1600px\][^"]*py-2\.5[^"]*lg:py-3/);
    // Message threads keep their own pinned chat header, so the site header
    // scrolls away there.
    assert.match(header, /const pinned = !pathname\.startsWith\("\/messages\/"\);/);
    assert.match(header, /`relative \$\{isHome \? "lg:fixed" : pinned \? "lg:sticky" : ""\} isolate inset-x-0 top-0 z-\[50\]/);
    assert.match(header, /data-header-state=\{clear \? "clear" : "frosted"\}/);
    // The frost is its own layer so the menu's fixed click-catcher is not
    // trapped inside a backdrop-filtered header box.
    const frost = openingTagWith(header, "data-header-frost");
    assert.match(frost, /pointer-events-none absolute inset-0 -z-10 /);
    assert.match(frost, /hidden bg-\[#F7F5F0\]\/85 shadow-\[0_1px_0_rgba\(44,31,26,0\.12\)\] lg:block/);
    assert.match(
      frost,
      /clear \? "opacity-0" : "opacity-100 backdrop-blur-xl backdrop-saturate-150"/,
    );
    // Below lg the header is plain footer cream, scrolled or not. The clear
    // and frosted states belong to lg and up only.
    assert.match(header, /z-\[50\] bg-\[#EFEAE0\] [^`]*lg:bg-transparent [^`]*lg:shadow-none/);
    const headerTag = openingTagWith(header, "data-header-state");
    assert.doesNotMatch(headerTag, /backdrop-blur/);
    assert.match(headerTag, /\? "text-neutral-900 lg:text-\[#F5EFE6\] /);
    assert.doesNotMatch(headerTag, /["\s]text-\[#F5EFE6\]/);
    // One masked logo: cream over the photo (lg up), espresso on paper.
    assert.equal((header.match(/data-site-logo-mark/g) ?? []).length, 1);
    assert.match(header, /logo-mark block h-5 w-\[92px\][^`]*lg:h-8 lg:w-\[148px\]/);
    assert.match(header, /clear \? "bg-\[#2C1F1A\] lg:bg-\[#E5DFD2\]" : "bg-\[#2C1F1A\]"/);
    assert.match(globals, /\.logo-mark \{[\s\S]*mask: url\("\/logo\.svg"\) center \/ contain no-repeat;/);
    assert.doesNotMatch(globals, /\.hero-logo-mark|\.logo-mark \{[^}]*background-color/);
    assert.match(header, /aria-label="Grainline home"/);
    // Desktop: search, then text nav with a sliding underline, then tools.
    assert.match(header, /data-header-search-slot className="flex min-w-\[240px\] max-w-\[820px\] flex-1"/);
    assert.match(header, /<SearchBar tone=\{clear \? "glass" : "solid"\} \/>/);
    assert.match(header, /after:origin-left after:bg-current/);
    assert.match(header, /hover:after:scale-x-100/);
    for (const href of ["/browse", "/blog", "/commission"]) {
      assert.match(header, new RegExp(`href="${href}" aria-current=\\{navLinkCurrent\\("${href}"\\)\\}`));
    }
    assert.match(header, /data-header-actions className="ml-auto flex shrink-0 items-center gap-2"/);
    assert.match(header, /border border-current\/35 px-4 text-sm font-medium/);
    // Popovers are solid in every state.
    assert.doesNotMatch(header, /overlay=\{/);
    assert.doesNotMatch(header, /data-home-(overlay|header-surface|logo-mark|menu-surface)/);
    // Header icon buttons follow the header color.
    assert.match(header, /text-current transition-\[background-color,scale\] duration-200 ease-out \[@media\(hover:hover\)\]:hover:bg-current\/10/);
    assert.match(header, /lg:hidden/);
    assert.match(header, /min-h-\[44px\]/);
    assert.match(header, /min-w-\[44px\]/);
    // Mobile search popup.
    assert.match(header, /const mobileSearchId = React\.useId\(\)/);
    assert.match(header, /const \[searchClosing, setSearchClosing\] = React\.useState\(false\)/);
    assert.match(header, /const mobileSearchCloseTimerRef = React\.useRef<number \| null>\(null\)/);
    assert.match(header, /const closeMobileSearch = React\.useCallback/);
    assert.match(header, /const openMobileSearch = React\.useCallback/);
    assert.match(header, /aria-expanded=\{searchOpen\}/);
    assert.match(header, /aria-controls=\{mobileSearchId\}/);
    assert.match(header, /id=\{mobileSearchId\}/);
    assert.match(header, /data-mobile-search-popup/);
    assert.match(header, /left-3 right-3 top-\[calc\(100%\+0\.5rem\)\]/);
    assert.match(header, /inside: \[mobileSearchPopupRef, mobileSearchTriggerRef\],\s+onOutsidePress: closeMobileSearch/);
    assert.match(header, /searchClosing \? "animate-search-pop-out pointer-events-none" : "animate-search-pop-in"/);
    assert.match(header, /<SearchBar autoFocus tone="solid" onNavigate=\{closeMobileSearch\} \/>/);
    // Sticky elements and actual anchor targets clear the pinned header
    // without making focus inside the pinned header scroll the root page.
    assert.match(globals, /--site-header-h: 4rem;/);
    assert.match(
      globals,
      /--site-header-offset: calc\(var\(--site-header-h\) \+ env\(safe-area-inset-top\)\);/,
    );
    assert.doesNotMatch(globals, /scroll-padding-top:/);
    assert.match(globals, /section\[id\],[\s\S]*\[data-scroll-anchor\][\s\S]*scroll-margin-top: calc\(var\(--site-header-offset\) \+ 0\.75rem\);/);
    assert.match(source("src/components/SectionTabs.tsx"), /<PhoneHeaderBar className="relative z-30">\s*<nav/);
    assert.match(
      source("src/components/SectionTabs.tsx"),
      /event\.button !== 0[\s\S]*event\.metaKey[\s\S]*event\.ctrlKey[\s\S]*event\.shiftKey[\s\S]*event\.altKey/,
    );
    assert.match(source("src/components/MobileFilterBar.tsx"), /<PhoneHeaderBar className="relative z-30 -mx-4 -mt-4 sm:-mx-6 sm:-mt-6 md:m-0">/);
    assert.match(source("src/components/WorkspaceSidebar.tsx"), /<PhoneHeaderBar className="relative z-30 -mx-4 sm:-mx-6">\s*<nav/);
    const filters = source("src/components/FilterSidebar.tsx");
    assert.doesNotMatch(filters, /100dvh-var\(--site-header-offset\)-2rem|scrollbar-width:thin/);
    assert.match(filters, /aria-controls=\{categoryOpen \? `\$\{baseId\}-category-options` : undefined\}/);
    assert.match(filters, /aria-haspopup="true"/);
    assert.match(filters, /<nav[\s\S]*id=\{`\$\{baseId\}-category-options`\}/);
    assert.doesNotMatch(filters, /<select/);
    assert.match(filters, /categoryOpen && !categoryClosing \? "rotate-180" : ""/);
    assert.ok(filters.indexOf("Near location") < filters.indexOf("Price (USD)"));
  });

  it("does not opt mobile Safari and installed web apps into an inset white top band", () => {
    const layout = source("src/app/layout.tsx");
    const manifest = JSON.parse(source("public/manifest.json"));

    assert.match(layout, /viewportFit: "cover"/);
    // WebKit's `default` mode insets standalone web content below the status
    // bar. `black-translucent` is the documented full-screen treatment.
    assert.match(layout, /statusBarStyle:\s*["']black-translucent["']/);
    // The overscroll canvas matches the page, not a fixed dark/white slab.
    assert.match(layout, /<html[^>]*bg-\[#EFEAE0\] lg:bg-\[#F7F5F0\]/);
    assert.match(layout, /<body[^>]*bg-\[#EFEAE0\][^>]*lg:bg-\[#F7F5F0\]/);
    assert.match(layout, /id="main-content"[^>]*bg-\[#F7F5F0\]/);
    assert.equal(manifest.background_color, "#F7F5F0");
    assert.equal(manifest.theme_color, "#F7F5F0");

    const home = source("src/app/page.tsx");
    const hero = openingTagWith(home, "data-home-hero");
    const header = source("src/components/Header.tsx");
    assert.match(hero, /relative isolate/);
    assert.doesNotMatch(hero, /mt-|pt-|top-/);
    assert.match(header, /isHome \? "lg:fixed"/);
    assert.match(header, /bg-\[#EFEAE0\] pt-\[env\(safe-area-inset-top\)\]/);
  });

  it("lets the browser scroll the phone header off and back in as part of the page", () => {
    const header = source("src/components/Header.tsx");
    const frame = source("src/components/PhoneHeaderFrame.tsx");
    const globals = source("src/app/globals.css");

    assert.match(header, /<PhoneHeaderFrame enabled=\{pinned\} pathname=\{pathname\} controlsRef=\{phoneHeaderRef\}>\s*<header/);
    assert.match(header, /phoneHeaderRef\.current\?\.hold\(drawerOpen \|\| searchOpen\);/);
    assert.match(header, /phoneHeaderRef\.current\?\.reveal\(\);/);
    assert.match(header, /className=\{`relative \$\{isHome \? "lg:fixed" : pinned \? "lg:sticky" : ""\} isolate/);
    // Movement belongs to the browser. No React render happens mid-scroll, and
    // nothing has to keep up with it: no separately placed cream. Where script
    // rests the header and its bar is covered in phone-header-frame.test.mjs.
    assert.doesNotMatch(frame, /useState|requestAnimationFrame|bleed/);
    assert.match(
      globals,
      /\.phone-header-frame,\s*\.phone-header-track,\s*\.phone-header-pin,\s*\.phone-bar,\s*\.phone-bar-track,\s*\.phone-bar-pin \{\s*display: contents;/,
    );
    // At the top of the page nothing is pinned at all: plain content.
    assert.match(frame, /const tracking = held \|\| y > 0;\s*frame\.toggleAttribute\("data-track", tracking\);/);
    // Never `fixed`, not even while a menu is open: Safari cuts that off too.
    assert.equal((globals.match(/position: (?:sticky|fixed);/g) ?? []).length, 2, "one for the header, one for its bar");
    // iOS Safari, filmed in 26.5 and 27.2. It cuts pinned boxes off under the
    // clock unless their nearest layer is something other than the page...
    assert.match(
      globals,
      /\[data-track\] > \.phone-header-track \{[^}]*position: absolute;[^}]*will-change: opacity;/,
    );
    // ...and paints a fixed strip there for pinned boxes as wide as the screen.
    assert.match(globals, /\[data-track\] > \.phone-header-track > \.phone-header-pin \{[^}]*position: sticky;\s*top: 0;\s*margin-inline: 25%;/);
    assert.match(globals, /\.phone-header-pin > \* \{\s*margin-inline: -50%;/);
    // The cream behind the clock belongs to the header and covers the clock.
    const cream = globals.match(/\.phone-header-pin > \*::after \{[^}]*bottom: calc\(100% - 0\.5px\);\s*height: (\d+)px;\s*background: #EFEAE0;/)?.[1];
    assert.ok(Number(cream) > Number(frame.match(/const CLOCK_PX = (\d+);/)?.[1]), "cream reaches past the clock");
    assert.match(globals, /prefers-reduced-motion: reduce[\s\S]*\.phone-header-pin,\s*\.under-site-header,[\s\S]*animation: none !important/);
    // The bar under the header follows the same three rules, and nothing else
    // as wide as a phone may stick to the top of the screen on its own.
    assert.match(globals, /\[data-track\] > \.phone-bar-track \{[^}]*position: absolute;[^}]*will-change: transform;/);
    const tuck = Number(frame.match(/const TUCK_PX = (\d+);/)?.[1]);
    assert.match(globals, new RegExp(`\\[data-track\\] > \\.phone-bar-track > \\.phone-bar-pin \\{[^}]*position: sticky;\\s*top: calc\\(var\\(--site-header-offset\\) - ${tuck}px\\);\\s*margin-inline: 25%;`));
    assert.match(globals, /\.phone-bar-pin > \* \{\s*margin-inline: -50%;/);
    const bars = readdirSync("src", { recursive: true }).filter((file) => file.endsWith(".tsx")).filter((file) =>
      [...source(`src/${file}`).matchAll(/className=(?:"|\{`)([^"`]*)/g)].some(([, names]) =>
        /(?:^|\s)(?:sm:|md:)?sticky\s/.test(names) && /(?:^|\s)(?:top-|under-site-header)/.test(names) && !/(?:^|\s)hidden\s/.test(names)));
    assert.deepEqual(bars, ["app/messages/[id]/page.tsx"], "phone bars belong in PhoneHeaderBar");
    assert.match(globals, /:root\[data-phone-header-shown\] \.under-site-header \{\s*top: var\(--site-header-offset\);/);
  });

  it("keeps the homepage photo and shade in one overscroll-safe plane", () => {
    const home = source("src/app/page.tsx");
    const globals = source("src/app/globals.css");

    assert.doesNotMatch(home, /hero-parallax/);
    assert.doesNotMatch(globals, /@keyframes hero-parallax|\.hero-parallax/);
    assert.doesNotMatch(home, /hero-photo-settle/);
    assert.doesNotMatch(globals, /@keyframes hero-photo-settle|\.hero-photo-settle/);
    assert.doesNotMatch(home, /hero-rise|hero-lines|hero-stats-rise|HomeMotionGate/);
    assert.doesNotMatch(globals, /@keyframes hero-rise|@keyframes hero-stats-rise|home-hero-motion/);
  });

  it("animates fresh-visit hero copy once without moving the photo or header", () => {
    const home = source("src/app/page.tsx");
    const intro = source("src/components/HomeHeroIntro.tsx");
    const globals = source("src/app/globals.css");

    assert.match(home, /<HomeHeroIntro>/);
    assert.match(home, /data-hero-intro-heading/);
    assert.match(home, /data-hero-intro-copy/);
    assert.match(home, /data-hero-intro-actions/);
    assert.match(intro, /let introPlayed = false/);
    assert.match(intro, /const \[animate\] = React\.useState\(\(\) => !introPlayed\)/);
    assert.match(intro, /React\.useEffect\(\(\) => \{/);
    assert.match(intro, /introPlayed = true;/);
    assert.doesNotMatch(intro, /setAnimate|useLayoutEffect/);
    assert.match(globals, /home-hero-copy-in 480ms[^;]*backwards/);
    assert.match(globals, /@keyframes home-hero-copy-in/);
    assert.match(globals, /\.home-hero-intro \[data-hero-intro-heading\]/);
    assert.doesNotMatch(home, /home-hero-intro[^\n]*(?:Image|data-home-hero)/);
  });

  it("hides tiny pre-launch marketplace totals without deleting the feature", () => {
    const home = source("src/app/page.tsx");
    assert.match(home, /homepageStats\.makers >= 25/);
    assert.match(home, /homepageStats\.pieces >= 100/);
    assert.match(home, /homepageStats\.fulfilledOrders >= 25/);
    assert.match(home, /\{showMarketplaceStats && \(/);
    assert.match(home, /data-home-stats/);
  });

  it("uses the deeper cream and touch-safe frosted CTA states", () => {
    const home = source("src/app/page.tsx");
    const primary = openingTagWith(home, "data-home-primary-cta");
    const secondary = openingTagWith(home, "data-home-secondary-cta");

    assert.match(home, /text-\[#E5DFD2\]/);
    assert.match(home, /text-\[#E5DFD2\]\/85/);
    assert.doesNotMatch(home, /text-\[#F7F1E6\]/);
    assert.match(primary, /min-h-\[46px\]/);
    assert.match(primary, /w-fit/);
    assert.match(primary, /rounded-full/);
    assert.match(primary, /bg-\[#E5DFD2\]\/70/);
    assert.match(primary, /backdrop-blur-md/);
    assert.match(primary, /hover:bg-\[#E5DFD2\]\/85/);
    assert.doesNotMatch(primary, /w-full|rounded-md|hover:bg-white/);
    assert.match(secondary, /w-fit/);
    assert.match(secondary, /rounded-full/);
    assert.match(secondary, /bg-\[#E5DFD2\]\/\[0\.08\]/);
    assert.match(secondary, /hover:bg-\[#E5DFD2\]\/15/);
    assert.match(secondary, /active:bg-\[#E5DFD2\]\/20/);
    assert.doesNotMatch(secondary, /w-full|rounded-md|hover:bg-\[#F7F5F0\]|hover:text-\[#2C1F1A\]/);
  });

  it("uses shop-forward local discovery copy on the homepage", () => {
    const home = source("src/app/page.tsx");
    const mapSection = source("src/components/MakersMapSection.tsx");

    assert.match(home, /More than what&apos;s made for everyone\./);
    assert.match(home, /data-home-primary-cta[\s\S]*>\s*Browse\s*<\/Link>/);
    assert.doesNotMatch(home, /Browse the Workshop/);
    assert.match(home, /data-home-secondary-cta[\s\S]*>\s*Find Shops Near You\s*<\/Link>/);
    assert.match(home, /heading="Find Shops Near You"/);
    assert.match(home, /See what people are building nearby, or explore shops across the country\./);
    assert.doesNotMatch(home, /Find Makers Near You|One-of-a-kind pieces, made with care/);
    assert.match(mapSection, /import \{ Navigation \} from "@\/components\/icons"/);
    // The location icon spins while the browser looks up the position.
    assert.match(mapSection, /<Navigation size=\{15\} className=\{`shrink-0\$\{locating \? " motion-safe:animate-spin" : ""\}`\} \/>[\s\S]*Use my location/);
    assert.match(mapSection, />\s*Explore the full map\s*</);
  });

  it("keeps homepage discovery and commerce sections in the intended source order", () => {
    const home = source("src/app/page.tsx");
    const markers = [
      "data-home-map",
      "data-home-top-picks",
      "data-home-categories",
      "data-home-new-arrivals",
      "data-home-followed-makers",
      "data-home-workshop",
      "data-home-blog",
    ];

    // Several sections are conditional at runtime. Their source positions are
    // still the stable ordering contract whenever those sections render.
    const positions = markers.map((marker) => {
      openingTagWith(home, marker);
      assert.equal(
        home.split(marker).length - 1,
        1,
        `expected exactly one ${marker} section`,
      );
      return home.indexOf(marker);
    });

    for (let index = 1; index < markers.length; index += 1) {
      assert.ok(
        positions[index - 1] < positions[index],
        `expected ${markers[index - 1]} before ${markers[index]}`,
      );
    }
  });

  it("keeps homepage editorial links and featured surfaces visually consistent", () => {
    const home = source("src/app/page.tsx");
    const sharedLinkClass =
      "group inline-flex items-center gap-1 text-sm font-semibold text-neutral-800 underline-offset-4 transition-colors hover:text-[#2C1F1A] hover:underline";
    const storiesLink = openingTagWith(home, "Read more stories");
    const alsoFeaturedIndex = home.indexOf("Also featured this week");

    assert.ok(
      storiesLink.includes(`className="${sharedLinkClass}"`),
      "Read more stories should share the View more and Visit shop link treatment",
    );
    assert.match(
      home,
      /Read more stories\s*<ChevronRight size=\{14\} className="[^"]*group-hover:translate-x-0\.5[^"]*" \/>/,
    );
    assert.notEqual(alsoFeaturedIndex, -1, "expected the Also featured strip");
    assert.match(
      home.slice(alsoFeaturedIndex, alsoFeaturedIndex + 1_000),
      /className="[^"]*border-t border-stone-200\/70 pt-4[^"]*"/,
    );
    assert.match(
      home.slice(alsoFeaturedIndex),
      /w-full items-center justify-between[\s\S]*sm:w-auto/,
    );
  });

  it("keeps header popovers opaque in every header state", () => {
    const header = source("src/components/Header.tsx");
    const bell = source("src/components/NotificationBell.tsx");
    const account = source("src/components/UserAvatarMenu.tsx");

    // The header no longer asks for translucent popovers; the components'
    // opaque defaults apply on every page.
    assert.doesNotMatch(header, /overlay=\{/);
    for (const text of [bell, account]) {
      assert.match(text, /overlay = false/);
      // Popovers are white cards with the shared long soft shadow.
      assert.match(text, /: "bg-white";/);
      assert.match(text, /rounded-2xl text-neutral-900 popover-shadow/);
    }
    assert.match(header, /rounded-2xl bg-white text-neutral-900 popover-shadow/);
    assert.match(header, /from-\[#F7F5F0\] via-\[#F7F5F0\]\/75/);
    assert.doesNotMatch(header, /fixed inset-0[^\n]*backdrop-blur/);
    // Unread rows: bold title and an espresso dot, no tinted background.
    assert.match(bell, /n\.read \? "font-normal text-neutral-600" : "font-semibold text-neutral-900"/);
    assert.doesNotMatch(bell, /border-amber-200|bg-amber-50\/80|text-amber-700/);
    assert.match(bell, /<span className="sr-only">Unread: <\/span>/);
  });

  it("turns the search box solid on focus and keeps its interaction contract", () => {
    const search = source("src/components/SearchBar.tsx");

    assert.match(search, /placeholder="Search pieces & shops"/);
    assert.match(search, /role="search"/);
    assert.match(search, /aria-label="Search Grainline"/);
    assert.match(search, /autoFocus = false,[\s\S]*tone = "solid",[\s\S]*autoFocus\?: boolean;[\s\S]*tone\?: SearchBarTone;/);
    assert.match(search, /export type SearchBarTone = "glass" \| "solid";/);
    assert.match(search, /autoFocus=\{autoFocus\}/);
    assert.match(search, /if \(autoFocus && value\.length === 0\) \{[\s\S]*void loadPopularTags\(\);[\s\S]*openDropdown\(\);/);
    assert.match(search, /section: "Recommended searches"/);
    assert.match(search, /role="combobox"/);
    assert.match(search, /role="listbox"/);
    assert.match(search, /min-h-\[46px\]/);
    // Pill box: frosted glass over the photo, white elsewhere, solid white
    // while focused. No "/" keyboard hint.
    assert.match(search, /rounded-full border transition-\[background-color,border-color,box-shadow,color\]/);
    assert.match(search, /focus-within:border-white focus-within:bg-white focus-within:text-neutral-900/);
    assert.match(search, /border-white\/35 bg-white\/15 text-\[#F5EFE6\] backdrop-blur-md/);
    assert.match(search, /border-\[#2C1F1A\]\/\[0\.18\] bg-white text-neutral-900/);
    assert.doesNotMatch(search, /<kbd/);
    // Suggestions panel is always solid white.
    assert.match(search, /rounded-2xl bg-white p-1\.5 text-neutral-900/);
    assert.doesNotMatch(search, /overlay/);
    assert.match(search, /min-h-11 w-full rounded-xl px-3\.5 py-2\.5 text-left/);
    assert.match(search, /type="submit"[\s\S]*min-w-11[\s\S]*<Search size=\{18\}/);
    assert.match(search, /aria-label="Clear search"[\s\S]*min-w-11/);
    assert.match(search, /group flex min-w-11[\s\S]*flex size-9 items-center justify-center rounded-full/);
    assert.doesNotMatch(search, /bg-neutral-900 text-white|rounded-full border-2/);
    assert.match(search, /maxLength=\{MAX_SEARCH_QUERY_LENGTH\}/);
    assert.match(search, /encodeURIComponent\(normalized\)/);
    assert.match(search, /ArrowDown/);
    assert.match(search, /ArrowUp/);
    assert.match(search, /Escape/);
  });

  it("keeps the suggestions panel steady while typing", () => {
    const search = source("src/components/SearchBar.tsx");

    // The first letter narrows the panel locally instead of closing it, and
    // the entrance stagger plays only when the panel opens.
    assert.doesNotMatch(search, /\} else \{\s*closeDropdown\(\);\s*\}\s*return;/);
    assert.match(search, /const SUGGESTION_STAGGER_MS = 520;/);
    assert.match(search, /className=\{staggerItems \? "search-option-in" : undefined\}/);
    assert.match(search, /const SUGGESTION_DEBOUNCE_MS = 150;/);
    assert.match(search, /kind: "query",\s*key: "query",\s*section: "Search",\s*label: query,/);
    // Search phrases and shops before categories.
    assert.ok(search.includes("...ITEM_SECTION_ORDER.flatMap"));
    assert.ok(search.indexOf("...ITEM_SECTION_ORDER.flatMap") < search.indexOf("...categories.map"));
  });

  it("restores a semantic marketplace stat bar at an exact half overlap", () => {
    const home = source("src/app/page.tsx");
    const statsSurface = openingTagWith(home, "data-home-stats-surface");

    assert.match(home, /import \{ getCachedHomepageStats \} from "@\/lib\/homepageStats"/);
    assert.match(home, /getCachedHomepageStats\(\)/);
    assert.match(home, /data-home-stats/);
    assert.match(home, /data-home-stats-surface/);
    assert.match(home, /aria-label="Grainline marketplace statistics"/);
    assert.match(home, /className="relative z-30 h-0/);
    assert.match(home, /<dl[\s\S]{0,160}className="[^"]*-translate-y-1\/2/);
    assert.match(statsSurface, /bg-\[#F7F5F0\]\/46/);
    assert.match(statsSurface, /rounded-2xl/);
    assert.match(statsSurface, /backdrop-blur-xl/);
    assert.doesNotMatch(statsSurface, /bg-white\/95|backdrop-blur-sm/);
    assert.match(home, /<dt[^>]*>pieces listed<\/dt>/);
    assert.match(home, /<dt[^>]*>active makers<\/dt>/);
    assert.match(home, /<dt[^>]*>members<\/dt>/);
    assert.match(home, /<dt[^>]*>orders fulfilled<\/dt>/);
    assert.equal((home.match(/<dd\b/g) ?? []).length, 4);
    assert.doesNotMatch(home, /data-home-stats[\s\S]{0,500}-mt-\d/);
  });
});
