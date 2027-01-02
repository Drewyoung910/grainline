import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import { caseThreadActivity } from "./helpers/case-thread-activity.mjs";
import * as apiError from "../src/lib/apiError.ts";
import * as money from "../src/lib/money.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));
const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
  : node?.props ? [node, ...nodes(node.props.children)] : [];
const byType = (tree, type) => nodes(tree).filter(n => n.type === type).map(n => n.props);
const denied = () => Response.json({error:"Denied"}, {status:403});

function fixture(t, actor, respond = denied, items = [{listingId:"tray",title:"Tray",quantity:1}]) {
  const requests = [], prompts = [], visits = [];
  const activity = caseThreadActivity();
  const old = globalThis.window;
  globalThis.window = { confirm(message) { prompts.push(message); return true; } };
  t.after(() => { if (old === undefined) delete globalThis.window; else globalThis.window = old; });
  t.mock.method(globalThis,"fetch",async (url, init) => {
    const action = url.split("/").at(-1);
    requests.push(action);
    return respond(action, init);
  });
  function control(name, props) {
    const slots = [];
    let i;
    const Component = loadWithStubs("src/components/"+name+".tsx",{
      "@/components/CaseThreadActivity": activity,
      "@/lib/money":money, "@/lib/apiError":apiError,
      "@/hooks/useR2Upload":{shrinkLargeImageForRouteUpload:async file => file},
      "@/lib/uploadRules":{UPLOAD_MAX_COUNTS:{caseEvidenceImage:4},validateUploadFile(){},validateUploadSelection(){}},
      "@/lib/caseMessageBody":{CASE_MESSAGE_BODY_MAX_CODE_POINTS:5000},
      "next/navigation":{useRouter:()=>({refresh(){},push(href){visits.push(href);}})},
      react:{
        useRef:value => slots[i++] ??= {current:value},
        useId:()=>name,
        useState(value){
          const k=i++;
          if (!(k in slots)) slots[k]=value;
          return [slots[k],v=>{slots[k]=typeof v==="function"?v(slots[k]):v;}];
        },
      },
    }).default;
    return () => { i=0; return Component({caseId:"one",threadHref:"/thread",...props}); };
  }
  const replyProps={attachmentsEnabled:true};
  const reply = control("CaseReplyBox",replyProps);
  const decision = actor==="staff"
    ? control("CaseResolutionPanel",{orderId:"order",queueHref:"/admin/cases",currency:"usd",orderTotalCents:1000,
      canRestoreStock:true,restorableItems:items})
    : control("CaseParticipantActions",{actor,canMark:true,marked:false,pendingClose:false,canEscalate:true});
  const field = () => byType(reply(),"textarea")[0];
  const picker = () => byType(reply(),"input")[0];
  return {
    requests, prompts, visits, field, picker,
    decisionAlert:()=>byType(decision(),"p").find(p=>p.role==="alert")?.children,
    pauseImages:()=>{replyProps.attachmentsEnabled=false;},
    draft:value=>field().onChange({target:{value}}),
    choose:(input=picker(), count=1)=>input.onChange({target:{files:Array.from({length:count},()=>new File(["mock"],"test.jpeg"))}}),
    submit:()=>reply().props.onSubmit({preventDefault(){}}),
    replyButtons:()=>byType(reply(),"button"),
    decisions:()=>byType(decision(),"button"),
    decisionInputs:()=>byType(decision(),"input"),
    decisionForm:()=>byType(decision(),"form")[0],
  };
}

