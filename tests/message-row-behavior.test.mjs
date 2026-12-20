import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function elements(node) {
  if (!React.isValidElement(node)) return [];
  return [node, ...React.Children.toArray(node.props.children).flatMap(elements)];
}

const ConversationListItem = loadWithStubs("src/components/ConversationListItem.tsx", {
  "next/link": { default: "a" },
  "@/components/MediaImage": { default: "img" },
  "@/components/MessageTime": { default: "time" },
  "@/lib/avatarInitials": { avatarInitials: () => "M" },
}).default;

const row = (current) => ConversationListItem({
  id: "conversation-1",
  title: "Maker",
  avatarUrl: null,
  snippet: "A new reply",
  latestAt: null,
  unreadCount: 2,
  current,
  inboxReturnPath: "/messages?tab=unread",
});

test("the already-open conversation is not a self-navigation or its own unread prompt", () => {
  const tree = elements(row(true));
  assert.equal(tree.filter(node => node.type === "a").length, 0);
  assert.equal(tree.find(node => node.props?.["aria-current"] === "page")?.type, "div");
  const badge = tree.find(node => String(node.props?.className).includes("bg-red-600"));
  assert.equal(badge, undefined);
});

test("another conversation remains a link to the preserved inbox view", () => {
  const tree = elements(row(false));
  const link = tree.find(node => node.type === "a");
  assert.equal(link?.props.href, "/messages/conversation-1?returnTo=%2Fmessages%3Ftab%3Dunread");
  assert.equal(link?.props["aria-current"], undefined);
  const badge = tree.find(node => String(node.props?.className).includes("bg-red-600"));
  assert.ok(badge);
  assert.ok(React.Children.toArray(badge.props.children).includes(2));
});

test("composition and repeated Enter events cannot send a message", () => {
  const hooks = {
    useState(initial) {
      return [initial === "" ? "Oak" : typeof initial === "function" ? initial() : initial, () => {}];
    },
    useRef: current => ({ current }),
    useEffect() {},
    useLayoutEffect() {},
    useCallback: fn => fn,
  };
  const MessageComposer = loadWithStubs("src/components/MessageComposer.tsx", {
    react: hooks,
    "next/link": { default: "a" },
    "@/components/ActionForm": { SubmitButton: "button", useActionFormPending: () => false },
    "@/components/PrivateMessageAttachments": { default: "picker" },
    "@/lib/textLength": { codePointLength: value => [...value].length },
  }).default;
  const textarea = elements(MessageComposer({})).find(node => node.type === "textarea");
  assert.ok(textarea);

  function press({ isComposing = false, keyCode = 13, repeat = false } = {}) {
    let prevented = 0;
    let submitted = 0;
    textarea.props.onKeyDown({
      nativeEvent: { isComposing, keyCode },
      key: "Enter",
      shiftKey: false,
      repeat,
      preventDefault() { prevented += 1; },
      currentTarget: { form: { requestSubmit() { submitted += 1; } } },
    });
    return { prevented, submitted };
  }

  assert.deepEqual(press({ isComposing: true }), { prevented: 0, submitted: 0 });
  assert.deepEqual(press({ keyCode: 229 }), { prevented: 0, submitted: 0 });
  assert.deepEqual(press({ repeat: true }), { prevented: 1, submitted: 0 });
  assert.deepEqual(press(), { prevented: 1, submitted: 1 });
});
