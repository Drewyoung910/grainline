import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function fixture(result, options={}) {
  const calls = [];
  const broadcast = { id:"update", sellerProfileId:"maker", recipientCount:4, sentAt:new Date(), message:"never audit this" };
  const service = loadWithStubs("src/lib/emailServiceAccess.ts");
  const tx = {
    async $queryRaw(sql, id) {
      assert.equal(id, broadcast.id);
      calls.push("mail");
      return options.mailRows ? options.mailRows(sql) : [{ result }];
    },
    sellerBroadcast: {
      async findUnique() { calls.push("read"); return options.missing ? null : broadcast; },
      async deleteMany() { calls.push("remove"); return {count: options.changed ? 0 : 1}; },
    },
  };
  const Page = loadWithStubs("src/app/admin/broadcasts/page.tsx", {
    "@clerk/nextjs/server": { auth: async()=>({ userId:"test" }) },
    "@/lib/db": { prisma: { sellerBroadcast: { count:async()=>1, findMany:async()=>[broadcast] } } },
    "@/lib/adminPageAccess": { requireAdminPageAccess:async()=>({ id:"staff" }) },
    "@/lib/ratelimit": { safeRateLimit: async()=>({success:true}) },
    "@/lib/ratelimitPolicy": { resetRateLimitTokens:async()=>{calls.push("existing policy");} },
    "@/lib/queryParams": { parseBoundedPositiveIntParam:()=>1 },
    "@/lib/sellerProfileStaffAccess": {sellerProfileStaffBroadcastTargets:async()=>[]},
    "@/lib/userStaffAccess": {userStaffAdminLabels:async()=>[]},
    "@/lib/dbUserContext": { withDbUserContext: async(id,work)=>{assert.equal(id,"staff"); return work(tx);} },
    "@/lib/emailServiceAccess":service,
    "@/lib/notificationServiceAccess": {deleteSellerBroadcastNotificationServiceRows:async(t,id)=>{
      assert.equal(t,tx); assert.equal(id,"update"); calls.push("notices");
    }},
    "@/lib/audit": { logAdminActionOrThrow:async input=>{
      calls.push("audit");
      assert.equal(input.client,tx);
      assert.equal(input.targetId,"update");
      assert.equal(input.adminId,"staff");
      assert.equal(input.action,"DELETE_BROADCAST");
      assert.deepEqual(input.metadata,{sellerProfileId:"maker",recipientCount:4});
      if(options.auditFails) throw new Error("audit failed");
    } },
  }).default;
  function findButton(node) {
    if (Array.isArray(node)) return node.map(findButton).find(Boolean);
    if (!node?.props) return;
    if (node.props.id==="update" && typeof node.props.action==="function") return node.props.action;
    return findButton(node.props.children);
  }
  const act=findButton(await Page({ searchParams:Promise.resolve({}) }));
  assert.equal(typeof act,"function");
  const data=new FormData();
  data.set("id",broadcast.id);
  return {calls, act, remove:()=>act.length===1 ? act(data) : act(null,data)};
}

test("delivery still in progress keeps the update, alerts and weekly allowance intact", async()=>{
  const f=await fixture(-1);
  assert.match(await f.remove(),/delivery.*try again/i);
  assert.deepEqual(f.calls,["mail"]);
});
test("an already deleted update is a no-op",async()=>{
  const f=await fixture(-2,{missing:true});
  assert.equal(await f.remove(),null);
  assert.deepEqual(f.calls,["mail"]);
});
test("successful removal holds the source for the audit and preserves existing weekly allowance handling",async()=>{
  const f=await fixture(2);
  assert.equal(await f.remove(),null);
  assert.deepEqual(f.calls,["mail","read","audit","remove","notices","existing policy"]);
});
test("a failed audit aborts before removal, and a missing locked target cannot commit",async()=>{
  for(const options of [{auditFails:true},{changed:true},{missing:true}]) {
    const f=await fixture(0,options);
    await assert.rejects(f.remove(),/audit failed|Shop update changed/);
    assert.ok(!f.calls.includes("existing policy") && !f.calls.includes("notices"));
    if(options.auditFails) assert.ok(!f.calls.includes("remove"));
  }
});
test("an unknown mail result aborts without deletion",async()=>{
  const f=await fixture(-5);
  await assert.rejects(f.remove(),/invalid result/);
  assert.deepEqual(f.calls,["mail"]);
});

