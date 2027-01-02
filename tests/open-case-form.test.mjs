import { caseThreadActivity } from "./helpers/case-thread-activity.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as textLength from "../src/lib/textLength.ts";
import * as apiError from "../src/lib/apiError.ts";

const draft = "One of my two packages never arrived.";
const receipt = { id: "11111111-1111-4111-8111-111111111111", orderId: "order", reason: "NOT_RECEIVED", status: "OPEN" };

function fixture(t, respond, initial = true, reply = false) {
  const requests = [], hooks = [];
  let index, refreshes = 0, allowed = initial;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, ...options });
    return respond(requests.length);
  });
  const Form = loadWithStubs(reply ? "src/components/CaseReplyBox.tsx" : "src/components/OpenCaseForm.tsx", {
    "@/components/CaseThreadActivity": caseThreadActivity(),
    "@/hooks/useR2Upload": { shrinkLargeImageForRouteUpload: async file => file },
    "@/lib/uploadRules": { UPLOAD_MAX_COUNTS: { caseEvidenceImage: 4 }, validateUploadSelection() {}, validateUploadFile() {} },
    "@/lib/caseMessageBody": { CASE_MESSAGE_BODY_MAX_CODE_POINTS: 5000 },
    "@/lib/textLength": textLength, "@/lib/apiError": apiError,
    "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ refresh: () => refreshes++ }) },
    react: {
      useId: () => "test",
      useRef: value => hooks[index++] ??= { current: value },
      useState(value) {
        const i = index++;
        if (!(i in hooks)) hooks[i] = value;
        return [hooks[i], next => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }];
      },
    },
  }).default;
  function render() {
    index = 0;
    if (reply) return Form({ caseId: "case", threadHref: "/dashboard/orders/order", attachmentsEnabled: true });
    return Form({ orderId: "order", allowNotReceived: allowed });
  }
  function find(type, node = render()) {
    if (Array.isArray(node)) return node.map(child => find(type, child)).find(Boolean);
    if (!node?.props) return null;
    return node.type === type ? node.props : find(type, node.props.children ?? null);
  }
  if (!reply) render().props.onClick();
  find("textarea").onChange({ target: { value: draft } });
  return { requests, find, refreshes: () => refreshes, delivered() { allowed = false; },
    html: () => renderToStaticMarkup(render()),
    submit: () => render().props.onSubmit({ preventDefault() {} }) };
}

test("a refused submission points to current Case and refund status without assuming the cause", async t => {
  const f = fixture(t, () => Response.json({ error: "We couldn’t open a new case for this order." }, { status: 409 }));
  await f.submit();
  assert.match(f.html(), /case deadline, refunds and any existing case/i);
  assert.doesNotMatch(f.html(), /order was refunded|window has closed/i);
  assert.equal(f.find("textarea").value, draft);
  assert.equal(f.requests.length, 1);
  f.find("button").onClick();
  assert.doesNotMatch(f.html(), /case deadline, refunds/i);
});

test("delivery changing mid-draft never silently recategorizes a missing package as damage", async t => {
  const f = fixture(t, () => Response.json({ ...receipt, reason: "OTHER" }, { status: 201 }));
  f.delivered();
  assert.equal(f.find("select").value, "");
  assert.doesNotMatch(f.html(), /Item not received/);
  await f.submit();
  assert.equal(f.requests.length, 0);
  assert.match(f.html(), /choose a reason/i);
  f.find("select").onChange({ target: { value: "OTHER" } });
  await f.submit();
  assert.deepEqual(JSON.parse(f.requests[0].body), { orderId: "order", reason: "OTHER", description: draft });
  assert.equal(f.refreshes(), 1);
});

test("a confirmed case stays submitted through a slow refresh and double click", async t => {
  const f = fixture(t, () => Response.json(receipt, { status: 201 }));
  const submit = f.find("form").onSubmit;
  const send = () => submit({ preventDefault() {} });
  await Promise.all([send(), send()]);
  await send();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].redirect, "manual");
  assert.equal(f.refreshes(), 1);
  assert.match(f.html(), /case is open/i);
  assert.doesNotMatch(f.html(), /Submit case/);
});

for (const [name, respond] of [
  ["lost reply", () => { throw new Error("offline"); }],
  ["gateway failure", () => new Response(null, { status: 502 })],
  ["login page", () => new Response("<html>")],
  ["wrong order", () => Response.json({ ...receipt, orderId: "other" }, { status: 201 })],
  ["wrong reason", () => Response.json({ ...receipt, reason: "DAMAGED" }, { status: 201 })],
  ["unreadable receipt", () => new Response("oops", { status: 201 })],
  ["conflict", () => Response.json({ error: "A case is already open for this order." }, { status: 409 })],
]) {
  test(name + " keeps the draft available while the buyer checks the order", async t => {
    const f = fixture(t, respond);
    await f.submit();
    assert.equal(f.refreshes(), 0);
    assert.equal(f.find("textarea").value, draft);
    assert.match(f.html(), /Check order status/);
    assert.match(f.html(), /href="\/dashboard\/orders\/order" target="_blank" rel="noopener noreferrer"/);
    await f.submit();
    assert.equal(f.requests.length, 1);
    f.find("button").onClick();
    assert.equal(f.find("textarea").value, draft);
    assert.match(f.html(), /Submit case/);
    assert.doesNotMatch(f.html(), /Failed to open case|Your case is open/);
    assert.equal(f.requests.length, 1);
  });
}

