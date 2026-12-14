import { carrierTrackingUrl } from "../src/lib/carrierTracking.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(fullPath);
    if (/\.(tsx?|jsx?)$/.test(entry.name)) return [fullPath];
    return [];
  });
}

describe("link security", () => {
  it("keeps target blank links on a noopener/noreferrer rel", () => {
    const offenders = [];
    for (const file of [...walk("src/app"), ...walk("src/components")]) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/<(?:a|Link)\b[^>]*target="_blank"[^>]*>/g)) {
        const tag = match[0];
        if (!/rel="[^"]*(?:noopener|noreferrer)[^"]*"/.test(tag)) {
          offenders.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
        }
      }
    }

    assert.deepEqual(offenders, []);
  });

  it("encodes tracking numbers before building carrier links", () => {
    const number = "A &admin=1#test";
    for (const [carrier, host, key] of [
      ["UPS", "www.ups.com", "tracknum"], ["USPS", "tools.usps.com", "tLabels"],
      ["FedEx", "www.fedex.com", "trknbr"], [" Fed Ex ", "www.fedex.com", "trknbr"],
      ["DHL", "www.dhl.com", "tracking-id"], ["DHL Express", "www.dhl.com", "tracking-id"],
    ]) {
      const url = new URL(carrierTrackingUrl(carrier, number));
      assert.equal(url.origin, "https://" + host);
      assert.deepEqual([...url.searchParams], [[key, number]]);
      assert.equal(url.hash, "");
    }
    for (const carrier of [null, "", "Other", "Pickups", "Local FedEx partner"]) {
      assert.equal(carrierTrackingUrl(carrier, number), null);
    }
    for (const value of [null, "", " ", "\ud800"]) assert.equal(carrierTrackingUrl("UPS", value), null);
  });

  it("encodes client-supplied navigation values before building URLs", () => {
    const recentlyViewed = fs.readFileSync("src/components/RecentlyViewed.tsx", "utf8");
    const searchBar = fs.readFileSync("src/components/SearchBar.tsx", "utf8");
    const blogSearchBar = fs.readFileSync("src/components/BlogSearchBar.tsx", "utf8");

    assert.match(recentlyViewed, /new URLSearchParams\(\{ ids: ids\.join\(","\) \}\)/);
    assert.doesNotMatch(recentlyViewed, /ids=\$\{ids\.join\(","\)\}/);

    assert.match(searchBar, /new URLSearchParams\(\{ category \}\)/);
    assert.match(searchBar, /encodeURIComponent\(slug\)/);
    assert.doesNotMatch(searchBar, /category=\$\{option\.value\}/);
    assert.doesNotMatch(searchBar, /\/blog\/\$\{slug\}/);

    assert.match(blogSearchBar, /encodeURIComponent\(slug\)/);
    assert.doesNotMatch(blogSearchBar, /\/blog\/\$\{s\.slug\}/);
  });
});
