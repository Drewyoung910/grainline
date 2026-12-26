import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const nodes = value => Array.isArray(value) ? value.flatMap(nodes)
  : value?.props ? [value, ...nodes(value.props.children)] : [];

// Use the real toggle and form. Keep hook slots only for forms that remain
// mounted under the same keyed comment and have the same form key.
function thread() {
  const root = [];
  let slots, cursor, mounted = new Map();
  const react = {
    useId: () => "reply",
    useState(initial) {
      const owner = slots, i = cursor++;
      if (!(i in owner)) owner[i] = typeof initial === "function" ? initial() : initial;
      return [owner[i], next => { owner[i] = typeof next === "function" ? next(owner[i]) : next; }];
    },
  };
  const Form = loadWithStubs("src/components/BlogCommentForm.tsx", { react }).default;
  const Toggle = loadWithStubs("src/components/BlogReplyToggle.tsx", {
    react, "./BlogCommentForm": { default: Form },
  }).default;
  const replies = ["oak", "ash"].map(id => ({ id, authorId: id, createdAt: "2026-01-01", body: id }));
  function render(meId = "reader") {
    slots = root; cursor = 0;
    const tree = nodes(Toggle({ slug: "wood", parentId: "root", replies, isSignedIn: !!meId, meId }));
    const previous = mounted;
    mounted = new Map();
    const forms = {};
    for (const node of tree.filter(el => el.type === Form)) {
      const id = node.props.parentId, key = [id, node.key].join(":");
      slots = previous.get(key) ?? []; cursor = 0;
      mounted.set(key, slots);
      const form = nodes(Form(node.props));
      forms[id] = {
        field: form.find(el => el.type === "textarea")?.props,
        submit: () => form[0].props.onSubmit({ preventDefault() {} }),
        cancel: form.find(el => el.props.children === "Cancel")?.props,
        error: form.find(el => el.props.role === "alert")?.props.children,
      };
    }
    return { forms, open(id) {
      if (id === "root") return tree.findLast(el => el.props.children === "Reply").props.onClick();
      const row = tree.find(el => el.props.id === "comment-" + id);
      nodes(row).find(el => el.props.children === "Reply").props.onClick();
    } };
  }
  return render;
}

test("opening and canceling a sibling reply keeps the first draft with its author", () => {
  const render = thread();
  render().open("oak");
  render().forms.oak.field.onChange({ target: { value: "First draft" } });
  render().open("ash");
  assert.equal(render().forms.oak?.field.value, "First draft");
  assert.equal(render().forms.ash.field.value, "");
  render().forms.ash.cancel.onClick();
  assert.equal(render().forms.oak.field.value, "First draft");
});

test("a new viewer cannot inherit the previous viewer's open replies", () => {
  const render = thread();
  for (const id of ["root", "oak"]) {
    render().open(id);
    render().forms[id].field.onChange({ target: { value: "Private draft" } });
  }
  const changed = render("other");
  for (const id of ["root", "oak"]) assert.equal(changed.forms[id]?.field.value ?? "", "");
  assert.deepEqual(render(null).forms, {});
});

test("opening another reply while posting leaves the first refusal visible and correctable", async t => {
  const render = thread(), pending = Promise.withResolvers(), calls = [];
  t.mock.method(globalThis, "fetch", (_url, init) => {
    calls.push(JSON.parse(init.body));
    return pending.promise;
  });
  render().open("oak");
  render().forms.oak.field.onChange({ target: { value: "First draft" } });
  const posting = render().forms.oak.submit();
  assert.equal(render().forms.oak.cancel.disabled, true);
  render().open("ash");
  render().forms.ash.field.onChange({ target: { value: "Different draft" } });
  pending.resolve(Response.json({ error: "Please shorten your reply." }, { status: 400 }));
  await posting;
  assert.deepEqual(calls, [{ body: "First draft", parentId: "oak" }]);
  assert.equal(render().forms.oak?.error, "Please shorten your reply.");
  assert.equal(render().forms.oak.field.value, "First draft");
  assert.equal(render().forms.oak.field.readOnly, false);
  assert.equal(render().forms.ash.field.value, "Different draft");
});
