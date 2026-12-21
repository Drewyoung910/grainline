import assert from "node:assert/strict";
import test from "node:test";

import {
  cachedMakerCard,
  decodeMakerMapCard,
  readMakerCard,
} from "../src/lib/makerMapCards.ts";
import { nearestMakerPoints } from "../src/lib/makerMapPoints.ts";

const validCard = {
  id: "oak",
  name: "Oak Workshop",
  path: "/seller/oak--oak-workshop",
  avatarUrl: "https://images.example/avatar.jpg",
  photoUrl: null,
  guildLevel: "GUILD_MEMBER",
  isFoundingMaker: true,
  foundingMakerNumber: 12,
  city: "Austin",
  state: "TX",
  tagline: "Furniture made slowly.",
  rating: { avg: 4.8, count: 21 },
};

test("maker-card decoder accepts the bounded public response and rejects malformed fields", () => {
  assert.deepEqual(decodeMakerMapCard(validCard), validCard);
  assert.equal(decodeMakerMapCard({ ...validCard, path: "https://elsewhere.example/oak" }), null);
  assert.equal(decodeMakerMapCard({ ...validCard, isFoundingMaker: "yes" }), null);
  assert.equal(decodeMakerMapCard({ ...validCard, foundingMakerNumber: 2.5 }), null);
  assert.equal(decodeMakerMapCard({ ...validCard, rating: { avg: Number.NaN, count: 21 } }), null);
  assert.equal(decodeMakerMapCard({ ...validCard, rating: { avg: 4.8, count: -1 } }), null);
});

test("shared maker-card reads decode once, retain the final reader, and cache only valid results", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, options) => new Promise(resolve => {
    requests.push({ url, options, resolve });
  }));
  const cache = new Map();
  const first = [];
  const second = [];
  const leaveFirst = readMakerCard(cache, "oak", card => first.push(card));
  const leaveSecond = readMakerCard(cache, "oak", card => second.push(card));
  assert.equal(requests.length, 1);
  leaveFirst?.();
  assert.equal(requests[0].options.signal.aborted, false);
  requests[0].resolve({ ok: true, json: async () => validCard });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(first, []);
  assert.deepEqual(second, [validCard]);
  assert.deepEqual(cachedMakerCard(cache, "oak"), validCard);
  leaveSecond?.();

  const malformedCache = new Map();
  const malformed = [];
  readMakerCard(malformedCache, "oak", card => malformed.push(card));
  requests[1].resolve({ ok: true, json: async () => ({ ...validCard, name: 14 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(malformed, [null]);
  assert.equal(malformedCache.size, 0);
});

test("the final maker-card reader aborts its request and a later read retries", () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    requests.push({ url, options });
    return new Promise(() => {});
  };
  try {
    const cache = new Map();
    const leave = readMakerCard(cache, "oak", () => {});
    leave?.();
    assert.equal(requests[0].options.signal.aborted, true);
    assert.equal(cache.size, 0);
    readMakerCard(cache, "oak", () => {});
    assert.equal(requests.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("nearest maker points use the visible wrapped world without changing source coordinates", () => {
  const points = [
    { id: "west", lat: 52, lng: 178 },
    { id: "east", lat: 52, lng: -179.8 },
    { id: "south", lat: 49, lng: 179 },
    { id: "away", lat: 52, lng: -120 },
  ];
  const original = structuredClone(points);
  const center = { lat: 52, lng: 179.9 };
  const bounds = { contains: ([lng, lat]) => Math.abs(lng - center.lng) < 4 && lat >= 50 };
  assert.deepEqual(nearestMakerPoints(points, center, bounds).map(point => point.id), ["east", "west"]);
  assert.deepEqual(points, original);
});
