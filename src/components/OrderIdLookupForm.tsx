"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { parseOrderReferenceInput } from "@/lib/orderReferenceInput";
import type { OrderLookupResult } from "./OrderIdLookup";

type Props = { sale: boolean; pageNumbers: string[]; findAction: (input: string) => Promise<OrderLookupResult> };

export default function OrderIdLookupForm(props: Props) {
  const { sessionId, isLoaded } = useAuth();
  if (!isLoaded || !sessionId) return null;
  return <Lookup key={`${sessionId}:${props.sale}:${props.pageNumbers.join(",")}`} {...props} />;
}

function Lookup({ sale, pageNumbers, findAction }: Props) {
  const [value, setValue] = useState("");
  const [result, setResult] = useState<OrderLookupResult | { state: "pending" } | { state: "page"; positions: number[] } | null>(null);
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
    if (result.state === "short" || result.state === "invalid") input.current?.focus();
    else status.current?.focus();
  }, [result]);

  async function find() {
    const request = ++revision.current;
    // Short numbers can repeat. Only point to rows already shown here.
    const query = parseOrderReferenceInput([value]);
    if (query.kind === "suffix") {
      const positions = pageNumbers.flatMap((number, index) =>
        number.toUpperCase().endsWith(query.suffix) ? [index] : []);
      setResult({ state: "page", positions });
      return;
    }
    setResult({ state: "pending" });
    const match = await findAction(value).catch(() => ({ state: "error" as const }));
    if (request !== revision.current) return;
    if (match.state === "expired") setValue("");
    setResult(match);
  }

  return (
    <details className="mb-3 text-sm text-neutral-700 print:hidden" onToggle={e => {
      if (!e.currentTarget.open) reset("");
    }}>
      <summary className="cursor-pointer font-medium">Find an order</summary>
      <form className="mt-2 max-w-xl" method="post" role="search" onSubmit={event => {
        event.preventDefault();
        if (result?.state !== "pending") void find();
      }}>
        <label htmlFor="order-id" className="font-medium">Order number or full ID</label>
        <p id="order-id-hint">Short numbers search this page. Use “Copy full order ID” on an order page to search {sale ? "all your sales across every tab" : "all your purchases"}.</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input id="order-id" ref={input} type="search" value={value} required
            aria-describedby="order-id-hint" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={event => reset(event.target.value)}
            className="min-h-11 min-w-0 flex-1 basis-48 rounded-lg border border-neutral-300 px-3 text-base" />
          <button type="submit" disabled={result?.state === "pending"} className="btn btn-secondary">Find order</button>
        </div>
      </form>
      <div ref={status} tabIndex={-1} role="status" className="mt-2 wrap-anywhere">
        {result?.state === "pending" && "Checking…"}
        {result?.state === "page" && (result.positions.length === 0 ? (
          <p>No match on this page. Try another page{sale ? " or tab" : ""}, or open the order from your email.</p>
        ) : (
          <>
            <p>Short numbers can repeat. Check the items and date.</p>
            <ul className="flex flex-wrap gap-x-4">
              {result.positions.map(index => (
                <li key={index}>
                  <a className="inline-flex min-h-11 items-center underline underline-offset-4" href={`#listed-order-${index + 1}`}>
                    Show row {index + 1} · #{pageNumbers[index]}
                  </a>
                </li>
              ))}
            </ul>
          </>
        ))}
        {result?.state === "short" && "Short numbers can repeat. Compare them on this page or open the link in your email."}
        {result?.state === "invalid" && "Enter the order number or paste the full ID with its original capitalization."}
        {result?.state === "missing" && (sale ? "No matching sale in your shop." : "No matching purchase in your account.")}
        {result?.state === "expired" && "Your account or shop may have changed. Reload the page and try again."}
        {result?.state === "limited" && "Please wait before searching again."}
        {result?.state === "error" && "We couldn’t check this ID. Please try again."}
        {result?.state === "found" && (
          <a className="font-medium underline underline-offset-4" href={`/dashboard/${sale ? "sales" : "orders"}/${result.id}`}>
            View order <bdi>{result.id}</bdi>
          </a>
        )}
      </div>
    </details>
  );
}
