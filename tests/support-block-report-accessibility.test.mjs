import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("support and reporting accessibility", () => {
  it("announces the support receipt and moves focus to its heading", () => {
    const form = source("src/components/SupportRequestForm.tsx");

    assert.match(form, /const receiptHeadingRef = useRef<HTMLHeadingElement>\(null\)/);
    assert.match(form, /if \(status === "success"\) receiptHeadingRef\.current\?\.focus\(\)/);
    assert.match(form, /role="status"\s+aria-live="polite"\s+aria-atomic="true"/);
    assert.match(form, /<h2 ref=\{receiptHeadingRef\} tabIndex=\{-1\}/);
  });

  it("manages focus throughout the block and report dialog", () => {
    const button = source("src/components/BlockReportButton.tsx");

    assert.match(button, /useDialogFocus\(open, dialogRef, handleClose\)/);
    assert.match(button, /if \(!open\) return;\s+if \(view === "report"\) reportReasonRef\.current\?\.focus\(\);\s+else menuFirstActionRef\.current\?\.focus\(\)/);
    assert.match(button, /ref=\{dialogRef\}\s+role="dialog"\s+aria-modal="true"/);
    assert.match(button, /aria-label="Report and block options"\s+tabIndex=\{-1\}/);
    assert.match(button, /onClick=\{open \? handleClose : handleOpen\}/);
    // No covering layer: the trigger takes its own second press. Outside
    // presses close the menu and never click through to the page.
    assert.doesNotMatch(button, /fixed inset-0/);
    assert.match(button, /document\.addEventListener\("click", outside, capture\)/);
    assert.match(button, /document\.removeEventListener\("click", outside, capture\)/);
    assert.match(button, /ref=\{menuFirstActionRef\}\s+onClick=\{handleBlock\}/);
    assert.match(button, /ref=\{reportReasonRef\}\s+id="report-reason"/);
  });

  it("announces report submission before restoring trigger focus", () => {
    const button = source("src/components/BlockReportButton.tsx");

    assert.match(button, /role="status"\s+aria-live="polite"\s+aria-atomic="true"/);
    assert.match(button, /reportCloseTimerRef\.current = window\.setTimeout\(handleClose, 1500\)/);
  });
});
