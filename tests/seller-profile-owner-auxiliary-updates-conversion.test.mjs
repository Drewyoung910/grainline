import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "prisma/migrations/20261020170000_prepare_seller_profile_owner_auxiliary_updates/migration.sql",
  "utf8",
);
const access = readFileSync("src/lib/sellerOwnerPrivateAccess.ts", "utf8");
const profilePage = readFileSync("src/app/dashboard/profile/page.tsx", "utf8");
const sellerPage = readFileSync("src/app/dashboard/seller/page.tsx", "utf8");
const provision = readFileSync("scripts/provision-runtime-db-role.sql", "utf8");

test("owner auxiliary SellerProfile writes are actor-bound fixed operations", () => {
  const metroStart = access.indexOf("export async function updateSellerOwnerMetroAssignment");
  const metroEnd = access.indexOf("export async function updateSellerOwnerProfile");
  assert.ok(metroStart >= 0 && metroEnd > metroStart, "metro helper slice must be non-empty");
  const metroHelper = access.slice(
    metroStart,
    metroEnd,
  );
  const avatarStart = access.indexOf("export async function clearSellerOwnerAvatar");
  const avatarEnd = access.indexOf("export async function toggleSellerOwnerFeaturedListing");
  assert.ok(avatarStart >= 0 && avatarEnd > avatarStart, "avatar helper slice must be non-empty");
  const avatarHelper = access.slice(
    avatarStart,
    avatarEnd,
  );
  assert.match(migration, /grainline_seller_owner_avatar_clear/u);
  assert.match(migration, /grainline_seller_owner_metro_assignment_update/u);
  assert.equal([...migration.matchAll(/current_setting\('app\.user_id', true\)/gu)].length, 2);
  assert.equal([...migration.matchAll(/SET search_path = pg_catalog/gu)].length, 2);
  assert.equal([...migration.matchAll(/actor\.banned = false/gu)].length, 2);
  assert.equal([...migration.matchAll(/actor\."deletedAt" IS NULL/gu)].length, 2);
  assert.match(access, /DbUserContextTransactionClient/u);
  assert.match(access, /grainline_seller_owner_avatar_clear/u);
  assert.match(access, /grainline_seller_owner_metro_assignment_update/u);
  assert.doesNotMatch(metroHelper, /sellerProfile\.updateMany/u);
  assert.doesNotMatch(avatarHelper, /sellerProfile\.updateMany/u);
  assert.match(profilePage, /withDbUserContext\(seller\.userId, async \(tx\)/u);
  assert.match(sellerPage, /updateSellerOwnerMetroAssignment\(client/u);
  assert.equal(
    [...provision.matchAll(/grainline_seller_owner_avatar_clear/g)].length,
    2,
  );
  assert.equal(
    [...provision.matchAll(/grainline_seller_owner_metro_assignment_update/g)].length,
    2,
  );
});

test("clearing shop coordinates also clears the derived public metro assignment", () => {
  const settingsStart = sellerPage.indexOf("await withDbUserContext(seller.userId");
  const settingsEnd = sellerPage.indexOf("} catch (error)", settingsStart);
  assert.ok(settingsStart >= 0 && settingsEnd > settingsStart, "settings transaction slice must be non-empty");
  const settingsTransaction = sellerPage.slice(
    settingsStart,
    settingsEnd,
  );
  assert.match(
    settingsTransaction,
    /updateSellerOwnerShopSettings\(client,[\s\S]*if \(location\.lat == null && location\.lng == null\)[\s\S]*updateSellerOwnerMetroAssignment\(client,[\s\S]*metroId: null,[\s\S]*cityMetroId: null/u,
  );
  const coordinateStart = sellerPage.indexOf("// Assign metro geography when coordinates are present");
  const coordinateEnd = sellerPage.indexOf('revalidatePath(`/seller/${seller.id}`)', coordinateStart);
  assert.ok(coordinateStart >= 0 && coordinateEnd > coordinateStart, "coordinate section slice must be non-empty");
  const coordinateSection = sellerPage.slice(coordinateStart, coordinateEnd);
  assert.match(
    coordinateSection,
    /if \(location\.lat != null && location\.lng != null\)[\s\S]*findOrCreateMetro[\s\S]*withDbUserContext\(seller\.userId,[\s\S]*updateSellerOwnerMetroAssignment\(client/u,
  );
});