test("a confirmed conflict after a lost response keeps edits while checking the order", async t => {
  const error = "This order already has a case. Your changes were not added.";
  const f = fixture(t, n => n === 1 ? new Response(null, { status: 502 })
    : Response.json({ error }, { status: 409 }));
  await f.submit();
  f.find("button").onClick();
  const edited = draft + " The second package just arrived.";
  f.find("textarea").onChange({ target: { value: edited } });
  await f.submit();
  assert.equal(JSON.parse(f.requests[1].body).description, edited);
  assert.ok(f.html().includes(error));
  assert.match(f.html(), /Your draft stays in this tab.*Check order status<span class="sr-only"> \(opens in a new tab\)<\/span>/);
  assert.match(f.html(), /href="\/dashboard\/orders\/order" target="_blank" rel="noopener noreferrer"/);
  await f.submit();
  assert.equal(f.requests.length, 2);
  assert.doesNotMatch(f.html(), /refresh|trying again|Submit case/i);
  assert.equal(f.refreshes(), 0);
  assert.equal(f.find("textarea").value, edited);
});

test("a fresh post-delivery form still offers damaged items without offering nonreceipt", async t => {
  const f = fixture(t, () => Response.json({ ...receipt, reason: "DAMAGED" }, { status: 201 }), false);
  assert.equal(f.find("select").value, "DAMAGED");
  assert.doesNotMatch(f.html(), /Item not received/);
  await f.submit();
  assert.equal(JSON.parse(f.requests[0].body).reason, "DAMAGED");
  assert.equal(f.refreshes(), 1);
});

test("a correctable refusal leaves the draft editable and allows a retry", async t => {
  const f = fixture(t, n => n === 1 ? Response.json({ error: "Add detail" }, { status: 400 })
    : Response.json(receipt, { status: 201 }));
  await f.submit();
  assert.match(f.html(), /Add detail/);
  assert.equal(f.find("textarea").disabled, false);
  await f.submit();
  assert.equal(f.refreshes(), 1);
});

const message = { caseId: "case", id: "message", attachments: [] };
for (const [name, respond] of [
  ["sign-in redirect", () => new Response("login")],
  ["wrong case", () => Response.json({ ...message, caseId: "other" })],
  ["invalid evidence", () => Response.json({ ...message, attachments: [null] }, { status: 201 })],
  ["missing evidence", () => Response.json(message, { status: 201 })],
  ["lost response", () => { throw new Error("lost"); }],
]) {
  test("case reply keeps the text and uploaded evidence after " + name, async t => {
    const f = fixture(t, n => n === 1 ? Response.json({ key: "private-key" }) : respond(), true, true);
    f.find("input").onChange({ target: { files: [new File(["image"], "corner.jpeg")] } });
    await new Promise(resolve => setImmediate(resolve));
    await f.submit();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(JSON.parse(f.requests[1].body).attachmentKeys, ["private-key"]);
    assert.equal(f.refreshes(), 0);
    assert.equal(f.find("textarea").value, draft);
    assert.match(f.html(), /corner.jpeg/);
    assert.match(f.html(), /check the thread/i);
    assert.doesNotMatch(f.html(), /private-key/);
    assert.match(f.html(), /href="\/dashboard\/orders\/order" target="_blank" rel="noopener noreferrer"/);
    await f.submit();
    assert.equal(f.requests.length, 2);
  });
}
for (const status of [200, 201]) {
  test("a matching case reply " + status + " clears once despite two submissions", async t => {
    const f = fixture(t, () => Response.json(message, { status }), true, true);
    await Promise.all([f.submit(), f.submit()]);
    assert.equal(f.requests.length, 1);
    assert.equal(f.refreshes(), 1);
    assert.equal(f.find("textarea").value, "");
  });
}

test("a confirmed reply clears its uploaded evidence and text together", async t => {
  const f = fixture(t, n => n === 1 ? Response.json({ key: "private-key" })
    : Response.json({ ...message, attachments: [{ id: "photo" }] }, { status: 201 }), true, true);
  f.find("input").onChange({ target: { files: [new File(["image"], "corner.jpeg")] } });
  await new Promise(resolve => setImmediate(resolve));
  await f.submit();
  assert.equal(f.refreshes(), 1);
  assert.equal(f.find("textarea").value, "");
  assert.doesNotMatch(f.html(), /corner.jpeg/);
});

test("a selection above the evidence limit explains the limit before uploading", async t => {
  const f = fixture(t, () => Response.json({ key: "unused" }), true, true);
  f.find("input").onChange({ target: { files: Array(5).fill(new File(["image"], "corner.jpeg")) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 0);
  assert.match(f.html(), /choose up to 4/i);
});

test("an uncertain reply stays locked until the sender returns to the draft", async t => {
  const f = fixture(t, () => { throw new Error("offline"); }, true, true);
  const stale = f.find("form").onSubmit;
  await f.submit();
  await stale({ preventDefault() {} });
  assert.equal(f.requests.length, 1);
  const recovery = f.find("button");
  assert.equal(recovery.children, "Return to draft");
  recovery.onClick();
  assert.equal(f.find("textarea").value, draft);
  await f.submit();
  assert.equal(f.requests.length, 2);
});
