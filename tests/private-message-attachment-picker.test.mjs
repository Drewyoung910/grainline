import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as uploadKey from "../src/lib/uploadKey.ts";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import * as rules from "../src/lib/privateMessageAttachmentInput.ts";

// Execute the actual picker's handlers with a tiny hook driver; this is a
// client-state regression, not native-browser or provider acceptance.
function picker(fetchImpl) {
  const hooks = [], effects = [], revoked = [], flags = [];
  let cursor = 0, images = [], fetches = 0, tree, serial = 0;
  const react = {
    useRef(value) { const id=cursor++; return hooks[id] ??= {current:value}; },
    useState(value) { const id=cursor++; if(!(id in hooks)) hooks[id]=value;
      return [hooks[id],next=>{hooks[id]=typeof next==="function"?next(hooks[id]):next;}]; },
    useEffect(run,deps) { const id=cursor++, previous=hooks[id];
      if(!previous || deps.some((dep,index)=>dep!==previous.deps[index])) {
        previous?.cleanup?.(); hooks[id]={deps,cleanup:null}; effects.push(()=>{hooks[id].cleanup=run();});
      }
    },
  };
  const jsx=(type,props)=>({type,props});
  const exports={};
  const javascript=ts.transpileModule(readFileSync("src/components/PrivateMessageAttachments.tsx","utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(javascript,{exports,File,FormData,AbortController,setTimeout,clearTimeout,
    URL:{createObjectURL:()=>`blob:preview-${++serial}`,revokeObjectURL:url=>revoked.push(url)},
    fetch:async (...args)=>{fetches++;return fetchImpl(...args);},
    require:name=>{
      if(name==="react")return react;
      if(name==="@/lib/uploadKey")return uploadKey;
      if(name==="@/lib/renderedAccountPrecondition")return renderedAccount;
      if(name==="react/jsx-runtime")return {jsx,jsxs:jsx};
      if(name==="@/lib/privateMessageAttachmentInput")return rules;
      throw Error(`Unexpected import ${name}`);
    }});
  function render(){cursor=0; tree=exports.default({conversationId:"thread",viewerId:"clerk",images,
    onChange:next=>{images=next;},disabled:false,onBlocked:flag=>flags.push(flag)});
    for(const effect of effects.splice(0))effect(); return tree;}
  function nodes(node){if(!node || typeof node!=="object")return [];
    return [node,...(Array.isArray(node.props?.children)?node.props.children:[node.props?.children]).flatMap(child=>Array.isArray(child)?child.flatMap(nodes):nodes(child))];}
  render();
  return {render,images:()=>images,flags,revoked,fetches:()=>fetches,
    async choose(files){const input=nodes(render()).find(node=>node.type==="input");
      return input.props.onChange({currentTarget:{files,value:"selected"}});},
    click(label){return nodes(render()).find(node=>node.type==="button" && node.props.children===label).props.onClick();},
    unmount(){for(const hook of hooks)hook?.cleanup?.();},
    alert(){return nodes(render()).find(node=>node.props?.role==="alert")?.props.children;},
    remove(){nodes(render()).find(node=>node.type==="button"&&node.props["aria-label"]?.startsWith("Remove ")).props.onClick();render();},
  };
}
const image=()=>new File([new Uint8Array([255,216,255,0])],"photo.jpg",{type:"image/jpeg"});

test("failed upload preserves earlier draft images and releases only removed local previews",async()=>{
  let call=0;
  const p=picker(async()=>++call===1?Response.json({key:"messagePrivateImage/clerk/thread/one.jpg"}):Response.json({error:"Temporary upload failure"},{status:502}));
  await p.choose([image(),image()]);p.render();
  assert.equal(p.images().length,1);assert.equal(p.alert(),"Temporary upload failure");
  assert.deepEqual(p.flags,[true]);
  p.click("Skip remaining");
  assert.deepEqual(p.flags,[true,false]);assert.equal(p.revoked.length,0);
  p.remove();assert.equal(p.images().length,0);assert.deepEqual(p.revoked,["blob:preview-1"]);
});
test("unscanned PDFs and over-count picks never reach the upload endpoint",async()=>{
  const p=picker(async()=>{throw Error("must not fetch");});
  await p.choose([new File(["pdf"],"file.pdf",{type:"application/pdf"})]);
  assert.match(p.alert(),/PDFs are not supported/);assert.equal(p.fetches(),0);
  p.click("Skip remaining");
  await p.choose(Array.from({length:7},image));assert.match(p.alert(),/up to 6 images/);assert.equal(p.fetches(),0);
});
test("unmount aborts pending work and revokes every completed local preview",async()=>{
  let call=0, aborted=false;
  const p=picker(async(_url,{signal})=>{
    if(++call===1)return Response.json({key:"messagePrivateImage/clerk/thread/one.jpg"});
    return new Promise((_resolve,reject)=>signal.addEventListener("abort",()=>{aborted=true;reject(Error("aborted"));}));
  });
  const pending=p.choose([image(),image()]);
  while(call<2)await new Promise(resolve=>setImmediate(resolve));
  p.unmount();await pending;
  assert.equal(aborted,true);assert.deepEqual(p.revoked,["blob:preview-1"]);
});

