import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CASE_DESCRIPTION_BODY_MAX_CODE_POINTS,
  CASE_DESCRIPTION_BODY_MAX_UTF8_BYTES,
  normalizeCaseDescriptionBody,
} from "../src/lib/caseMessageBody.ts";

describe("Case-opening description durable text bounds", () => {
  it("counts the minimum in Unicode code points after sanitization", () => {
    assert.deepEqual(normalizeCaseDescriptionBody("😀".repeat(19)), {
      ok: false,
      reason: "too_short",
    });
    assert.equal(normalizeCaseDescriptionBody("😀".repeat(20)).ok, true);
  });

  it("keeps ampersands as typed and still bounds the stored length", () => {
    // Sanitizing no longer turns "&" into "&amp;", so a full-length body of
    // ampersands is stored exactly as typed; one more is too long.
    assert.deepEqual(normalizeCaseDescriptionBody("&".repeat(CASE_DESCRIPTION_BODY_MAX_CODE_POINTS)), {
      ok: true,
      body: "&".repeat(CASE_DESCRIPTION_BODY_MAX_CODE_POINTS),
    });
    assert.deepEqual(normalizeCaseDescriptionBody("&".repeat(CASE_DESCRIPTION_BODY_MAX_CODE_POINTS + 1)), {
      ok: false,
      reason: "too_long",
    });
  });

  it("accepts the exact code-point and database-byte boundary", () => {
    const body = "😀".repeat(CASE_DESCRIPTION_BODY_MAX_CODE_POINTS);
    const result = normalizeCaseDescriptionBody(body);
    assert.equal(new TextEncoder().encode(body).byteLength, CASE_DESCRIPTION_BODY_MAX_UTF8_BYTES);
    assert.deepEqual(result, { ok: true, body });
  });
});
