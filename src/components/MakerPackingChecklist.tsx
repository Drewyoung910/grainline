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
  const [blocked, setBlocked] = useState(false);
  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);
  const offerInsert = (giftWrapping || hasGiftNote) && Number.isSafeInteger(pieces) && pieces > 0;

  function preview() {
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      setBlocked(true);
      return;
    }
    tab.opener = null;
    setBlocked(false);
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
      <p className="text-xs text-neutral-600">Opens in a new tab. For your workshop only.</p>
      {offerInsert && (
        <div className="space-y-2 border-t border-neutral-100 pt-3">
          <button type="button" className="btn btn-secondary btn-sm"
            onClick={() => setBlocked(!openGiftInsert(pieces))}>Preview gift insert</button>
          <p className="text-xs text-neutral-600">
            Opens in a new tab. For the package. Shows only the piece count and leaves space for a handwritten note.
          </p>
        </div>
      )}
      {blocked && <p role="alert" className="text-sm text-red-700">Allow pop-ups for Grainline and try again.</p>}
    </div>
  );
}
