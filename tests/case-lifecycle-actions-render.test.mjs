import { caseThreadActivity } from "./helpers/case-thread-activity.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as apiError from "../src/lib/apiError.ts";

function fixture(t, respond, actor = "buyer", pendingClose = false, marked = false) {
  const hooks = [], requests = [], prompts = [];
  let i, refreshes = 0, accept = true;
  const original = globalThis.window;
  globalThis.window = { confirm(message) { prompts.push(message); return accept; } };
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, ...init });
    return respond(requests.length);
  });
  const Actions = loadWithStubs("src/components/CaseParticipantActions.tsx", {
    "@/components/CaseThreadActivity": caseThreadActivity(),
    "@/lib/apiError": apiError,
    "next/navigation": { useRouter: () => ({ refresh: () => refreshes++ }) },
    react: {
      useRef: value => hooks[i++] ??= { current: value },
      useState(value) {
        const index = i++;
        if (!(index in hooks)) hooks[index] = value;
        return [hooks[index], next => { hooks[index] = next; }];
      },
    },
  }).default;
  function render() {
    i = 0;
    return Actions({ caseId: "case", actor, threadHref: actor === "buyer" ? "/dashboard/orders/order" : "/dashboard/sales/order", pendingClose, canMark: true, marked, canEscalate: true });
  }
  function buttons(node = render()) {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (!node?.props) return [];
    return node.type === "button" ? [node.props] : buttons(node.props.children ?? null);
  }
  return { requests, prompts, buttons, refreshes: () => refreshes, confirm(value) { accept = value; },
    html: () => renderToStaticMarkup(render()) };
}

const mark = { ok: true, id: "case", status: "PENDING_CLOSE", buyerMarkedResolved: true, sellerMarkedResolved: false };
const escalate = { ok: true, caseId: "case", status: "UNDER_REVIEW", escalated: 1 };

for (const index of [0, 1]) {
  test(`${index ? "escalation" : "resolution"} protects against cancellation, same-tick repeat and competing clicks`, async t => {
    let release;
    const f = fixture(t, () => new Promise(resolve => { release = resolve; }));
    const buttons = f.buttons();
    f.confirm(false);
    await buttons[index].onClick();
    assert.equal(f.requests.length, 0);
    assert.match(f.prompts[0], index ? /unfinished reply/ : /without issuing a refund/);
    f.confirm(true);
    const pending = buttons[index].onClick();
    await Promise.all(buttons.map(b => b.onClick()));
    assert.equal(f.requests.length, 1);
    assert.equal(f.prompts.length, 2);
    assert.ok(f.buttons().every(button => button.disabled));
    assert.equal(f.requests[0].url, "/api/cases/case/" + (index ? "escalate" : "mark-resolved"));
    assert.equal(f.requests[0].method, "POST");
    assert.equal(f.requests[0].redirect, "error");
    assert.ok(f.requests[0].signal instanceof AbortSignal);
    release(Response.json(index ? escalate : mark));
    await pending;
    assert.match(f.html(), index ? /sent to staff/ : /resolution was recorded/);
    assert.equal(f.refreshes(), 1);
    await buttons[index].onClick();
    f.buttons()[0].onClick();
    assert.equal(f.refreshes(), 2);
    assert.equal(f.requests.length, 1);
  });
}

for (const [name, response, index] of [
  ["lost reply", () => { throw new Error("private details"); }, 1],
  ["server failure", () => Response.json({ error: "private details" }, { status: 500 }), 0],
  ["bad JSON", () => new Response("<html>private details</html>"), 0],
  ["wrong case", () => Response.json({ ...mark, id: "other" }), 0],
  ["wrong mark", () => Response.json({ ...mark, sellerMarkedResolved: true, buyerMarkedResolved: false }), 0],
  ["inconsistent marks", () => Response.json({ ...mark, sellerMarkedResolved: true }), 0],
  ["wrong escalation", () => Response.json({ ...escalate, caseId: "other" }), 1],
  ["wrong status", () => Response.json({ ...escalate, status: "OPEN" }), 1],
  ["conflict", () => Response.json({}, { status: 409 }), 1],
]) {
  test(`${name} requires a case refresh without replaying the change`, async t => {
    const f = fixture(t, response);
    const buttons = f.buttons();
    await buttons[index].onClick();
    assert.equal(f.refreshes(), 1);
    assert.match(f.html(), name === "conflict" ? /case changed/ : /couldn’t confirm/);
    assert.doesNotMatch(f.html(), /private details|Mark Resolved|Escalate to Staff/);
    await buttons[1 - index].onClick();
    assert.equal(f.requests.length, 1);
  });
}

