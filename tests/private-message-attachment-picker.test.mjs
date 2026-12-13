import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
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
  vm.runInNewContext(javascript,{exports,File,FormData,AbortController,
    URL:{createObjectURL:()=>`blob:preview-${++serial}`,revokeObjectURL:url=>revoked.push(url)},
    fetch:async (...args)=>{fetches++;return fetchImpl(...args);},
    require:name=>{
      if(name==="react")return react;
      if(name==="react/jsx-runtime")return {jsx,jsxs:jsx};
      if(name==="@/lib/privateMessageAttachmentInput")return rules;
      throw Error(`Unexpected import ${name}`);
    }});
  function render(){cursor=0; tree=exports.default({conversationId:"thread",images,
    onChange:next=>{images=next;},disabled:false,onUploading:flag=>flags.push(flag)});
    for(const effect of effects.splice(0))effect(); return tree;}
  function nodes(node){if(!node || typeof node!=="object")return [];
    return [node,...(Array.isArray(node.props?.children)?node.props.children:[node.props?.children]).flatMap(child=>Array.isArray(child)?child.flatMap(nodes):nodes(child))];}
  render();
  return {render,images:()=>images,flags,revoked,fetches:()=>fetches,
    async choose(files){const input=nodes(render()).find(node=>node.type==="input");
      return input.props.onChange({currentTarget:{files,value:"selected"}});},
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
  assert.deepEqual(p.flags,[true,false]);assert.equal(p.revoked.length,0);
  p.remove();assert.equal(p.images().length,0);assert.deepEqual(p.revoked,["blob:preview-1"]);
});
test("unscanned PDFs and over-count picks never reach the upload endpoint",async()=>{
  const p=picker(async()=>{throw Error("must not fetch");});
  await p.choose([new File(["pdf"],"file.pdf",{type:"application/pdf"})]);
  assert.match(p.alert(),/PDFs are not supported/);assert.equal(p.fetches(),0);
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
