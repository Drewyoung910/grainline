import { sellerOrderActions } from "./helpers/seller-order-actions.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function controls(node) {
  if (Array.isArray(node)) return node.flatMap(controls);
  if (!node?.props) return [];
  return [node, ...controls(node.props.children)];
}

test("seller checks status after a lost or uncertain purchase and can re-quote after a confirmed rejection", async t => {
  const packageId = "311bdd68-3e39-4474-8d23-485d4387db6b";
  const quote = { requiresRateSelection: true, orderId: "order", packageId,
    parcel: { source: "CHECKOUT_SNAPSHOT", weightGrams: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
    rates: [{ objectId: "rate", amountCents: 900, currency: "usd", label: "Ground" }] };
  const requests = [];
  let respond, initial = quote, reloads = 0;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { reload() { reloads++; } },
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
  });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return body.rateObjectId ? respond() : initial instanceof Response ? initial : Response.json(initial, { status: 202 });
  });
  const states = [];
  let index;
  let actions;
  const { default: LabelSection } = loadWithStubs("src/components/LabelSection.tsx", {
    "@/components/SellerOrderActions": { useSellerOrderActions: () => actions.useSellerOrderActions() },
    react: { useRef(initial) { return states[index++] ??= { current: initial }; }, useState(initial) {
      const id = index++;
      if (!(id in states)) states[id] = initial;
      return [states[id], value => { states[id] = value; }];
    } },
    "@/lib/money": { formatCurrencyCents: cents => String(cents) },
  });
  function render() {
    if (!states.length) actions = sellerOrderActions();
    index = 0;
    return controls(LabelSection({ orderId: "order", packageId, fulfillmentStatus: "PENDING",
      shippingAmountCents: 1800, currency: "usd" }));
  }
  for (const [reply, held] of [
    [() => { throw new Error("connection lost"); }, true],
    [() => Response.json({}), true],
    [() => Response.json({}, { status: 409 }), true],
    [() => { throw new DOMException("Timed out", "TimeoutError"); }, true],
    [() => Response.json({ ok: true, packageId, order: { id: "other", labelStatus: "PURCHASED" } }), true],
    [() => Response.json({ ok: true, packageId: "other", order: { id: "order", labelStatus: "PURCHASED" } }), true],
    [() => Response.json({}, { status: 408 }), true],
    [() => new Response("proxy", { status: 400 }), true],
    [() => Response.json({}, { status: 400 }), true],
    [() => Response.json({ canRequote: true }, { status: 409 }), true],
    [() => Response.json({ rejected: true, orderId: "order", packageId: "other" }, { status: 502 }), true],
    [() => Response.json(quote, { status: 202 }), true],
    [() => Response.json({ checkLabelStatus: true, alreadyPurchased: true }, { status: 409 }), true],
    [() => Response.json({ checkLabelStatus: true }, { status: 409 }), true],
    [() => new Response("gateway error", { status: 502 }), true],
    [() => Response.json({ rejected: true, packageId, orderId: "order", error: "Rejected" }, { status: 502 }), false],
    [() => Response.json({ error: "Case open" }, { status: 409 }), true],
    [() => Response.json({ canRequote: true, error: "Price changed" }, { status: 409 }), false],
  ]) {
    states.length = requests.length = 0;
    respond = reply;
    await render().find(node => node.type === "button").props.onClick();
    render().find(node => node.type === "input").props.onChange();
    const confirm = render().find(node => node.type === "button").props.onClick;
    await Promise.all([confirm(), confirm()]);
    if (held) await confirm();
    assert.equal(actions.useSellerOrderActions().busy, held);
    assert.deepEqual(requests, [{ packageId }, { packageId, rateObjectId: "rate", expectedAmountCents: 900 }]);
    const buttons = render().filter(node => node.type === "button");
    assert.deepEqual(buttons.map(node => node.props.children), [held ? "Check label status" : "Get label rates"]);
    assert.ok(render().some(node => node.props.role === "alert"));
  }
  assert.equal(reloads, 0);
  states.length = requests.length = 0;
  respond = () => Response.json({ ok: true, packageId, order: { id: "order", labelStatus: "PURCHASED" } });
  await render().find(node => node.type === "button").props.onClick();
  render().find(node => node.type === "input").props.onChange();
  const buy = render().find(node => node.type === "button").props.onClick;
  await Promise.all([buy(), buy()]);
  assert.equal(actions.useSellerOrderActions().busy, true);
  assert.equal(reloads, 1);
  assert.equal(requests.length, 2);
  for (const patch of [{ rates: null }, { rates: [] }, { rates: [null] }, { rates: [...quote.rates, ...quote.rates] },
    { rates: [{ ...quote.rates[0], amountCents: -1 }] }, { rates: [{ ...quote.rates[0], currency: "cad" }] },
    { packageId: null }, { packageId: "other" }, { orderId: "other" }, { parcel: null },
    { parcel: { ...quote.parcel, weightGrams: 0 } }]) {
    initial = { ...quote, ...patch };
    states.length = requests.length = 0;
    await render().find(node => node.type === "button").props.onClick();
    assert.deepEqual(requests, [{ packageId }]);
    assert.ok(render().some(node => node.props.role === "alert"));
    assert.ok(!render().some(node => node.type === "input"));
  }
  for (const [response, held] of [
    [Response.json({ error: "Order changed" }, { status: 409 }), true],
    [new Response("unreadable", { status: 409 }), true],
    [Response.json({ canRequote: true, error: "Package missing" }, { status: 409 }), false],
    [new Response("unavailable", { status: 502 }), false],
  ]) {
    initial = response;
    states.length = requests.length = 0;
    await render().find(node => node.type === "button").props.onClick();
    assert.equal(actions.useSellerOrderActions().busy, held);
    assert.deepEqual(requests, [{ packageId }]);
  }
});