test("definite rejection unlocks the maker’s actions and a historical receipt does not claim mutual agreement", async t => {
  const f = fixture(t, attempt => attempt === 1
    ? Response.json({ error: "Slow down" }, { status: 429 })
    : Response.json({ ...mark, status: "RESOLVED", sellerMarkedResolved: true, buyerMarkedResolved: false }), "seller");
  await f.buttons()[0].onClick();
  assert.match(f.html(), /Slow down/);
  assert.equal(f.refreshes(), 0);
  await f.buttons()[0].onClick();
  assert.equal(f.refreshes(), 1);
  assert.match(f.html(), /resolution was recorded/);
  assert.doesNotMatch(f.html(), /mutual|Slow down/);
});

test("historical resolution never claims mutual agreement or sends a new notice, and pending notices allow escalation", async () => {
  const emails = [], notices = [];
  let result;
  const { POST } = loadWithStubs("src/app/api/cases/[id]/mark-resolved/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "buyer" }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/caseParticipantResolutionAuthority": { markCaseParticipantResolved: async () => result },
    "@/lib/caseActionState": await import("../src/lib/caseActionState.ts"),
    "@/lib/privateResponse": { privateJson: body => Response.json(body) },
    "@/lib/notifications": { createNotification: async data => notices.push(data) },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { CASE_RESOLUTION_MARK: "case" } },
    "@/lib/caseEmail": { sendCaseUpdateEmail: async data => emails.push(data) },
  });
  const act = async overrides => {
    result = { caseId: "case", orderId: "order", buyerUserId: "buyer", sellerUserId: "maker",
      auditLogId: "mark", buyerMarkedResolved: true, sellerMarkedResolved: false, action: "updated", ...overrides };
    const response = await POST(new Request("https://example.test/", { method: "POST" }),
      { params: Promise.resolve({ id: "case" }) });
    return response.json();
  };
  const past = await act({ status: "RESOLVED", action: "historical_replay" });
  assert.equal(past.ok, true);
  assert.doesNotMatch(past.message, /mutual agreement/);
  assert.equal(notices.length + emails.length, 0);
  await act({ status: "PENDING_CLOSE" });
  assert.equal(emails[0].userId, "maker");
  for (const text of [emails[0].message, notices[0].body]) {
    assert.match(text, /7 days/);
    assert.match(text, /escalate/i);
  }
  const mutual = await act({ status: "RESOLVED", sellerMarkedResolved: true });
  assert.match(mutual.message, /mutual agreement/);
  assert.match(emails[1].message, /both marked/);
});

for (const [actor, path] of [["buyer", "orders"], ["seller", "sales"]]) {
  test(actor + " can check a lost update after an unchanged refresh without replaying it", async t => {
    const f = fixture(t, () => { throw new Error("offline"); }, actor);
    const original = f.buttons();
    await original[0].onClick();
    await f.buttons()[0].onClick();
    assert.equal(f.refreshes(), 2);
    assert.ok(f.html().includes(`href="/dashboard/${path}/order" target="_blank" rel="noopener noreferrer"`));
    await original[1].onClick();
    assert.equal(f.requests.length, 1);
  });
}

for (const actor of ["buyer", "seller"]) {
  for (const [name, response] of [
    ["conflict", () => Response.json({}, { status: 409 })],
    ["lost response", () => { throw new Error("offline"); }],
    ["unrelated acknowledgment", () => Response.json({ ...escalate, caseId: "other" })],
    ["definite rejection", () => Response.json({ error: "Refused" }, { status: 403 })],
  ]) {
    test(actor + " pending objection keeps its deadline and help after " + name, async t => {
      const f = fixture(t, response, actor, true, name === "conflict");
      const send = f.buttons().at(-1);
      await send.onClick();
      assert.equal(f.requests[0].url, "/api/cases/case/escalate");
      const html = f.html();
      assert.match(html, /7 days of inactivity/);
      assert.ok(html.includes('href="/support" target="_blank" rel="noopener noreferrer"'));
      assert.match(html, /support request does not extend the deadline/i);
      assert.doesNotMatch(html, /The case changed\.|sent to staff for review/);
      if (name === "definite rejection") {
        assert.equal(f.refreshes(), 0);
        assert.match(html, /Refused/);
        assert.ok(f.buttons().every(button => !button.disabled));
      } else {
        assert.equal(f.refreshes(), 1);
        assert.match(html, /Refresh case/);
        assert.doesNotMatch(html, /Mark Resolved|Escalate to Staff/);
        await send.onClick();
        assert.equal(f.requests.length, 1);
      }
    });
  }

  test(actor + " pending objection removes deadline and fallback on confirmed handoff", async t => {
    const f = fixture(t, () => Response.json(escalate), actor, true, true);
    assert.match(f.html(), /7 days of inactivity/);
    await f.buttons()[0].onClick();
    assert.match(f.html(), /Case sent to staff for review/);
    assert.doesNotMatch(f.html(), /7 days of inactivity|href="\/support"/);
  });
}
