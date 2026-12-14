import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("message skeleton colors", () => {
  it("provides inbox entry feedback while retaining the more specific thread fallback", () => {
    assert.equal(
      existsSync(new URL("../src/app/messages/loading.tsx", import.meta.url)),
      true,
    );

    const inbox = source("src/app/messages/page.tsx");
    assert.equal(existsSync(new URL("../src/app/messages/[id]/loading.tsx", import.meta.url)), true);
    assert.match(source("src/app/messages/loading.tsx"), /<MessagesInboxSkeleton \/>/);
    assert.match(source("src/components/MessagesInboxSkeleton.tsx"), /aria-label="Loading messages"/);
    assert.match(inbox, /<Suspense fallback={<MessagesInboxSkeleton \/>}>/);
    assert.match(inbox, /async function MessagesInbox/);
  });

  it("matches the loaded inbox and uses the shared skeleton sweep", () => {
    const inbox = source("src/components/MessagesInboxSkeleton.tsx");
    const thread = source("src/app/messages/[id]/loading.tsx");

    // Match the restored open list, with a visible base surface even if the
    // custom sweep stylesheet fails to arrive.
    assert.match(inbox, /<ul className="grid gap-0\.5">/);
    assert.match(inbox, /search-skeleton bg-\[#EAE4D9\] motion-safe:animate-pulse size-10 shrink-0 rounded-full/);
    assert.match(thread, /search-skeleton/);
    assert.doesNotMatch(inbox, /bg-\[#E3DCCB\] animate-pulse/);
    assert.doesNotMatch(thread, /bg-\[#E3DCCB\] animate-pulse/);
  });

  it("opens Messages on desktop straight to Choose a conversation, not a thread skeleton", () => {
    for (const path of ["src/app/messages/page.tsx", "src/components/MessagesInboxSkeleton.tsx"]) {
      assert.match(source(path), /<ChooseConversation \/>/, path);
    }
    assert.match(source("src/app/messages/layout.tsx"), /role="status"[\s\S]*Loading messages/);
    assert.doesNotMatch(source("src/app/messages/layout.tsx"), /InboxLoading|ChooseConversation|skeleton/);
  });

  it("keeps the thread fallback in the same cream pane and composer as the loaded UI", () => {
    const loadedThread = source("src/app/messages/[id]/page.tsx");
    const composer = source("src/components/MessageComposer.tsx");
    const fallback = source("src/app/messages/[id]/loading.tsx");

    assert.match(loadedThread, /overflow-x-clip bg-\[#F7F5F0\] lg:h-full/);
    assert.match(fallback, /overflow-x-clip bg-\[#F7F5F0\] lg:h-full/);
    const composerBar = /rounded-\[1\.4rem\] border border-\[#2C1F1A\]\/16 bg-white py-1\.5 pl-4 pr-1\.5/;
    assert.match(composer, composerBar);
    assert.match(fallback, composerBar);
    assert.match(composer, /shrink-0 overflow-x-clip border-t border-dashed border-stone-200\/70 bg-\[#F7F5F0\]/);
    assert.match(fallback, /shrink-0 overflow-x-clip border-t border-dashed border-stone-200\/70 bg-\[#F7F5F0\]/);
  });
});
