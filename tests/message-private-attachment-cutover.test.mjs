import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PUBLIC_ORDINARY_MESSAGE_ATTACHMENTS_DISABLED_MESSAGE,
  UPLOAD_ENDPOINTS,
  publicUploadEndpointIsDisabled,
} from "../src/lib/uploadRules.ts";

function source(path) {
  return readFileSync(path, "utf8");
}

test("both legacy public ordinary-message upload families are disabled", () => {
  assert.equal(
    PUBLIC_ORDINARY_MESSAGE_ATTACHMENTS_DISABLED_MESSAGE,
    "Private message attachments are temporarily unavailable.",
  );
  for (const endpoint of UPLOAD_ENDPOINTS) {
    assert.equal(
      publicUploadEndpointIsDisabled(endpoint),
      endpoint === "messageAny" || endpoint === "messageFile",
    );
  }
});

test("ordinary-message UI and persistence refuse new public attachment writes", () => {
  const composer = source("src/components/MessageComposer.tsx");
  const threadPage = source("src/app/messages/[id]/page.tsx");
  const rejection = threadPage.indexOf("if (!attachments || (attachments.length > 0 && !privateMessageAttachmentsEnabled()))");
  const conversationRead = threadPage.indexOf("const c = await getActorConversation(me.id, id)");

  assert.doesNotMatch(composer, /messageAny|UploadButton|Attach files/);
  assert.match(composer, /attachmentsEnabled && conversationId && <PrivateMessageAttachments/);
  assert.match(threadPage, /parsePendingPrivateMessageAttachments/);
  assert.ok(rejection >= 0 && rejection < conversationRead);
  assert.match(threadPage, /Private message attachments are temporarily unavailable/);
  assert.match(threadPage, /isLegacyPublicAttachmentMessageBody\(body\)/);
  assert.doesNotMatch(threadPage, /kind: "file"|syncLegacyMessageDirectUploadReference/);

  const authority = source("src/lib/conversationMessageAuthority.ts");
  assert.match(authority, /kind: null/);
  assert.match(authority, /kind !== null/);
  assert.match(authority, /isLegacyPublicAttachmentMessageBody\(body\)/);
});

test("both public upload paths reject disabled message endpoints before object creation", () => {
  const image = source("src/app/api/upload/image/route.ts");
  const presign = source("src/app/api/upload/presign/route.ts");

  assert.ok(
    image.indexOf("publicUploadEndpointIsDisabled(uploadEndpoint)") <
      image.indexOf("await r2.send(new PutObjectCommand"),
  );
  assert.ok(
    presign.indexOf("publicUploadEndpointIsDisabled(uploadEndpoint)") <
      presign.indexOf("presignedUrl = await presignDirectUploadUrl({"),
  );
});

test("verification rejects a disabled message endpoint without reading or deleting its object", () => {
  const verify = source("src/app/api/upload/verify/route.ts");
  const tokenCheck = verify.indexOf("if (!tokenValid)");
  const disabledCheck = verify.indexOf("publicUploadEndpointIsDisabled(endpoint)");
  const objectRead = verify.indexOf("new HeadObjectCommand");
  const disabledBranch = verify.slice(disabledCheck, objectRead);

  assert.ok(tokenCheck >= 0 && tokenCheck < disabledCheck && disabledCheck < objectRead);
  assert.doesNotMatch(disabledBranch, /deleteObject\(key\)/);
  assert.doesNotMatch(disabledBranch, /HeadObjectCommand/);
});

test("historic attachment messages remain readable during the cutover", () => {
  const thread = source("src/components/ThreadMessages.tsx");

  assert.match(thread, /parseFileMessageBody\(body\)/);
});
