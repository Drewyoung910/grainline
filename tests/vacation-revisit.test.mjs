import assert from "node:assert/strict";
import test from "node:test";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import * as requestBody from "../src/lib/requestBody.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { loadWithStubs as load } from "./helpers/load-with-stubs.mjs";

const sanitize = load("src/lib/sanitize.ts", {
  "sanitize-html": { default: sanitizeHtml }, "./textNormalization.ts": load("src/lib/textNormalization.ts"),
});
const profanity = load("src/lib/profanity.ts", { "./sanitize.ts": sanitize });

// Run the actual form, handler and owner helpers. Each tab keeps its own
// state. All requests are local calls and both SQL operations are in memory.
function fixture(t) {
  let row = { sellerId: "shop", vacationMode: true, vacationReturnDate: new Date("2099-05-15T12:00:00Z"), vacationMessage: "Back in May" };
  const events = [], responses = [], admission = { success: true };
  let afterRead;
  const owner = load("src/lib/sellerProfileOwnerAccess.ts", {
    "@/lib/textLength": load("src/lib/textLength.ts"),
    "@/lib/dbUserContext": { withDbUserContext: async (actor, work, options) => work({
      async $queryRaw(sql, shop, mode, epoch, message) {
        assert.equal(actor, "actor");
        if (sql[0].includes("grainline_seller_owner_core")) {
          events.push(options?.serializableRetry ? "recheck" : "read");
          const vacationMode = row.vacationMode;
          afterRead?.();
          afterRead = undefined;
          return [{ sellerProfileId: "shop", displayName: "Oak", chargesEnabled: true, vacationMode, createdAtEpochMillis: 0n }];
        }
        assert.match(sql[0], /grainline_seller_owner_vacation_update/);
        assert.equal(shop, row.sellerId);
        events.push("write");
        row = { sellerId: shop, vacationMode: mode, vacationReturnDate: epoch === null ? null : new Date(Number(epoch)), vacationMessage: message };
        return [{ sellerProfileId: shop }];
      },
    }) },
  });
  const seller = load("src/lib/ensureSeller.ts", {
    "@/lib/userIdentityAccess": { userClerkGate: async (_client, id) => id === "clerk" && { id: "actor" } },
    "@/lib/sellerProfileOwnerAccess": owner,
  });
  const { POST } = load("src/app/api/seller/vacation/route.ts", {
    "next/server": { after: work => work() }, zod: { z },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => admission, rateLimitResponse: () => Response.json({ error: "Wait" }, { status: 429 }) },
    "@/lib/ensureSeller": seller, "@/lib/sellerProfileOwnerAccess": owner,
    "@/lib/privateResponse": { privateJson: (value, opts) => Response.json(value, opts), privateResponse: res => res },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/sellerStripePrivateAccess": { sellerStripeOwnerState: async () => { events.push("lookup"); return null; } },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: async () => events.push("expire") },
    "@/lib/searchCache": { revalidatePublicSellerVisibilityCaches: () => events.push("invalidate") },
    "@/lib/requestBody": requestBody,
    "@/lib/profanity": profanity, "@/lib/sanitize": sanitize,
  });
  const { window, fetch } = globalThis;
  t.after(() => Object.assign(globalThis, { window, fetch }));
  globalThis.window = { setTimeout() {} };
  globalThis.fetch = async (path, init) => {
    assert.equal(path, "/api/seller/vacation");
    const response = await POST(new Request("https://example.test" + path, init));
    responses.push(response.status);
    return response;
  };

  function tab() {
    const props = row, slots = [];
    let pending, cursor;
    const Form = load("src/app/dashboard/seller/VacationModeForm.tsx", {
      react: {
        useId: () => "id", useTransition: () => [false, work => { pending = work(); }],
        useState(initial) {
          const i = cursor++;
          if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
          return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
        },
      },
      "next/navigation": { useRouter: () => ({ refresh() {} }) }, "@/lib/sanitize": sanitize,
    }).default;
    function nodes(x) { return Array.isArray(x) ? x.flatMap(nodes) : x?.props ? [x, ...nodes(x.props.children)] : []; }
    function view() {
      cursor = 0;
      const tree = nodes(Form(props));
      const get = (key, value) => tree.find(n => n.props[key] === value)?.props;
      return { toggle: get("type", "checkbox"), message: tree.find(n => n.type === "textarea")?.props,
        warning: get("children", "Enable vacation mode"), save: get("children", "Save vacation settings"),
        status: get("role", "status"), error: get("role", "alert") };
    }
    assert.equal(view().toggle.checked, props.vacationMode);
    return {
      view,
      async save() {
        assert.ok(!view().save.disabled);
        await view().save.onClick();
        await pending;
        return responses.at(-1);
      },
      mode(checked) {
        view().toggle.onChange({ target: { checked } });
        if (checked) view().warning.onClick();
      },
      message(value) { view().message.onChange({ target: { value } }); },
    };
  }
  return { tab, events, admission, POST, row: () => row,
    reopenDuringRequest() { afterRead = () => { row = { ...row, vacationMode: false }; }; },
  };
}

