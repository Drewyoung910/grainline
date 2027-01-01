"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { Search } from "@/components/icons";
import LocalDate from "@/components/LocalDate";
import { orderNumber } from "@/lib/orderNumber";
import type { OrderLookupResult } from "./OrderIdLookup";

type Props = { sale: boolean; findAction: (input: string) => Promise<OrderLookupResult> };

export default function OrderIdLookupForm(props: Props) {
  const { sessionId, isLoaded } = useAuth();
  if (!isLoaded || !sessionId) return null;
  return <Lookup key={`${sessionId}:${props.sale}`} {...props} />;
}

function Lookup({ sale, findAction }: Props) {
  const [value, setValue] = useState("");
  const [result, setResult] = useState<OrderLookupResult | { state: "pending" } | null>(null);
  const revision = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLDivElement>(null);

  function reset(next: string) {
    revision.current++;
    setValue(next);
    setResult(null);
  }

  useEffect(() => {
    const hide = () => reset("");
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  }, []);

  useEffect(() => {
    if (!result || result.state === "pending") return;
    if (result.state === "invalid") input.current?.focus();
    else status.current?.focus();
  }, [result]);

  async function find() {
    const request = ++revision.current;
    setResult({ state: "pending" });
    const match = await findAction(value).catch(() => ({ state: "error" as const }));
    if (request !== revision.current) return;
    if (match.state === "expired") setValue("");
    setResult(match);
  }

  return (
    <div className="text-sm text-neutral-700 print:hidden">
      <form className="flex max-w-md items-center gap-2" method="post" role="search" onSubmit={event => {
        event.preventDefault();
        if (result?.state !== "pending") void find();
      }}>
        <div className="flex min-h-11 min-w-0 flex-1 items-center rounded-full border border-neutral-200 bg-white pl-4 focus-within:ring-2 focus-within:ring-neutral-300">
          <Search size={16} className="shrink-0 text-neutral-500" />
          <input id="order-number" ref={input} type="search" value={value} required
            aria-label="Order number" placeholder="Order number"
            autoComplete="off" autoCapitalize="characters" spellCheck={false}
            onChange={event => reset(event.target.value)}
            className="min-w-0 flex-1 bg-transparent px-3 text-base focus-visible:shadow-none focus-visible:outline-none sm:text-sm" />
        </div>
        <button type="submit" disabled={result?.state === "pending"} className="btn btn-secondary">Find</button>
      </form>
      <div ref={status} tabIndex={-1} role="status" className="wrap-anywhere focus:outline-none [&:not(:empty)]:mt-2">
        {result?.state === "pending" && "Checking…"}
        {result?.state === "invalid" && "Enter the order number from your email or order page, like #AB12CD34."}
        {result?.state === "missing" && (result.partial
          ? "That number isn’t in your newest 500 orders. Open the order from its email instead."
          : sale ? "No order with that number in your shop." : "No order with that number in your account.")}
        {result?.state === "expired" && "Your account or shop may have changed. Reload the page and try again."}
        {result?.state === "limited" && "Please wait a moment before searching again."}
        {result?.state === "error" && "We couldn’t search just now. Please try again."}
        {result?.state === "found" && (
          <ul className="max-w-md divide-y divide-neutral-100 rounded-2xl bg-white shadow-sm ring-1 ring-stone-200/60">
            {result.matches.map(match => (
              <li key={match.id}>
                <a className="flex min-h-11 flex-wrap items-baseline gap-x-2 px-4 py-3 hover:underline"
                  href={`/dashboard/${sale ? "sales" : "orders"}/${match.id}`}>
                  <span className="font-medium text-neutral-900">Order #{orderNumber(match.id)}</span>
                  {match.title && <bdi className="min-w-0">{match.title}</bdi>}
                  {match.placedAt && <span className="text-neutral-500"><LocalDate date={match.placedAt} dateOnly /></span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
