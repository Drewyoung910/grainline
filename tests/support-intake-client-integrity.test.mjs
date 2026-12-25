import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

function fixture(t, respond, props = {}) {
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
      ...props,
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

test("only a legal data request shows the 45-day response deadline", async (t) => {
  const support = fixture(t, () => Response.json(RECEIPT, { status: 202 }));
  await support.send();
  const supportReceipt = renderToStaticMarkup(support.render());
  assert.match(supportReceipt, /request-123456/);
  assert.doesNotMatch(supportReceipt, /deadline|January/i);
});

test("a legal data request still shows its response deadline", async (t) => {
  const legal = fixture(t, () => Response.json(RECEIPT, { status: 202 }), { showDeadline: true });
  await legal.send();
  assert.match(renderToStaticMarkup(legal.render()), /Response deadline: .*January \d+, 2027/);
});
