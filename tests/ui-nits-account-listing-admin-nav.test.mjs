import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import ts from "typescript";
import * as orderNumberModule from "../src/lib/orderNumber.ts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// Guards for the #1263, #1250 and #1296 UI nits: the notification bell's
// unread label, duplicated account/following/settings copy, feed shop-update
// wrapping, the single "Listing type" label, and admin nav current-page state.

function source(path) {
  return readFileSync(path, "utf8");
}

// Transpiles one TS/TSX module to CommonJS and evaluates it with mapped
// imports, so client components render without Next.js or a bundler.
function loadModule(path, modules = {}) {
  const output = ts.transpileModule(source(path), {
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const loaded = { exports: {} };
  const requireMapped = (name) => {
    if (name === "react") return React;
    if (name === "@/lib/orderNumber") return orderNumberModule;
    if (!(name in modules)) throw new Error(`unmapped import ${name} in ${path}`);
    return modules[name];
  };
  // Classic JSX needs React in scope for files that never import it.
  const params = /from "react"/.test(source(path)) ? [] : ["React"];
  new Function(...params, "require", "module", "exports", output)(
    ...(params.length > 0 ? [React] : []),
    requireMapped,
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const Link = ({ href, className, children, ...rest }) =>
  React.createElement("a", { href, className, "aria-current": rest["aria-current"] }, children);
const ScrollFadeRow = ({ className, children }) =>
  React.createElement("div", { className }, children);
const icons = new Proxy({}, {
  get: (_target, key) => (key === "__esModule" ? undefined : () => null),
});

let currentPath = "/";
const navigation = { usePathname: () => currentPath };
const queueBadge = loadModule("src/components/AdminQueueBadge.tsx").default;

function adminModules() {
  return {
    "@/components/AdminQueueBadge": { __esModule: true, default: queueBadge },
    "next/link": { __esModule: true, default: Link },
    "next/navigation": navigation,
    "@/components/icons": icons,
    "@/components/PhoneHeaderBar": { __esModule: true, default: ({ className, children }) => React.createElement("div", { className }, children) },
    "@/components/ScrollFadeRow": { __esModule: true, default: ScrollFadeRow },
    "@/lib/adminNavState": loadModule("src/lib/adminNavState.ts"),
  };
}

function currentLinks(markup) {
  return [...markup.matchAll(/<a href="([^"]+)"[^>]*aria-current="page"/g)].map((match) => match[1]);
}

describe("admin navigation current-page state (#1296)", () => {
  const counts = {
    staffRole: "ADMIN",
    openCaseCount: 0,
    reviewNeededOrderCount: 0,
    pendingVerificationCount: 0,
    pendingCommentCount: 0,
    pendingReviewCount: 0,
    openSupportRequestCount: 0,
    openReportCount: 0,
  };

  it("distinguishes unavailable counts from empty queues without hiding staff work", async () => {
    const mobile = loadModule("src/components/AdminMobileNav.tsx", adminModules()).default;
    let support = 0;
    let cases = 2;
    let orders = { totalCount: 104 };
    let verified = true;
    const layout = loadWithStubs("src/app/admin/layout.tsx", {
      "@clerk/nextjs/server": { auth: async () => ({ userId: "staff", sessionId: "session" }) },
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => { throw Error("redirect"); } },
      "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "actor", role: "EMPLOYEE" }) },
      "@/lib/adminPin": { verifyAdminPinCookieValue: async () => verified },
      "@/components/AdminQueueBadge": { default: queueBadge },
      "@/components/AdminSidebarLink": { default: Link },
      "@/components/AdminMobileNav": { default: mobile },
      "@/components/icons": icons,
      "@/lib/db": { prisma: { blogComment: { count: async () => 0 } } },
      "@/lib/adminQueueCounts": {
        getStaffActiveCaseCountForRequest: async () => cases,
        reviewNeededForRequest: async () => orders,
        openSupportForRequest: async () => {
          if (support === null) throw Error("internal fault");
          return support;
        },
      },
      "@/lib/makerVerificationAccess": { makerVerificationStaffPendingCount: async () => 0 },
      "@/lib/sellerGuildStaffPrivateAccess": { sellerGuildStaffMasterPendingCount: async () => 0 },
      "@/lib/userReportAccess": { userReportStaffOpenCount: async () => 0 },
      "@/lib/sellerProfileStaffAccess": { sellerProfileStaffListingReviewQueue: async () => ({ totalPending: 0 }) },
    }).default;
    const show = async () => renderToStaticMarkup(await layout({ children: "Queue content" }));

    const empty = await show();
    assert.doesNotMatch(empty, /Count unavailable/);
    assert.equal(empty.match(/99\+/g)?.length, 2);

    support = null;
    const failed = await show();
    const links = [...failed.matchAll(/href="\/admin\/support"[^>]*>(.*?)<\/a>/g)];
    assert.equal(links.length, 2);
    for (const [, link] of links) assert.match(link, /Count unavailable/);
    assert.match(failed, /Queue content/);
    assert.doesNotMatch(failed, /internal fault|href="\/admin\/metrics"/);

    support = 8;
    assert.doesNotMatch(await show(), /Count unavailable/);
    cases = null;
    await assert.rejects(show, /redirect/);
    cases = 1;
    orders = null;
    await assert.rejects(show, /redirect/);
    verified = false;
    assert.doesNotMatch(await show(), /Queue content|Count unavailable/);
  });

  it("marks only the exact section current in the mobile tab strip", () => {
    const AdminMobileNav = loadModule("src/components/AdminMobileNav.tsx", adminModules()).default;
    const cases = [
      ["/admin/reviews", ["/admin/reviews"]],
      ["/admin/review", ["/admin/review"]],
      ["/admin/review/listing_1", ["/admin/review"]],
      ["/admin/orders/order_1", ["/admin/orders"]],
      ["/admin/reviewsx", []],
    ];
    for (const [path, expected] of cases) {
      currentPath = path;
      const markup = renderToStaticMarkup(React.createElement(AdminMobileNav, counts));
      assert.deepEqual(currentLinks(markup), expected, path);
    }
  });

  it("hides ADMIN-only destinations from employee mobile navigation", () => {
    const AdminMobileNav = loadModule("src/components/AdminMobileNav.tsx", adminModules()).default;
    const adminMarkup = renderToStaticMarkup(React.createElement(AdminMobileNav, counts));
    const employeeMarkup = renderToStaticMarkup(
      React.createElement(AdminMobileNav, { ...counts, staffRole: "EMPLOYEE" }),
    );

    assert.match(adminMarkup, /href="\/admin\/users"/);
    assert.match(adminMarkup, /href="\/admin\/audit"/);
    assert.doesNotMatch(employeeMarkup, /href="\/admin\/users"/);
    assert.doesNotMatch(employeeMarkup, /href="\/admin\/audit"/);

    const layout = source("src/app/admin/layout.tsx");
    assert.match(layout, /\{user\.role === "ADMIN" && \([\s\S]*?href="\/admin\/users"[\s\S]*?href="\/admin\/audit"/);
    assert.match(layout, /staffRole=\{user\.role\}/);
  });

  it("highlights the desktop sidebar's current section with the same rule", () => {
    const AdminSidebarLink = loadModule("src/components/AdminSidebarLink.tsx", adminModules()).default;
    const render = (path, href) => {
      currentPath = path;
      return renderToStaticMarkup(
        React.createElement(AdminSidebarLink, { href, className: "flex text-sm" }, "Section"),
      );
    };
    assert.match(render("/admin/reviews", "/admin/reviews"), /aria-current="page"/);
    assert.match(render("/admin/reviews", "/admin/reviews"), /bg-\[#2C1F1A\] text-white/);
    assert.doesNotMatch(render("/admin/reviews", "/admin/review"), /aria-current/);
    assert.match(render("/admin/reviews", "/admin/review"), /text-neutral-700 hover:bg-neutral-100/);

    // Every desktop sidebar entry goes through the client link; counts stay
    // computed in the server layout.
    const layout = source("src/app/admin/layout.tsx");
    assert.doesNotMatch(layout, /<Link\b/);
    const sidebarHrefs = [...layout.matchAll(/<AdminSidebarLink\s+href="([^"]+)"/g)].map((m) => m[1]);
    const mobileHrefs = [...source("src/components/AdminMobileNav.tsx").matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(
      sidebarHrefs,
      mobileHrefs,
      "desktop and mobile admin navigation must keep the same task order",
    );
    assert.match(layout, /<AdminQueueBadge count=\{reviewNeededOrderCount\} cap/);

    const mobileNav = source("src/components/AdminMobileNav.tsx");
    assert.match(mobileNav, /scrollRef=\{rowRef\}/);
    assert.match(mobileNav, /querySelector<HTMLElement>\('\[aria-current="page"\]'\)/);
    assert.match(mobileNav, /<PhoneHeaderBar className="relative z-40 shrink-0">\s*<nav/);
    assert.doesNotMatch(mobileNav, /sticky/);
    assert.match(layout, /under-site-header md:sticky/);
    assert.match(layout, /md:max-h-\[calc\(100dvh-var\(--site-header-offset\)\)\]/);
    assert.match(layout, /className="min-w-0 flex-1 overflow-auto p-4 md:p-8"/);
  });
});

describe("listing type card labels (#1250)", () => {
  it("renders one Listing type label with Category visible and labelled", () => {
    const fieldModules = {
      "@/lib/categories": loadModule("src/lib/categories.ts"),
      "@/lib/stockMutationState": loadModule("src/lib/stockMutationState.ts"),
      "@/lib/listingFulfillmentDays": loadModule("src/lib/listingFulfillmentDays.ts"),
      "@/lib/formDraftChange": loadModule("src/lib/formDraftChange.ts"),
    };
    const ListingTypeFields = loadModule("src/components/ListingTypeFields.tsx", fieldModules);
    const Section = loadModule("src/components/ListingTypeVariantSection.tsx", {
      "@/components/ListingTypeFields": ListingTypeFields,
      "@/components/VariantEditor": { __esModule: true, default: () => null },
    }).default;
    const markup = renderToStaticMarkup(React.createElement(Section));

    assert.equal(markup.match(/>Listing type</g)?.length ?? 0, 1);
    const categoryLabel = markup.match(/<label for="([^"]+)"[^>]*>Category<\/label>/);
    assert.ok(categoryLabel, "Category label is rendered and associated");
    assert.match(markup, new RegExp(`<select id="${categoryLabel[1]}" name="category"`));
    assert.ok(markup.indexOf(">Category<") < markup.indexOf(">Listing type<"));
    assert.match(markup, /name="listingType" value="MADE_TO_ORDER"/);
  });
});

describe("account and notification copy shown once (#1263)", () => {
  it("names unread notifications for screen readers on every page", () => {
    const bell = source("src/components/NotificationBell.tsx");
    assert.match(bell, /\{!n\.read && <span className="sr-only">Unread: <\/span>\}/);
    assert.doesNotMatch(bell, /overlay && !n\.read && <span className="sr-only">/);
  });

  it("shows the follower count once per followed maker", () => {
    const following = source("src/app/account/following/page.tsx");
    assert.match(following, /initialCount=\{s\.followerCount\}/);
    assert.equal(following.match(/s\.followerCount/g)?.length ?? 0, 1);
  });

  it("shows the account email once on My Account", () => {
    const account = source("src/app/account/page.tsx");
    assert.equal(account.match(/\{me\.email\}/g)?.length ?? 0, 1);
    assert.match(account, /<p className="[^"]*\bbreak-all\b[^"]*">\{me\.email\}<\/p>/);
  });

  it("says once per settings page that required email is always attempted", () => {
    for (const path of ["src/app/account/settings/page.tsx", "src/app/dashboard/seller/page.tsx"]) {
      assert.equal(source(path).match(/always try to send/g)?.length ?? 0, 1, path);
    }
  });

  it("keeps shop-update line breaks and wraps long URLs in the feed", () => {
    const feed = source("src/app/account/feed/FeedClient.tsx");
    const message = feed.match(/<p className="([^"]*)">\{item\.message\}<\/p>/);
    assert.ok(message, "broadcast message paragraph is present");
    assert.match(message[1], /\bwhitespace-pre-line\b/);
    assert.match(message[1], /\b(break-words|wrap-anywhere|wrap-break-word)\b/);
  });
});
