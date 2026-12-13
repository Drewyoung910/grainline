import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// Pull one exported function out of a client component without its imports.
function exportedFunction(path, name) {
  const source = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  let text = null;
  sf.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) text = node.getText(sf);
  });
  assert.ok(text, `${name} not found`);
  const js = ts.transpileModule(text.replace(/^export /u, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(`${js}\nreturn ${name};`)();
}

test("saved US phone numbers read the way people write them", () => {
  const format = exportedFunction("src/components/ShippingAddressForm.tsx", "formatUsPhoneForInput");
  assert.equal(format("+15125550199"), "(512) 555-0199");
  assert.equal(format("512.555.0199"), "(512) 555-0199");
  assert.equal(format("(512) 555-0199"), "(512) 555-0199");
  assert.equal(format(""), "");
  assert.equal(format("+44 20 7946 0958"), "+44 20 7946 0958");
  assert.equal(format("ext 12"), "ext 12");
});

test("checkout steps link back only from address and shipping", () => {
  const cart = readFileSync("src/app/cart/page.tsx", "utf8");
  assert.match(cart, /\(step === "address" \|\| step === "shipping"\)\s*&& !creatingSession/u);
  assert.match(cart, />\s*Continue to address\s*</u);
});
