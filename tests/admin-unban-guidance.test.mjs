import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as state from "../src/lib/userStaffDirectoryState.ts";

const staff = loadWithStubs("src/lib/userStaffAccess.ts");
const button = loadWithStubs("src/components/BanUserButton.tsx", {
  "next/navigation": { useRouter: () => ({}) },
  "@/components/Toast": { useToast: () => ({}) },
});
const active = {
  id: "member", email: "member@example.invalid", name: null, role: "USER", banned: false,
  bannedAt: null, banReason: null, createdAt: new Date(0), sellerDisplayName: null,
};

async function directoryTree(rows, verified = true) {
  const calls = [];
  const page = loadWithStubs("src/app/admin/users/page.tsx", {
    "@/lib/adminPageAccess": { requireAdminPageAccess: async role => {
      assert.equal(role, "ADMIN");
      return verified ? { id: "admin" } : null;
    } },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/sanitize": { truncateText: value => value },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => ({ $queryRaw: async (sql, ...args) => {
      calls.push(args);
      if (sql.join("?").includes("grainline_user_staff_directory_count")) return [{ value: BigInt(rows.length) }];
      assert.match(sql.join("?"), /grainline_user_staff_directory_page/);
      return rows;
    } }) },
    "@/lib/userStaffAccess": staff,
    "@/lib/userStaffDirectoryState": state,
    "@/components/BanUserButton": button,
    "@/components/LocalDate": { default: () => null },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "next/link": { default: "a" },
  }).default;
  const tree = await page({ searchParams: Promise.resolve({}) });
  assert.deepEqual(calls, verified ? [["admin", ""], ["admin", "", 1]] : []);
  return tree;
}

async function directory(rows, verified = true) {
  return renderToStaticMarkup(await directoryTree(rows, verified));
}

test("a fresh Users page explains the local ban status without claiming sign-in access", async () => {
  const html = await directory([active, { ...active, id: "second", email: "second@example.invalid" }]);
  assert.match(html, /aria-describedby="ban-status-help"/);
  assert.equal(html.match(/id="ban-status-help"/g)?.length, 1);
  assert.match(html, /“No ban” doesn’t confirm sign-in access/);
  assert.match(html, /ask support to check the account/);
  assert.match(html, /Don’t ban the person again to retry/);
  assert.equal(html.match(/>No ban</g)?.length, 2);
  assert.equal(html.match(/>Ban<\/button>/g)?.length, 2);
  assert.doesNotMatch(html, />Active<|>Unban<|>Retry</);
});

test("a later ban, deletion, empty result or missing PIN does not suggest unban recovery", async () => {
  const banned = { ...active, banned: true, bannedAt: new Date(1) };
  const html = await directory([banned]);
  assert.match(html, />Banned</);
  assert.match(html, />Unban<\/button>/);
  assert.doesNotMatch(html, /ban-status-help|>No ban<|>Ban<\/button>/);
  for (const row of [
    { ...banned, banReason: state.PROVIDER_DELETED_PENDING_BAN_REASON },
    { ...banned, email: "deleted+member" + state.DELETED_ACCOUNT_EMAIL_DOMAIN },
  ]) {
    const deleted = await directory([row]);
    assert.match(deleted, />No actions</);
    assert.doesNotMatch(deleted, /ban-status-help|>Unban<|>Ban<|>Email</);
  }
  assert.doesNotMatch(await directory([]), /ban-status-help/);
  assert.equal(await directory([active], false), "PIN required");
});

test("a newer ban updates the observation without remounting a busy control", async () => {
  function findControl(node) {
    if (Array.isArray(node)) return node.map(findControl).find(Boolean);
    if (node?.type === button.BanUserButton) return node;
    if (node?.props) return findControl(node.props.children);
  }
  const banned = { ...active, banned: true, bannedAt: new Date(1) };
  const first = findControl(await directoryTree([banned]));
  const again = findControl(await directoryTree([{ ...banned, bannedAt: new Date(1) }]));
  const cleared = findControl(await directoryTree([active]));
  const later = findControl(await directoryTree([{ ...banned, bannedAt: new Date(2) }]));
  assert.equal(first.key, again.key);
  assert.equal(first.key, cleared.key);
  assert.equal(first.key, later.key);
  assert.equal(first.props.bannedAtMs, again.props.bannedAtMs);
  assert.equal(cleared.props.bannedAtMs, null);
  assert.notEqual(first.props.bannedAtMs, later.props.bannedAtMs);
  assert.equal(later.props.isBanned, true);
});

test("the directory never offers to ban an administrator", async () => {
  const html = await directory([{ ...active, role: "ADMIN" }]);
  assert.match(html, />No ban</);
  assert.doesNotMatch(html, /ban-status-help|>Unban<|>Ban<|>Retry</);
});
