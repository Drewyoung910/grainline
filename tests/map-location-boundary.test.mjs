import assert from "node:assert/strict";
import test from "node:test";

import * as queryParams from "../src/lib/queryParams.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

function hookFixture(t) {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const requests = [];
  const timers = new Map();
  const events = new EventTarget();
  let nextTimer = 0;
  globalThis.window = {
    location: { href: "https://grainline.test/map" },
    setTimeout(fn, delay) {
      const id = ++nextTimer;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    geolocation: {
      getCurrentPosition(success, failure, options) {
        requests.push({ success, failure, options });
      },
    },
  } });

  const slots = [];
  const pendingEffects = [];
  let cursor = 0;
  let dirty = false;
  let active = true;
  const same = (a, b) => a && b && a.length === b.length
    && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], next => {
        if (!active) return;
        const value = typeof next === "function" ? next(slots[index]) : next;
        if (!Object.is(value, slots[index])) dirty = true;
        slots[index] = value;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { fn, deps };
      return slots[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (same(slots[index]?.deps, deps)) return;
      const cleanup = slots[index]?.cleanup;
      slots[index] = { deps };
      pendingEffects.push(() => {
        cleanup?.();
        slots[index].cleanup = fn();
      });
    },
  };
  const points = [];
  const locationModule = loadWithStubs("src/hooks/useApproximateLocation.ts", { react });
  const readApproximateLocation = locationModule["useApproximateLocation"];
  let result;
  function render() {
    let turns = 0;
    do {
      assert.ok(turns++ < 10, "location hook effects must converge");
      cursor = 0;
      dirty = false;
      result = readApproximateLocation(point => points.push(point));
      while (pendingEffects.length) pendingEffects.shift()();
    } while (dirty);
    return result;
  }
  t.after(() => {
    active = false;
    for (const slot of slots) slot?.cleanup?.();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  });
  render();
  return {
    points,
    requests,
    render,
    result: () => result,
    expire() {
      for (const [id, timer] of timers) {
        if (timer.delay !== 15_000) continue;
        timers.delete(id);
        timer.fn();
      }
      render();
    },
    pagehide() {
      window.dispatchEvent(new Event("pagehide"));
      render();
    },
  };
}

test("approximate location retires cancelled, expired, and navigated-away callbacks", t => {
  const fixture = hookFixture(t);
  fixture.result().detectLocation();
  fixture.render();
  assert.equal(fixture.result().locating, true);
  assert.deepEqual(fixture.requests[0].options, { enableHighAccuracy: false, timeout: 8000 });

  fixture.result().detectLocation();
  assert.equal(fixture.requests.length, 1, "one browser request remains in flight");
  fixture.result().resetLocation();
  fixture.render();
  fixture.requests[0].success({ coords: { latitude: 30, longitude: -97 } });
  fixture.render();
  assert.deepEqual(fixture.points, []);

  fixture.result().detectLocation();
  fixture.render();
  fixture.expire();
  assert.match(fixture.result().geoError, /timed out/u);
  fixture.requests[1].success({ coords: { latitude: 30, longitude: -97 } });
  fixture.render();
  assert.deepEqual(fixture.points, []);

  fixture.result().detectLocation();
  fixture.render();
  window.location.href = "https://grainline.test/browse";
  fixture.requests[2].success({ coords: { latitude: 30, longitude: -97 } });
  fixture.render();
  assert.deepEqual(fixture.points, []);

  window.location.href = "https://grainline.test/map";
  fixture.result().detectLocation();
  fixture.render();
  fixture.pagehide();
  fixture.requests[3].success({ coords: { latitude: 30, longitude: -97 } });
  fixture.render();
  assert.deepEqual(fixture.points, []);
});

