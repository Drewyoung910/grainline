import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as reference from "../src/lib/supportReference.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as apiError from "../src/lib/apiError.ts";

const RECEIPT = {
  ok: true,
  requestId: "request-123456",
  slaDueAt: "2027-01-03T07:00:00.000Z",
};

function findButton(tree, type) {
  if (!React.isValidElement(tree)) return undefined;
  if (tree.type === "button" && tree.props.type === type) return tree;
  return React.Children.toArray(tree.props.children)
    .map((child) => findButton(child, type))
    .find(Boolean);
}

function fixture(t, respond, formProps = {}) {
  const slots = [];
  const cleanups = new Map();
  const effectDeps = new Map();
  const requests = [];
  let hookIndex = 0;
  let unmounted = false;
  let postUnmountWrites = 0;
  let resetCount = 0;

  const sameDeps = (left, right) => left && right
    && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]));

  const Form = loadWithStubs("src/components/SupportRequestForm.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useState(initial) {
        const index = hookIndex++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => {
          if (unmounted) postUnmountWrites++;
          slots[index] = typeof value === "function" ? value(slots[index]) : value;
        }];
      },
      useRef(initial) {
        const index = hookIndex++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useEffect(effect, deps) {
        const index = hookIndex++;
        if (sameDeps(effectDeps.get(index), deps)) return;
        cleanups.get(index)?.();
        effectDeps.set(index, deps);
        const cleanup = effect();
        if (typeof cleanup === "function") cleanups.set(index, cleanup);
      },
    },
    "@/lib/supportReference": reference,
    "@/lib/apiError": apiError,
    "@/components/CopyReference": loadWithStubs("src/components/CopyReference.tsx"),
  }).default;

  const fields = new FormData();
  fields.set("name", "Buyer");
  fields.set("email", "buyer@example.test");
  fields.set("topic", "order");
  fields.set("orderId", "order-123456789");
  fields.set("listingId", "listing-123456789");
  fields.set("message", "Where is my order?");
  const form = { reset() { resetCount++; } };
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class extends OriginalFormData {
    constructor(value) {
      super();
      if (value === form) {
        for (const [key, fieldValue] of fields) this.set(key, fieldValue);
      }
    }
  };
  t.after(() => { globalThis.FormData = OriginalFormData; });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, ...init });
    return respond(requests.length);
  });

  const render = () => {
    hookIndex = 0;
    return Form({
      endpoint: "/api/support",
      topics: [{ value: "order", label: "Order" }],
      submitLabel: "Send request",
      successTitle: "Request received",
      successMessage: "Recorded.",
      ...formProps,
    });
  };
  const event = { preventDefault() {}, currentTarget: form };
  const submit = render().props.onSubmit;

  return {
    requests,
    resetCount: () => resetCount,
    render,
    send: () => submit(event),
    postUnmountWrites: () => postUnmountWrites,
    unmount() {
      unmounted = true;
      for (const cleanup of cleanups.values()) cleanup();
    },
  };
}

test("accepts only the exact durable-intake receipt and closes same-tick duplicates", async (t) => {
  const f = fixture(t, () => Response.json(RECEIPT, { status: 202 }));
  await Promise.all([f.send(), f.send()]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].redirect, "error");
  assert.equal(f.resetCount(), 1);
  const result = renderToStaticMarkup(f.render());
  assert.match(result, /Request received/);
  assert.match(result, /request-123456/);
});

