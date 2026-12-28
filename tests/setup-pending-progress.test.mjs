import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree?.props ? text(tree.props.children) : typeof tree === "string" ? tree : "";
}

function wizard(t, initialStep) {
  const { FormData, window } = globalThis;
  t.after(() => {
    globalThis.FormData = FormData;
    if (window === undefined) delete globalThis.window;
    else globalThis.window = window;
  });
  const cleared = [], requests = [], slots = [];
  globalThis.window = { sessionStorage: { removeItem: key => cleared.push(key) } };
  globalThis.FormData = class extends FormData {
    constructor(input) { super(); for (const [key, value] of Object.entries(input)) this.set(key, value); }
  };
  let i, resolve, reject;
  const form = new EventTarget();
  const effects = [];
  const save = (payload, sellerId) => {
    requests.push({ payload, sellerId });
    return new Promise((ok, fail) => { resolve = ok; reject = fail; });
  };
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useEffect(fn) { effects.push(fn); },
      useRef(initial) { return slots[i++] ??= { current: initial }; },
      useState(initial) {
        const j = i++;
        if (!(j in slots)) slots[j] = initial;
        return [slots[j], next => { slots[j] = typeof next === "function" ? next(slots[j]) : next; }];
      },
    },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/usStates": { US_STATES: [], normalizeUsState: () => "" },
    "@/components/ProfileAvatarUploader": { default: "avatar" },
    "./actions": { saveStep1: save, advanceStep: save },
  }).default;
  function view() {
    i = 0;
    const tree = nodes(Wizard({ sellerId: "shop", initialStep, listingCount: 1 }));
    return {
      form: tree.find(n => n.type === "form"),
      field: name => tree.find(n => n.props.name === name),
      control: label => tree.find(n => n.type === "button" && text(n).includes(label)),
      alert: text(tree.find(n => n.props.role === "alert")),
      heading: text(tree.find(n => n.type === "h2")),
      photoLocked: tree.some(n => n.type === "fieldset" && n.props.disabled && nodes(n).some(c => c.type === "avatar")),
    };
  }
  return {
    view, requests, cleared,
    mountProfile() {
      const ref = view().form.props.ref;
      if (ref) ref.current = form;
      for (const run of effects) {
        const cleanup = run();
        if (cleanup) t.after(cleanup);
      }
    },
    photo(id, busy) {
      form.dispatchEvent(new CustomEvent("grainline:upload-busy", { detail: { id, busy } }));
    },
    submit() { return view().form.props.onSubmit({ preventDefault() {}, currentTarget: { displayName: "Shop", bio: "Sent" } }); },
    finish(value) { resolve(value); },
    disconnect() { reject(new Error("connection dropped")); },
  };
}

test("the captured profile cannot be edited or resubmitted while its save is pending", async t => {
  const f = wizard(t, 1);
  const saving = f.submit();
  assert.equal(f.requests[0].sellerId, "shop");
  assert.equal(f.requests[0].payload.get("bio"), "Sent");
  for (const name of ["displayName", "tagline", "bio"]) assert.equal(f.view().field(name).props.disabled, true, name);
  assert.equal(f.view().photoLocked, true);
  void f.submit();
  assert.equal(f.requests.length, 1);
  f.finish({ ok: true });
  await saving;
  assert.ok(f.view().field("city"));
  assert.ok(f.cleared.includes("grainline:onboarding:avatarImageUrl:shop"));
});

for (const transport of [true, false]) {
  test("profile failure leaves the draft in place, transport " + transport, async t => {
    const f = wizard(t, 1);
    const saving = f.submit();
    if (transport) f.disconnect(); else f.finish({ ok: false, error: "Check the name" });
    await saving;
    assert.match(f.view().alert, transport ? /confirm.*profile/i : /Check the name/);
    assert.equal(Boolean(f.view().field("bio").props.disabled), false);
    assert.deepEqual(f.cleared, []);
    assert.equal(f.requests.length, 1);
  });
}

for (const step of [3, 4]) {
  test("a pending advance from step " + step + " cannot overwrite a Back click", async t => {
    const f = wizard(t, step);
    const pending = f.view().control(step === 3 ? "Skip" : "Continue").props.onClick();
    const back = f.view().control("Back");
    assert.equal(back.props.disabled, true);
    f.finish({ ok: true });
    await pending;
    assert.deepEqual(f.requests, [{ sellerId: "shop", payload: step + 1 }]);
    assert.match(f.view().heading, step === 3 ? /First Listing/ : /shop setup/i);
  });
}

test("advancing with a lost response stays on the current step and asks for a refresh", async t => {
  const f = wizard(t, 3);
  const pending = f.view().control("Skip").props.onClick();
  f.disconnect();
  await pending;
  assert.match(f.view().alert, /confirm.*progress/i);
  assert.equal(f.view().heading, "Get Paid");
  assert.equal(Boolean(f.view().control("Back").props.disabled), false);
  assert.equal(f.requests.length, 1);
});

test("profile waits for both photo upload and crop, then allows saving again", async t => {
  const f = wizard(t, 1);
  f.mountProfile();
  f.photo("upload", true);
  f.photo("crop", true);
  f.photo("upload", false);
  assert.equal(f.view().control("Save").props.disabled, true);
  assert.equal(f.view().control("Skip").props.disabled, true);
  void f.submit();
  void f.view().control("Skip").props.onClick();
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.cleared, []);
  assert.equal(f.view().photoLocked, false, "the user must still be able to cancel");
  f.photo("crop", false);
  assert.equal(f.view().control("Save").props.disabled, false);
  assert.equal(f.view().control("Skip").props.disabled, false);
  const saved = f.submit();
  assert.equal(f.requests.length, 1);
  f.finish({ ok: true });
  await saved;
  assert.ok(f.view().field("city"));
});

test("detaching a finished uploader releases the original form only", () => {
  const form = new EventTarget();
  const events = [];
  form.addEventListener("grainline:upload-busy", event => events.push(event.detail));
  let run;
  const { useFormUploadBusy } = loadWithStubs("src/hooks/useFormUploadBusy.ts", {
    react: {
      useRef: current => ({ current }),
      useId: () => "photo",
      useEffect(fn) { run = fn; },
    },
  });
  const ref = useFormUploadBusy(true);
  ref.current = { closest: name => name === "form" ? form : null };
  const cleanup = run();
  ref.current = null;
  cleanup();
  assert.deepEqual(events, [{ id: "photo", busy: true }, { id: "photo", busy: false }]);
});
