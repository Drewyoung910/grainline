import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

test("batch uploads retain successful files when a later file fails", () => {
  const hook = source("src/hooks/useR2Upload.ts");
  const catchStart = hook.indexOf("} catch (e) {");
  const catchBody = hook.slice(catchStart, hook.indexOf("} finally {", catchStart));

  assert.match(catchBody, /uploaded\.length > 0 && uploaded\.length < files\.length/);
  assert.ok(
    catchBody.indexOf("onUploadComplete?.(uploaded)") < catchBody.indexOf("onUploadError?.("),
    "successful files must reach consumers before the partial-failure message",
  );
  assert.match(catchBody, /\$\{uploaded\.length\} of \$\{files\.length\} files uploaded successfully/);
  assert.match(catchBody, /return uploaded/);
  assert.doesNotMatch(catchBody, /return \[\]/);
});

test("remaining upload slots are enforced before any file upload starts", async () => {
  const rules = await import("../src/lib/uploadRules.ts");

  assert.doesNotThrow(() => rules.validateUploadSelectionCount("listingImage", 1, 1));
  assert.throws(
    () => rules.validateUploadSelectionCount("listingImage", 2, 1),
    /You can upload only 1 more listing photo\./,
  );
  assert.throws(
    () => rules.validateUploadSelectionCount("galleryImage", 1, 0),
    /No more gallery photos can be uploaded\./,
  );
  assert.throws(
    () => rules.validateUploadSelectionCount("messageImage", 7),
    /Up to 6 files can be uploaded for this message image\./,
  );

  const button = source("src/components/R2UploadButton.tsx");
  assert.ok(
    button.indexOf("validateUploadSelectionCount(endpoint, files.length, maxFiles)")
      < button.indexOf("files.forEach((file, index) => validateUploadSelection(endpoint, file, index))"),
    "selection count must be rejected before per-file validation and upload",
  );

  for (const [path, expression] of [
    ["src/components/PhotoManager.tsx", "maxFiles={max - photos.length}"],
    ["src/components/GalleryUploader.tsx", "maxFiles={maxImages - urls.length}"],
    ["src/components/CommissionRequestForm.tsx", "maxFiles={3 - referenceImageUrls.length}"],
  ]) {
    assert.match(source(path), new RegExp(expression.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), path);
  }
});
