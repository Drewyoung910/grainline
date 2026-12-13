// Disposable PG17 only, after apply-ci-chain. Never use a developer or hosted DB.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import * as prismaModule from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadWithStubs as load } from "../../tests/helpers/load-with-stubs.mjs";
import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";

const url = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.search, "?sslmode=disable");
assert.equal(url.port, "55192");
const owner = new pg.Client({ connectionString: url.href });
const app = new URL(url);
app.username = "grainline_app_runtime";
app.password = randomUUID();
const prisma = new prismaModule.PrismaClient({ adapter: new PrismaPg({ connectionString: app.href }),
  log: [{ emit: "event", level: "query" }] });
let queries = 0;
prisma.$on("query", () => { queries++; });
const signature = "public.grainline_listing_public_catalog_page(jsonb,integer,integer)";
const metro = { id: "major", parentMetroId: null, latitude: 30, longitude: -97, radiusMiles: 30 };
const near = { locationLat: 30, locationLng: -97, locationRadiusMiles: 30 };
const stored = { metroId: metro.id };
const loadWithStubs = (file, modules) => load(process.env.CITY_SOURCE_ROOT ? process.env.CITY_SOURCE_ROOT + "/" + file : file, modules);
const stubs = {
  "@prisma/client": prismaModule,
  "@/lib/db": { prisma },
  "@/lib/dbUserContextState": loadWithStubs("src/lib/dbUserContextState.ts"),
  "@/lib/textLength": loadWithStubs("src/lib/textLength.ts"),
  "@/lib/locationPrivacy": loadWithStubs("src/lib/locationPrivacy.ts"),
  "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
  "@/lib/concurrency": loadWithStubs("src/lib/concurrency.ts"),
  "next/cache": { unstable_cache: read => read },
};
stubs["@/lib/dbUserContext"] = loadWithStubs("src/lib/dbUserContext.ts", stubs);
stubs["@/lib/listingPublicCatalogFilter"] = loadWithStubs("src/lib/listingPublicCatalogFilter.ts", {
  "./textLength.ts": stubs["@/lib/textLength"],
});
stubs["@/lib/sellerProfilePublicAccess"] = loadWithStubs("src/lib/sellerProfilePublicAccess.ts", stubs);
stubs["@/lib/listingVisibility"] = loadWithStubs("src/lib/listingVisibility.ts", stubs);
const catalog = loadWithStubs("src/lib/listingPublicCatalogAccess.ts", stubs);
stubs["@/lib/listingPublicCatalogAccess"] = catalog;
const { cityLocationFilter } = loadWithStubs("src/lib/cityCatalog.ts", stubs);

