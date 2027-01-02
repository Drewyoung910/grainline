"use client";

import { useState } from "react";
import { openGiftInsert } from "./BuyerPrintOptions";

type PackingItem = { title: string; quantity: number; options: string[] };

function add(parent: HTMLElement, tag: string, text = "") {
  const element = parent.ownerDocument.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}

export default function MakerPackingChecklist({ shortOrderId, giftWrapping, hasGiftNote, items }: {
  shortOrderId: string;
  giftWrapping: boolean;
  hasGiftNote: boolean;
  items: PackingItem[];
}) {
  const [blocked, setBlocked] = useState<{ items: PackingItem[]; preview: "workshop" | "gift" } | null>(null);
  // Two different orders can share the same short number.
  const refused = blocked?.items === items ? blocked.preview : null;
  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);
  const offerInsert = (giftWrapping || hasGiftNote) && Number.isSafeInteger(pieces) && pieces > 0;

  function preview() {
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      setBlocked({ items, preview: "workshop" });
      return;
    }
    tab.opener = null;
    setBlocked(null);
    const doc = tab.document;
    doc.documentElement.lang = "en";
    doc.title = "Workshop packing checklist";
    const viewport = doc.createElement("meta");
    viewport.name = "viewport";
    viewport.content = "width=device-width, initial-scale=1";
    doc.head.append(viewport);
    add(doc.head, "style", `
      body { margin: 2rem auto; max-width: 40rem; padding: 0 1rem; font: 1rem/1.5 system-ui, sans-serif;
        color: #2c1f1a; overflow-wrap: anywhere; }
      h1 { font: 2rem Georgia, serif; margin: 0; }
      section { position: relative; padding: 1rem 0 1rem 2rem; border-top: 1px solid #aaa; break-inside: avoid; }
      span { position: absolute; left: 0; font-size: 1.5rem; line-height: 1; }
      section p { margin: .2rem 0 0; white-space: pre-wrap; }
      button { padding: .7rem 1rem; font: inherit; cursor: pointer; }
      @media print {
        footer { display: none; }
        body { margin: 0 auto; padding: 0; line-height: 1.35; }
        main { display: table; table-layout: fixed; width: 100%; }
        header { display: table-header-group; break-inside: avoid; }
        header p { margin: .25rem 0; }
      }
    `);
    const main = add(doc.body, "main");
    const header = add(main, "header");
    add(header, "h1", "Packing checklist");
    add(header, "p", `Order #${shortOrderId}`);
    if (giftWrapping) add(header, "strong", "Gift wrapping requested");
    if (hasGiftNote) add(header, "p", "Gift note: see the order");
    add(header, "p", "Workshop copy only. Keep this sheet out of the package.");
    for (const { title, quantity, options } of items) {
      const row = add(main, "section");
      add(row, "span", "□");
      add(row, "strong", title);
      add(row, "p", `Quantity ${quantity}`);
      for (const option of options) add(row, "p", option);
      if (!options.length) add(row, "p", "No option details shown.");
    }
    const tools = add(doc.body, "footer");
    add(tools, "button", "Print or save as PDF").addEventListener("click", () => tab.print());
    add(tools, "p", "For privacy, turn off headers and footers in your print settings.");
  }

  return (
    <div className="space-y-2 border-t border-neutral-100 px-4 py-3 print:hidden">
      <button type="button" className="btn btn-secondary btn-sm" onClick={preview}>Preview packing checklist</button>
      <p className="text-xs text-neutral-600">For your workshop only. Previews open in a new tab.</p>
      {refused === "workshop" && (
        <>
          <p role="alert" className="text-sm text-neutral-700">
            The checklist didn’t open. Allow pop-ups for Grainline to print or check off items here.
          </p>
          <details className="text-sm text-neutral-800">
            <summary className="tool-toggle min-h-11 cursor-pointer py-2 font-medium">Use packing checklist here</summary>
            <p className="text-xs text-neutral-600">Checks are temporary and don’t update the order.</p>
            {giftWrapping && <p className="mt-2 font-medium">Gift wrapping requested</p>}
            {hasGiftNote && <p>Gift note: see the order</p>}
            <ul className="divide-y divide-neutral-100">
              {items.map(({ title, quantity, options }, i) => (
                <li key={i}>
                  <label className="flex cursor-pointer items-start gap-3 py-3">
                    <input type="checkbox" autoComplete="off" className="mt-0.5 size-5 shrink-0" />
                    <span className="min-w-0 wrap-anywhere">
                      <span className="block font-medium">Line {i + 1} · {title}</span>
                      Quantity {quantity}
                      {options.map((option, j) => <span key={j} className="block whitespace-pre-wrap">{option}</span>)}
                      {!options.length && <span className="block">No option details shown.</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {offerInsert && (
        <div className="space-y-2 border-t border-neutral-100 pt-3">
          <button type="button" className="btn btn-secondary btn-sm"
            onClick={() => setBlocked(openGiftInsert(pieces) ? null : { items, preview: "gift" })}>Preview gift insert</button>
          <p className="text-xs text-neutral-600">
            For the package. Includes the piece count and space for your note, without prices.
          </p>
          {refused === "gift" && (
            <p role="alert" className="text-sm text-neutral-700">
              The insert didn’t open. Allow pop-ups for Grainline to print or write this on a card.
              <span className="mt-1 block font-medium">
                A gift for you · {pieces === 1 ? "One handmade piece" : `${pieces} handmade pieces`}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
