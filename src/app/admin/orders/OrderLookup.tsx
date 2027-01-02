"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

export type OrderLookupResult = { id: string } | "invalid" | "missing" | "unavailable" | null;

const orderIdHelp = "Enter the full order ID. You can copy it from a support request that lists one.";

const notices = {
  invalid: orderIdHelp,
  missing: "No order found. Check the full order ID and try again.",
  unavailable: "Order lookup is temporarily unavailable. Please try again shortly.",
};

export default function OrderLookup({ page, findAction }: {
  page: number;
  findAction: (previous: OrderLookupResult, data: FormData) => Promise<OrderLookupResult>;
}) {
  const [reply, submit, pending] = useActionState(findAction, null);
  // A response belongs to the submitted value, never a later edit.
  const [value, setValue] = useState("");
  const [edited, setEdited] = useState(false);
  const result = edited ? null : reply;
  return (
    <form
      action={submit}
      role="search"
      className="mb-5"
      onSubmit={event => {
        if (pending) event.preventDefault();
        else setEdited(false);
      }}
    >
      <label htmlFor="order-lookup" className="block text-sm font-medium">Full order ID</label>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <input
          id="order-lookup"
          name="orderId"
          type="search"
          value={value}
          onChange={event => {
            setValue(event.currentTarget.value);
            setEdited(true);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby="order-lookup-hint"
          className="min-w-0 flex-1 basis-52 rounded-lg border border-neutral-300 px-3 py-2 text-base sm:text-sm"
          pattern={String.raw`\s*#?[A-Za-z0-9][A-Za-z0-9._:\-]{8,190}\s*`}
          title={orderIdHelp}
          required
        />
        <button className="btn btn-primary" disabled={pending} type="submit">Find order</button>
        {result && (
          <button
            className="btn btn-secondary" disabled={pending} type="submit" name="clear" value="yes" formNoValidate
            onClick={event => {
              event.preventDefault();
              setValue("");
              setEdited(true);
            }}
          >
            Clear
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-neutral-600" id="order-lookup-hint">
        Search all orders. For a short number, ask the buyer or maker to use “Copy full order ID” on the order page.
        A support request may also show the full ID.
        In a Case, follow the Order ID link to open the order directly.
      </p>
      <div className="mt-2 text-sm" role="status" aria-atomic="true">
        {pending ? "Checking order…" : typeof result === "string" ? notices[result] : result && (
          <Link
            href={`/admin/orders/${encodeURIComponent(result.id)}?orderPage=${page}`}
            prefetch={false}
            className="break-all font-medium underline underline-offset-4"
          >
            View order #{result.id}
          </Link>
        )}
      </div>
    </form>
  );
}
