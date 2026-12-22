import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { messageRouteId } from "../src/lib/messageInputState.ts";
import * as renderedAccount from "../src/lib/renderedAccountPrecondition.ts";
import * as rules from "../src/lib/privateMessageAttachmentInput.ts";
import * as bodyLimits from "../src/lib/requestBody.ts";

const context = { params: Promise.resolve({ id: "thread", attachmentId: "attachment" }) };
function load({ read = false, ...overrides } = {}) {
  const state = { enabled: true, actor: "clerk", rate: true, participant: true, blocked: false,
    pin: null, source: { key: "messagePrivateImage/clerk/thread/photo.jpg", contentType: "image/jpeg" },
    failRecord: false, failPut: false, calls: [], ...overrides };
  const command = class { constructor(input) { this.input = input; } };
  const dependencies = {
    "node:crypto": { randomUUID: () => "random" },
    "@aws-sdk/client-s3": { GetObjectCommand: command, PutObjectCommand: command },
    "@aws-sdk/s3-request-presigner": { getSignedUrl: async (_r2, cmd, options) => {
      state.calls.push(["sign", cmd.input, options]); return "https://private.example.test/signed";
    } },
    "@clerk/nextjs/server": { auth: async () => { state.calls.push(["auth"]); return { userId: state.actor, sessionId: "session" }; } },
    sharp: () => { state.calls.push(["process"]); const image = { rotate: () => image, png: () => image,
      webp: () => image, jpeg: () => image, toBuffer: async () => Buffer.from([255,216,255,0]) }; return image; },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "me" }) },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/conversationMessageAuthority": { getActorConversation: async () => state.participant
      ? { userAId: "me", userBId: "other" } : { userAId: "other", userBId: "outsider" } },
    "@/lib/userRelationshipAccess": { userConversationParticipants: async () => [{ id: "other", banned: false, deletedAt: null }] },
    "@/lib/blockAccess": { userBlockPairIsBlocked: async () => state.blocked },
    "@/lib/messageRecipientState": { messagingUnavailableReason: () => null },
    "@/lib/privateResponse": { privateJson: (value, init) => Response.json(value, init), privateResponse: value => value },
    "@/lib/privateMessageAttachments": {
      privateMessageAttachmentsEnabled: () => state.enabled,
      recordPrivateMessageUpload: async (...args) => { state.calls.push(["record", ...args]); if (state.failRecord) throw Error("record failed"); },
      readPrivateMessageAttachment: async (...args) => { state.calls.push(["read", ...args]); return state.source; },
    },
    "@/lib/privateMessageAttachmentInput": rules,
    "@/lib/renderedAccountPrecondition": renderedAccount,
    "@/lib/messageInputState": { messageRouteId },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: req => req.headers.get("sec-fetch-site") === "cross-site" },
    "@/lib/requestBody": bodyLimits,
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: state.rate, reset: 1 }), rateLimitResponse: () => new Response(null, { status: 429 }) },
    "@/lib/uploadVerificationToken": { uploadFileSignatureMatches: bytes => bytes[0] === 255 && bytes[1] === 216 },
    "@/lib/uploadKey": { uploadKeyUserSegment: value => value },
    "@/lib/r2": { privateR2BucketName: () => "private-bucket", r2: { send: async cmd => {
      state.calls.push(["put", cmd.input]); if (state.failPut) throw Error("ambiguous PUT");
    } }, deletePrivateR2ObjectByKey: async key => { state.calls.push(["delete", key]); } },
    "@/lib/adminPinApi": { requireStaffAdminPinForApi: async (...args) => { state.calls.push(["pin", ...args]); return state.pin; } },
    "@/lib/serverErrorLogger": { logServerError: () => {} },
    "@/lib/uploadTelemetry": { uploadTelemetryKeyHash: () => "hash-only" },
    "@/lib/db": { prisma: {} },
  };
  const path = read ? "src/app/api/messages/[id]/attachments/[attachmentId]/route.ts" : "src/app/api/messages/[id]/attachments/route.ts";
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  const exports = {};
  vm.runInNewContext(javascript, { exports, Response, Request, URL, File, Buffer,
    require: name => { assert.ok(name in dependencies, `unstubbed dependency: ${name}`); return dependencies[name]; } }, { filename: path });
  return { state, handler: read ? exports.GET : exports.POST };
}
function uploadRequest({ type = "image/jpeg", origin = "https://grainline.test", length = "300", fetchSite = "same-origin" } = {}) {
  const form = new FormData(); form.set("file", new File([new Uint8Array([255,216,255,0])], "photo.jpg", { type }));
  return new Request("https://grainline.test/api/messages/thread/attachments", { method: "POST", body: form,
    headers: { origin, "content-length": length, "sec-fetch-site": fetchSite,
      [renderedAccount.RENDERED_ACCOUNT_HEADER]: "clerk" } });
}