test("an intervening reopen is checked inside the vacation write transaction", async t => {
  const f = fixture(t), editor = f.tab();
  editor.message("Delayed draft");
  f.reopenDuringRequest();
  assert.equal(await editor.save(), 409);
  assert.equal(f.row().vacationMode, false);
  assert.deepEqual(f.events, ["read", "recheck"]);
});

test("a stale message edit cannot pause a reopened shop or expire checkout sessions", async t => {
  const f = fixture(t), current = f.tab(), old = f.tab();
  current.mode(false);
  assert.equal(await current.save(), 200);
  const saved = f.row();
  assert.equal(saved.vacationMode, false);
  f.events.length = 0;
  old.message("Back on June 12");
  assert.equal(old.view().warning, undefined);
  const status = await old.save();
  assert.deepEqual(f.events, ["read"]);
  assert.equal(f.row(), saved);
  assert.equal(status, 409);
  assert.match(old.view().error.children, /reload/i);
  assert.equal(old.view().message.value, "Back on June 12");
});

test("repeated saves use the last confirmed mode and an older tab cannot reopen the shop", async t => {
  const f = fixture(t), current = f.tab();
  current.mode(false);
  assert.equal(await current.save(), 200);
  const old = f.tab();
  current.mode(true);
  current.message("Updated return date");
  assert.equal(await current.save(), 200);
  assert.equal(f.events.filter(e => e === "expire").length, 1);
  current.message("Back tomorrow");
  assert.equal(await current.save(), 200);
  const saved = f.row();
  assert.equal(saved.vacationMessage, "Back tomorrow");
  assert.equal(saved.vacationMode, true);
  f.events.length = 0;
  assert.equal(await old.save(), 409);
  assert.deepEqual(f.events, ["read"]);
  assert.equal(f.row(), saved);
});

test("a refused save keeps the last confirmed state for a corrected retry", async t => {
  const f = fixture(t), current = f.tab();
  current.mode(false);
  f.admission.success = false;
  assert.equal(await current.save(), 429);
  assert.deepEqual(f.events, []);
  f.admission.success = true;
  assert.equal(await current.save(), 200);
  assert.equal(f.row().vacationMode, false);
  assert.deepEqual(f.events, ["read", "recheck", "write", "invalidate"]);
});

test("an older form without a displayed mode must reload and invalid modes are refused", async t => {
  const f = fixture(t);
  for (const [expectedVacationMode, status] of [[undefined, 409], ["true", 400]]) {
    const res = await f.POST(new Request("https://example.test/api/seller/vacation", {
      method: "POST", headers: { "X-Setup-Shop": "shop" },
      body: JSON.stringify({ vacationMode: false, expectedVacationMode }),
    }));
    assert.equal(res.status, status);
    if (status === 409) assert.match((await res.json()).error, /reload/i);
  }
  assert.deepEqual(f.events, ["read", "read"]);
});
