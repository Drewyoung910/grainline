import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AdminPinGate from "@/components/AdminPinGate";
import LocalDate from "@/components/LocalDate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { publicSellerPath } from "@/lib/publicPaths";
import { userStaffSellerTimeline } from "@/lib/userStaffAccess";

export const metadata: Metadata = { title: "Shop timeline — Admin" };

const retainedViewDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function DateFact({ label, value }: { label: string; value: Date | null }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-neutral-100 py-2 last:border-b-0">
      <dt className="text-neutral-600">{label}</dt>
      <dd className="text-right font-medium">
        {value ? <LocalDate date={value} /> : "No record"}
      </dd>
    </div>
  );
}

function StatusFact({ label, active }: { label: string; active: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-neutral-100 py-2 last:border-b-0">
      <dt className="text-neutral-600">{label}</dt>
      <dd className="font-medium">{active ? "Yes" : "No"}</dd>
    </div>
  );
}

export default async function AdminSellerTimelinePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return <AdminPinGate />;

  const { id } = await params;
  if (!/^[A-Za-z0-9._:-]{1,191}$/u.test(id)) notFound();
  const timeline = await userStaffSellerTimeline(getOrderStaffReadClient(), {
    actorId: staff.id,
    targetUserId: id,
  });

  return (
    <div className="space-y-6">
      <Link href="/admin/users" className="text-sm font-medium underline-offset-4 hover:underline">
        ← Users
      </Link>

      {!timeline ? (
        <div className="card-section p-5">
          <h1 className="font-display text-2xl font-semibold">No shop found</h1>
          <p className="mt-2 text-sm text-neutral-600">
            This account does not currently have a shop profile.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-neutral-500">Shop timeline</p>
              <h1 className="font-display text-2xl font-semibold">{timeline.displayName}</h1>
            </div>
            <Link
              href={publicSellerPath(timeline.sellerProfileId, timeline.displayName)}
              className="btn btn-secondary btn-sm"
            >
              View public shop
            </Link>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <section className="card-section p-5">
              <h2 className="font-semibold">Current shop state</h2>
              <dl className="mt-3 text-sm">
                <StatusFact label="Payments enabled" active={timeline.chargesEnabled} />
                <StatusFact label="Accepting new orders" active={timeline.acceptingNewOrders} />
                <StatusFact label="Vacation mode" active={timeline.vacationMode} />
                <StatusFact label="Local pickup" active={timeline.allowLocalPickup} />
                <StatusFact label="Flat-rate fallback configured" active={timeline.hasFlatRateShipping} />
              </dl>
            </section>

            <section className="card-section p-5">
              <h2 className="font-semibold">Listings and orders</h2>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-neutral-600">Listing records</dt>
                  <dd className="font-medium">{timeline.listingCount.toLocaleString("en-US")}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-neutral-600">Active public listings</dt>
                  <dd className="font-medium">{timeline.activePublicListingCount.toLocaleString("en-US")}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-neutral-600">Paid orders</dt>
                  <dd className="font-medium">{timeline.paidOrderCount.toLocaleString("en-US")}</dd>
                </div>
              </dl>
            </section>

            <section className="card-section p-5">
              <h2 className="font-semibold">Retained shop traffic</h2>
              <p className="mt-3 font-display text-3xl font-semibold">
                {timeline.retainedProfileViews.toLocaleString("en-US")}
              </p>
              <p className="mt-2 text-sm text-neutral-600">
                Deduplicated daily shop views retained from
                {timeline.firstRetainedViewDay && timeline.latestRetainedViewDay ? (
                  <>
                    {" "}{retainedViewDay.format(timeline.firstRetainedViewDay)} through{" "}
                    {retainedViewDay.format(timeline.latestRetainedViewDay)}.
                  </>
                ) : " no recorded days."}
              </p>
            </section>
          </div>

          <section className="card-section p-5">
            <h2 className="font-semibold">Recorded milestones</h2>
            <p className="mt-1 text-sm text-neutral-600">
              Dates come from existing account, listing, order, and fulfillment records.
            </p>
            <dl className="mt-3 text-sm">
              <DateFact label="Account created" value={timeline.accountCreatedAt} />
              <DateFact label="Shop created" value={timeline.shopCreatedAt} />
              <DateFact label="First listing created" value={timeline.firstListingAt} />
              <DateFact label="Latest listing created" value={timeline.latestListingAt} />
              <DateFact label="First paid order" value={timeline.firstPaidAt} />
              <DateFact label="Latest paid order" value={timeline.latestPaidAt} />
              <DateFact label="First shipment" value={timeline.firstShippedAt} />
              <DateFact label="First pickup marked ready" value={timeline.firstPickupReadyAt} />
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