const buttonPath = "src/app/admin/broadcasts/DeleteBroadcastButton.tsx";
const props = { id: "update", deleteLabel: "Delete broadcast from Willow, result 1", action: async () => null };

test("shop update removal stays disabled until the confirmation handler can run", () => {
  const DeleteButton = loadWithStubs(buttonPath).default;
  const html = renderToStaticMarkup(React.createElement(DeleteButton, props));
  const buttons = html.match(/<button\b[^>]*>/gu) ?? [];
  assert.equal(buttons.length, 1);
  assert.ok(buttons[0].includes(`aria-label="${props.deleteLabel}"`));
  assert.match(buttons[0], /\stype="submit"/u);
  assert.match(buttons[0], /\sdisabled(?:=|\s|>)/u);
});

test("after hydration dismissal prevents removal and a pending action disables the button", (t) => {
  const original = globalThis.confirm;
  const answers = [false, true];
  globalThis.confirm = () => answers.shift();
  t.after(() => {
    if (original === undefined) delete globalThis.confirm;
    else globalThis.confirm = original;
  });

  let pending = false;
  const DeleteButton = loadWithStubs(buttonPath, {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useActionState: (action, initial) => [initial, action, pending],
    },
  }).default;
  const button = () => React.Children.toArray(DeleteButton(props).props.children)
    .find((child) => child.type === "button");
  const idle = button();
  assert.equal(idle.props.disabled, false);
  const event = new Event("click", { cancelable: true });
  idle.props.onClick(event);
  assert.equal(event.defaultPrevented, true);
  const approved = new Event("click", { cancelable: true });
  idle.props.onClick(approved);
  assert.equal(approved.defaultPrevented, false);
  assert.deepEqual(answers, []);
  pending = true;
  assert.equal(button().props.disabled, true);
});

test("broadcast removal identifies the maker and result without changing the submitted ID", async () => {
  const path = "src/app/admin/broadcasts/";
  let pending = false;
  const Button = loadWithStubs(path + "DeleteBroadcastButton.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useActionState: () => [null, () => assert.fail("unexpected submission"), pending],
    },
  }).default;
  const ids = ["first-private", "second-private", "third-private", "fourth-private"];
  const Page = loadWithStubs(path + "page.tsx", {
    "./DeleteBroadcastButton": { default: Button },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff" }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 2 },
    "@/lib/db": { prisma: { sellerBroadcast: {
      count: async () => 29,
      findMany: async ({ skip }) => {
        assert.equal(skip, 25);
        return ids.map(id => ({ id, sentAt: new Date(0), message: "Private body", recipientCount: 4 }));
      },
    } } },
    "@/lib/sellerProfileStaffAccess": {
      sellerProfileStaffBroadcastTargets: async () => ids.slice(0, 3).map((broadcastId, i) => ({
        broadcastId, sellerDisplayName: i === 2 ? "  " : "Willow",
        sellerProfileId: i === 2 ? "blank-shop" : "shop", sellerUserId: i === 2 ? "blank" : "maker",
      })),
    },
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [{ id: "maker", email: "private@example.test" }] },
  }).default;
  function controls(tree) {
    return React.Children.toArray(tree).flatMap(child => {
      if (!React.isValidElement(child)) return [];
      if (child.type === Button) return [child.props];
      return controls(child.props.children);
    });
  }
  const rows = controls(await Page({ searchParams: Promise.resolve({ page: "2" }) }));
  const fields = row => React.Children.toArray(Button(row).props.children);
  const button = row => fields(row).find(child => child.type === "button").props;
  assert.deepEqual(rows.map(row => fields(row).find(child => child.props.name === "id").props.value), ids);
  assert.deepEqual(rows.map(row => button(row)["aria-label"] ?? button(row).children), [
    "Delete broadcast from Willow, result 26",
    "Delete broadcast from Willow, result 27",
    "Delete broadcast from Unknown maker, result 28",
    "Delete broadcast from Unknown maker, result 29",
  ]);
  pending = true;
  assert.equal(button(rows[0]).disabled, true);
  assert.equal(button(rows[0])["aria-label"] ?? button(rows[0]).children, "Deleting…");
});

