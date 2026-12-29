import Link from "next/link";
import type { readMapCoverage } from "@/lib/adminMapCoverage";
import type { readCatalogCoverage, CatalogListingType } from "@/lib/adminCatalogCoverage";
import { date, number, portion } from "./format";

function CoverageRequestTime({ at }: { at: Date }) {
  return (
    <time className="mt-2 block text-xs text-neutral-600" dateTime={at.toISOString()}>
      Requested {date.format(at)} at {at.toISOString().slice(11, 16)} UTC
    </time>
  );
}

export function MapCoverage({ report, requestedAt }: {
  report: Awaited<ReturnType<typeof readMapCoverage>> | undefined;
  requestedAt: Date;
}) {
  const extra = report ? report.full.shops - report.home.shops : 0;
  const extraStates = report ? report.full.states - report.home.states : 0;
  return (
    <section id="map-coverage" aria-labelledby="map-coverage-title" className="scroll-mt-24">
      <h2 id="map-coverage-title" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Map coverage</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare shops that opted in to the public map. Shops can share a pin and may have no active listings.
        Counts use the signed-out feeds before clustering or zooming. They don’t measure nearby inventory or visits.
        We can’t tell how often someone saw an empty area on the map.
      </p>
      {report === undefined ? (
        <Link href="/admin/metrics?coverage=map#map-coverage" prefetch={false}
          className="inline-block py-3 text-sm font-medium underline underline-offset-4">
          Check maps now
        </Link>
      ) : report === null ? (
        <p className="mt-3 text-sm" role="status">Map counts are temporarily unavailable. Reload to retry the map report.</p>
      ) : (
        <>
          <CoverageRequestTime at={requestedAt} />
          {report.full.shops === 0 ? (
            <p className="mt-3 text-sm">No shops on either map.</p>
          ) : (
            <>
              {report.full.shops === 500 && (
                <p className="mt-3 text-sm text-amber-900">
                  The full map reached its 500-shop limit, so more shops may be missing.
                  Use these counts to assess what the map shows. They can understate the number of shops in a state.
                </p>
              )}
              {report.full.states > 0 && (
                <p className="mt-3 text-sm tabular-nums">
                  States represented by a single shop on the full map:{" "}
                  <strong>{portion(report.full.singleShopStates, report.full.states)}</strong>.
                  {report.moreShopsOnFullMap > 0 && (
                    <> Of the states with just one shop on the homepage,{" "}
                      <strong>{portion(report.moreShopsOnFullMap, report.home.singleShopStates)}</strong>{" "}
                      have more shops on the full map. Check the homepage limit before recruiting more makers.</>
                  )}
                </p>
              )}
              <div className="mt-3 rounded-2xl bg-white px-3 sm:px-4">
                <table className="w-full table-fixed text-left text-sm tabular-nums">
                  <caption className="sr-only">Public shop coverage by map</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="w-1/2 py-3">Coverage</th>
                      <th scope="col" className="py-3 text-right">Home</th>
                      <th scope="col" className="py-3 text-right">Full map</th>
                    </tr>
                  </thead>
                  <tbody>
                    {([
                      ["shops", "Shops"],
                      ["states", "States represented"],
                      ["singleShopStates", "States with only one shop"],
                      ["unmatched", "Shops without a recognized state"],
                    ] as const).map(([key, label]) => (
                      <tr key={key} className="border-t border-neutral-100">
                        <th scope="row" className="py-2 font-normal">{label}</th>
                        <td className="py-2 text-right">{report.home[key]}</td>
                        <td className="py-2 text-right">{report.full[key]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 max-w-3xl text-sm text-neutral-600">
                State counts use public shop labels that match one of the 50 U.S. states.
                {" "}{extra > 0 && `The full map includes ${extra} additional shop${extra === 1 ? "" : "s"} beyond the homepage limit of 200. `}
                {extraStates > 0 && `The homepage limit leaves out ${extraStates} state${extraStates === 1 ? "" : "s"} represented on the full map. `}
                {report.full.unmatched > 0 && "Shops with unmatched labels count toward shops only. "}
              </p>
              <p className="mt-2 text-sm text-neutral-600">
                Compare the <Link href="/#shop-map" prefetch={false} className="underline underline-offset-4">homepage preview</Link>
                {" "}and the <Link href="/map" prefetch={false} className="underline underline-offset-4">full map</Link>.
                Your signed-in view may show different shops.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

export const catalogViews = [
  { key: "1", label: "All listings", type: undefined },
  { key: "stock", label: "In stock", type: "IN_STOCK" },
  { key: "made", label: "Made to order", type: "MADE_TO_ORDER" },
] as const;

export function CategoryCoverage({ report, requestedAt, interestAvailable, listingType }: {
  listingType?: CatalogListingType;
  interestAvailable: boolean;
  report: Awaited<ReturnType<typeof readCatalogCoverage>> | undefined;
  requestedAt: Date;
}) {
  const viewLabel = catalogViews.find(view => view.type === listingType)?.label ?? "All listings";
  const scope = listingType ? `marked “${viewLabel}”` : "";
  const categories = report?.categories ?? [];
  const requested = categories.filter(row => row.requests > 0);
  const gapVolume = (row: typeof categories[number]) => row.listings === 0 ? row.requests : 0;
  const gaps = requested.filter(row => row.listings === 0);
  // Preserve catalog order for equal counts and all other rows.
  const ordered = [...categories].sort((a, b) => gapVolume(b) - gapVolume(a));
  return (
    <section id="category-coverage" aria-labelledby="coverage-title" className="scroll-mt-24">
      <h2 id="coverage-title" data-scroll-anchor="" tabIndex={-1} className="font-display text-2xl">Category coverage</h2>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">
        Compare public listings with open Commission Room requests by category.
        The table includes only named categories as seen by signed-out visitors.
      </p>
      {report !== undefined && (
        <nav aria-label="Listing type for category coverage" className="mt-3 flex flex-wrap gap-2 text-sm">
          {catalogViews.map(view => (
            <Link key={view.key} prefetch={false} href={`/admin/metrics?coverage=${view.key}#category-coverage`}
              aria-current={view.type === listingType ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium ${view.type === listingType
                ? "bg-[#30231d] text-white" : "bg-white text-neutral-800 hover:bg-neutral-100"}`}>
              {view.label}
            </Link>
          ))}
        </nav>
      )}
      {report === undefined ? (
        <Link href="/admin/metrics?coverage=1#category-coverage" prefetch={false}
          className="inline-block py-3 text-sm font-medium underline underline-offset-4">
          Check categories now
        </Link>
      ) : report === null ? (
        <p className="mt-3 text-sm" role="status">Category counts are temporarily unavailable. Reload to retry the category report.</p>
      ) : (
        <>
          {listingType && (
            <p className="mt-3 max-w-3xl text-sm text-neutral-600">
              Only listings {scope} are counted.
              {listingType === "IN_STOCK" && (
                <> Each listing needs at least one unit in stock. If it has variants, every group needs an in-stock option.</>
              )}{" "}
              Requests include all types of work.
              Other listing types may cover a request. Each view takes a fresh snapshot.
            </p>
          )}
          <CoverageRequestTime at={requestedAt} />
          <p className="mt-3 text-sm font-medium tabular-nums">
            {report.total === 0 ? (listingType ? `No public listings ${scope} in Browse.` : "No public listings in Browse.") : (
              <>{portion(report.total - report.unassigned, report.total)} public listings{listingType && ` ${scope}`} have a category.
                {report.unassigned > 0 && <> Listings without a category: {number.format(report.unassigned)}.</>}
              </>
            )}
          </p>
          <p className="mt-1 max-w-3xl text-sm tabular-nums">
            {report.namedRequests === 0 ? "No open public requests with a category." : (
              <>Categories with requests but no public listings{listingType && ` ${scope}`}:{" "}
                <strong>{portion(gaps.length, requested.length)}</strong> of those with requests.
                {" "}They account for <strong>{portion(report.requestsWithoutListings, report.namedRequests)}</strong> of categorized requests.
                {gaps.length > 0 && " Categories with no matching listings appear first, starting with the most briefs. Open the request counts below to read the briefs."}
                {report.requestsWithoutListings > 0 && report.unassigned > 0 && " Uncategorized listings may cover some of these requests."}
              </>
            )}
          </p>
          <div className="mt-3 rounded-2xl bg-white px-3 sm:px-4">
            <table className="w-full table-fixed text-left text-sm tabular-nums [overflow-wrap:anywhere]">
              <caption className="sr-only">{viewLabel} and open custom requests by category</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-2/5 py-3">Category</th>
                  <th scope="col" className="py-3 text-right">{listingType ? viewLabel : "Listings"}</th>
                  <th scope="col" className="py-3 text-right">Requests</th>
                </tr>
              </thead>
              <tbody>
                {ordered.map(({ key, label, listings, requests }) => (
                  <tr key={key} className="border-t border-neutral-100">
                    <th scope="row" className="py-2 font-medium">
                      {label}
                      {listings === 0 && requests > 0 && (
                        <span className="block text-xs text-amber-900">{listingType ? "No match in this view" : "Requests only"}</span>
                      )}
                    </th>
                    <td className="text-right">{listings > 0 ? (
                      <Link href={`/browse?category=${key}${listingType ? `&type=${listingType}` : ""}`} prefetch={false}
                        aria-label={`View ${label} listings${scope ? ` ${scope}` : ""} (${number.format(listings)} public)`}
                        className="inline-block min-w-10 py-2 underline underline-offset-4">
                        {number.format(listings)}
                      </Link>
                    ) : 0}</td>
                    <td className="text-right">{requests > 0 ? (
                      <Link href={`/commission?category=${key}`} prefetch={false}
                        aria-label={`View ${label} requests (${number.format(requests)} public)`}
                        className="inline-block min-w-10 py-2 underline underline-offset-4">
                        {number.format(requests)}
                      </Link>
                    ) : 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 max-w-3xl text-sm text-neutral-600">
            {!listingType && "These counts include made-to-order pieces. "}
            Listing type alone cannot confirm stock, selectable options or delivery.
            A request may already have replies. Counts can exceed the cards you see because of page limits,
            account visibility or requests closing after the report ran.
            Open a count to review the listings or requests visible to your account. Requests alone don’t establish unmet demand.
            {interestAvailable && <>{" "}See{" "}
              <a className="underline underline-offset-4" href="#commission-interest">48-hour maker interest</a>{" "}
              for all categories together, including closed requests.</>}
          </p>
        </>
      )}
    </section>
  );
}
