import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as nav from "../src/lib/workspaceNav.ts";

const maker = {
  personName: "Person A", shopName: "Shop A", avatarUrl: "/a.png", hasSeller: true,
  guildLabel: "Member A", counts: { ordersToShip: 50, ordersToShipCapped: true, messages: 7, notifications: 126 },
};

// Run the client effect after each render, including a switch between layouts.
function fixture() {
  const effects = [];
  const icons = loadWithStubs("src/components/icons/index.tsx");
  const Sidebar = loadWithStubs("src/components/WorkspaceSidebar.tsx", {
    react: { ...React, useEffect: effect => effects.push(effect) },
    "next/navigation": { usePathname: () => "/dashboard" },
    "next/link": { default: "a" },
    "@/components/icons": icons,
    "@/components/MediaImage": { default: ({ src }) => React.createElement("img", { src, alt: "" }) },
    "@/components/ScrollFadeRow": { default: ({ children }) => children },
    "@/lib/workspaceNav": nav,
  }).default;
  return (kind, identity) => {
    const html = renderToStaticMarkup(React.createElement(Sidebar, { kind, identity }));
    effects.splice(0).forEach(run => run());
    return html;
  };
}

test("neither a streaming fallback nor a failed identity lookup reuses a preceding viewer", () => {
  const render = fixture();
  assert.match(render("workshop", maker), /Shop A/);
  for (const absent of [undefined, null]) {
    const html = render("account", absent);
    assert.match(html, /Messages/);
    assert.doesNotMatch(html, /Person A|Shop A|a\.png|Member A|>7<|>99\+</);
  }
  const next = render("account", { personName: "Person B", hasSeller: false, counts: {} });
  assert.match(next, /Person B/);
  assert.doesNotMatch(next, /Person A|Shop A|a\.png/);
});

test("both sidebar layouts give counts a meaning and preserve lower bounds", () => {
  const render = fixture();
  const account = render("account", maker);
  const workshop = render("workshop", maker);
  for (const html of [account, workshop]) {
    assert.equal(html.match(/class="sr-only"> 7 unread</g)?.length, 2);
  }
  assert.equal(account.match(/>99\+</g)?.length, 2);
  assert.equal(account.match(/class="sr-only"> 126 unread</g)?.length, 2);
  assert.equal(workshop.match(/>50\+</g)?.length, 2);
  assert.equal(workshop.match(/class="sr-only"> at least 50 to fulfill</g)?.length, 2);
  assert.doesNotMatch(render("account", { ...maker, counts: { messages: 0 } }), /0 unread/);
});
