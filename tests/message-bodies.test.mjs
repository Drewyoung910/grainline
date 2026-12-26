import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync(new URL("../src/lib/messageBodies.ts", import.meta.url), "utf8");
const {
  parseCommissionInterestMessageBody,
  parseCustomOrderLinkMessageBody,
  parseCustomOrderRequestMessageBody,
  isLegacyPublicAttachmentMessageBody,
  parseThreadPage,
  parseThreadMessagesEvent,
} = await import("../src/lib/messageBodies.ts");

describe("message body parser guardrails", () => {
  it("keeps file message read paths behind trusted media URL validation", () => {
    assert.match(source, /import \{ isR2PublicUrl \} from "\.\/urlValidation\.ts"/);
    assert.match(source, /MAX_FILE_MESSAGE_URL_LENGTH = 1000/);
    assert.match(source, /isAllowedUrl: \(url: string\) => boolean = isR2PublicUrl/);
    assert.match(source, /url\.length > MAX_FILE_MESSAGE_URL_LENGTH \|\| !isAllowedUrl\(url\)/);
  });

  it("sanitizes and caps file message metadata on read", () => {
    assert.match(source, /import \{ sanitizeText, truncateText \} from "\.\/sanitize\.ts"/);
    assert.match(source, /MAX_FILE_MESSAGE_NAME_LENGTH = 200/);
    assert.match(source, /MAX_FILE_MESSAGE_TYPE_LENGTH = 100/);
    assert.match(source, /const FILE_MESSAGE_CONTROL_CHARS = \/\[\\u0000-\\u001F\\u007F\]\/g/);
    assert.match(source, /optionalCleanNullableString\(obj\.name, MAX_FILE_MESSAGE_NAME_LENGTH\)/);
    assert.match(source, /optionalCleanNullableString\(obj\.type, MAX_FILE_MESSAGE_TYPE_LENGTH\)/);
    assert.match(source, /truncateText\(sanitizeText\(value\)\.replace\(FILE_MESSAGE_CONTROL_CHARS, ""\), maxLength\)/);
  });

  it("recognizes only legacy attachment bodies that the standard renderer would activate", () => {
    const trusted = "https://pub.example.invalid/messageFile/user/file.pdf";
    assert.equal(
      isLegacyPublicAttachmentMessageBody(
        JSON.stringify({ kind: "file", url: trusted, name: "file.pdf" }),
      ),
      false,
      "the default test environment must not trust an arbitrary host",
    );
    assert.equal(
      isLegacyPublicAttachmentMessageBody("https://utfs.io/f/example.pdf"),
      true,
    );
    assert.equal(
      isLegacyPublicAttachmentMessageBody(
        JSON.stringify({ kind: "file", url: "https://utfs.io/f/example.pdf", name: "file.pdf" }),
      ),
      true,
    );
    assert.equal(isLegacyPublicAttachmentMessageBody("See https://utfs.io/f/example.pdf"), false);
    assert.equal(isLegacyPublicAttachmentMessageBody("https://utfs.io/f/example.txt"), false);
  });

  it("keeps non-file structured message parsers shape-checked", () => {
    assert.match(source, /parseCommissionInterestMessageBody/);
    assert.match(source, /parseCustomOrderRequestMessageBody/);
    assert.match(source, /parseCustomOrderLinkMessageBody/);
    assert.match(source, /parseThreadMessagesEvent/);
    assert.match(source, /typeof obj\.senderId !== "string"/);
  });

  it("sanitizes non-file structured message text on read", () => {
    const commission = parseCommissionInterestMessageBody(JSON.stringify({
      commissionId: "commission_1",
      commissionTitle: "<b>Table</b>\u202e",
      sellerName: "java\u200bscript: Maker",
      timeline: "onload=soon",
    }));
    assert.equal(commission.commissionTitle, "Table");
    assert.equal(commission.sellerName, "Maker");
    assert.equal(commission.timeline, "soon");

    const request = parseCustomOrderRequestMessageBody(JSON.stringify({
      description: "<img src=x onerror=alert(1)>Walnut shelf\u0000",
      dimensions: "<script>alert(1)</script> 24 x 8",
      timelineLabel: "data: spring",
      listingTitle: "<em>Original</em> chair",
    }));
    assert.equal(request.description, "Walnut shelf");
    assert.equal(request.dimensions, "24 x 8");
    assert.equal(request.timelineLabel, "spring");
    assert.equal(request.listingTitle, "Original chair");

    const link = parseCustomOrderLinkMessageBody(JSON.stringify({
      listingId: "listing_1",
      title: "<strong>Custom desk</strong>",
      priceCents: 120000,
      currency: "usd<script>",
    }));
    assert.equal(link.title, "Custom desk");
    assert.equal(link.currency, "usd");

    const event = parseThreadMessagesEvent(JSON.stringify({
      type: "messages",
      messages: [{
        id: "msg_1",
        senderId: "user_1",
        recipientId: "user_2",
        body: "<b>Hello</b>\u0000",
        createdAt: "2026-06-01T00:00:00.000Z",
      }],
    }));
    assert.equal(event?.[0]?.body, "Hello");
  });
});

