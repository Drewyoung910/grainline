import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as support from "../src/lib/supportRequest.ts";
import * as state from "../src/lib/supportRequestState.ts";

const id = "11111111-1111-4111-8111-1111feed1234";
const ticket = { id, kind: "SUPPORT", status: "CLOSED", topic: "order", opened: "2026-09-06" };

async function fixture({ role = "EMPLOYEE", rows = [{ ticket }], limited = false } = {}) {
  const calls = [];
  const session = { userId: "clerk", role, pin: true, id: "staff" };
  const auth = { auth: () => session };
  const navigation = { redirect: (path) => { throw Object.assign(Error("redirect"), { path }); } };
  const gate = loadWithStubs("src/lib/adminPageAccess.ts", {
    "@clerk/nextjs/server": auth, "next/navigation": navigation,
    "next/headers": { cookies: () => ({ get: () => ({ value: "pin" }) }) },
    "@/lib/adminPin": { verifyAdminPinCookieValue: () => session.pin },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: session.id, role: session.role }) },
  });
  const lookup = loadWithStubs("src/lib/supportTicketLookup.ts", {
    "@/lib/supportRequest": support,
    "@/lib/supportRequestState": state,
    "@/lib/dbUserContext": { withDbUserContext: (actor, run) => run({
      $queryRaw: async (sql, ...values) => {
        calls.push([actor, sql.join("?").trim(), ...values]);
        if (rows instanceof Error) throw rows;
        return rows;
      },
    }) },
  });
  let action;
  const TicketLookup = loadWithStubs("src/app/admin/support/TicketLookup.tsx").default;
  const page = loadWithStubs("src/app/admin/support/page.tsx", {
    "@clerk/nextjs/server": auth, "next/navigation": navigation,
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/adminPageAccess": gate,
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/userStaffAccess": { userStaffAdminLabels: () => [] },
    "@/lib/supportRequest": support,
    "@/lib/supportTicketLookup": lookup,
    "@/lib/ratelimit": { safeRateLimit: (_, user) => {
      calls.push(["limit", user]);
      return { success: !limited };
    } },
    "@/lib/supportRequestAccess": { readSupportRequestStaffState: (...args) => {
      calls.push(args);
      return { activeCount: 51, active: [], recent: [] };
    } },
    "./TicketLookup": { default: props => {
      action = props.findAction;
      return React.createElement(TicketLookup, props);
    } },
  }).default;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({
    page: "2", ticketId: "ignored@example.test",
  }) }));
  return {
    calls, session, html,
    submit(...values) {
      const data = new FormData();
      for (const value of values) data.append("ticketId", value);
      return action({ ...ticket, id: "ignore-previous" }, data);
    },
    clear: () => {
      const data = new FormData();
      data.append("clear", "yes");
      return action(ticket, data);
    },
  };
}

test("ticket lookup stays off URLs and reads once outside the current page", async () => {
  for (const role of ["EMPLOYEE", "ADMIN"]) {
    const f = await fixture({ role });
    assert.match(f.html, /role="search"/);
    assert.match(f.html, /name="ticketId"/);
    assert.doesNotMatch(f.html, /ignored@|ticketId=|feed1234/);
    assert.deepEqual(await f.submit(" #" + id + " "), ticket);
    assert.deepEqual(f.calls, [
      ["staff", 2, 50, 20], ["limit", "clerk"],
      ["staff", "SELECT public.grainline_support_request_staff_by_id(?::text) AS ticket", id],
    ]);
    assert.equal(await f.clear(), null);
    assert.equal(f.calls.length, 4);
  }
});

test("invalid, repeated or incomplete references never reach a reader", async () => {
  const f = await fixture();
  for (const values of [[], [id, id], ["feed1234"], ["/private/name"], ["ignored@example.test"],
    ["a".repeat(192)], [" ".repeat(300) + id], [new Blob(["file"])]]) {
    assert.equal(await f.submit(...values), "invalid");
  }
  assert.equal(f.calls.slice(1).every(([type]) => type === "limit"), true);
});

test("sign-out, expired PIN, changed staff, lost role and throttling stop the read", async () => {
  for (const [patch, path] of [
    [{ userId: null }, "/"], [{ role: "USER" }, "/"],
    [{ pin: false }, "/admin/support?page=2"], [{ id: "other" }, "/admin/support?page=2"],
  ]) {
    const f = await fixture();
    Object.assign(f.session, patch);
    await assert.rejects(f.submit(id), { path });
    assert.equal(f.calls.slice(1).every(([type]) => type === "limit"), true);
  }
  const f = await fixture({ limited: true });
  assert.equal(await f.submit(id), "unavailable");
  assert.deepEqual(f.calls.slice(1), [["limit", "clerk"]]);
});