test("Back and Forward cannot revive a map request at its original URL", t => {
  const f = hookFixture(t);
  const map = window.location.href;
  const start = "https://grainline.test/map#main-content";
  window.location.href = start;
  f.result().detectLocation();
  f.render();
  for (const href of [map, start]) {
    window.location.href = href;
    window.dispatchEvent(new Event("popstate"));
    f.render();
  }
  f.requests[0].success({ coords: { latitude: 30, longitude: -97 } });
  f.render();
  assert.deepEqual(f.points, []);
  assert.equal(f.result().geoError, null);
});

test("a fresh map request can start immediately after Back and ignores an earlier denial", t => {
  const f = hookFixture(t);
  f.result().detectLocation();
  f.render();
  window.location.href = "https://grainline.test/map?near=38%2C-90&zoom=10";
  window.dispatchEvent(new Event("popstate"));
  f.render();
  assert.equal(f.result().locating, false);
  f.result().detectLocation();
  f.render();
  assert.equal(f.requests.length, 2);
  f.requests[0].failure({ code: 1, PERMISSION_DENIED: 1 });
  f.render();
  assert.equal(f.result().locating, true);
  assert.equal(f.result().geoError, null);
  f.requests[1].success({ coords: { latitude: 30, longitude: -97 } });
  f.render();
  assert.deepEqual(f.points, [{ lat: "30.00", lng: "-97.00" }]);
});

test("approximate location accepts only finite bounded coordinates", t => {
  const fixture = hookFixture(t);
  for (const [latitude, longitude] of [[Infinity, 0], [91, 0], [0, -181]]) {
    fixture.result().detectLocation();
    fixture.render();
    fixture.requests.at(-1).success({ coords: { latitude, longitude } });
    fixture.render();
    assert.match(fixture.result().geoError, /Could not detect/u);
  }
  fixture.result().detectLocation();
  fixture.render();
  fixture.requests.at(-1).success({ coords: { latitude: 30.123456, longitude: -97.45678 } });
  fixture.render();
  assert.deepEqual(fixture.points, [{ lat: "30.12", lng: "-97.46" }]);
});

test("both map entry points share a cancellable coarse-location destination", () => {
  assert.equal(queryParams.nearbyMapHref("30.123456", "-97.45678"), "/map?near=30.12%2C-97.46&zoom=10");
  assert.equal(queryParams.nearbyMapHref("30.123456", "-97.45678", 12), "/map?near=30.12%2C-97.46&zoom=12");
  assert.equal(queryParams.nearbyMapHref("91", "0"), null);
  assert.equal(queryParams.nearbyMapHref("0", "NaN"), null);

  for (const path of ["src/components/MapNearMeButton.tsx", "src/components/MakersMapSection.tsx"]) {
    const pushes = [];
    let pointHandler;
    let resets = 0;
    const Component = loadWithStubs(path, {
      react: {
        useEffect() {},
        useId: () => "location-notice",
        useRef: current => ({ current }),
        useState: initial => [initial, () => {}],
      },
      "next/dynamic": { default: () => "map" },
      "next/navigation": { useRouter: () => ({ push: href => pushes.push(href) }) },
      "@/components/icons": { MapPin: "pin", Navigation: "navigation" },
      "@/hooks/useApproximateLocation": {
        useApproximateLocation(onPoint) {
          pointHandler = onPoint;
          return {
            locating: true,
            geoError: null,
            detectLocation() {},
            resetLocation() { resets += 1; },
          };
        },
      },
      "@/lib/queryParams": queryParams,
    }).default;
    const tree = path.includes("MakersMapSection")
      ? Component({ points: [], compact: true })
      : Component();
    const button = nodes(tree).find(node => node.type === "button");
    assert.equal(button.props["aria-label"], "Cancel location request", path);
    assert.equal(button.props["aria-describedby"], "location-notice", path);
    button.props.onClick();
    assert.equal(resets, 1, path);
    pointHandler({ lat: "30.12", lng: "-97.46" });
    const zoom = path.includes("MakersMapSection") ? 12 : 10;
    assert.deepEqual(pushes, [`/map?near=30.12%2C-97.46&zoom=${zoom}`], path);
  }
});