it("preserves the lines and tabs in streamed text without restoring markup or controls", () => {
  const message = { id: "m", senderId: "a", recipientId: "b", createdAt: "2026-12-10T00:00:00Z" };
  const stream = (body, kind = null) => parseThreadMessagesEvent(
    JSON.stringify({ type: "messages", messages: [{ ...message, kind, body }] }),
  )[0].body;
  assert.equal(stream("<b>Dimensions</b>\nWidth\t24\nDepth\t10\u0000"), "Dimensions\nWidth\t24\nDepth\t10");
  const request = JSON.stringify({ description: "Top\nShelf &amp;quot;oak&amp;quot;", dimensions: "15x20" });
  const full = parseCustomOrderRequestMessageBody(request);
  assert.deepEqual(parseCustomOrderRequestMessageBody(stream(request, "custom_order_request")), full);
  assert.ok(full.description.startsWith("Top\nShelf"));
  const legacy = JSON.stringify({ kind: "file", name: "Oak &amp; Co", url: "https://cdn.thegrainline.com/old.jpg" });
  assert.equal(stream(legacy, "file"), legacy);
  assert.equal(stream("broken", "custom_order_link"), "");
});

it("stream and inbox keep the deletion marker even when the original kind remains", async () => {
  const { formatSnippet } = await import("../src/lib/messageSnippet.ts");
  for (const kind of ["file", "commission_interest_card", "custom_order_request", "custom_order_link"]) {
    const message = {
      id: "m",
      senderId: "a",
      recipientId: "b",
      createdAt: "2026-12-10T00:00:00Z",
      body: "[Message deleted]",
      kind,
    };
    const [parsed] = parseThreadMessagesEvent(JSON.stringify({ type: "messages", messages: [message] }));
    assert.equal(parsed.body, message.body);
    assert.equal(formatSnippet(message.body, kind), message.body);
  }
});

it("rejects a whole thread batch instead of advancing past malformed or duplicate rows", () => {
  const valid = {
    id: "message-1",
    senderId: "user-1",
    recipientId: "user-2",
    body: "Hello",
    createdAt: "2026-12-22T00:00:00.000Z",
  };
  const event = messages => parseThreadMessagesEvent(JSON.stringify({ type: "messages", messages }));

  assert.equal(event([valid, { ...valid, id: "message-2", body: 7 }]), null);
  assert.equal(event([valid, { ...valid }]), null);
  assert.equal(event([{ ...valid, createdAt: "not-a-date" }]), null);
  assert.equal(event(Array.from({ length: 201 }, (_, index) => ({ ...valid, id: `message-${index}` }))), null);
});

it("requires a complete bounded thread page before publishing history", () => {
  const message = {
    id: "message-1",
    senderId: "user-1",
    recipientId: "user-2",
    body: "Hello",
    createdAt: "2026-12-22T00:00:00.000Z",
  };
  const parsedMessage = parseThreadMessagesEvent(JSON.stringify({ type: "messages", messages: [message] }));
  assert.deepEqual(parseThreadPage({ ok: true, messages: [message], hasMoreBefore: false }), {
    messages: parsedMessage,
    hasMoreBefore: false,
  });
  for (const value of [
    { ok: false, messages: [message], hasMoreBefore: false },
    { ok: true, error: "partial", messages: [message], hasMoreBefore: false },
    { ok: true, messages: [message], hasMoreBefore: "no" },
    { ok: true, messages: [], hasMoreBefore: true },
    { ok: true, messages: [message, { ...message }], hasMoreBefore: false },
  ]) {
    assert.equal(parseThreadPage(value), null);
  }
});

it("structured action ids must satisfy the public route contract", () => {
  assert.equal(parseCommissionInterestMessageBody('{"commissionId":"request_1"}').commissionId, "request_1");
  assert.equal(parseCustomOrderLinkMessageBody('{"listingId":"listing-1"}').listingId, "listing-1");
  for (const id of [".", "..", "bad/id", "bad.id", "bad:id", "--slug"]) {
    assert.equal(parseCommissionInterestMessageBody(JSON.stringify({ commissionId: id })).commissionId, undefined);
    assert.equal(parseCustomOrderLinkMessageBody(JSON.stringify({ listingId: id })).listingId, undefined);
  }
});
