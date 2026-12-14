import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => resolve(process.cwd(), path);

test("Workshop: orders to fulfill show the first piece, and keep the icon when it has no photo", () => {
  const { workshopAttentionRows } = loadWithStubs(source("src/lib/workshopQueue.ts"));
  const base = { ordersToShip: 1, orderNames: ["Keepsake box"], unreadMessages: 0, underReview: 0, rejected: 0, lowStock: [] };
  const photo = workshopAttentionRows({ ...base, orderImageUrl: "https://cdn.example/box.jpg" }).find((row) => row.key === "orders");
  assert.equal(photo.imageUrl, "https://cdn.example/box.jpg");
  const none = workshopAttentionRows(base).find((row) => row.key === "orders");
  assert.equal(none.imageUrl, null);
  assert.equal(none.icon, "truck");
});