test("delivery refusal restores the named control and retry requires a fresh confirmation", async (t) => {
  const outcomes = [-1, -1, 0];
  const f = await fixture(null, { mailRows: () => [{ result: outcomes.shift() }] });
  const original = globalThis.confirm;
  const answers = [true, false, true, true];
  globalThis.confirm = () => answers.shift();
  t.after(() => {
    if (original === undefined) delete globalThis.confirm;
    else globalThis.confirm = original;
  });
  let message = null;
  const Button = loadWithStubs(buttonPath, {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useActionState: (action) => [message, action, false],
    },
  }).default;
  const render = () => Button({ ...props, action: f.act });
  async function activate() {
    const form = render();
    const button = React.Children.toArray(form.props.children).find(child => child.type === "button");
    assert.equal(button.props.type, "submit");
    assert.equal(button.props.disabled, false);
    assert.equal(button.props["aria-label"], props.deleteLabel);
    const click = new Event("click", { cancelable: true });
    Object.defineProperty(click, "detail", { value: 0 });
    button.props.onClick(click);
    if (click.defaultPrevented) return;
    const field = React.Children.toArray(form.props.children).find(child => child.props.name === "id");
    const data = new FormData();
    data.set("id", field.props.value);
    message = await form.props.action(message, data);
  }
  await activate();
  const status = React.Children.toArray(render().props.children).find(child => child.props.role === "status");
  assert.match(status.props.children, /delivery.*try again/i);
  await activate();
  assert.deepEqual(f.calls, ["mail"]);
  await activate();
  assert.deepEqual(f.calls, ["mail", "mail"]);
  assert.match(message, /delivery.*try again/i);
  await activate();
  assert.deepEqual(f.calls, ["mail", "mail", "mail", "read", "audit", "remove", "notices", "existing policy"]);
  assert.equal(message, null);
  assert.equal(React.Children.toArray(render().props.children).some(child => child.props.role === "status"), false);
  assert.deepEqual(outcomes, []);
  assert.deepEqual(answers, []);
});

test("cancellation must resolve the corrected routine before accepting a zero", async () => {
  const marker = "$grainline_email_outbox_cancel_seller_broadcast$";
  const hash = name => {
    const sql = readFileSync("docs/rls-drafts/shop-update-removal/" + name + ".sql", "utf8");
    return createHash("sha256").update(sql.split(marker)[1]).digest("hex");
  };
  const current = hash("migration");
  const legacy = hash("rollback");
  assert.notEqual(current, legacy);
  // Synthetic result sets exercise the real action. Verify the statement
  // separately so a bare function call cannot pass by returning zero.
  let statement;
  const missing = await fixture(null, { mailRows(sql) {
    statement = sql.join("$1").replace(/\s+/g, " ");
    return [];
  } });
  await assert.rejects(missing.remove(), /invalid result/);
  assert.deepEqual(missing.calls, ["mail"]);
  assert.ok(statement.includes("FROM pg_catalog.pg_proc AS cancellation WHERE cancellation.oid = "
    + "'public.grainline_email_outbox_cancel_seller_broadcast(text)'::pg_catalog.regprocedure"));
  assert.ok(statement.endsWith("AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to("
    + "cancellation.prosrc, 'UTF8')), 'hex') = '" + current + "' "));
  assert.ok(!statement.includes(legacy));
  const empty = await fixture(0);
  assert.equal(await empty.remove(), null);
  assert.deepEqual(empty.calls, ["mail", "read", "audit", "remove", "notices", "existing policy"]);
});
