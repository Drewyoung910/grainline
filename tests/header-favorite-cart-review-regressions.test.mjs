import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

describe("header, favorite, cart, and review regressions", () => {
  it("does not expose the private messages control while signed out", () => {
    const header = source("src/components/Header.tsx");
    assert.match(
      header,
      /<Show when="signed-in">\s*<MessageIconLink key=\{activeUserId \?\? "signed-out"\} href=\{messagesHref\} \/>\s*<\/Show>/,
    );
    assert.doesNotMatch(header, /sign-in\?redirect_url=\/messages/);
  });

  it("keeps a 44px favorite target around a centered, strongly frosted circle", () => {
    const favorite = source("src/components/FavoriteButton.tsx");
    assert.match(favorite, /h-11 w-11/);
    // The frosted circle's look lives in the .favorite-glass class.
    assert.match(favorite, /favorite-glass absolute h-8 w-8 rounded-full/);
    assert.match(source("src/app/globals.css"), /\.favorite-glass \{[^}]*backdrop-filter/);
    assert.match(favorite, /group-hover\/fav:scale-\[1\.08\]/);
    // Pending saves ignore clicks without the disabled attribute, which
    // restyled the button mid-tap.
    assert.match(favorite, /if \(isPending \|\| pendingRef\.current\) return;/);
    assert.doesNotMatch(favorite, /disabled=\{isPending\}/);
    assert.match(favorite, /saved \? "fill-red-500 stroke-red-500" : "fill-transparent stroke-neutral-900"/);
    assert.match(favorite, /toast\(next \? "Saved to favorites\." : "Removed from favorites\.", "success"\)/);
    // The heart path is drawn symmetric in its box, so it sits centered
    // without a pixel nudge.
    assert.doesNotMatch(favorite, /translate-y-px/);
  });

  it("confirms saved blog changes with the same durable toast system", () => {
    const savedPost = source("src/components/SaveBlogButton.tsx");
    assert.match(savedPost, /const next = !saved;\s*setSaved\(next\);/);
    assert.match(savedPost, /setSaved\(!next\);\s*if \(trigger\.isConnected && window\.location\.href === page\) router\.push/);
    assert.match(savedPost, /toast\(data\.saved \? "Post saved\." : "Removed from saved posts\.", "success"\)/);
    assert.match(savedPost, /aria-pressed=\{saved\}/);
    assert.match(savedPost, /onPointerUp=\{\(event\) => event\.currentTarget\.blur\(\)\}/);
    assert.match(savedPost, /absolute h-8 w-8 rounded-full bg-\[#F7F5F0\]\/62/);
    assert.match(savedPost, /stroke="#171717"/);
  });

  it("provides a leaf review loader that mirrors review cards", () => {
    const path = "src/app/account/reviews/loading.tsx";
    assert.equal(existsSync(new URL(path, root)), true);
    const loader = source(path);
    assert.match(loader, /aria-label="Loading reviews"/);
    assert.match(loader, /card-section flex gap-4 p-4/);
    assert.match(loader, /h-16 w-16 shrink-0 rounded-lg/);
  });

  it("gives the listing review region one stable anchor", () => {
    const listing = source("src/app/listing/[id]/page.tsx");
    const reviews = source("src/components/ReviewsSection.tsx");
    assert.doesNotMatch(listing, /<section id="reviews">/);
    assert.match(reviews, /<section id="reviews"/);
  });

  it("makes the cart fallback match its progress, items, gift, total, and action layout", () => {
    const cart = source("src/app/cart/page.tsx");
    assert.match(cart, /aria-label="Loading cart"/);
    assert.match(cart, /h-10 w-full max-w-md animate-pulse rounded-xl/);
    assert.match(cart, /border-b border-neutral-200\/70 pb-3/);
    assert.match(cart, /size-20 shrink-0 animate-pulse/);
    assert.match(cart, /space-y-2 border-t border-neutral-200\/60 py-4/);
    assert.match(cart, /h-11 w-full animate-pulse rounded-full/);
  });
});

async function headerFixture(signedIn) {
  const messages = await import("../src/lib/messageInboxNavigation.ts");
  const workspace = await import("../src/lib/workspaceNav.ts");
  const MessageIconLink = loadWithStubs("src/components/MessageIconLink.tsx", {
    "next/link": { default: "header-link" },
  }).default;
  const returns = await import("../src/lib/internalReturnUrl.ts");
  const slots = [];
  let cursor, pathname = "/browse";
  const Header = loadWithStubs("src/components/Header.tsx", {
    react: {
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
        return [slots[i], value => { slots[i] = value; }];
      },
      useCallback: fn => fn, useId: () => "id", useRef: current => ({ current }),
      useLayoutEffect() {}, useEffect() {},
    },
    "next/navigation": { usePathname: () => pathname },
    "@clerk/nextjs": { useClerk: () => ({}), useUser: () => ({ isLoaded: true, isSignedIn: signedIn, user: signedIn ? { id: "maker" } : null }), Show: "show" },
    "@/lib/internalReturnUrl": returns,
    "@/lib/messageInboxNavigation": messages,
    "@/lib/workspaceNav": workspace,
    "@/components/MessageIconLink": { default: MessageIconLink },
    "next/link": { default: "header-link" },
    "@/components/SearchParamsListener": { default: "query-listener" },
  }).default;
  const collect = node => Array.isArray(node) ? node.flatMap(collect)
    : node?.props ? [node, ...collect(node.props.children), ...collect(node.props.fallback)] : [];
  function render() {
    cursor = 0;
    return collect(Header());
  }
  const initial = render();
  const changeQuery = initial.find(n => n.type === "query-listener").props.onChange;
  initial.find(n => n.props["aria-label"] === "Open menu").props.onClick();
  return {
    render,
    MessageIconLink,
    navigate(path, query) { pathname = path; changeQuery(query); },
  };
}

it("desktop and mobile sign-in links keep filters while dropping location and stale payment fields", async () => {
  const { render, navigate } = await headerFixture(false);
  navigate("/browse", "q=oak&lat=30&lng=-90&page=2&payment_intent_client_secret=private");
  const links = () => render().filter(n => n.props.href?.startsWith("/sign-in?"))
    .map(n => new URL(n.props.href, "https://thegrainline.com").searchParams.get("redirect_url"));
  assert.deepEqual(links(), ["/browse?q=oak&page=2", "/browse?q=oak&page=2"]);
  navigate("/checkout/success", "session_id=cs_a&session_ids=cs_b,cs_a&client_secret=private");
  const receipt = "/checkout/success?session_id=cs_a&session_ids=cs_b";
  assert.deepEqual(links(), [receipt, receipt]);
});

it("desktop and phone Messages links follow the current workspace and drop unrelated parameters", async () => {
  const { render, navigate, MessageIconLink } = await headerFixture(true);
  const workshop = "/messages?workspace=workshop";
  const account = "/messages?workspace=account";
  const thread = new URLSearchParams({ returnTo: workshop + "&tab=sent&q=buyer&before=1000", workspace: "account" });
  for (const [path, query, expected] of [
    ["/dashboard", "q=oak&workspace=account", workshop],
    ["/dashboard/sales/order", "page=3", workshop],
    ["/account/settings", "", account],
    ["/dashboard/orders/order", "workspace=workshop", account],
    ["/dashboard/notifications", "", account],
    ["/messages", "workspace=account&q=private&tab=archived", account],
    ["/messages/thread", thread.toString(), workshop],
    ["/messages/thread", "workspace=account", account],
    ["/messages/thread", "returnTo=https%3A%2F%2Fexample.org%2Fmessages&workspace=workshop", "/messages"],
    ["/messages", "workspace=staff", "/messages"],
    ["/dashboard/onboarding", "", "/messages"],
    ["/account/deleted", "", "/messages"],
    ["/browse", "workspace=workshop", "/messages"],
    ["/", "", "/messages"],
  ]) {
    navigate(path, query);
    const nodes = render();
    const icon = nodes.find(node => node.type === MessageIconLink);
    const mobile = nodes.find(node => node.type === "header-link" && Array.isArray(node.props.children)
      && node.props.children.includes("Messages"));
    assert.ok(icon && mobile, path);
    const desktop = MessageIconLink(icon.props);
    assert.equal(desktop.props["aria-label"], "Messages");
    assert.deepEqual([desktop.props.href, mobile.props.href], [expected, expected], path);
  }
});

it("the seller handbook sends makers directly to the dedicated Shop updates page", () => {
  const handbook = source("src/app/seller-handbook/page.tsx");
  assert.ok(handbook.includes('href="/dashboard/updates"'));
  assert.ok(!handbook.includes("Shop Updates in Shop Settings"));
});
