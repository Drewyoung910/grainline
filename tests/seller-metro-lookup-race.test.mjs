import assert from "node:assert/strict";
import test from "node:test";
import * as packages from "../src/lib/listingPackageInput.ts";
import * as settings from "../src/lib/sellerShopSettingsInput.ts";
import * as delivery from "../src/lib/sellerDeliveryReadiness.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const initial = { city: "Austin", state: "TX", lat: "30.23456781", lng: "-97.79432674" };
const mapped = { metroId: "major", cityMetroId: "local" };

function actionFor(tree) {
  if (Array.isArray(tree)) return tree.map(actionFor).find(Boolean);
  return tree?.props?.action ?? (tree?.props && actionFor(tree.props.children));
}

async function fixture({ wait = true, projection = row => [row] } = {}) {
  let shop = { sellerProfileId: "shop" };
  let lookups = 0;
  const events = [], errors = [];
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  // Exercise both real owner helpers. Each mocked transaction commits its
  // private copy only on success, as an interactive transaction would.
  async function transact(actor, fn) {
    assert.equal(actor, "owner");
    const draft = { ...shop };
    const steps = [];
    events.push(steps);
    const result = await fn({
      async $queryRaw(strings, ...args) {
        const sql = strings.join("?");
        if (sql.includes("grainline_seller_owner_shop_settings_update(")) {
          const [userId, id, city, state, lat, lng] = args;
          assert.equal(userId, actor);
          assert.equal(id, draft.sellerProfileId);
          Object.assign(draft, { city, state, lat, lng, allowLocalPickup: args[14] });
          steps.push("settings");
          return [{ id }];
        }
        assert.equal(args[0], draft.sellerProfileId);
        if (sql.includes("grainline_seller_owner_metro_assignment_update(")) {
          steps.push("assignment");
          draft.metroId = args[1];
          draft.cityMetroId = args[2];
          return [{ sellerProfileId: args[0] }];
        }
        assert.match(sql, /grainline_seller_owner_shop_settings_state\(/);
        steps.push("confirm");
        const { sellerProfileId, city, state, lat, lng } = draft;
        return projection({ sellerProfileId, city, state, lat, lng });
      },
    });
    steps.push("commit");
    shop = draft;
    return result;
  }
  const owner = loadWithStubs("src/lib/sellerOwnerPrivateAccess.ts");
  const seller = { id: "shop", userId: "owner" };
  const Page = loadWithStubs("src/app/dashboard/seller/page.tsx", {
    "@/lib/sellerDeliveryReadiness": delivery,
    "@clerk/nextjs/server": { auth: () => ({ userId: "synthetic" }) },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/ensureSeller": { ensureSeller: () => ({ seller }), existingSellerForEdit: (_, id) => id === seller.id ? seller : null },
    "@/lib/ensureUser": { ensureUser: () => ({ id: seller.userId }) },
    "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ draftCount: 0 }) },
    "@/lib/sellerShopSettingsInput": settings,
    "@/lib/sellerProfileText": loadWithStubs("src/lib/sellerProfileText.ts", { "./sanitize": { sanitizeText: value => value.trim() } }),
    "@/lib/listingPackageInput": packages,
    "@/lib/dbUserContext": { withDbUserContext: transact },
    "@/lib/sellerOwnerPrivateAccess": { ...owner, sellerOwnerShopSettingsState: () => ({}) },
    "@/lib/geo-metro": { findOrCreateMetro: async () => {
      if (lookups++ === 0 && wait) {
        started.resolve();
        return pending.promise;
      }
      return mapped;
    } },
    "@/lib/serverErrorLogger": { logServerError: err => errors.push(err) },
  }).default;
  const save = actionFor(await Page({ searchParams: Promise.resolve({ section: "shipping" }) }));
  return {
    async submit(place) {
      const data = new FormData();
      data.set("expectedSellerId", seller.id);
      data.set("allowLocalPickup", "on");
      for (const [key, value] of Object.entries(place)) data.set(key, value);
      assert.deepEqual(await save(null, data), { ok: true });
    },
    events, errors, current: () => shop, started: started.promise, finish: pending.resolve,
  };
}

for (const [kind, newer, late] of [
  ["clearing a saved pin", { ...initial, lat: "", lng: "" }, mapped],
  ["moving the pin", { ...initial, lng: "-97.5" }, { metroId: null, cityMetroId: null }],
  ["changing the displayed city", { ...initial, city: "Round Rock" }, { metroId: "old", cityMetroId: "old-local" }],
]) {
  test("a late metro lookup cannot undo " + kind, async () => {
    const f = await fixture();
    const earlier = f.submit(initial);
    await f.started;
    await f.submit(newer);
    const saved = { ...f.current() };
    assert.equal(saved.allowLocalPickup, true);
    assert.equal(saved.metroId, newer.lat ? mapped.metroId : null);
    assert.equal(saved.cityMetroId, newer.lat ? mapped.cityMetroId : null);
    f.finish(late);
    await earlier;
    assert.deepEqual(f.current(), saved);
    assert.deepEqual(f.events.at(-1), ["assignment", "confirm"], "verify after the write on the same uncommitted client");
  });
}

test("matching coordinates and locality commit and clearing stays atomic", async () => {
  const f = await fixture({ wait: false });
  await f.submit(initial);
  assert.equal(f.current().metroId, mapped.metroId);
  assert.equal(f.current().cityMetroId, mapped.cityMetroId);
  assert.equal(f.errors.length, 0);
  await f.submit({ ...initial, lat: "", lng: "" });
  assert.equal(f.current().metroId, null);
  assert.equal(f.current().cityMetroId, null);
  assert.deepEqual(f.events.at(-1), ["settings", "assignment", "commit"]);
  assert.equal(f.errors.length, 0);
});

test("missing, mismatched or duplicate evidence leaves the pin saved without a new assignment", async () => {
  for (const projection of [() => [], row => [{ ...row, sellerProfileId: "other" }], row => [row, row]]) {
    const f = await fixture({ wait: false, projection });
    await f.submit(initial);
    assert.equal(f.current().lat, Number(initial.lat));
    assert.equal(f.current().metroId, undefined);
    assert.equal(f.current().cityMetroId, undefined);
    assert.equal(f.errors.length, 1);
  }
});
