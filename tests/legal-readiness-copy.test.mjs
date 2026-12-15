import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("public legal copy does not make the disproven prelaunch claims", async () => {
  const [terms, privacy, handbook, trust] = await Promise.all([
    read("src/app/terms/page.tsx"),
    read("src/app/privacy/page.tsx"),
    read("src/app/seller-handbook/page.tsx"),
    read("src/app/help/trust-and-safety/page.tsx"),
  ]);

  assert.doesNotMatch(trust, /registered a DMCA designated agent/i);
  assert.doesNotMatch(terms, /\$600 or more in annual payments/i);
  assert.doesNotMatch(handbook, /Stripe issues you a 1099-K/i);
  assert.doesNotMatch(privacy, /California requires[^.]*72 hours/i);
  assert.doesNotMatch(privacy, /Sentry receives\s+anonymized technical information/i);
  assert.doesNotMatch(privacy, /Upstash receives\s+anonymized request identifiers/i);
  assert.doesNotMatch(privacy, /we collect your name, email address, and password/i);
  assert.doesNotMatch(privacy, /covered by Standard Contractual Clauses/i);
  assert.doesNotMatch(privacy, /consent to the transfer and\s+processing of your data/i);
  assert.doesNotMatch(terms, /Makers may issue full or partial refunds[^.]*seller dashboard/i);
});

test("age and clickwrap copy match the account gate", async () => {
  const [terms, privacy, acceptance] = await Promise.all([
    read("src/app/terms/page.tsx"),
    read("src/app/privacy/page.tsx"),
    read("src/app/accept-terms/AcceptTermsForm.tsx"),
  ]);

  assert.match(terms, /at least 18 years of age to create an account/);
  assert.match(privacy, /not intended for anyone under 18 years of age/);
  assert.doesNotMatch(terms, /between 13 and 17 years of age/);
  assert.match(acceptance, /binding individual arbitration/);
  assert.match(acceptance, /class-action waiver/);
  assert.match(acceptance, /opt-out procedure/);
});

test("tax and refund copy stays conditional on actual authority", async () => {
  const [terms, handbook] = await Promise.all([
    read("src/app/terms/page.tsx"),
    read("src/app/seller-handbook/page.tsx"),
  ]);

  assert.match(terms, /legally required and operationally registered/);
  assert.match(terms, /when Grainline is the responsible filer/);
  assert.match(handbook, /legally required and registered/);
  assert.match(handbook, /responsible filer under applicable law/);
  assert.match(terms, /Partial refunds require Grainline staff review/);
});

test("the legal release blocker remains explicit until a new package ships", async () => {
  const [terms, privacy, version, readiness] = await Promise.all([
    read("src/app/terms/page.tsx"),
    read("src/app/privacy/page.tsx"),
    read("src/lib/termsAcceptance.ts"),
    read("docs/prelaunch-legal-readiness-20261202.md"),
  ]);

  assert.match(terms, /Last Updated: December 2, 2026/);
  assert.match(privacy, /Last Updated: December 15, 2026/);
  assert.match(version, /CURRENT_TERMS_VERSION = "2026-06-14"/);
  assert.match(readiness, /Accepted legal version does not identify the displayed text/);
  assert.match(readiness, /Do not change\s+only the TypeScript constant/);
});

test("the draft describes device storage, map links and automated Guild decisions", async () => {
  const privacy = (await read("src/app/privacy/page.tsx")).replace(/\s+/g, " ");
  for (const statement of ["local storage for the guest cart", "session storage we keep cart gift notes and wrapping choices",
    "signed-in account ID or a guest marker", "does not save your shipping address",
    "center coordinates", "browser history", "24-hour expiration", "30-day expiration",
    "signed-in account ID in local storage", "Appeal a decision", 'href="/legal/data-request"',
    "Automated checks can remove badges", "730 days", "new Grainline accounts by week, excluding staff and deleted accounts",
    "order deadlines with the times orders were marked shipped or ready for pickup", "GPC does not currently switch off"]) {
    assert.ok(privacy.includes(statement), statement);
  }
  assert.doesNotMatch(privacy, /all badge approval and revocation decisions include human review|shopping cart cookies|These cookies are optional|no personal information\./);
});