for (const [actor, index] of [["buyer",1],["seller",0],["staff",2]]) {
  test(actor+" cannot decide during an upload or while holding unsent evidence",async t=>{
    const pending=Promise.withResolvers();
    const f=fixture(t,actor,action=>action==="attachments"?pending.promise:denied());
    const previous=f.decisions()[index];
    f.choose();
    await tick();
    await previous.onClick();
    assert.deepEqual(f.requests,["attachments"]);
    assert.ok(f.decisions().every(b=>b.disabled));
    pending.resolve(Response.json({key:"fixture-only"}));
    await tick();
    await previous.onClick();
    assert.deepEqual(f.requests,["attachments"]);
    assert.equal(f.prompts.length,0);
    assert.ok(f.decisions().every(b=>b.disabled));
    f.replyButtons().find(b=>b.children==="Remove").onClick();
    assert.ok(f.decisions().every(b=>!b.disabled));
  });

  test(actor+" cannot decide over a text draft or a reply that is still sending",async t=>{
    const pending=Promise.withResolvers();
    const f=fixture(t,actor,action=>action==="messages"?pending.promise:denied());
    const stale=f.decisions()[index];
    f.draft("Please check these measurements.");
    await stale.onClick();
    assert.deepEqual(f.requests,[]);
    assert.ok(f.decisions().every(b=>b.disabled));
    const sending=f.submit();
    await stale.onClick();
    assert.deepEqual(f.requests,["messages"]);
    pending.resolve(denied());
    await sending;
    assert.ok(f.decisions().every(b=>b.disabled));
    assert.equal(f.field().value,"Please check these measurements.");
    f.draft("");
    assert.ok(f.decisions().every(b=>!b.disabled));
  });

  test(actor+" cannot start a new reply or upload during a decision",async t=>{
    const pending=Promise.withResolvers();
    const f=fixture(t,actor,()=>pending.promise);
    const stale=f.picker(), field=f.field();
    const deciding=f.decisions()[index].onClick();
    field.onChange({target:{value:"late draft"}});
    f.choose(stale);
    await tick();
    assert.equal(f.requests.length,1);
    assert.equal(f.field().value,"");
    assert.ok(f.picker().disabled && f.field().disabled);
    pending.resolve(denied());
    await deciding;
    await tick();
    assert.ok(!f.picker().disabled && !f.field().disabled);
  });
}

test("fresh controls do not offer escalation after selecting evidence",async t=>{
  const upload=Promise.withResolvers();
  const f=fixture(t,"buyer",action=>action==="attachments"?upload.promise:denied());
  f.choose();
  await tick();
  const escalate=f.decisions()[1];
  if (!escalate.disabled) await escalate.onClick();
  upload.resolve(Response.json({key:"fixture-only"}));
  await tick();
  assert.deepEqual(f.requests,["attachments"]);
  assert.equal(f.prompts.length,0);
});

test("a pending reply blocks resolution until confirmation",async t=>{
  const accepted=Promise.withResolvers();
  const f=fixture(t,"buyer",action=>action==="messages"?accepted.promise:denied());
  f.draft("Please check.");
  const sending=f.submit();
  assert.ok(f.decisions().every(b=>b.disabled));
  accepted.resolve(Response.json({caseId:"one",id:"confirmed",attachments:[]},{status:201}));
  await sending;
  assert.ok(f.decisions().every(b=>!b.disabled));
  assert.equal(f.field().value,"");
});

test("unconfirmed reply keeps a lock until the sender returns and deliberately clears it",async t=>{
  const f=fixture(t,"seller",()=>Response.json({error:"unknown"},{status:503}));
  f.draft("Please check.");
  await f.submit();
  assert.ok(f.decisions().every(b=>b.disabled));
  f.replyButtons().find(b=>b.children==="Return to draft").onClick();
  assert.equal(f.field().value,"Please check.");
  assert.ok(f.decisions().every(b=>b.disabled));
  f.draft("");
  assert.ok(f.decisions().every(b=>!b.disabled));
});

test("blank text and a refused oversized selection never strand an idle case",async t=>{
  const f=fixture(t,"buyer");
  f.draft("  ");
  f.choose(f.picker(),5);
  await tick();
  assert.ok(f.decisions().every(b=>!b.disabled));
  await f.decisions()[1].onClick();
  assert.deepEqual(f.requests,["escalate"]);
  assert.ok(!f.field().disabled);
});

test("failed image remains a draft until it is removed",async t=>{
  const f=fixture(t,"seller");
  f.choose();
  await tick();
  assert.ok(f.decisions().every(b=>b.disabled));
  f.replyButtons().find(b=>b.children==="Remove").onClick();
  assert.ok(f.decisions().every(b=>!b.disabled));
});

test("staff see the whole-order fulfillment consequence only with stock controls", t => {
  const tray = { listingId: "tray", title: "Tray", quantity: 1 };
  const bowl = { listingId: "bowl", title: "Bowl", quantity: 1 };
  for (const items of [[], [tray], [tray, bowl]]) {
    const f = fixture(t, "staff", denied, items);
    f.decisions()[1].onClick();
    const guidance = byType(f.decisionForm().children, "p").map(p => p.children).join(" ");
    assert.equal(guidance.includes("blocks shipping and pickup updates for the entire order"), items.length > 0);
    assert.equal(guidance.includes("leave the quantities blank"), items.length > 0);
    assert.equal(f.decisionInputs().length, items.length + 1);
    assert.deepEqual(f.requests, []);
  }
});

