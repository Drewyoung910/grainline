"use client";

import { useId, useState, useTransition } from "react";
import { sellerMilestones } from "./milestones";

const format = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const labels = {
  shop_started: "Shop started",
  listing_created: "Latest listing created",
  payment_recorded: "Latest paid order",
  marked_shipped: "Last marked shipped",
  pickup_ready: "Last marked ready for pickup",
};

export function SellerMilestones({ userId }: { userId: string }) {
  const id = useId();
  const [dates, setDates] = useState<Awaited<ReturnType<typeof sellerMilestones>>>();
  const [pending, start] = useTransition();
  const expanded = pending || dates !== undefined;
  return (
    <div className="mt-2 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        disabled={pending}
        className="py-1 font-medium underline underline-offset-4"
        onClick={() => {
          if (expanded) return setDates(undefined);
          start(async () => setDates(await sellerMilestones(userId).catch(() => null)));
        }}
      >
        {pending ? "Loading shop dates…" : expanded ? "Hide shop dates" : "View shop dates"}
      </button>
      <div id={id} aria-live="polite" className="max-w-sm whitespace-normal">
        {dates === null && <p>Shop dates unavailable. Check your admin access and try again.</p>}
        {dates && (
          <>
            <dl className="my-2 space-y-1">
              {(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
                const value = dates[key];
                return (
                  <div key={key} className="flex justify-between gap-3">
                    <dt>{labels[key]}</dt>
                    <dd>{value ? <time dateTime={value}>{format.format(Date.parse(value))}</time> : "No record"}</dd>
                  </div>
                );
              })}
            </dl>
            <p className="text-neutral-600">UTC dates from retained records, including drafts and refunded orders.
              Labels can mark orders shipped automatically. These dates don’t show when the maker was online.</p>
          </>
        )}
      </div>
    </div>
  );
}