test("map links require one exact coordinate pair before honoring zoom", async () => {
  const Page = loadWithStubs("src/app/map/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/queryParams": queryParams,
    "@/components/MakersMapExplorer": { default: "explorer" },
    "@/components/MapNearMeButton": { default: "near-me" },
    "next/link": { default: "a" },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicMapMetros: async () => [],
      sellerPublicMapPoints: async () => [{
        id: "maker", displayName: "Maker", publicLat: 30, publicLng: -97,
        city: "Austin", state: "TX",
      }],
    },
  }).default;
  const read = async query => JSON.stringify(await Page({ searchParams: Promise.resolve(query) }));

  for (const near of ["", "30", "30,-97,", "30,-97,1", "30,-181", "NaN,0"]) {
    const invalid = await read({ near, zoom: "16" });
    assert.match(invalid, /invalid location/u);
    assert.match(invalid, /"initialCenter":null/u);
    assert.match(invalid, /"initialZoom":3/u);
  }
  assert.match(await read({ zoom: "16" }), /"initialZoom":3/u);
  assert.match(await read({ near: "0,-97" }), /"initialCenter":\{"lat":0,"lng":-97\}/u);
  assert.match(await read({ near: "30,-97", zoom: "7" }), /"initialZoom":7/u);
  assert.match(await read({ near: "30,-97", zoom: "99" }), /"initialZoom":18/u);
});

async function mapFeed(size, signedIn, near) {
  const viewer = signedIn ? "local-viewer" : null;
  const reads = [];
  const Page = loadWithStubs("src/app/map/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: signedIn ? "identity" : null }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: viewer }) },
    "@/lib/queryParams": queryParams,
    "@/components/MakersMapExplorer": { default: "explorer" },
    "@/components/MapNearMeButton": { default: "near-me" },
    "next/link": { default: "a" },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicMapMetros: async user => {
        reads.push(["metros", user]);
        return [{ id: "metro", slug: "austin", name: "Austin", state: "TX" }];
      },
      sellerPublicMapPoints: async (user, limit) => {
        reads.push(["points", user, limit]);
        return Array.from({ length: size }, (_, i) => ({
          id: String(i), displayName: "Shop " + i, publicLat: 30, publicLng: -97, city: "Austin", state: "TX",
        }));
      },
    },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve({ near }) });
  assert.deepEqual(reads, [["metros", viewer], ["points", viewer, 500]]);
  const items = nodes(tree);
  assert.ok(items.some(el => el.props?.href === "/makers/austin"));
  return { items, body: JSON.stringify(tree) };
}

test("an empty map offers Browse without mounting a location action or forwarding coordinates", async () => {
  for (const signedIn of [false, true]) {
    const { items, body } = await mapFeed(0, signedIn, "30,-97");
    assert.doesNotMatch(body, /"explorer"|"near-me"|Move the map|30,-97|nearby makers may be missing/);
    assert.match(body, /No shops to show on this map/);
    const link = items.find(el => el.props?.href === "/browse");
    assert.equal(link?.props.prefetch, false);
  }
});

test("the map explains the search limit only when the public feed reaches its cap", async () => {
  for (const count of [1, 499, 500]) {
    const { items, body } = await mapFeed(count, count === 500, "30,-97");
    const props = items.find(el => el.type === "explorer").props;
    assert.equal(props.points.length, count);
    assert.deepEqual(props.initialCenter, { lat: 30, lng: -97 });
    assert.ok(items.some(el => el.type === "near-me"));
    assert.doesNotMatch(body, /No shops to show|"href":"\/browse"/);
    if (count < 500) assert.doesNotMatch(body, /nearby makers may be missing/);
    else {
      assert.match(body, /search covers up to/);
      assert.match(body, /nearby makers may be missing/);
    }
  }
});