for (const [page, legal] of [["support", false], ["legal/data-request", true]]) {
  test(`native form submission is blocked before hydration on /${page}`, () => {
    const Form = loadWithStubs("src/components/SupportRequestForm.tsx").default;
    const Page = loadWithStubs(`src/app/${page}/page.tsx`, {
      "@/components/SupportRequestForm": { default: Form },
      "next/link": { default: "a" },
    }).default;
    const html = renderToStaticMarkup(React.createElement(Page));
    const form = html.match(/<form\b[^>]*>/i)?.[0] ?? "";
    const method = form.match(/method="([^"]+)"/i)?.[1] ?? "get";
    assert.equal(method, "dialog");
    assert.doesNotMatch(html, /<dialog\b|formmethod=|formaction=/i);
    const buttons = html.match(/<button\b[^>]*>/gi) ?? [];
    assert.equal(buttons.length, 1);
    assert.match(buttons[0], /type="submit"/i);
    assert.match(buttons[0], /\bdisabled\b/i);
    assert.doesNotMatch(html, /<(?:fieldset|input|select|textarea)\b[^>]*\bdisabled\b/i);
    assert.match(html, /<noscript>[^<]*JavaScript/i);
    assert.match(html, legal ? /mailto:legal@/ : /mailto:support@/);
    // Scripting can be enabled even when the client bundle never starts.
    const stalled = html.replace(/<noscript>.*?<\/noscript>/gis, "");
    const address = legal ? "legal@thegrainline.com" : "support@thegrainline.com";
    const help = stalled.split("</button>")[1].split("</form>")[0].replace(/<[^>]*>/g, "");
    assert.ok(help.includes("If the button stays disabled, email " + address + "."), help);
    assert.equal(stalled.split("mailto:" + address).length, 2, "keep the existing email link");
  });

  test(`only data requests display the recorded deadline on /${page}`, async (t) => {
    let props;
    const Page = loadWithStubs(`src/app/${page}/page.tsx`, {
      "@/components/SupportRequestForm": { default: input => { props = input; return null; } },
      "next/link": { default: "a" },
    }).default;
    const html = renderToStaticMarkup(React.createElement(Page));
    assert.equal(props.endpoint, legal ? "/api/legal/data-request" : "/api/support");
    const f = fixture(t, () => Response.json({ ...RECEIPT, slaDueAt: "2027-01-03T00:20:00.000Z" }, { status: 202 }), props);
    assert.equal(f.requests.length, 0);
    assert.equal(findButton(f.render(), "submit").props.disabled, false);
    assert.doesNotMatch(renderToStaticMarkup(f.render()), /If the button stays disabled/);
    await f.send();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, props.endpoint);
    assert.equal(f.requests[0].method, "POST");
    assert.equal(f.requests[0].headers["Content-Type"], "application/json");
    const receipt = renderToStaticMarkup(f.render());
    assert.match(receipt, /request-123456/);
    if (legal) {
      assert.match(receipt, /Response deadline/);
      assert.match(receipt, /January 3, 2027.*UTC/);
    } else {
      assert.doesNotMatch(receipt, /Response deadline|January|45 days/);
      assert.match(html, /href="\/account\/orders"/);
      assert.match(html, /does not open a Case or extend/i);
    }
  });
}

test("locks ambiguous outcomes until the person deliberately returns to the draft", async (t) => {
  const responses = [
    () => new Response("<html>Unexpected page</html>", { status: 200 }),
    () => new Response(null, { status: 202 }),
    () => Response.json({ ...RECEIPT, ok: false }, { status: 202 }),
    () => Response.json({ ...RECEIPT, requestId: "" }, { status: 202 }),
    () => Response.json({ ...RECEIPT, slaDueAt: "next week" }, { status: 202 }),
    () => new Response(null, { status: 503 }),
    () => { throw new Error("offline"); },
    () => Response.json(RECEIPT, { status: 202 }),
  ];
  const f = fixture(t, (number) => responses[number - 1]());

  for (let expectedRequests = 1; expectedRequests < responses.length; expectedRequests++) {
    await f.send();
    await f.send();
    assert.equal(f.requests.length, expectedRequests);
    const tree = f.render();
    assert.match(renderToStaticMarkup(tree), /may already be recorded/i);
    findButton(tree, "button").props.onClick();
  }

  await f.send();
  assert.equal(f.requests.length, responses.length);
  assert.match(renderToStaticMarkup(f.render()), /Request received/);
});