await owner.connect();
try {
  const { rows: [info] } = await owner.query(`SELECT current_user, current_database(),
    current_setting('server_version') AS version, current_setting('grainline.disposable_lab') AS marker`);
  assert.equal(info.current_user, "ci");
  assert.equal(info.current_database, "grainline_ci");
  assert.equal(info.marker, "city_proof");
  assertDisposablePostgresTarget(url.href, info.version, { expectedMajor: "17" });
  assert.equal((await owner.query('SELECT count(*) FROM public."User"')).rows[0].count, "0");
  await owner.query(`ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${app.password}'`);
  const [login] = await prisma.$queryRaw`SELECT session_user AS role`;
  assert.equal(login.role, app.username);
  const snapshot = async () => (await owner.query(`
    SELECT oid, proowner::regrole::text AS owner, proacl, proconfig, prosecdef,
           encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS fingerprint
      FROM pg_proc WHERE oid=$1::regprocedure`, [signature])).rows[0];
  const before = await snapshot();
  console.log("Catalog predecessor", before);
  await owner.query(`
    INSERT INTO public."Metro" (id,name,state,slug,latitude,longitude,"radiusMiles","isActive","createdAt","updatedAt")
      VALUES ('major','Central','TX','central-tx',30,-97,30,true,now(),now());
    INSERT INTO public."Metro" (id,name,state,slug,latitude,longitude,"radiusMiles","parentMetroId","isActive","createdAt","updatedAt")
      VALUES ('child','East','TX','east-tx',30,-97,5,'major',true,now(),now());
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test',k,'USER',false,now(),now()
      FROM unnest(ARRAY['stored','near','both','outside','buyer','other']) AS k;
    INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
      "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported",
      "vacationMode",lat,lng,"radiusMeters","publicMapOptIn","metroId")
      SELECT id,id,true,id,id,now(),now(),true,true,false,
        CASE WHEN id IN ('near','both') THEN 30 ELSE 32 END,-97,8047,false,'major'
        FROM public."User" WHERE id NOT IN ('buyer','other');
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt",category,"archivedAt","metroId","cityMetroId")
      SELECT id||'_'||n,id,'Example','Fixture',1000+n%4,'usd',
        CASE WHEN n=29 THEN 'DRAFT' WHEN n=30 THEN 'SOLD_OUT' ELSE 'ACTIVE' END::public."ListingStatus",
        'IN_STOCK',5,n=27,now(),now(),
        CASE WHEN id='near' THEN 'ART' WHEN id='stored' THEN 'TOOLS' ELSE 'FURNITURE' END::public."Category",
        CASE WHEN n=28 THEN now() END,
        CASE WHEN id IN ('stored','both') THEN 'major' END, CASE WHEN id='stored' THEN 'child' END
        FROM public."SellerProfile" CROSS JOIN generate_series(1,30) n;
    INSERT INTO public."Block" (id,"blockerId","blockedId","createdAt")
      VALUES ('buyer-block','buyer','stored',now()),('maker-block','near','other',now());
  `);
  // Tagged parent and child, plus shops in 60 cities with no tagged
  // pieces. Only the first of those cities has nearby public inventory.
  await owner.query(`
    INSERT INTO public."Metro" (id,name,state,slug,latitude,longitude,"radiusMiles","isActive","createdAt","updatedAt")
      SELECT 'place_'||n,'Town '||n,'TX','place-'||n,CASE WHEN n=1 THEN 30 ELSE 35+n*0.01 END,
        -97,10,true,now(),now() FROM generate_series(1,60) n;
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT id,id,id||'@example.test',id,'USER',false,now(),now() FROM public."Metro" WHERE id LIKE 'place_%';
    INSERT INTO public."SellerProfile" (id,"userId","ownerAccountActive","displayName",
      "displayNameNormalized","createdAt","updatedAt","chargesEnabled","stripeAccountSupported",
      "vacationMode",lat,lng,"metroId")
      SELECT id,id,true,id,id,now(),now(),true,true,false,latitude,longitude,id
      FROM public."Metro" WHERE id LIKE 'place_%';
  `);
  const cityHelpers = loadWithStubs("src/lib/cityCatalog.ts", stubs);
  const directory = process.env.CITY_SOURCE_ROOT ? cityHelpers : loadWithStubs("src/lib/cityDirectory.ts", stubs);
  const { getFooterMetros } = loadWithStubs("src/lib/footerMetros.ts", {
    ...stubs, "@/lib/cityCatalog": cityHelpers, "@/lib/cityDirectory": directory,
  });
  const started = performance.now();
  const queryStart = queries;
  const links = await directory.citiesWithPieces();
  console.log("Cold city directory", queries-queryStart, "queries", Math.round(performance.now()-started), "ms");
  if (!process.env.CITY_SOURCE_ROOT) assert.ok(queries-queryStart <= 5);
  assert.deepEqual(links.map(m => m.slug).sort(), ["central-tx", "east-tx", "place-1"]);
  assert.ok(links.every(m => !("latitude" in m || "longitude" in m)));
  assert.deepEqual((await getFooterMetros()).map(m => m.slug), ["central-tx", "place-1"]);
  const count = catalog.listingPublicCatalogCount;
  const read = catalog.listingPublicCatalogPage;
  assert.equal(await count(null, stored), 52);
  assert.equal(await count(null, near), 52);
  assert.equal(await count(null, { ...stored, ...near }), 26);
  const original = [stored, near, { ...stored, ...near }, { cityMetroId: "child" },
    { category: "ART" }, { ...near, sort: "price_asc", includeCategoryCounts: true }];
  const baseline = () => Promise.all(original.map(f => read("buyer", f, 0, 24)));
  const previous = await baseline();
  process.env.CITY_CATALOG_UNION_ENABLED = "true";
  if (!process.env.CITY_SOURCE_ROOT) {
    await owner.query(readFileSync("docs/rls-drafts/city-catalog.sql", "utf8"));
    const after = await snapshot();
    assert.notEqual(after.fingerprint, before.fingerprint);
    assert.deepEqual({ ...after, fingerprint: before.fingerprint }, before);
  }
  const current = await cityLocationFilter(null, metro);
  console.log("Stored 52, nearby 52, overlap 26. City result", current);
  assert.equal(current.count, 78, "each public city listing should be reachable once");
  assert.deepEqual(await baseline(), previous);
  assert.equal(await count(null, { ...stored, ...near }), 26);
  const child = { ...metro, id: "child", parentMetroId: metro.id, radiusMiles: 5 };
  assert.deepEqual(await cityLocationFilter(null, child), { filter: { cityMetroId: child.id }, count: 26 });
  assert.deepEqual(await cityLocationFilter("buyer", child), {
    filter: { ...near, locationRadiusMiles: 5 }, count: 52,
  });

  let pages = 0;
  for (const viewer of [null, "buyer", "other"]) {
    const shops = [["both", "FURNITURE"], ["near", "ART"], ["stored", "TOOLS"]]
      .filter(([id]) => !(viewer === "buyer" && id === "stored") && !(viewer === "other" && id === "near"));
    const { filter, count: total } = await cityLocationFilter(viewer, metro);
    assert.equal(total, shops.length * 26);
    const facets = await read(viewer, { ...filter, includeCategoryCounts: true }, 0, 0);
    assert.deepEqual(facets.categoryCounts, shops.map(([, key]) => key).sort().map(category => ({ category, count: 26 })));
    for (const category of [undefined, "ART", "TOOLS", "FURNITURE"]) {
      for (const sort of ["newest", "popular", "price_asc", "price_desc"]) {
        // All creation times and popularity tie. SQL uses descending id as the final key.
        const expected = shops.filter(([, key]) => !category || key === category)
          .flatMap(([id]) => Array.from({ length: 26 }, (_, i) => ({ id: id+"_"+(i+1), price: (i+1)%4 })))
          .sort((a,b) => (sort === "price_asc" ? a.price-b.price : sort === "price_desc" ? b.price-a.price : 0)
            || (a.id > b.id ? -1 : a.id < b.id ? 1 : 0)).map(item => item.id);
        for (const offset of [0, 24, 48, 72, 96]) {
          const results = await read(viewer, { ...filter, sort, category }, offset, 24);
          assert.equal(results.total, expected.length);
          assert.deepEqual(results.listings.map(item => item.id), expected.slice(offset, offset + 24));
          pages++;
        }
      }
    }
  }
  console.log(pages, "ordered pages matched for signed-out, buyer block and maker block");

  for (const bad of [{ includeMetroId: "major" }, { ...near, includeMetroId: "" },
    { ...near, includeMetroId: null }, { ...near, includeMetroId: 3 },
    { ...current.filter, metroId: "major" }, { ...current.filter, cityMetroId: "child" },
    { ...current.filter, locationLng: undefined }, { ...current.filter, locationLat: 91 }]) {
    await assert.rejects(count(null, bad), RangeError);
    await assert.rejects(prisma.$queryRaw`SELECT * FROM public.grainline_listing_public_catalog_page(
      ${JSON.stringify(bad)}::jsonb, 0, 0)`, err => err.meta?.code === "22023" ||
      err.meta?.driverAdapterError?.cause?.originalCode === "22023" || err.message.includes("22023"));
  }
  console.log("Invalid location, mixed modes and malformed inputs refused by app and SQL");
  process.env.CITY_CATALOG_UNION_ENABLED = "false";
  assert.deepEqual(await cityLocationFilter(null, metro), { filter: stored, count: 52 });
  await assert.rejects(owner.query(readFileSync("docs/rls-drafts/city-catalog.sql", "utf8")),
    /Unexpected city catalog predecessor/);
  await owner.query("ROLLBACK");
  assert.equal(await count(null, current.filter), 78);
  console.log("Existing filters, suburb fallback, opt-out and duplicate draft refusal passed");
  assert.deepEqual(await directory.citiesWithPieces(), links);
  await owner.query(`
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt",category,"metroId")
      SELECT 'scale_'||n,'both','Oak','Sample',1200,'usd','ACTIVE','IN_STOCK',5,false,
        now(),now(),'ART','major' FROM generate_series(1,5000) n;
    ANALYZE public."Listing";
  `);
  const largeStart = performance.now();
  const largeLinks = await directory.citiesWithPieces();
  console.log("5,120 listings, 62 cities", largeLinks.length, "links", Math.round(performance.now()-largeStart), "ms");
  assert.deepEqual(largeLinks, links);
  await owner.query(`UPDATE public."Listing" SET "metroId"=NULL,"cityMetroId"=NULL;
    UPDATE public."SellerProfile" SET "cityMetroId"='child' WHERE id='near'`);
  assert.deepEqual(await directory.citiesWithPieces(), links);
  await owner.query(`UPDATE public."SellerProfile" SET "vacationMode"=true WHERE id IN ('both','near')`);
  assert.deepEqual(await directory.citiesWithPieces(), []);
  console.log("Empty tag list, shop-only assignments and vacation exclusions passed");
} finally {
  await Promise.allSettled([prisma.$disconnect(), owner.end()]);
}