test("private upload refuses disabled, foreign-origin, signed-out and blocked requests before storage", async () => {
  for (const [options, request, status] of [
    [{enabled:false}, {}, 404], [{}, {origin:"https://foreign.test"}, 403], [{}, {fetchSite:"cross-site"}, 403],
    [{actor:null}, {}, 401], [{rate:false}, {}, 429], [{participant:false}, {}, 404], [{blocked:true}, {}, 409],
  ]) {
    const {state,handler}=load(options); assert.equal((await handler(uploadRequest(request),context)).status,status);
    assert.equal(state.calls.some(call=>["record","put"].includes(call[0])),false);
  }
});
test("private upload rejects unsupported or oversized multipart before recording any lifecycle", async () => {
  for (const [request,status] of [[{type:"application/pdf"},400],[{length:"9000000"},413],[{length:"invalid"},400]]) {
    const {state,handler}=load(); assert.equal((await handler(uploadRequest(request),context)).status,status);
    assert.equal(state.calls.some(call=>["record","put"].includes(call[0])),false);
  }
});
test("processed images are recorded before private PUT; response contains only a pending private key", async () => {
  const {state,handler}=load(); const response=await handler(uploadRequest(),context);
  assert.equal(response.status,200); assert.deepEqual(await response.json(),{key:"messagePrivateImage/clerk/thread/random.jpg"});
  assert.deepEqual(state.calls.map(call=>call[0]),["auth","process","record","put"]);
  const put=state.calls.find(call=>call[0]==="put")[1];
  assert.equal(put.Bucket,"private-bucket"); assert.equal(put.CacheControl,"private, no-store"); assert.equal(put.ContentLength,4);
});
test("ambiguous storage failure retains cleanup ownership and does not return a usable attachment", async () => {
  for (const failRecord of [true,false]) {
    const {state,handler}=load({failRecord,failPut:true}); const response=await handler(uploadRequest(),context);
    assert.equal(response.status,502); assert.equal("key" in await response.json(),false);
    assert.equal(state.calls.some(call=>call[0]==="delete"),!failRecord);
    if(!failRecord) assert.deepEqual(state.calls.slice(-3).map(call=>call[0]),["record","put","delete"]);
  }
});
test("private reads require auth, current source visibility and staff PIN before signing", async () => {
  for (const [options,status] of [[{enabled:false},404],[{actor:null},401],[{rate:false},429],
    [{source:null},404],[{participant:false,pin:new Response(null,{status:403})},403]]) {
    const {state,handler}=load({read:true,...options});
    assert.equal((await handler(new Request("https://grainline.test/attachment"),context)).status,status);
    assert.equal(state.calls.some(call=>call[0]==="sign"),false);
    if(options.pin) assert.equal(state.calls.some(call=>call[0]==="read"),false);
  }
});
test("authorized read pins a 60-second private image redirect and object-response headers", async () => {
  const {state,handler}=load({read:true}); const response=await handler(new Request("https://grainline.test/attachment"),context);
  assert.equal(response.status,307); assert.match(response.headers.get("cache-control"),/private, no-store/);
  assert.equal(response.headers.get("referrer-policy"),"no-referrer"); assert.equal(response.headers.get("x-content-type-options"),"nosniff");
  const [,command,options]=state.calls.find(call=>call[0]==="sign");
  assert.equal(command.Bucket,"private-bucket"); assert.equal(command.ResponseContentType,"image/jpeg");
  assert.equal(command.ResponseContentDisposition,"inline"); assert.equal(command.ResponseCacheControl,"private, no-store");
  assert.equal(options.expiresIn,60);
});

test("staff signing rechecks the exact attachment after PIN and respects lost access", async () => {
  for (const source of [null, { key: "messagePrivateImage/clerk/thread/photo.jpg", contentType: "image/jpeg" }]) {
    const { state, handler } = load({ read: true, participant: false, source });
    const request = new Request("https://grainline.test/attachment");
    const response = await handler(request, context);
    assert.equal(response.status, source ? 307 : 404);
    assert.deepEqual(state.calls.map(([action]) => action), source ? ["auth", "pin", "read", "sign"] : ["auth", "pin", "read"]);
    assert.deepEqual(state.calls[1], ["pin", request, "clerk", "session"]);
    assert.deepEqual(state.calls[2], ["read", "me", "thread", "attachment"]);
    if (!source) assert.equal(response.headers.get("location"), null);
  }
});

test("bad attachment and conversation ids never reach object lookup or upload", async () => {
  for (const read of [true, false]) {
    for (const id of ["bad\u0000id", "..", "x".repeat(192)]) {
      const { handler, state } = load({ read });
      const response = await handler(read ? new Request("https://grainline.test/attachment") : uploadRequest(),
        { params: Promise.resolve({ id, attachmentId: "attachment" }) });
      assert.equal(response.status, 404);
      assert.equal(state.calls.some(([action]) => ["sign", "read", "record", "put"].includes(action)), false);
    }
  }
  const { handler, state } = load({ read: true });
  const response = await handler(new Request("https://grainline.test/attachment"),
    { params: Promise.resolve({ id: "thread", attachmentId: "bad\u0000id" }) });
  assert.equal(response.status, 404);
  assert.equal(state.calls.some(([action]) => ["read", "sign"].includes(action)), false);
});

test("an account change stops the stale picker before processing or storage", async () => {
  const {state,handler} = load();
  const request = uploadRequest();
  request.headers.set(renderedAccount.RENDERED_ACCOUNT_HEADER, "previous");
  assert.equal((await handler(request, context)).status, 409);
  assert.deepEqual(state.calls.map(([step]) => step), ["auth"]);
});
