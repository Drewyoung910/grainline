import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { managementCollectionState } from "../src/app/account/_components/managementCollectionState.ts";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("account management collection state", () => {
  it("turns the last successful removal into the real empty state and a zero count", () => {
    assert.deepEqual(
      managementCollectionState({
        initialTotal: 1,
        initialVisible: 1,
        removedCount: 1,
      }),
      {
        total: 0,
        visible: 0,
        showEmpty: true,
        showRefreshing: false,
      },
    );
  });

  it("does not claim the collection is empty while another page still has items", () => {
    assert.deepEqual(
      managementCollectionState({
        initialTotal: 25,
        initialVisible: 1,
        removedCount: 1,
      }),
      {
        total: 24,
        visible: 0,
        showEmpty: false,
        showRefreshing: true,
      },
    );
  });

  it("decrements a visible management count without hiding the remaining rows", () => {
    assert.deepEqual(
      managementCollectionState({
        initialTotal: 4,
        initialVisible: 4,
        removedCount: 1,
      }),
      {
        total: 3,
        visible: 3,
        showEmpty: false,
        showRefreshing: false,
      },
    );
  });
});

describe("Saved and Following mutation reconciliation", () => {
  it("reports confirmed button mutations to management providers", () => {
    const favorite = source("src/components/FavoriteButton.tsx");
    const blogSave = source("src/components/SaveBlogButton.tsx");
    const follow = source("src/components/FollowButton.tsx");

    assert.match(favorite, /if \(!res\.ok\)[\s\S]*return;[\s\S]*reportManagementChange\?\.\(listingId, next\)/);
    assert.match(blogSave, /if \(res\.ok\)[\s\S]*reportManagementChange\?\.\(slug, data\.saved\)/);
    assert.match(follow, /if \(res\.ok\)[\s\S]*reportManagementChange\?\.\(sellerProfileId, data\.following\)/);
  });

  it("optimistically removes Saved rows, updates tab totals, and refreshes server data", () => {
    const page = source("src/app/account/saved/page.tsx");
    const management = source("src/app/account/saved/SavedManagementSection.tsx");

    assert.match(page, /<SavedManagementItem key=\{l\.id\} itemKey=\{`listing:\$\{l\.id\}`\}>/);
    assert.match(page, /<SavedManagementItem key=\{p\.id\} itemKey=\{`post:\$\{p\.slug\}`\}>/);
    assert.match(management, /visibleListingTotal = tab === "listings" \? collection\.total : listingTotal/);
    assert.match(management, /visiblePostTotal = tab === "posts" \? collection\.total : postTotal/);
    assert.match(management, /if \(!saved\) removeItem\(`listing:\$\{listingId\}`\)/);
    assert.match(management, /if \(!saved\) removeItem\(`post:\$\{slug\}`\)/);
    assert.match(management, /router\.refresh\(\)/);
    assert.match(management, /collection\.showEmpty[\s\S]*collection\.showRefreshing/);
  });

  it("optimistically removes unfollowed makers and refreshes server data", () => {
    const page = source("src/app/account/following/page.tsx");
    const management = source("src/app/account/following/FollowingManagementSection.tsx");

    assert.match(page, /<FollowingManagementItem key=\{s\.id\} sellerProfileId=\{s\.id\}>/);
    assert.match(management, /if \(following\) return;/);
    assert.match(management, /next\.add\(sellerProfileId\)/);
    assert.match(management, /router\.refresh\(\)/);
    assert.match(management, /collection\.showEmpty[\s\S]*collection\.showRefreshing/);
  });
});