test("staff partial form cannot dispatch over a reply, then keeps the exact amount and stock choices",async t=>{
  const payloads=[];
  const f=fixture(t,"staff",(_action,init)=>{payloads.push(JSON.parse(init.body));return denied();});
  f.decisions()[1].onClick();
  const guidance = byType(f.decisionForm().children, "p").map(p => p.children).join(" ");
  assert.match(guidance, /maximum is a request limit/);
  assert.match(guidance, /can’t confirm how many units came out of stock/);
  assert.match(guidance, /ask the maker to check their stock/);
  assert.doesNotMatch(guidance, /these in-stock items|manually restore/i);
  f.decisionInputs()[0].onChange({target:{value:"3.25"}});
  f.decisionInputs()[1].onChange({target:{value:"1"}});
  const submit=f.decisionForm().onSubmit;
  f.draft("Checking the missing piece.");
  submit({preventDefault(){}});
  await tick();
  assert.deepEqual(payloads,[]);
  assert.equal(f.prompts.length,0);
  f.draft("");
  f.decisionForm().onSubmit({preventDefault(){}});
  await tick();
  assert.deepEqual(payloads,[{
    resolution:"REFUND_PARTIAL",refundAmountCents:325,restoreStock:[{listingId:"tray",quantity:1}],
  }]);
  assert.deepEqual(f.requests,["resolve"]);
});

test("if the attachment gate closes after picking an image, its owner can still detach it without losing text",async t=>{
  const f=fixture(t,"seller",()=>Response.json({key:"fixture-only"}));
  f.draft("My reply");
  f.choose();
  await tick();
  f.pauseImages();
  assert.equal(f.picker(),undefined);
  const remove=f.replyButtons().find(b=>b.children==="Remove images from draft");
  assert.ok(remove,"the file selector is gone but the draft still has an image");
  remove.onClick();
  assert.equal(f.field().value,"My reply");
  assert.ok(f.decisions().every(b=>b.disabled));
  f.draft("");
  assert.ok(f.decisions().every(b=>!b.disabled));
  assert.deepEqual(f.requests,["attachments"]);
});

test("a paused image must be detached before sending the preserved reply", async t => {
  const sent = [];
  const f = fixture(t, "buyer", (action, init) => {
    if (action === "attachments") return Response.json({ key: "fixture-only" });
    const data = JSON.parse(init.body);
    sent.push(data);
    return data.attachmentKeys.length
      ? Response.json({ error: "Case evidence attachments are not available." }, { status: 400 })
      : Response.json({ caseId: "one", id: "message", attachments: [] }, { status: 201 });
  });
  const submit = () => f.replyButtons().find(b => b.type === "submit");
  f.draft("Please check the measurements.");
  f.choose();
  await tick();
  assert.equal(submit().disabled, false);
  f.pauseImages();
  assert.equal(submit().disabled, true);
  await f.submit();
  assert.deepEqual(sent, []);
  f.replyButtons().find(b => b.children === "Remove images from draft").onClick();
  assert.equal(submit().disabled, false);
  await f.submit();
  assert.deepEqual(sent, [{ body: "Please check the measurements.", attachmentKeys: [] }]);
  assert.equal(f.field().value, "");
});

test("declining a staff refund sends nothing and releases the decision lock", async t => {
  const f = fixture(t, "staff");
  const confirm = t.mock.method(window, "confirm", () => false);
  await f.decisions()[0].onClick();
  assert.equal(confirm.mock.callCount(), 1);
  assert.match(confirm.mock.calls[0].arguments[0], /full refund/);
  assert.deepEqual(f.requests, []);
  assert.ok(f.decisions().every(button => !button.disabled));
  assert.ok(!f.field().disabled);
  f.draft("I can still ask a question.");
  assert.ok(f.decisions().every(button => button.disabled));
});

const decisionReceipt = { ok: true, caseId: "one", orderId: "order", resolution: "REFUND_PARTIAL" };

