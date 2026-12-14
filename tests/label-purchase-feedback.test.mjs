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
  const quote = { requiresRateSelection: true, rates: [{ objectId: "rate", amountCents: 900, label: "Ground" }] };
  const requests = [];
  let respond;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return body.rateObjectId ? respond() : Response.json(quote, { status: 202 });
  });
  const states = [];
  let index;
  const { default: LabelSection } = loadWithStubs("src/components/LabelSection.tsx", {
    react: { useState(initial) {
      const id = index++;
      if (!(id in states)) states[id] = initial;
      return [states[id], value => { states[id] = value; }];
    } },
    "@/lib/money": { formatCurrencyCents: cents => String(cents) },
  });
  function render() {
    index = 0;
    return controls(LabelSection({ orderId: "order", packageId, fulfillmentStatus: "PENDING",
      shippingAmountCents: 1800, currency: "usd" }));
  }
  for (const [reply, held] of [
    [() => { throw new Error("connection lost"); }, true],
    [() => Response.json({ checkLabelStatus: true }, { status: 409 }), true],
    [() => new Response("gateway error", { status: 502 }), true],
    [() => Response.json({ rejected: true, error: "Rejected" }, { status: 502 }), false],
    [() => Response.json({ error: "Price changed" }, { status: 409 }), false],
  ]) {
    states.length = requests.length = 0;
    respond = reply;
    await render().find(node => node.type === "button").props.onClick();
    render().find(node => node.type === "input").props.onChange();
    await render().find(node => node.type === "button").props.onClick();
    assert.deepEqual(requests, [{ packageId }, { packageId, rateObjectId: "rate", expectedAmountCents: 900 }]);
    const buttons = render().filter(node => node.type === "button");
    assert.deepEqual(buttons.map(node => node.props.children), [held ? "Check label status" : "Get label rates"]);
    assert.ok(render().some(node => node.props.role === "alert"));
  }
});
