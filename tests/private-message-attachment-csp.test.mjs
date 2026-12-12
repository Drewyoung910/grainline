import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

async function imageSources(enabled) {
  const javascript = ts.transpileModule(readFileSync("next.config.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, { exports, URL, process: { env: {
    CLOUDFLARE_R2_ACCOUNT_ID: "private-account", MESSAGE_PRIVATE_ATTACHMENTS_ENABLED: enabled,
  } }, require: name => {
    if(name === "@sentry/nextjs") return { withSentryConfig: value => value };
    if(name === "./src/lib/imageRemotePatterns") return { imageRemotePatternsFromValues: () => [] };
    throw Error(`Unexpected import ${name}`);
  } });
  const headers = await exports.default.headers();
  const csp = headers[0].headers.find(header => header.key === "Content-Security-Policy").value;
  return csp.split(";").find(directive => directive.trim().startsWith("img-src ")).trim().split(/\s+/);
}
test("private image redirects are allowed only on the exact configured account with the feature enabled", async () => {
  const host = "https://private-account.r2.cloudflarestorage.com";
  assert.equal((await imageSources("true")).includes(host), true);
  for(const disabled of [undefined,"false"]) assert.equal((await imageSources(disabled)).includes(host), false);
  assert.equal((await imageSources("true")).some(value => value.includes("*.r2.cloudflarestorage.com") || value === "https:"), false);
});
