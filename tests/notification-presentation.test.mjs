import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const icons = {
  AlertTriangle: "alert",
  Bell: "bell",
  BookOpen: "book",
  CheckCircle: "check",
  Commission: "commission",
  CustomWork: "custom",
  Heart: "heart",
  Info: "info",
  MessageCircle: "message",
  Package: "package",
  Star: "star",
  User: "user",
  XCircle: "x",
};

test("notification outcomes use one truthful icon mapping", () => {
  const { notificationIcon } = loadWithStubs("src/components/notificationIcon.ts", {
    "@/components/icons": icons,
  });

  // These events record activity, but do not by themselves prove that money
  // settled or that a Case was decided in either participant's favor.
  for (const type of ["REFUND_ISSUED", "CASE_RESOLVED"]) {
    assert.deepEqual(notificationIcon(type), { Icon: "info", color: "text-neutral-600" });
  }

  assert.deepEqual(notificationIcon("VERIFICATION_APPROVED"), {
    Icon: "check",
    color: "text-green-600",
  });
  assert.deepEqual(notificationIcon("CUSTOM_ORDER_REQUEST"), {
    Icon: "custom",
    color: "text-amber-700",
  });
  assert.deepEqual(notificationIcon("FOLLOWED_MAKER_NEW_BLOG"), {
    Icon: "book",
    color: "text-neutral-500",
  });
  assert.deepEqual(notificationIcon("LISTING_REJECTED"), {
    Icon: "x",
    color: "text-red-500",
  });
  assert.deepEqual(notificationIcon("REVIEW_REPLY"), {
    Icon: "star",
    color: "text-amber-500",
  });
  assert.deepEqual(notificationIcon("FUTURE_EVENT"), {
    Icon: "bell",
    color: "text-neutral-500",
  });
});

test("the bell and full notification page consume the shared mapping", () => {
  for (const path of [
    "src/components/NotificationBell.tsx",
    "src/app/dashboard/notifications/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /import \{ notificationIcon \} from "@\/components\/notificationIcon";/);
    assert.doesNotMatch(source, /function typeIcon\(/);
    assert.match(source, /notificationIcon\(n\.type\)/);
  }
});
