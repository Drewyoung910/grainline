import assert from "node:assert/strict";
import test from "node:test";
import { parsePendingPrivateMessageAttachments, privateMessageKeyMatches, parsePrivateMessageAttachment } from "../src/lib/privateMessageAttachmentInput.ts";
import { parseThreadMessagesEvent } from "../src/lib/messageBodies.ts";

const key = "messagePrivateImage/user_test/conversation_test/12345678-abcd-4321-8999-123456789abc.jpg";
test("new composer payload accepts bounded opaque keys and sanitizes names, never public file URLs", () => {
  assert.deepEqual(parsePendingPrivateMessageAttachments(JSON.stringify([{ key, name: "<b>Oak</b>\u0000.jpg" }])), [{ key, name: "Oak.jpg" }]);
  for (const bad of ["not json", "{}", "null", JSON.stringify([{ url: "https://utfs.io/f/image.jpg" }]),
    JSON.stringify([{ key, name: "x", url: "https://cdn.example/image.jpg" }]), JSON.stringify([{ key }, { key }]),
    JSON.stringify(Array.from({ length: 7 }, (_, index) => ({ key: key + index }))), JSON.stringify([{ key, name: "x".repeat(201) }])])
    assert.equal(parsePendingPrivateMessageAttachments(bad), null);
  assert.deepEqual(parsePendingPrivateMessageAttachments(""), []);
});
test("upload keys require the exact owner, conversation, endpoint, shape and image extension", () => {
  assert.equal(privateMessageKeyMatches(key, "user_test", "conversation_test"), true);
  for (const bad of [key.replace("user_test", "other"), key.replace("conversation_test", "other"), key.replace("messagePrivateImage", "caseEvidenceImage"),
    key + "/extra", key.replace(".jpg", ".pdf"), key.replace(".jpg", ".jpg\u0000"), key.replace("/123", "/../123"), key.replace(".jpg", ".jpg?url=https://example.test")])
    assert.equal(privateMessageKeyMatches(bad, "user_test", "conversation_test"), false);
});
const metadata = { id: "attachment_1", messageId: "message_1", originalName: "photo.jpg", contentType: "image/jpeg", byteSize: 100 };
test("client metadata is parent-bound and cannot contain a URL or storage key", () => {
  assert.deepEqual(parsePrivateMessageAttachment({ ...metadata, key, url: "https://private.invalid/file" }, "message_1"), metadata);
  for (const bad of [{ ...metadata, id: "../../other" }, { ...metadata, messageId: "other" },
    { ...metadata, contentType: "image/svg+xml" }, { ...metadata, byteSize: 0 }, { ...metadata, byteSize: 8388609 }])
    assert.equal(parsePrivateMessageAttachment(bad, "message_1"), undefined);
});
test("stream messages preserve only validated private image metadata", () => {
  const message = { id: "message_1", senderId: "sender", recipientId: "recipient", body: "Sent an attachment", kind: "file", createdAt: new Date().toISOString(), attachment: { ...metadata, key } };
  assert.deepEqual(parseThreadMessagesEvent(JSON.stringify({ type: "messages", messages: [message] }))[0].attachment, metadata);
  message.attachment = { ...metadata, messageId: "other" };
  assert.equal(parseThreadMessagesEvent(JSON.stringify({ type: "messages", messages: [message] }))[0].attachment, undefined);
});

test("incoming and outgoing image names respect the database character limit after cleaning", () => {
  const name = "😀".repeat(196) + ".jpg";
  const parse = name => parsePendingPrivateMessageAttachments(JSON.stringify([{ key, name }]));
  assert.deepEqual(parse(name), [{ key, name }]);
  assert.equal(parsePrivateMessageAttachment({ ...metadata, originalName: name }, "message_1")?.originalName, name);
  assert.equal(parsePrivateMessageAttachment({ ...metadata, originalName: name + "x" }, "message_1"), undefined);
  assert.equal(Array.from(parse("½".repeat(120))[0].name).length, 200);
  assert.equal(parse("x\uD83D.jpg")[0].name, "x�.jpg");
});
