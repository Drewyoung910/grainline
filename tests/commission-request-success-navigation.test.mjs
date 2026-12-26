import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }) };

test("commission visibility is clear before posting with either local location source", () => {
  const Form = loadWithStubs("src/components/CommissionRequestForm.tsx", {
    react: { ...React, useState: initial => React.useState(initial === "national" ? "local" : initial) },
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/usStates": { US_STATES: [] },
    "@/components/R2UploadButton": { default: () => null },
  }).default;
  for (const canPostLocal of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(Form, { canPostLocal }));
    assert.equal(html.includes("Your city"), !canPostLocal);
    assert.match(html, /request and photos will be public/i);
    assert.match(html, /Other makers may still see them/);
    assert.match(html, canPostLocal ? /saved (shop )?location/ : /city and state/i);
  }
});

function fixture(guarded) {
  const navigation = [];
  let armed = 0;
  const hooks = {
    useRef: (current) => ({ current }),
    useCallback: (callback) => callback,
    useEffect() {},
  };
  const Component = loadWithStubs(
    "src/app/commission/new/CommissionRequestPageForm.tsx",
    {
      react: hooks,
      "react/jsx-runtime": jsx,
      "next/navigation": {
        useRouter: () => ({
          back: () => navigation.push(["back"]),
          push: (href) => navigation.push(["push", href]),
          replace: (href) => navigation.push(["replace", href]),
        }),
      },
      "@/components/CommissionRequestForm": "CommissionRequestForm",
      "@/hooks/useUnsavedChangesGuard": {
        useUnsavedChangesGuard: () => ({
          armHistoryGuard: () => { armed += 1; },
          releaseHistoryGuard: () => guarded,
        }),
      },
    },
  ).default;
  return {
    form: Component({ canPostLocal: true }),
    navigation,
    armed: () => armed,
  };
}

test("successful commission post replaces its duplicate guard history entry", () => {
  const f = fixture(true);
  f.form.props.onDirtyChange(true);
  assert.equal(f.armed(), 1);
  f.form.props.onPosted();
  assert.deepEqual(f.navigation, [["replace", "/commission"]]);
});

test("successful commission post preserves ordinary history when no guard entry exists", () => {
  const f = fixture(false);
  f.form.props.onPosted();
  assert.deepEqual(f.navigation, [["push", "/commission"]]);
});