for (const [reason, respond] of [
  ["lost connection", () => { throw new Error("lost"); }],
  ["sign-in page", () => new Response("<html>Sign in</html>")],
  ["empty response", () => new Response(null, { status: 204 })],
  ["pending response", () => Response.json(decisionReceipt, { status: 202 })],
  ["missing confirmation", () => Response.json({ ...decisionReceipt, ok: false })],
  ["other Case", () => Response.json({ ...decisionReceipt, caseId: "other" })],
  ["other order", () => Response.json({ ...decisionReceipt, orderId: "other" })],
  ["different decision", () => Response.json({ ...decisionReceipt, resolution: "REFUND_FULL" })],
  ["server error", () => Response.json({ error: "Server error" }, { status: 500 })],
]) {
  test("staff retains an unconfirmed refund and checks the order after " + reason, async t => {
    const f = fixture(t, "staff", respond);
    f.decisions()[1].onClick();
    f.decisionInputs()[0].onChange({ target: { value: "3.25" } });
    f.decisionInputs()[1].onChange({ target: { value: "1" } });
    f.decisionForm().onSubmit({ preventDefault() {} });
    await tick();
    assert.deepEqual(f.visits, []);
    assert.deepEqual(f.requests, ["resolve"]);
    assert.deepEqual(f.decisionInputs().map(input => input.value), ["3.25", "1"]);
    assert.match(f.decisionAlert(), /check the order.*before trying again/i);
    assert.equal(f.decisions()[0].disabled, false);
  });
}

test("staff sees a specific refusal and returns to the queue only on a confirmed refund", async t => {
  const message = "Review the order’s payments, refunds and disputes.";
  let response = Response.json({ error: message }, { status: 409 });
  const f = fixture(t, "staff", () => response);
  await f.decisions()[0].onClick();
  assert.equal(f.decisionAlert(), message);
  assert.deepEqual(f.visits, []);
  response = Response.json({ ...decisionReceipt, resolution: "REFUND_FULL" });
  await f.decisions()[0].onClick();
  assert.deepEqual(f.visits, ["/admin/cases"]);
});

test("a confirmed partial refund returns staff to the queue", async t => {
  const f = fixture(t, "staff", () => Response.json(decisionReceipt));
  f.decisions()[1].onClick();
  f.decisionInputs()[0].onChange({ target: { value: "3.25" } });
  f.decisionForm().onSubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(f.visits, ["/admin/cases"]);
});

test("the stock request limit cannot exceed the API limit even across options", async t => {
  const payloads = [];
  const f = fixture(t, "staff", (_, init) => {
    payloads.push(JSON.parse(init.body));
    return denied();
  }, [{ listingId: "tray", title: "Tray", quantity: 100 }]);
  f.decisions()[1].onClick();
  f.decisionInputs()[0].onChange({ target: { value: "3.25" } });
  const quantity = f.decisionInputs()[1];
  assert.equal(quantity.max, 99);
  quantity.onChange({ target: { value: "100" } });
  f.decisionForm().onSubmit({ preventDefault() {} });
  assert.match(f.decisionAlert(), /99/);
  assert.deepEqual(f.requests, []);
  f.decisionInputs()[1].onChange({ target: { value: "99" } });
  f.decisionForm().onSubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(payloads, [{
    resolution: "REFUND_PARTIAL", refundAmountCents: 325,
    restoreStock: [{ listingId: "tray", quantity: 99 }],
  }]);
});

test("only positive quantities count toward the 50 listing limit", async t => {
  const items = Array.from({ length: 51 }, (_, i) => ({ listingId: "id-" + i, title: "Tray " + i, quantity: 1 }));
  const f = fixture(t, "staff", denied, items);
  f.decisions()[1].onClick();
  f.decisionInputs()[0].onChange({ target: { value: "3.25" } });
  for (const input of f.decisionInputs().slice(1)) input.onChange({ target: { value: "1" } });
  f.decisionForm().onSubmit({ preventDefault() {} });
  assert.deepEqual(f.requests, []);
  assert.match(f.decisionAlert(), /50 listings/);
  f.decisionInputs()[1].onChange({ target: { value: "0" } });
  f.decisionForm().onSubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(f.requests, ["resolve"]);
});

test("a lost dismissal receipt asks for a Case check without suggesting a refund", async t => {
  const f = fixture(t, "staff", () => new Response("unconfirmed"));
  await f.decisions()[2].onClick();
  assert.deepEqual(f.visits, []);
  assert.match(f.decisionAlert(), /Check the Case status/);
  assert.doesNotMatch(f.decisionAlert(), /refund/i);
});