test("lookup distinguishes missing tickets from failures and rejects mismatched or extra output", async () => {
  assert.equal(await (await fixture({ rows: [{ ticket: null }] })).submit(id), "missing");
  for (const change of [
    { id: "22222222-2222-4222-8222-2222feed1234" }, { kind: "PRIVATE" }, { status: "OTHER" },
    { topic: "provider-deletion" }, { opened: "2026-02-31" }, { email: "private@example.test" },
  ]) {
    const f = await fixture({ rows: [{ ticket: { ...ticket, ...change } }] });
    assert.equal(await f.submit(id), "unavailable");
  }
  for (const rows of [[], [{ ticket }, { ticket }], new Error("private failure")]) {
    const f = await fixture({ rows });
    assert.equal(await f.submit(id), "unavailable");
  }
});

test("exact lookup withholds ambiguous deletion, internal tasks and correspondence while preserving public intake", async () => {
  const intake = support.normalizeSupportRequest("data_request", {
    email: "customer@example.test", topic: "delete", message: "Please delete my data.",
  });
  assert.equal(intake.ok, true);
  assert.equal(intake.request.topic, "delete");
  const data = { ...ticket, kind: "DATA_REQUEST", topic: "access" };
  for (const change of [
    { topic: "delete" }, { topic: "provider-deletion" }, { replies: [{ message: "private reply" }] },
  ]) {
    const f = await fixture({ rows: [{ ticket: { ...data, ...change } }] });
    assert.equal(await f.submit(id), "unavailable");
  }
});

test("legacy IDs and open data requests use the same read-only status view", async () => {
  const legacy = { ...ticket, id: "cm4sw2dao0000abcde1234567", kind: "DATA_REQUEST", topic: "opt_out" };
  for (const status of ["OPEN", "IN_PROGRESS", "CLOSED"]) {
    const value = { ...legacy, status };
    const f = await fixture({ rows: [{ ticket: value }] });
    const result = await f.submit(legacy.id);
    assert.deepEqual(result, value);
    const Form = loadWithStubs("src/app/admin/support/TicketLookup.tsx", {
      react: { ...React, useActionState: () => [result, () => {}, false] },
    }).default;
    const html = renderToStaticMarkup(React.createElement(Form));
    assert.ok(html.includes(legacy.id));
    assert.match(html, /Data request · opt out/);
    assert.match(html, /name="clear"/);
    assert.doesNotMatch(html, /<a\b|Reply|email|closure|name="status"/);
  }
});

test("editing a full ID hides prior ticket results and preserves edits made during lookup", () => {
  const next = "second-ticket-feed1234";
  const slots = [];
  let result = ticket, pending = false, index = 0;
  const Panel = loadWithStubs("src/app/admin/support/TicketLookup.tsx", {
    react: {
      useActionState: () => [result, () => {}, pending],
      useState(initial) {
        const key = index++;
        if (!(key in slots)) slots[key] = initial;
        return [slots[key], value => { slots[key] = value; }];
      },
    },
  }).default;
  function render() {
    index = 0;
    const view = Panel({});
    const controls = React.Children.toArray(view.props.children).find(n => n.type === "div");
    const input = React.Children.toArray(controls.props.children).find(n => n.type === "input");
    return { html: renderToStaticMarkup(view), input, view };
  }
  const edit = value => render().input.props.onChange?.({ currentTarget: { value } });
  assert.match(render().html, /Closed/);
  edit(next);
  assert.doesNotMatch(render().html, /Closed|Opened|#11111111/);
  render().view.props.onSubmit({});
  pending = true;
  edit("third-ticket-feed1234");
  let stopped = false;
  render().view.props.onSubmit({ preventDefault() { stopped = true; } });
  assert.ok(stopped);
  assert.match(render().html, /Checking ticket/);
  pending = false;
  result = { ...ticket, id: next };
  assert.equal(render().input.props.value, "third-ticket-feed1234");
  assert.doesNotMatch(render().html, /Closed|second-ticket|Opened/);
  render().view.props.onSubmit({});
  result = "missing";
  assert.equal(render().input.props.value, "");
  assert.match(render().html, /No matching ticket/);
  edit("");
  assert.doesNotMatch(render().html, /No matching ticket/);
});