test("known pre-write rejection remains editable and retryable", async (t) => {
  const f = fixture(t, (number) => number === 1
    ? Response.json({ error: "Please wait" }, { status: 429 })
    : Response.json(RECEIPT, { status: 202 }));

  await f.send();
  assert.match(renderToStaticMarkup(f.render()), /Please wait/);
  await f.send();
  assert.equal(f.requests.length, 2);
  assert.match(renderToStaticMarkup(f.render()), /Request received/);
});

test("a late receipt performs no state write or form reset after unmount", async (t) => {
  let resolveResponse;
  const response = new Promise((resolve) => { resolveResponse = resolve; });
  const f = fixture(t, () => response);
  const sending = f.send();
  f.unmount();
  resolveResponse(Response.json(RECEIPT, { status: 202 }));
  await sending;

  assert.equal(f.postUnmountWrites(), 0);
  assert.equal(f.resetCount(), 0);
});

function openReference(t, hash, draft = {}, endpoint = "/api/support", autofilled = []) {
  const values = { name: "", email: "", topic: "order", orderId: "", listingId: "", message: "", ...draft };
  const form = {
    querySelector(selector) {
      const key = selector.match(/name="(\w+)"/)[1];
      return {
        get value() { return values[key]; },
        set value(next) { values[key] = next; },
        matches: selector => selector === ":autofill" && autofilled.includes(key),
      };
    },
    reset() { assert.fail("draft cleared without a receipt"); },
  };
  const original = globalThis.FormData;
  globalThis.FormData = class extends original {
    constructor(target) {
      super();
      assert.equal(target, form);
      for (const [key, value] of Object.entries(values)) this.set(key, value);
    }
  };
  globalThis.window = { location: { hash } };
  t.after(() => { globalThis.FormData = original; delete globalThis.window; });
  const effects = [], sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push({ url, message: JSON.parse(init.body) });
    return Response.json({ error: "Retry" }, { status: 400 });
  });
  const Form = loadWithStubs("src/components/SupportRequestForm.tsx", {
    "@/lib/apiError": apiError,
    "@/lib/supportReference": reference,
    react: {
      useRef: current => ({ current }),
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useState: state => [state, () => {}],
      useEffect: effect => effects.push(effect),
    },
  }).default;
  const tree = Form({ endpoint, topics: [{ value: "order" }, { value: "other" }] });
  if (tree.props.ref) tree.props.ref.current = form;
  const mount = () => effects.forEach(effect => effect());
  mount();
  mount();
  assert.equal(sent.length, 0);
  return { values, sent, mount, send: () => tree.props.onSubmit({ preventDefault() {}, currentTarget: form }) };
}

test("public listing hints are editable and only post on explicit submission", async t => {
  const f = openReference(t, "#topic=other&listingId=item-12");
  assert.deepEqual(f.values, { topic: "other", name: "", email: "", listingId: "item-12", orderId: "", message: "" });
  Object.assign(f.values, { email: "guest@example.test", message: "Please check this listing", listingId: "corrected" });
  f.mount();
  await f.send();
  assert.deepEqual(f.sent, [{ url: "/api/support", message: f.values }]);
  assert.equal(f.values.listingId, "corrected");
});

test("a commission ID cannot supply the required description, and is removable", async t => {
  const f = openReference(t, "#topic=other&commissionId=cm123");
  assert.equal(f.values.topic, "other");
  assert.equal(f.values.message, "Commission request ID cm123\n\n");
  assert.equal(f.values.listingId, "");
  f.values.email = "guest@example.test";
  await f.send();
  f.values.message += "Too short";
  await f.send();
  assert.equal(f.sent.length, 0);
  f.values.message += " to describe this problem";
  await f.send();
  assert.deepEqual(f.sent[0], { url: "/api/support", message: { ...f.values } });
  f.values.message = "A concern without a reference";
  await f.send();
  assert.deepEqual(f.sent[1], { url: "/api/support", message: f.values });
});

