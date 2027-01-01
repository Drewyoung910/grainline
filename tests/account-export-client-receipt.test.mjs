import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { accountExportHeaders, accountExportJsonResponse } from "../src/lib/accountExportFormat.ts";
import { RENDERED_ACCOUNT_HEADER } from "../src/lib/renderedAccountPrecondition.ts";

const VIEWER_ID = "user_original";
const jsx = { jsx: (type, props) => ({ type, props }) };

function fixture(t, respond) {
  const slots = [];
  const calls = [];
  const notices = [];
  let cursor = 0;
  let fetcher;
  const clerk = { user: { id: VIEWER_ID } };

  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(init);
    return respond(clerk);
  });

  const Component = loadWithStubs("src/components/AccountExportButton.tsx", {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], value => { slots[index] = value; }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
    },
    "react/jsx-runtime": jsx,
    "@clerk/nextjs": {
      useClerk: () => clerk,
      useReverification(fn) {
        fetcher = fn;
        return fn;
      },
    },
    "@clerk/nextjs/errors": { isReverificationCancelledError: () => false },
    "@/components/Toast": {
      useToast: () => ({ toast: (message, kind) => notices.push([message, kind]) }),
    },
    "@/lib/signInHere": { signInPathForCurrentPage: () => "/sign-in" },
    "@/lib/renderedAccountPrecondition": { RENDERED_ACCOUNT_HEADER },
  }).AccountExportButton;

  const render = () => {
    cursor = 0;
    return Component({ viewerId: VIEWER_ID });
  };
  render();
  return { calls, clerk, fetcher: (...args) => fetcher(...args), notices, render };
}

test("account export accepts only the exact nonempty JSON attachment", async t => {
  const headers = accountExportHeaders("db_123");
  const redirected = accountExportJsonResponse({ account: {} }, "db_123");
  Object.defineProperty(redirected, "redirected", { value: true });
  const responses = [
    new Response("<html>sign in</html>"),
    new Response(null, { headers }),
    new Response("{}", { headers, status: 206 }),
    new Response("{}", { headers: { ...headers, "Content-Type": "text/html" } }),
    redirected,
    accountExportJsonResponse({ account: {} }, "db_123"),
  ];
  const subject = fixture(t, () => responses.shift());

  for (let index = 0; index < 5; index += 1) {
    assert.equal((await subject.fetcher(VIEWER_ID)).ok, false);
  }
  const result = await subject.fetcher(VIEWER_ID);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(await result.blob.text()), { account: {} });
  assert.equal(subject.calls[0].redirect, "error");
  assert.equal(subject.calls[0].headers[RENDERED_ACCOUNT_HEADER], VIEWER_ID);
});

test("same-tick export clicks share one client lock and a late account switch suppresses download", async t => {
  const subject = fixture(t, clerk => {
    clerk.user.id = "user_other";
    return accountExportJsonResponse({ account: {} }, "db_123");
  });
  const click = subject.render().props.onClick;
  await Promise.all([click(), click()]);

  assert.equal(subject.calls.length, 1);
  assert.match(subject.notices[0][0], /current account/i);
});

test("a clean 200 cut inside a UTF-8 character is refused, but split chunks survive", async t => {
  const file = accountExportJsonResponse({ account: { name: "桜" } }, "db_123");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const split = bytes.indexOf(0xe6) + 1;
  assert.ok(split > 0);
  const results = [false, true].map(complete => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, split));
      if (complete) controller.enqueue(bytes.slice(split));
      controller.close();
    },
  }), { headers: file.headers }));
  const subject = fixture(t, () => results.shift());
  assert.equal((await subject.fetcher(VIEWER_ID)).ok, false);
  const retry = await subject.fetcher(VIEWER_ID);
  assert.equal(retry.ok, true);
  assert.deepEqual(new Uint8Array(await retry.blob.arrayBuffer()), bytes);
});

test("account export checks the decoded UTF-8 size before downloading", async t => {
  const payload = { account: { name: "Jos\u00e9 \u{1fab5}" } };
  const text = JSON.stringify(payload, null, 2);
  const expected = Buffer.byteLength(text);
  const file = accountExportJsonResponse(payload, "db_123");
  const receipt = "X-Grainline-Export-Bytes";
  assert.equal(file.headers.get(receipt), String(expected));
  assert.notEqual(expected, text.length);

  const missingOrWrong = [null, "", "0", String(text.length), "0" + expected, expected + " bytes"];
  const responses = missingOrWrong.map(value => {
    const headers = new Headers(file.headers);
    if (value === null) headers.delete(receipt);
    else headers.set(receipt, value);
    return new Response(text, { headers });
  });
  responses.push(new Response(text.slice(0, -1), { headers: file.headers }));
  const decoded = new Headers(file.headers);
  decoded.set("Content-Encoding", "gzip");
  decoded.set("Content-Length", "32");
  responses.push(new Response(text, { headers: decoded }));
  const subject = fixture(t, () => responses.shift());
  while (responses.length > 1) {
    assert.equal((await subject.fetcher(VIEWER_ID)).ok, false);
  }
  const retry = await subject.fetcher(VIEWER_ID);
  assert.equal(retry.ok, true);
  assert.equal(await retry.blob.text(), text);
});
