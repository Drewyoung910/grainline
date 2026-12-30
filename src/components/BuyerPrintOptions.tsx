"use client";

import { useState } from "react";

type Receipt = {
  reference: string;
  placed: string;
  currency: string;
  pieceCount: number;
  items: { title: string; maker: string; options: string; quantity: string; amount: string }[];
  subtotal: string;
  delivery: string;
  tax: string;
  wrap: string | null;
  total: string;
};

const sheet = `
  body { max-width: 40rem; margin: 2rem auto; padding: 0 1rem; color: #2c1f1a;
    font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
  article header, main header > div { text-transform: uppercase; letter-spacing: .18em; font-size: .8rem; font-weight: 700; }
  h1 { font: 2.25rem/1.2 Georgia, serif; margin: .5rem 0 1rem; }
  p { margin: .4rem 0; }
  section { display: flex; justify-content: space-between; gap: 1rem; padding: .5rem 0;
    border-bottom: 1px solid #ddd5ca; break-inside: avoid; font-variant-numeric: tabular-nums; }
  section > span:last-child { white-space: nowrap; }
  main > div:last-child section:last-child { font-weight: 700; }
  small { display: block; font-size: .9rem; }
  section small { white-space: pre-wrap; }
  article { text-align: center; padding: 2rem 1rem; border: 1px solid #9b806b; }
  article h1 { margin-top: 2rem; }
  article small { margin-top: 8rem; }
  footer { margin: 2rem 0; }
  button { padding: .75rem 1rem; background: #2c1f1a; color: white; font: inherit;
    border: none; border-radius: .5rem; cursor: pointer; }
  @media print {
    footer { display: none; }
    body { margin: 0 auto; padding: 0; }
    main { display: table; table-layout: fixed; width: 100%; }
    main header { display: table-header-group; break-inside: avoid; }
    main header > * { display: inline-block; margin: 0 1rem .5rem 0; max-width: 100%; }
    main h1 { font-size: 1.25rem; }
    section { padding: .375rem 0; }
    main > div:last-child { break-inside: avoid; }
  }
`;

function add(parent: HTMLElement, tag: string, text = "") {
  const element = parent.ownerDocument.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}

// Even a product name or a variant can contain a price or a person's name.
function giftInsert(body: HTMLElement, pieces: number) {
  const card = add(body, "article");
  add(card, "header", "Grainline");
  add(card, "h1", "A gift for you");
  add(card, "p", pieces === 1 ? "One handmade piece" : `${pieces} handmade pieces`);
  add(card, "small", "For help with this gift, please ask the sender to check their order.");
}

function buyerReceipt(body: HTMLElement, receipt: Receipt) {
  const main = add(body, "main");
  const heading = add(main, "header");
  add(heading, "div", "Grainline");
  add(heading, "h1", "Order receipt");
  add(heading, "p", `Order #${receipt.reference}`);
  // Match the order page in the viewer's time zone, including near midnight.
  const placed = new Date(receipt.placed).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });
  add(heading, "p", `Placed ${placed}`);
  const items = add(main, "div");
  const totals = add(main, "div");
  function row(label: string, amount: string, item?: Receipt["items"][number]) {
    const line = add(item ? items : totals, "section");
    const text = add(line, "span", label);
    if (item) {
      add(text, "small", `Maker: ${item.maker}`);
      if (item.options) add(text, "small", item.options);
      add(text, "small", item.quantity);
    }
    add(line, "span", amount);
  }
  for (const item of receipt.items) row(item.title, item.amount, item);
  row("Items subtotal", receipt.subtotal);
  row("Delivery", receipt.delivery);
  row("Tax", receipt.tax);
  if (receipt.wrap) row("Gift wrapping", receipt.wrap);
  row(`Order total (${receipt.currency})`, receipt.total);
}

function openPreview(title: string, render: (body: HTMLElement) => void) {
  // Never print the surrounding account page or use its URL as the print header.
  const tab = window.open("about:blank", "_blank");
  if (!tab) return false;
  tab.opener = null;
  const doc = tab.document;
  doc.documentElement.lang = "en";
  doc.title = title;
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.append(viewport);
  add(doc.head, "style", sheet);
  render(doc.body);
  const tools = add(doc.body, "footer");
  add(tools, "button", "Print or save as PDF").addEventListener("click", () => tab.print());
  add(tools, "p", "For privacy, turn off headers and footers in your print settings.");
  return true;
}

// Both callers share exactly one recipient document. The renderer receives
// only a quantity, even when titles, options or notes contain an amount.
export function openGiftInsert(pieces: number) {
  return openPreview("Grainline gift insert", body => giftInsert(body, pieces));
}

export default function BuyerPrintOptions(receipt: Receipt) {
  const [blocked, setBlocked] = useState(false);

  function preview(gift: boolean) {
    const opened = gift
      ? openGiftInsert(receipt.pieceCount)
      : openPreview("Grainline order receipt", body => buyerReceipt(body, receipt));
    setBlocked(!opened);
  }

  return (
    <div className="space-y-2 border-t border-neutral-100 px-4 py-3 print:hidden">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => preview(false)}>Printable receipt</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => preview(true)}>Gift insert</button>
      </div>
      <p className="text-xs text-neutral-600">
        Each preview opens in a new tab. The gift insert shows only the piece count and leaves room for a note.
      </p>
      {blocked && <p role="alert" className="text-sm text-red-700">Allow pop-ups for Grainline and try again.</p>}
    </div>
  );
}
