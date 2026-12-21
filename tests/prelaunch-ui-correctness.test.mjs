import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("pre-launch UI correctness guardrails", () => {
  it("does not treat IME composition Enter events as search or message commands", () => {
    const composer = source("src/components/MessageComposer.tsx");
    assert.match(composer, /if \(e\.nativeEvent\.isComposing \|\| e\.nativeEvent\.keyCode === 229\) return;/);
    for (const path of ["src/components/SearchBar.tsx", "src/components/BlogSearchBar.tsx"]) {
      assert.match(source(path), /if \(e\.nativeEvent\.isComposing\) return;/);
    }
  });

  it("does not request an empty message submission from the Enter shortcut", () => {
    const composer = source("src/components/MessageComposer.tsx");

    assert.match(composer, /if \(e\.repeat\) return;/);
    assert.match(
      composer,
      // Also blocked while a send is pending, so Enter can't submit twice.
      /if \(canSend && !pending\) e\.currentTarget\.form\?\.requestSubmit\(\);/,
    );
  });

  it("shares category normalization across browse server, desktop, and mobile", () => {
    const browsePage = source("src/app/browse/page.tsx");
    const desktopFilters = source("src/components/FilterSidebar.tsx");
    const mobileFilters = source("src/components/MobileFilterBar.tsx");

    assert.equal((browsePage.match(/normalizeBrowseCategory\(sp\.category\)/g) ?? []).length, 2);
    assert.match(desktopFilters, /normalizeBrowseCategory\(pendingParams\.get\("category"\)\) \?\? ""/);
    assert.match(mobileFilters, /normalizeBrowseCategory\(searchParams\.get\("category"\)\) \?\? ""/);
  });

  it("visually selects default Any chips when no value is active", () => {
    const desktopFilters = source("src/components/FilterSidebar.tsx");
    const mobileFilters = source("src/components/MobileFilterBar.tsx");

    assert.match(desktopFilters, /aria-pressed=\{!pendingShips\} className=\{chipClass\(!pendingShips\)\}/);
    assert.match(desktopFilters, /aria-pressed=\{!pendingRating\} className=\{chipClass\(!pendingRating\)\}/);
    assert.match(mobileFilters, /aria-pressed=\{!draftShips\}[\s\S]{0,180}className=\{choicePillClass\(!draftShips\)\}/);
    assert.match(mobileFilters, /aria-pressed=\{!draftRating\}[\s\S]{0,180}className=\{choicePillClass\(!draftRating\)\}/);
  });

  it("keeps an in-flight custom-order request visible and blocks every dialog close path", () => {
    const form = source("src/components/CustomOrderRequestForm.tsx");

    assert.match(form, /submittingRef\.current = true;[\s\S]*?setSubmitting\(true\)/);
    assert.match(form, /function handleClose\(\) \{\s*if \(submittingRef\.current \|\| submitting\) return;/);
    assert.match(form, /useDialogFocus\(open, dialogRef, handleClose\)/);
    assert.match(form, /if \(e\.target === e\.currentTarget\) handleClose\(\)/);
    assert.equal((form.match(/onClick=\{handleClose\}/g) ?? []).length, 3);
    const closeButtons = form.match(/<button\b[^>]*onClick=\{handleClose\}[^>]*>/g) ?? [];
    assert.equal(closeButtons.filter((button) => /disabled=\{submitting\}/.test(button)).length, 2);
    assert.match(form, /disabled=\{submitting \|\| uncertain \|\| !hasUsefulCustomOrderDescription\(description\)\}/);
    assert.match(form, /if \(submittingRef\.current \|\| confirmedRef\.current \|\| uncertainRef\.current\) return/);
    assert.match(form, /aria-busy=\{submitting\}/);
    assert.match(form, /Sending your custom order request\. This dialog will remain open until it finishes\./);
    assert.match(form, /Sending request; close unavailable/);
    assert.match(form, /Sending request; cancel unavailable/);
  });

  it("associates custom-order labels and announces completion and failure", () => {
    const form = source("src/components/CustomOrderRequestForm.tsx");

    for (const id of ["descriptionId", "dimensionsId", "budgetId", "timelineId"]) {
      assert.match(form, new RegExp(`const ${id} = React\\.useId\\(\\)`));
      assert.match(form, new RegExp(`<label htmlFor=\\{${id}\\}`));
      assert.match(form, new RegExp(`id=\\{${id}\\}[\\s\\S]*?name=`));
    }

    assert.match(form, /if \(success\) successHeadingRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    assert.match(form, /role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-labelledby=\{successHeadingId\}/);
    assert.match(form, /ref=\{successHeadingRef\}[\s\S]*?id=\{successHeadingId\}[\s\S]*?tabIndex=\{-1\}/);
    assert.match(form, /aria-describedby=\{error \? errorId : undefined\}/);
    assert.match(form, /<p id=\{errorId\} role="alert"/);
  });

  it("reports browse and listing route-boundary failures to Sentry", () => {
    for (const path of ["src/app/browse/error.tsx", "src/app/listing/[id]/error.tsx"]) {
      const boundary = source(path);
      assert.match(boundary, /import \{ useEffect \} from "react"/);
      assert.match(boundary, /import \* as Sentry from "@sentry\/nextjs"/);
      assert.match(boundary, /useEffect\(\(\) => \{\s*console\.error\(error\);\s*Sentry\.captureException\(error\);\s*\}, \[error\]\)/);
    }
  });

  it("does not claim a failed admin render proves an action did not complete", () => {
    const boundary = source("src/app/admin/error.tsx");
    assert.match(boundary, /import \{ useEffect \} from "react"/);
    assert.match(boundary, /useEffect\(\(\) => \{\s*console\.error\(error\);\s*\}, \[error\]\)/);
    assert.match(boundary, /verify its current[\s\S]*state before trying again/);
    assert.doesNotMatch(boundary, /No action was completed/);
  });
});
