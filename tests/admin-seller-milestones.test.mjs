import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as directory from "../src/lib/userStaffDirectoryState.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const flag = "ADMIN_SELLER_MILESTONES_ENABLED";
const example = {
  shop_started: "2025-04-10", listing_created: "2025-04-20",
  payment_recorded: "2025-05-02", marked_shipped: null, pickup_ready: "2025-05-04",
};

function fixture(t) {
  const previous = process.env[flag];
  t.after(() => {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  });
  process.env[flag] = "true";
  const calls = [];
  const state = { userId: "clerk-id", success: true, staff: { id: "local-id" }, rows: [example] };
  const { sellerMilestones } = loadWithStubs("src/app/admin/users/milestones.ts", {
    "@clerk/nextjs/server": { auth: async () => { calls.push("auth"); return state; } },
    "@/lib/ratelimit": {
      adminActionRatelimit: "admin",
      safeRateLimit: async (...args) => { calls.push(args); return state; },
    },
    "@/lib/adminPageAccess": {
      requireAdminPageAccess: async role => { calls.push(role); return state.staff; },
    },
    "@/lib/orderStaffReadDb": {
      getOrderStaffReadClient: () => ({
        $transaction: async (fn, options) => {
          calls.push(options);
          return fn({ $queryRaw: async (sql, ...args) => {
            calls.push([sql.join("?"), ...args]);
            if (state.fail) throw new Error("private query details");
            return state.rows;
          } });
        },
      }),
    },
  });
  return { read: sellerMilestones, calls, state };
}

test("disabled dates and malformed targets never make a lookup", async t => {
  const { read, calls } = fixture(t);
  for (const id of [null, {}, "", "x".repeat(192), "shop/1", "shop\0"]) assert.equal(await read(id), null);
  delete process.env[flag];
  assert.equal(await read("shop"), null);
  assert.deepEqual(calls, []);
});

test("direct requests check session, limit and admin PIN before querying", async t => {
  const { read, calls, state } = fixture(t);
  state.userId = null;
  assert.equal(await read("shop"), null);
  assert.deepEqual(calls.splice(0), ["auth"]);
  state.userId = "clerk-id";
  state.success = false;
  assert.equal(await read("shop"), null);
  assert.deepEqual(calls.splice(0), ["auth", ["admin", "clerk-id"]]);
  state.success = true;
  state.staff = null;
  assert.equal(await read("shop"), null);
  assert.deepEqual(calls, ["auth", ["admin", "clerk-id"], "ADMIN"]);
});

test("staff reads use the authenticated actor and return only UTC days", async t => {
  const { read, calls, state } = fixture(t);
  state.rows = [{ ...example, email: "never returned" }];
  assert.deepEqual(await read("seller", "forged-actor"), example);
  assert.deepEqual(calls[3], { maxWait: 1000, timeout: 2500 });
  assert.match(calls[4][0], /statement_timeout.*1500/);
  assert.deepEqual(calls[5].slice(1), ["local-id", "seller"]);
  for (const rows of [[], [example, example], ...["2025-04-09", "2025-02-30", "3000-01-01",
    "2025-04-11T00:00Z", undefined, 100].map(listing_created => [{ ...example, listing_created }])]) {
    state.rows = rows;
    assert.equal(await read("seller"), null);
  }
  state.fail = true;
  assert.equal(await read("seller"), null);
});

test("only eligible shop rows offer the lookup and changing sellers changes the row key", async t => {
  fixture(t);
  let selected = "first";
  const users = () => [selected, "banned", "buyer", "staff"].map(id => ({
    id, name: id, email: id + "@example.test", createdAt: new Date(),
    role: id === "staff" ? "EMPLOYEE" : "USER", banned: id === "banned",
    sellerDisplayName: id === "buyer" ? null : "Shop",
  }));
  const { default: page } = loadWithStubs("src/app/admin/users/page.tsx", {
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "admin" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/userStaffDirectoryState": directory,
    "@/lib/userStaffAccess": { userStaffDirectoryCount: () => 4, userStaffDirectoryPage: users },
    "./SellerMilestones": { SellerMilestones: ({ userId }) => "lookup-" + userId },
  });
  const view = () => page({ searchParams: Promise.resolve({}) });
  const first = await view();
  const html = renderToStaticMarkup(first);
  assert.deepEqual(html.match(/lookup-\w+/g), ["lookup-first"]);
  const keys = tree => !tree || typeof tree !== "object" ? [] :
    Array.isArray(tree) ? tree.flatMap(keys) :
      tree.type === "tr" && tree.key ? [tree.key] : keys(tree.props?.children);
  assert.ok(keys(first).includes("first"));
  selected = "second";
  const second = await view();
  assert.ok(keys(second).includes("second") && !keys(second).includes("first"));
  assert.deepEqual(renderToStaticMarkup(second).match(/lookup-\w+/g), ["lookup-second"]);
  delete process.env[flag];
  assert.doesNotMatch(renderToStaticMarkup(await view()), /lookup-/);
});

test("dates load only on demand, clear on close and fail without showing old data", async () => {
  let value, job, calls = 0;
  const { SellerMilestones } = loadWithStubs("src/app/admin/users/SellerMilestones.tsx", {
    react: {
      useId: () => "dates",
      useState: () => [value, next => { value = next; }],
      useTransition: () => [false, run => { job = run(); }],
    },
    "./milestones": { sellerMilestones: async id => {
      assert.equal(id, "first");
      if (++calls === 1) return example;
      throw new Error("private details");
    } },
  });
  const draw = () => SellerMilestones({ userId: "first" });
  const click = () => draw().props.children[0].props.onClick();
  assert.match(renderToStaticMarkup(draw()), /View shop dates/);
  assert.equal(calls, 0);
  click();
  await job;
  assert.match(renderToStaticMarkup(draw()), /Apr 20, 2025/);
  assert.match(renderToStaticMarkup(draw()), /No record/);
  click();
  assert.equal(value, undefined);
  click();
  await job;
  const failed = renderToStaticMarkup(draw());
  assert.match(failed, /Shop dates unavailable/);
  assert.doesNotMatch(failed, /private details|2025/);
  assert.equal(calls, 2);
});
