import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }) };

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
