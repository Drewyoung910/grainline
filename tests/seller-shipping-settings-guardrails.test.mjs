import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as packageInput from "../src/lib/listingPackageInput.ts";
import * as addresses from "../src/lib/addressFields.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as textLength from "../src/lib/textLength.ts";
import { checkoutShippingOrigin } from "../src/lib/shippingQuoteState.ts";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import * as settingsInput from "../src/lib/sellerShopSettingsInput.ts";

const sellerSettings = readFileSync("src/app/dashboard/seller/page.tsx", "utf8");

describe("seller shipping settings guardrails", () => {
  it("bounds seller-entered shipping money before persistence", () => {
    assert.match(sellerSettings, /const MAX_SELLER_SHIPPING_MONEY_CENTS = 500_000/);
    assert.match(
      sellerSettings,
      /parseOptionalMoneyField\(\s*formData\.get\("shippingFlatRate"\),\s*"[^"]+",\s*MAX_SELLER_SHIPPING_MONEY_CENTS,\s*\)/s,
    );
    assert.match(
      sellerSettings,
      /parseOptionalMoneyField\(\s*formData\.get\("freeShippingOver"\),\s*"[^"]+",\s*MAX_SELLER_SHIPPING_MONEY_CENTS,\s*\)/s,
    );
    assert.doesNotMatch(
      sellerSettings,
      /const shippingFlatRateCents = parseMoneyInputToCents\(formData\.get\("shippingFlatRate"\)\);/,
    );
  });

  it("explains the deployed flat, free, calculated, and provider-fallback precedence", () => {
    assert.match(sellerSettings, /Use live calculated shipping instead of the flat rate/);
    assert.match(sellerSettings, /Without a flat rate, checkout can request live rates only with a ship-from address and packed measurements\./);
    assert.match(sellerSettings, /The free-shipping threshold applies only when a flat rate is configured\./);
    assert.match(sellerSettings, /used if the carrier quote provider is temporarily unavailable\./);
  });

  async function settingsForm(saved, params = {}, activeCount = 0) {
    const Preview = () => null;
    const writes = [];
    const row = saved === undefined ? { defaultPkgLengthCm: 31.1, defaultPkgWidthCm: 94.3, defaultPkgHeightCm: 0.3, defaultPkgWeightGrams: 5557 } : saved;
    const owner = loadWithStubs("src/lib/ensureSeller.ts", {
      "@/lib/userIdentityAccess": { userClerkGate: (_, clerk) => clerk === "clerk" ? { id: "maker" } : null },
      "@/lib/sellerProfileOwnerAccess": {
        sellerOwnerCore: (id) => id === "maker" ? { sellerProfileId: "shop" } : null,
        sellerOwnerBootstrap: () => assert.fail("a save must not create a shop"),
      },
    });
    const page = loadWithStubs("src/app/dashboard/seller/page.tsx", {
      "@clerk/nextjs/server": { auth: () => ({ userId: "clerk" }) },
      "@/lib/ensureSeller": { ...owner, ensureSeller: () => ({ seller: { id: "shop", userId: "maker" } }) },
      "@/lib/ensureUser": { ensureUser: () => ({ id: "maker" }) },
      "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ draftCount: 0, activeCount }) },
      "@/components/ShippingRemovalNotice": { default: Preview },
      "@/lib/listingPackageInput": packageInput,
      "@/lib/addressFields": addresses,
      "@/lib/textLength": textLength,
      "@/lib/sanitize": sanitize,
      "@/lib/sellerProfileText": loadWithStubs("src/lib/sellerProfileText.ts", { "./sanitize": sanitize }),
      "@/lib/sellerShopSettingsInput": settingsInput,
      "@/lib/sellerDeliveryReadiness": delivery,
      "@/lib/dbUserContext": { withDbUserContext: (actor, fn) => fn({ actor }) },
      "@/lib/sellerOwnerPrivateAccess": {
        sellerOwnerShopSettingsState: () => row,
        updateSellerOwnerShopSettings: (tx, data) => writes.push({ ...data, actor: tx.actor }),
        updateSellerOwnerMetroAssignment: () => undefined,
      },
      "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    }).default;
    const tree = await page({ searchParams: Promise.resolve({ section: "shipping", ...params }) });
    const inputs = new Map();
    const notices = [], rendered = [];
    let action, expectedSellerId, preview = false;
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      rendered.push(node.props);
      if (node.type === Preview) preview = true;
      if (node.props.name === "expectedSellerId") expectedSellerId = node.props.value;
      if (node.props.role === "status") notices.push(node.props.children);
      if (node.props.action) action = node.props.action;
      if (node.props.name?.startsWith("defaultPkg")) inputs.set(node.props.name, node.props);
      visit(node.props.children);
    }
    visit(tree);
    return { action, expectedSellerId, inputs, row, writes, notices, rendered, preview };
  }

  it("shipping settings guide makers back to the original listing tab only after saving there", async () => {
    const f = await settingsForm({ shipFromCity: null }, { from: "listing" });
    const heading = f.rendered.find(p => p.id === "ship-from");
    assert.equal(heading?.children, "Ship from address");
    const form = f.rendered.find(p => p.action);
    assert.equal(form.warnOnUnsavedChanges, true);
    assert.equal(form.preserveOnError, true);
    assert.match(form.successToast, /saved.*listing tab/i);
    assert.ok(f.rendered.some(p => typeof p.children === "string" && /listing edits.*before refreshing/i.test(p.children)));
    assert.equal(f.rendered.some(p => p.name === "from"), false);
    const tabs = f.rendered.find(p => p.label === "Shop settings section").options;
    assert.equal(tabs.length, 3);
    for (const tab of tabs) assert.equal(tab.href, `/dashboard/seller?section=${tab.value}&from=listing`);
    const data = new FormData();
    for (const [name, value] of Object.entries({
      expectedSellerId: f.expectedSellerId, useCalculatedShipping: "on", shipFromLine1: "5 Mill Street",
      shipFromCity: "Austin", shipFromState: "TX", shipFromPostal: "78701", shipFromCountry: "US",
    })) data.set(name, value);
    data.set("shippingFlatRate", "invalid");
    assert.equal((await f.action(null, data)).ok, false);
    assert.equal(f.writes.length, 0);
    data.delete("shippingFlatRate");
    assert.deepEqual(await f.action(null, data), { ok: true });
    assert.equal(f.writes.length, 1);
    assert.ok(checkoutShippingOrigin(f.writes[0]));
    assert.equal(f.writes[0].shippingFlatRateCents, null);
    assert.equal(f.writes[0].allowLocalPickup, false);
    assert.deepEqual((await settingsForm(f.writes[0], { from: "listing" })).notices, []);
  });

  it("ordinary settings and ambiguous origins never claim a listing tab is open", async () => {
    for (const from of [undefined, "setup", "listing?next=/elsewhere", ["listing", "setup"]]) {
      const f = await settingsForm({}, { from });
      assert.equal(f.rendered.find(p => p.action).successToast, undefined);
      assert.equal(f.rendered.some(p => typeof p.children === "string" && /listing tab/i.test(p.children)), false);
    }
  });

  it("previews losing delivery only for active listings with an existing option", async () => {
    for (const saved of [{ allowLocalPickup: true }, { shippingFlatRateCents: 0 },
      { shipFromLine1: "1 Mill", shipFromCity: "Austin", shipFromState: "TX", shipFromPostal: "78701" }]) {
      const form = await settingsForm(saved, {}, 1);
      assert.equal(form.preview, true);
      assert.deepEqual(form.writes, []);
      assert.deepEqual(form.notices, []);
      assert.equal((await settingsForm(saved)).preview, false);
    }
    assert.equal((await settingsForm({}, {}, 2)).preview, false);
    assert.equal((await settingsForm(null, {}, 2)).preview, false);
  });

  it("checks the current draft and restored fields without submitting or inferring a rate", async () => {
    const doc = new EventTarget();
    const form = Object.assign(new EventTarget(), { ownerDocument: doc });
    const values = {
      allowLocalPickup: { checked: true }, shippingFlatRate: { value: "" },
      shipFromLine1: { value: "1 Mill" }, shipFromState: { value: "TX" }, shipFromCity: { value: " " },
      shipFromPostal: { value: "78701" }, shipFromCountry: { value: "US" },
    };
    form.querySelector = selector => values[selector.split('"')[1]];
    const settled = () => new Promise(resolve => setTimeout(resolve, 0));
    let warn, cleanup;
    const Notice = loadWithStubs("src/components/ShippingRemovalNotice.tsx", {
      "@/lib/shippingQuoteState": { checkoutShippingOrigin },
      react: {
        useRef: () => ({ current: { closest: () => form } }),
        useState: initial => initial === false ? [warn, value => { warn = value; }] : [null, () => {}],
        useEffect: mount => { cleanup = mount(); },
      },
    }).default;
    Notice();
    assert.equal(warn, false);
    values.allowLocalPickup.checked = false;
    form.dispatchEvent(new Event("change"));
    await settled();
    assert.equal(warn, true);
    for (const rate of ["0", "9.50", ""]) {
      values.shippingFlatRate.value = rate;
      form.dispatchEvent(new Event("input"));
      await settled();
      assert.equal(warn, rate === "");
    }
    // A reset can leave the controlled select unselected until the city edit commits.
    values.shipFromState.value = "";
    values.shipFromCity.value = "Austin";
    form.dispatchEvent(new Event("input"));
    values.shipFromState.value = "TX";
    await settled();
    assert.equal(warn, false);
    values.shipFromState.value = "";
    doc.dispatchEvent(new Event("actionform:error"));
    assert.equal(warn, true);
    form.dispatchEvent(new Event("reset"));
    values.allowLocalPickup.checked = true;
    await settled();
    assert.equal(warn, false);
    values.allowLocalPickup.checked = false;
    doc.dispatchEvent(new Event("actionform:ok"));
    assert.equal(warn, true);
    values.allowLocalPickup.checked = true;
    form.dispatchEvent(new Event("input"));
    cleanup();
    await settled();
    assert.equal(warn, true);
  });

  it("warns after the last pickup or flat rate is removed without blocking the save", async () => {
    for (const saved of [{ allowLocalPickup: true }, { shippingFlatRateCents: 0 }]) {
      const form = await settingsForm(saved);
      assert.deepEqual(form.notices, []);
      const data = new FormData();
      data.set("expectedSellerId", form.expectedSellerId);
      data.set("freeShippingOver", "20");
      assert.deepEqual(await form.action(null, data), { ok: true });
      assert.equal(form.writes.length, 1);
      const refreshed = await settingsForm(form.writes[0]);
      assert.equal(refreshed.notices.length, 1);
      assert.match(refreshed.notices[0], /saved settings.*no delivery option.*local pickup.*flat rate.*ship-from address.*packed measurements/i);
    }
  });

  it("keeps the missing origin clear when all four package defaults are already saved", async () => {
    const saved = { defaultPkgLengthCm: 40, defaultPkgWidthCm: 25, defaultPkgHeightCm: 10, defaultPkgWeightGrams: 500,
      useCalculatedShipping: true, shipFromCity: null, freeShippingOverCents: 1 };
    const page = await settingsForm(saved);
    assert.equal(page.notices.length, 1);
    assert.match(page.notices[0], /complete your ship-from address/i);
    assert.doesNotMatch(page.notices[0], /and packed measurements/);
    assert.equal(page.rendered.find(p => p.id === "ship-from").tabIndex, -1);
    const missing = await settingsForm({ ...saved, defaultPkgHeightCm: 1001 });
    assert.match(missing.notices[0], /ship-from address and packed measurements/);
  });

  it("keeps valid shipping methods and unavailable settings free of missing-option warnings", async () => {
    for (const row of [
      null, { allowLocalPickup: true }, { shippingFlatRateCents: 0 },
      { shippingFlatRateCents: 700, useCalculatedShipping: true },
      { shipFromLine1: "1 Mill St", shipFromCity: "Austin", shipFromState: "TX", shipFromPostal: "78701", shipFromCountry: null },
    ]) {
      assert.deepEqual((await settingsForm(row)).notices, []);
    }
  });

  it("the public shop location can retain a state outside the setup choices", async () => {
    const { action, expectedSellerId, writes } = await settingsForm();
    const form = new FormData();
    form.set("expectedSellerId", expectedSellerId);
    form.set("state", "N.Y.");
    form.set("shipFromState", "NY");
    assert.deepEqual(await action(null, form), { ok: true });
    assert.equal(writes[0].state, "N.Y.");
    assert.equal(writes[0].shipFromState, "NY");
  });

  for (const [field, limit] of [["city", 100], ["state", 50]]) {
    it(`shop settings keep full code points and refuse to cut the public ${field}`, async () => {
      const { action, expectedSellerId, writes } = await settingsForm();
      const form = new FormData();
      form.set("expectedSellerId", expectedSellerId);
      const exact = "A".repeat(limit - 1) + "🪵";
      form.set(field, exact);
      assert.deepEqual(await action(null, form), { ok: true });
      assert.equal(writes[0][field], exact);
      form.set(field, "½" + "y".repeat(limit - 1));
      const result = await action(null, form);
      assert.equal(result.ok, false);
      assert.match(result.error, new RegExp(field, "i"));
      assert.equal(writes.length, 1);
    });
  }

  it("refuses a ship-from address that would lose its unit number when normalized", async () => {
    const { action, expectedSellerId, writes } = await settingsForm();
    const form = new FormData();
    form.set("expectedSellerId", expectedSellerId);
    form.set("shipFromCity", "Austin");
    form.set("shipFromState", "TX");
    form.set("shipFromPostal", "78701");
    form.set("shipFromCountry", "US");
    const street = "10½ Main Street " + "North ".repeat(29) + "Suite 2301";
    assert.equal(street.length, 200);
    const corrected = street.replace("North ", "");
    form.set("shipFromLine1", street);
    const result = await action(null, form);
    assert.deepEqual(writes.map(row => checkoutShippingOrigin(row)?.line1.slice(-10)), []);
    assert.equal(result.ok, false);
    assert.match(result.error, /address line 1.*200/i);
    form.set("shipFromLine1", corrected);
    assert.deepEqual(await action(null, form), { ok: true });
    assert.equal(checkoutShippingOrigin(writes[0]).line1, corrected.normalize("NFKC"));
  });

  it("checks sender, unit, city and postal bounds before any shop write", async () => {
    const { action, expectedSellerId, writes } = await settingsForm();
    for (const [field, size] of [["shipFromName", 100], ["shipFromLine2", 200], ["shipFromCity", 100], ["shipFromState", 50], ["shipFromPostal", 20]]) {
      for (const value of ["x".repeat(size + 1), "½" + "x".repeat(size - 1)]) {
        const form = new FormData();
        form.set("expectedSellerId", expectedSellerId);
        form.set(field, value);
        const result = await action(null, form);
        assert.equal(result.ok, false, field);
        assert.ok(result.error.includes(String(size)));
      }
    }
    assert.deepEqual(writes, []);
  });

  it("accepts exact limits and intentional clears in the shipping form", async () => {
    const { action, expectedSellerId, writes } = await settingsForm();
    const form = new FormData();
    form.set("expectedSellerId", expectedSellerId);
    const fields = { shipFromName: 100, shipFromLine1: 200, shipFromLine2: 200, shipFromCity: 100, shipFromPostal: 20 };
    for (const [key, size] of Object.entries(fields)) form.set(key, "x".repeat(size));
    form.set("shipFromName", "🪵" + "x".repeat(fields.shipFromName - 1));
    assert.deepEqual(await action(null, form), { ok: true });
    for (const key of Object.keys(fields)) {
      assert.equal(writes[0][key], form.get(key));
      form.set(key, " ");
    }
    assert.deepEqual(await action(null, form), { ok: true });
    for (const key of Object.keys(fields)) assert.equal(writes[1][key], null);
  });

  it("keeps package defaults through a real shop form render and save, and rejects invalid edits before writing", async () => {
    const { action, expectedSellerId, inputs, row, writes } = await settingsForm();
    const form = new FormData();
    assert.equal(inputs.size, 4);
    assert.equal(expectedSellerId, "shop");
    form.set("expectedSellerId", "previous-shop");
    const stale = await action(null, form);
    assert.equal(stale.ok, false);
    assert.match(stale.error, /shop changed/i);
    assert.equal(writes.length, 0);
    form.set("expectedSellerId", expectedSellerId);
    for (const [key, props] of inputs) {
      assert.equal(props.min, 0.002);
      assert.equal(props.max, key === "defaultPkgWeightLb" ? 500 : 240);
      form.set(key, String(props.defaultValue));
    }
    assert.deepEqual(await action(null, form), { ok: true });
    assert.equal(writes[0].actor, "maker");
    for (const [key, metric] of Object.entries(row)) assert.equal(writes[0][key], metric, key);
    for (const [key, props] of inputs) {
      for (const invalid of ["-1", "0", "0.001", "+1", "1e2", "5lb", String(props.max + 1)]) {
        form.set(key, invalid);
        assert.equal((await action(null, form)).ok, false, key + invalid);
      }
      form.set(key, "");
    }
    assert.equal(writes.length, 1);
    form.set("defaultPkgWeightLb", ".5");
    assert.deepEqual(await action(null, form), { ok: true });
    assert.equal(writes[1].defaultPkgWeightGrams, 227);
    assert.equal(writes[1].defaultPkgLengthCm, null);
  });
});
