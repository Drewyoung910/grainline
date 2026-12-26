import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { htmlToText } from "../src/lib/emailText.ts";

// Render only. Use the actual footer substitution without initializing any delivery clients.
function templates() {
  const path = "src/lib/email.ts";
  const source = readFileSync(path, "utf8") + "\nexport { baseTemplate, injectEmailPreferenceLink };";
  const javascript = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const identity = value => value;
  const stubs = {
    "@/lib/env": { requiredProductionEnv: () => null },
    "@/lib/emailBaseUrl": { EMAIL_APP_URL: "https://example.test" },
    "@/lib/emailSuppression": { normalizeEmailAddress: identity },
    "@/lib/sanitize": { normalizeUserText: identity },
  };
  const exports = {};
  vm.runInNewContext(javascript, {
    exports, URL, process: { env: {} }, require: name => stubs[name] ?? {},
  }, { filename: path });
  return exports;
}

const { baseTemplate, injectEmailPreferenceLink, renderNewsletterConfirmationEmail } = templates();

test("newsletter confirmation offers a guest contact in both HTML and text", () => {
  const email = "guest@example.test";
  const confirmationUrl = "https://example.test/api/newsletter/confirm?token=fixture";
  const message = renderNewsletterConfirmationEmail({ email, confirmationUrl });
  const html = injectEmailPreferenceLink(message.html, null);
  assert.equal(message.to, email);
  assert.ok(html.includes('href="' + confirmationUrl + '"'));
  assert.match(html, /you can ignore this email/);
  assert.match(html, /href="mailto:support@thegrainline\.com"/);
  assert.match(html, /href="mailto:privacy@thegrainline\.com"/);
  assert.match(htmlToText(html), /newsletter[^\n]*privacy@thegrainline\.com/i);
  assert.doesNotMatch(html, /account\/settings|Email preferences|Unsubscribe|grainline\.invalid/);
});

test("standard footers still use settings or the recipient's unsubscribe link", () => {
  const template = baseTemplate("Subject", "<p>Message</p>");
  const account = injectEmailPreferenceLink(template, null);
  const optional = injectEmailPreferenceLink(template, "https://example.test/unsubscribe?token=fixture");
  assert.match(account, /href="https:\/\/example\.test\/account\/settings"[^>]*>Email preferences</);
  assert.match(optional, /href="https:\/\/example\.test\/unsubscribe\?token=fixture"[^>]*>Unsubscribe</);
  assert.doesNotMatch(account + optional, /privacy@thegrainline\.com|grainline\.invalid/);
});
