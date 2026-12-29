import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const { hasSoldOutRequiredOption } = loadWithStubs("src/lib/listingVariantSelection.ts");
const ListingCard = loadWithStubs("src/components/ListingCard.tsx").default;
const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
  : node?.props ? [node, ...nodes(node.props.children)] : [];

function piece(id, extra = {}) {
  return {
    id, title: id, priceCents: 1200, currency: "usd", status: "ACTIVE",
    listingType: "IN_STOCK", stockQuantity: 5, photos: [], seller: { id: "shop" },
    ...extra,
  };
}

const pieces = [
  piece("blocked"), piece("alternative"), piece("plain"), piece("unknown"),
  piece("zero", { stockQuantity: 0 }), piece("made", { listingType: "MADE_TO_ORDER" }),
  piece("uncounted", { stockQuantity: null }),
];

// These groups are known to the catalog, never supplied by saved or similar.
const group = (...values) => ({ options: values.map((inStock, i) => ({ id: String(i), inStock })) });
const groups = new Map([
  ["blocked", [group(true), group(false, false)]],
  ["alternative", [group(true), group(false, true)]],
  ["plain", []],
]);

function fixture(rows, viewer = "buyer", fail = false) {
  const reads = [];
  const listingPublicCatalogPage = async (...args) => {
    reads.push(args);
    if (fail) throw new Error("catalog failed");
    const [, { listingIds }] = args;
    // An absent row (e.g. no longer public) is not a sold-out result.
    return { listings: listingIds.filter(id => groups.has(id)).reverse().map(id => piece(id, {
      stockQuantity: hasSoldOutRequiredOption(groups.get(id)) ? 0 : 5,
    })) };
  };
  const availability = loadWithStubs("src/lib/unavailableCardIds.ts", {
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage },
  });
  const deps = {
    "@/lib/unavailableCardIds": availability,
    "@/components/ListingCard": { default: ListingCard },
    "@clerk/nextjs/server": { auth: () => ({ userId: viewer && "clerk" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: viewer }) },
    "@/lib/userIdentityAccess": { userClerkGate: () => ({ id: viewer }) },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/sellerSavedListingAccess": {
      sellerOwnerSavedListingCount: () => rows.length,
      sellerOwnerSavedListingPage: () => rows.map(listing => ({ listing })),
    },
    "@/lib/sellerProfileSimilarListingAccess": {
      sellerActorSimilarListingCandidates: () => rows.map(row => ({
        ...row, sourcePriceCents: 1200, sourceTitle: "Source", sellerId: "shop",
        tagOverlap: 0n, categoryMatch: true, createdAt: new Date(0),
      })),
    },
    "@/lib/favoriteAccess": { ownerFavoriteListingIds: () => new Set(["alternative"]) },
    "@/lib/serverErrorLogger": { logServerError(error) { throw error; } },
    "@/lib/ratelimit": { getIP: () => "test", safeRateLimit: () => ({ success: true }) },
    "@/lib/privateResponse": { privateJson: data => Response.json(data) },
  };
  const saved = () => loadWithStubs("src/app/account/saved/page.tsx", deps).default({ searchParams: {} });
  async function similar(t) {
    const { GET } = loadWithStubs("src/app/api/listings/[id]/similar/route.ts", deps);
    const response = await GET({}, { params: { id: "source" } });
    t.mock.method(globalThis, "fetch", async () => response);
    const state = [];
    let cursor = 0, mounted = false;
    const Similar = loadWithStubs("src/components/SimilarItems.tsx", {
      ...deps,
      react: {
        useState(value) {
          const i = cursor++;
          if (!mounted) state[i] = value;
          return [state[i], next => { state[i] = next; }];
        },
        useEffect(run) { if (!mounted) run(); },
      },
    }).default;
    Similar({ listingId: "source" });
    await settle();
    mounted = true;
    cursor = 0;
    return Similar({ listingId: "source" });
  }
  return { reads, saved, similar };
}

function cards(tree) {
  return nodes(tree).filter(node => node.type === ListingCard);
}

for (const [surface, viewer] of [["saved", "buyer"], ["similar", "buyer"], ["similar", null]]) {
  test(`${surface} cards for ${viewer ?? "guest"} use confirmed catalog availability only`, async t => {
    const f = fixture(pieces, viewer);
    const displayed = cards(await f[surface](t));
    assert.equal(displayed.length, pieces.length);
    const unavailable = displayed.filter(node => renderToStaticMarkup(node).includes(">Unavailable<"));
    assert.deepEqual(unavailable.map(node => node.props.listing.id).sort(), ["blocked", "zero"]);
    assert.deepEqual(f.reads, [[viewer, { listingIds: displayed.map(node => node.props.listing.id)
      .filter(id => ["blocked", "alternative", "plain", "unknown"].includes(id)) }, 0, 4]]);
    assert.equal(displayed.find(node => node.props.listing.id === "alternative").props.initialSaved, !!viewer);
  });
}

test("a full saved page needs just two bounded catalog reads and keeps its own order", async () => {
  const rows = [...Array.from({ length: 23 }, (_, i) => piece("p" + i)), piece("blocked")];
  const f = fixture(rows);
  const displayed = cards(await f.saved());
  assert.deepEqual(displayed.map(node => node.props.listing.id), rows.map(row => row.id));
  assert.match(renderToStaticMarkup(displayed.at(-1)), />Unavailable</);
  assert.deepEqual(f.reads.map(([, , , limit]) => limit), [20, 4]);
});

test("a failed catalog read cannot remove saved pieces or invent an unavailable label", async () => {
  const f = fixture(pieces, "buyer", true);
  const displayed = cards(await f.saved());
  assert.deepEqual(displayed.map(node => node.props.listing.stockQuantity), pieces.map(row => row.stockQuantity));
});

test("saved sold, zero and made-to-order cards do not need a catalog request", async () => {
  const f = fixture([piece("sold", { status: "SOLD_OUT" }), piece("zero", { stockQuantity: 0 }),
    piece("made", { listingType: "MADE_TO_ORDER" })]);
  const displayed = cards(await f.saved());
  assert.deepEqual(f.reads, []);
  assert.match(renderToStaticMarkup(displayed[0]), />Sold out</);
  assert.match(renderToStaticMarkup(displayed[1]), />Unavailable</);
  assert.doesNotMatch(renderToStaticMarkup(displayed[2]), />Unavailable</);
});