test("label downloads always use the seller endpoint and preserve the package selection", () => {
  const Label = loadWithStubs("src/components/LabelSection.tsx", {
    "@/components/SellerOrderActions": sellerOrderActions(),
    react: { useRef: () => ({}), useState: value => [value] },
  }).default;
  for (const [packageId, suffix] of [[undefined, ""], ["one&two", "?package=one%26two"]]) {
    const receipt = { orderId: "order", packageId, labelStatus: "PURCHASED" };
    assert.equal(controls(Label(receipt)).some(n => n.type === "a"), false);
    const tree = Label({ ...receipt, allowDownload: true });
    assert.equal(controls(tree).find(n => n.type === "a").props.href, "/api/orders/order/label" + suffix);
  }
});

test("manual fulfillment focuses missing fields and submits once for the intended package", async t => {
  const sent = [], focused = [];
  let refreshes = 0;
  const NativeData = globalThis.FormData;
  t.mock.method(globalThis, "FormData", class extends NativeData {
    constructor(fields) {
      super();
      for (const [key, value] of Object.entries(fields)) this.append(key, value);
    }
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) });
    assert.equal(options.headers["X-Grainline-Receipt"], "1");
    const { action, packageId = null } = JSON.parse(options.body);
    return Response.json({ ok: true, orderId: "order", action, packageId });
  });
  const Form = loadWithStubs("src/components/FulfillmentActionForm.tsx", {
    "@/lib/carrierTracking": loadWithStubs("src/lib/carrierTracking.ts"),
    "@/components/SellerOrderActions": { useSellerOrderActions: () => sellerOrderActions().useSellerOrderActions() },
    react: { useState: value => [value, () => {}], useRef: current => ({ current }), useId: () => "hint" },
    "next/navigation": { useRouter: () => ({ refresh: () => refreshes++ }) },
  }).default;
  for (const action of ["shipped", "replace_tracking", "ready_for_pickup"]) {
    const delivery = action !== "ready_for_pickup";
    const tree = Form({ orderId: "order", packageId: delivery ? "unit2" : undefined, usedTracking: ["ABC 123", "track-123"],
      action: delivery ? "shipped" : action, replacement: action === "replace_tracking" });
    const submit = currentTarget => tree.props.onSubmit({ preventDefault() {}, currentTarget });
    const fields = {};
    if (delivery) {
      for (const { props } of controls(tree).filter(n => n.props.name)) {
        props.ref.current = { focus: () => focused.push(props.name) };
      }
      await submit(fields);
      fields.trackingCarrier = "UPS";
      fields.trackingNumber = "   ";
      await submit(fields);
      assert.deepEqual(focused.splice(0), ["trackingCarrier", "trackingNumber"]);
      for (const invalid of ["BOX0", "-1234", "AB/123", "A".repeat(101), " abc123 ", "A B C 1 2 3", "TRACK-123"]) {
        await submit({ ...fields, trackingNumber: invalid });
        assert.equal(sent.length, 0, invalid);
        assert.deepEqual(focused.splice(0), ["trackingNumber"]);
      }
      fields.trackingNumber = "  TRACK123  ";
    }
    assert.equal(sent.length, 0);
    await Promise.all([submit(fields), submit(fields)]);
    await submit(fields);
    assert.deepEqual(sent.splice(0), [{ url: "/api/orders/order/fulfillment",
      body: delivery ? { action, packageId: "unit2", trackingCarrier: "UPS", trackingNumber: "TRACK123" } : { action } }]);
  }
  assert.equal(refreshes, 3);
  for (const reply of [{ type: "opaqueredirect", status: 0 }, new Response(null, { status: 408 }),
    new Response("offline", { status: 503 }),
    Response.json({ ok: true, orderId: "order", action: "shipped", packageId: "unit1" }),
    Response.json({ ok: true, orderId: "order", action: "replace_tracking", packageId: "unit2" })]) {
    let attempts = 0;
    t.mock.method(globalThis, "fetch", async () => { attempts++; return reply; });
    const tree = Form({ orderId: "order", action: "shipped", packageId: "unit2" });
    const event = { preventDefault() {}, currentTarget: { trackingCarrier: "UPS", trackingNumber: "TRACK123" } };
    await tree.props.onSubmit(event);
    await tree.props.onSubmit(event);
    assert.equal(attempts, 1);
    assert.equal(refreshes, 3);
  }
});