test("the picker does not split the final character in a long filename", async () => {
  const p = picker(async () => Response.json({ key: "messagePrivateImage/clerk/thread/image.jpg" }));
  const name = "x".repeat(199) + "😀";
  await p.choose([new File(["photo"], name + ".jpg", { type: "image/jpeg" })]);
  assert.equal(p.images()[0].name, name);
  p.unmount();
});

test("retry resumes with the failed file and never uploads a confirmed photo twice", async () => {
  const requested = [];
  const p = picker(async (_, init) => {
    assert.equal(init.headers[renderedAccount.RENDERED_ACCOUNT_HEADER], "clerk");
    assert.equal(init.redirect, "error");
    const name = init.body.get("file").name;
    requested.push(name);
    if (requested.length === 2) throw new Error("network");
    return Response.json({ key: "messagePrivateImage/clerk/thread/" + name });
  });
  await p.choose(["a.jpg", "b.jpg", "c.jpg"].map(name => new File(["photo"], name, { type: "image/jpeg" })));
  assert.equal(p.flags.at(-1), true);
  assert.equal(p.images().length, 1);
  await p.click("Retry remaining");
  assert.deepEqual(requested, ["a.jpg", "b.jpg", "b.jpg", "c.jpg"]);
  assert.deepEqual(Array.from(p.images(), i => i.name), ["a.jpg", "b.jpg", "c.jpg"]);
  assert.equal(p.flags.at(-1), false);
  assert.equal(p.alert(), undefined);
  p.unmount();
  assert.equal(p.revoked.length, 3);
});

test("stop releases Send immediately and ignores a late response from an abandoned upload", async () => {
  let done;
  const p = picker(() => new Promise(resolve => { done = resolve; }));
  const pending = p.choose([image(), image()]);
  p.click("Stop attaching");
  assert.equal(p.flags.at(-1), false);
  done(Response.json({ key: "messagePrivateImage/clerk/thread/late.jpg" }));
  await pending;
  assert.equal(p.images().length, 0);
  assert.equal(p.fetches(), 1);
  assert.equal(p.alert(), undefined);
});

test("a misleading success cannot attach a different thread or account's image", async () => {
  for (const result of [
    {key:"messagePrivateImage/clerk/other/photo.jpg"},
    {key:"messagePrivateImage/other/thread/photo.jpg"},
    {key:"messagePrivateImage/clerk/thread/photo.jpg",error:"Not saved"},
  ]) {
    const p = picker(async () => Response.json(result));
    await p.choose([image()]);
    assert.equal(p.images().length, 0);
    assert.equal(p.flags.at(-1), true);
    p.click("Skip remaining");
    assert.equal(p.flags.at(-1), false);
  }
});

test("skip a rejected image without losing the rest of the batch", async () => {
  let calls = 0;
  const p = picker(async () => ++calls === 2
    ? Response.json({ error: "Invalid file" }, { status: 400 })
    : Response.json({ key: "messagePrivateImage/clerk/thread/" + calls + ".jpg" }));
  await p.choose([image(), image(), image()]);
  assert.equal(p.flags.at(-1), true);
  await p.click("Skip this image and continue");
  assert.equal(calls, 3);
  assert.deepEqual(Array.from(p.images(), img => img.key.split("/").pop()), ["1.jpg", "3.jpg"]);
  assert.equal(p.flags.at(-1), false);
});

test("timeout during a response body keeps confirmed images and ignores a late result after retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0, signal, finish;
  const stalled = Promise.withResolvers();
  const p = picker(async (_, opts) => {
    if (++calls !== 2) return Response.json({ key: "messagePrivateImage/clerk/thread/" + calls + ".jpg" });
    signal = opts.signal;
    return { status: 200, json: () => new Promise(resolve => { finish = resolve; stalled.resolve(); }) };
  });
  const first = p.choose([image(), image()]);
  await stalled.promise;
  t.mock.timers.tick(90_000);
  assert.equal(signal.aborted, true);
  assert.match(p.alert(), /timed out/);
  assert.equal(p.flags.at(-1), true);
  await p.click("Retry remaining");
  finish({ key: "messagePrivateImage/clerk/thread/late.jpg" });
  await first;
  assert.equal(calls, 3);
  assert.deepEqual(Array.from(p.images(), img => img.key.split("/").pop()), ["1.jpg", "3.jpg"]);
  assert.equal(p.flags.at(-1), false);
});

test("mixed selection pauses on unsupported files without uploading them or losing later images", async () => {
  const uploaded = [];
  const p = picker(async (_, init) => {
    uploaded.push(init.body.get("file").name);
    return Response.json({ key: "messagePrivateImage/clerk/thread/" + uploaded.length + ".jpg" });
  });
  await p.choose([image(), new File(["pdf"], "spec.pdf", { type: "application/pdf" }), image()]);
  assert.match(p.alert(), /PDFs are not supported/);
  assert.equal(p.flags.at(-1), true);
  assert.deepEqual(uploaded, ["photo.jpg"]);
  await p.click("Skip this image and continue");
  assert.deepEqual(uploaded, ["photo.jpg", "photo.jpg"]);
  assert.equal(p.images().length, 2);
  assert.equal(p.flags.at(-1), false);
});