test("Other alone carries no request history", t => {
  const f = openReference(t, "#topic=other");
  assert.equal(f.values.topic, "other");
  assert.equal(f.values.message + f.values.listingId, "");
});

test("invalid hints, mixed IDs and free text never seed the form", t => {
  const f = openReference(t, "");
  for (const raw of ["#topic=other&message=oops", "#topic=order&listingId=abc", "#topic=other&listingId=abc&commissionId=def",
    "#topic=other&listingId=abc&listingId=def", "#topic=other&commissionId=abc%0a", "#topic=other&listingId=" + "a".repeat(81),
    "#topic=other&listingId=abc--title", "#topic=other&commissionId=abc/def", "#topic=other&listingId=<tag>"]) {
    window.location.hash = raw;
    f.mount();
    assert.equal(f.values.topic, "order");
    assert.equal(f.values.message + f.values.listingId, "");
  }
});

for (const draft of [{ topic: "payment" }, { orderId: "123" }, { listingId: "already" }, { message: "unsaved" },
  { name: "Maker" }, { email: "buyer@example.test" }]) {
  test("a restored " + Object.keys(draft)[0] + " protects the whole draft", t => {
    const f = openReference(t, "#topic=other&commissionId=cm123", draft);
    assert.deepEqual(f.values, { name: "", email: "", topic: "order", orderId: "", listingId: "", message: "", ...draft });
  });
}

test("the legal form ignores Support fragments", t => {
  const f = openReference(t, "#topic=other&listingId=item", {}, "/api/legal/data-request");
  assert.equal(f.values.topic, "order");
  assert.equal(f.values.message + f.values.listingId, "");
});

test("restoring a bare Commission reference keeps the description requirement", async t => {
  const restored = { topic: "other", email: "buyer@example.test", message: "Commission request ID cm123\n\n" };
  const f = openReference(t, "#topic=other&commissionId=cm123", restored);
  assert.equal(f.values.message, restored.message);
  await f.send();
  assert.equal(f.sent.length, 0);
  f.values.message += "This needs review";
  await f.send();
  assert.deepEqual(f.sent[0], { url: "/api/support", message: f.values });
});

test("a restored commission draft wins over a different reference", async t => {
  const message = "Commission request ID cm1234\n\nPlease check the dimensions";
  const f = openReference(t, "#topic=other&commissionId=cm123", { topic: "other", message });
  assert.equal(f.values.message, message);
  assert.equal(f.values.listingId, "");
  f.values.email = "buyer@example.test";
  await f.send();
  assert.equal(f.sent[0].message.message, message);
});

for (const kind of ["listingId", "commissionId"]) {
  test("browser autofill alone leaves room for " + kind + " without changing contact fields", t => {
    globalThis.CSS = { supports: value => value === "selector(:autofill)" };
    t.after(() => { delete globalThis.CSS; });
    const contact = { name: "Buyer", email: "buyer@example.test" };
    const f = openReference(t, "#topic=other&" + kind + "=cm123", contact, "/api/support", ["name", "email"]);
    assert.deepEqual(f.values, {
      ...contact, topic: "other", orderId: "",
      listingId: kind === "listingId" ? "cm123" : "",
      message: kind === "commissionId" ? "Commission request ID cm123\n\n" : "",
    });
  });
}

test("autofill does not override a manually entered email or a draft", t => {
  globalThis.CSS = { supports: () => true };
  t.after(() => { delete globalThis.CSS; });
  const contact = { name: "Buyer", email: "buyer@example.test" };
  const f = openReference(t, "#topic=other&listingId=cm123", contact, "/api/support", ["name"]);
  assert.deepEqual(f.values, { ...contact, topic: "order", orderId: "", listingId: "", message: "" });
});
