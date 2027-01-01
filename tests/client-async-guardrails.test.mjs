import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("client async guardrails", () => {
  it("signing out asks the draft guard before discarding a listing", async () => {
    const calls = [];
    let proceed = false;
    const { signOutWithRetry } = loadWithStubs("src/lib/signOutWithRetry.ts", {
      "@/hooks/useUnsavedChangesGuard": { confirmDraftNavigation: () => proceed },
      "@/lib/localAccountState": { clearSignedOutLocalAccountState: () => calls.push("clear") },
      "@/components/Toast": { emitToast: () => calls.push("toast") },
    });
    const leave = async () => { calls.push("sign out"); };
    await signOutWithRetry(leave, "header");
    assert.deepEqual(calls, []);
    proceed = true;
    await signOutWithRetry(leave, "user-avatar-menu");
    assert.deepEqual(calls, ["sign out", "clear"]);
  });

  it("keeps search suggestions on latest-request-wins semantics", () => {
    const searchBar = source("src/components/SearchBar.tsx");

    assert.match(searchBar, /suggestionsAbortRef/);
    assert.match(searchBar, /suggestionsRequestRef/);
    assert.match(searchBar, /readSuggestionJson<SuggestionsResponse>/);
    assert.match(searchBar, /suggestionsAbortRef\.current !== controller/);
    assert.match(searchBar, /requestId !== suggestionsRequestRef\.current/);
    assert.match(searchBar, /suggestionsAbortRef\.current\?\.abort\(\)/);
  });

  it("invalidates typed search results when their viewer or block set changes", () => {
    const searchBar = source("src/components/SearchBar.tsx");
    const accountReset = searchBar.match(/function onCleared\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";
    const blockReset = searchBar.match(/function onBlocksChanged\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";

    for (const reset of [accountReset, blockReset]) {
      assert.match(reset, /cancelSuggestions\(\)/);
      assert.match(reset, /setItems\(\[\]\)/);
      assert.match(reset, /setBlogs\(\[\]\)/);
      assert.match(reset, /setCategories\(\[\]\)/);
      assert.match(reset, /setResolvedQuery\(null\)/);
    }
  });

  it("keeps responsive search combobox ids instance-scoped", () => {
    const searchBar = source("src/components/SearchBar.tsx");

    assert.match(searchBar, /const reactId = React\.useId\(\)/);
    assert.match(searchBar, /const searchListboxId = `\$\{reactId\}-site-search-listbox`/);
    assert.match(searchBar, /aria-controls=\{searchListboxId\}/);
    assert.match(searchBar, /id=\{searchListboxId\}/);
    assert.match(searchBar, /id=\{`\$\{searchListboxId\}-\$\{index\}`\}/);
    assert.doesNotMatch(searchBar, /const SEARCH_LISTBOX_ID/);
  });

  it("keeps blog search suggestions on latest-request-wins semantics", () => {
    const blogSearchBar = source("src/components/BlogSearchBar.tsx");

    assert.match(blogSearchBar, /MAX_BLOG_SEARCH_QUERY_LENGTH = 200/);
    assert.match(blogSearchBar, /suggestionsAbortRef/);
    assert.match(blogSearchBar, /suggestionsRequestRef/);
    assert.match(blogSearchBar, /readSuggestionJson<\{ suggestions: BlogSuggestion\[\]; partial\?: boolean \}>/);
    assert.match(blogSearchBar, /setPartial\(data\.partial === true\)/);
    assert.match(blogSearchBar, /suggestionsAbortRef\.current !== controller/);
    assert.match(blogSearchBar, /requestId !== suggestionsRequestRef\.current/);
    assert.match(blogSearchBar, /suggestionsAbortRef\.current\?\.abort\(\)/);
    assert.match(blogSearchBar, /maxLength=\{MAX_BLOG_SEARCH_QUERY_LENGTH\}/);
  });

  it("retires viewer-filtered blog suggestions after account or block changes", () => {
    const blogSearchBar = source("src/components/BlogSearchBar.tsx");
    const reset = blogSearchBar.match(/function clearViewerResults\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";

    assert.match(reset, /dismissDropdown\(\)/);
    assert.match(reset, /setSuggestions\(\[\]\)/);
    assert.match(reset, /setResolvedQuery\(null\)/);
    assert.match(blogSearchBar, /addEventListener\(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clearViewerResults\)/);
    assert.match(blogSearchBar, /addEventListener\("grainline:blocks-changed", clearViewerResults\)/);
  });

  it("keeps blog search suggestions keyboard-accessible with instance-scoped ids", () => {
    const blogSearchBar = source("src/components/BlogSearchBar.tsx");

    assert.match(blogSearchBar, /const reactId = React\.useId\(\)/);
    assert.match(blogSearchBar, /const blogSearchListboxId = `\$\{reactId\}-blog-search-listbox`/);
    assert.match(blogSearchBar, /role="combobox"/);
    assert.match(blogSearchBar, /aria-controls=\{blogSearchListboxId\}/);
    assert.match(blogSearchBar, /aria-activedescendant=\{activeOptionId\}/);
    assert.match(blogSearchBar, /id=\{blogSearchListboxId\}/);
    assert.match(blogSearchBar, /role="listbox"/);
    assert.match(blogSearchBar, /role="option"/);
    assert.match(blogSearchBar, /id=\{`\$\{blogSearchListboxId\}-\$\{index\}`\}/);
    assert.match(blogSearchBar, /e\.key === "ArrowDown"/);
    assert.match(blogSearchBar, /e\.key === "ArrowUp"/);
    assert.match(blogSearchBar, /e\.key === "Enter"/);
    assert.match(blogSearchBar, /chooseOption\(activeOption\)/);
  });

  it("aborts recently viewed and saved-address loads on cleanup", () => {
    const recentlyViewed = source("src/components/RecentlyViewed.tsx");
    const shippingAddressForm = source("src/components/ShippingAddressForm.tsx");

    assert.match(recentlyViewed, /const controller = new AbortController\(\)/);
    assert.match(recentlyViewed, /signal: controller\.signal/);
    assert.match(recentlyViewed, /controller\.abort\(\)/);
    assert.match(recentlyViewed, /error instanceof DOMException && error\.name === "AbortError"/);

    assert.match(shippingAddressForm, /loadSavedAddress = useCallback\(async \(signal: AbortSignal, replace = false\)/);
    assert.match(shippingAddressForm, /cache: "no-store", signal/);
    assert.match(shippingAddressForm, /return \(\) => controller\.abort\(\)/);
    assert.match(shippingAddressForm, /if \(!signal\.aborted\) setLoading\(false\)/);
  });

  it("does not claim a signed-in shipping address was saved when the save request fails", () => {
    const shippingAddressForm = source("src/components/ShippingAddressForm.tsx");

    assert.match(shippingAddressForm, /const \[saveError, setSaveError\]/);
    assert.match(shippingAddressForm, /const res = await fetch\("\/api\/account\/shipping-address"/);
    assert.match(shippingAddressForm, /if \(!res\.ok\) \{/);
    assert.match(shippingAddressForm, /setSaveError\("We couldn't save this address/);
    assert.match(shippingAddressForm, /if \(!res\.ok\) \{[\s\S]*?setSaveError[\s\S]*?return;\s*\}/);
    assert.match(shippingAddressForm, /catch \(err\) \{[\s\S]*?setSaveError[\s\S]*?return;\s*\}/);
    assert.match(shippingAddressForm, /role="alert"/);
  });

  it("prevents stale header count and identity fetches from winning", () => {
    const header = source("src/components/Header.tsx");

    for (const token of ["cartCountRequestRef", "notifCountRequestRef", "loadAllRequestRef"]) {
      assert.match(header, new RegExp(token));
    }
    assert.match(header, /fetch\("\/api\/cart\?view=count", \{ headers: checkoutViewerHeaders\(activeUserId\), cache: "no-store", signal: controller\.signal \}\)/);
    assert.match(header, /fetch\("\/api\/notifications", \{ cache: "no-store", signal: controller\.signal \}\)/);
    assert.match(header, /fetch\("\/api\/me", \{ cache: "no-store", signal: controller\.signal \}\)/);
    assert.match(header, /requestId !== cartCountRequestRef\.current/);
    assert.match(header, /requestId !== notifCountRequestRef\.current/);
    assert.match(header, /requestId !== loadAllRequestRef\.current/);
  });

  it("handles Clerk client actions without clearing local state before failed sign-out", () => {
    const header = source("src/components/Header.tsx");
    const avatarMenu = source("src/components/UserAvatarMenu.tsx");
    const securityButton = source("src/components/SignInSecurityButton.tsx");

    // Both menus share one helper: local state clears only after a confirmed
    // sign-out, and a failure is reported with a retry.
    const signOutHelper = source("src/lib/signOutWithRetry.ts");
    for (const text of [header, avatarMenu]) {
      assert.match(text, /await signOutWithRetry\(signOut, "/);
    }
    assert.match(signOutHelper, /await signOut\(\{ redirectUrl: "\/" \}\);\s*clearSignedOutLocalAccountState\(\)/);
    assert.match(signOutHelper, /catch \(error\) \{[\s\S]*?emitToast\([\s\S]*?label: "Try again"/);
    assert.match(securityButton, /handleOpenUserProfile/);
    assert.match(securityButton, /try \{[\s\S]*?openUserProfile/);
    assert.match(securityButton, /catch \(error\) \{[\s\S]*?console\.warn/);
  });

  it("keeps Buy Now mounted after first open and rolls back late checkout sessions", () => {
    const button = source("src/components/BuyNowButton.tsx");
    const modal = source("src/components/BuyNowCheckoutModal.tsx");

    assert.match(button, /const \[hasOpened, setHasOpened\]/);
    assert.match(button, /\{hasOpened && \(/);
    assert.doesNotMatch(button, /\{isOpen && \(\s*<BuyNowCheckoutModal/);

    assert.match(modal, /createSessionRequestRef/);
    assert.match(modal, /sessionIdRef/);
    assert.match(modal, /mountedRef/);
    assert.match(modal, /resetCheckoutState\(\{ rollback: true \}\)/);
    assert.match(modal, /keepalive: true/);
    assert.match(modal, /await rollbackCheckoutSessions\(\[nextSessionId\]\)/);
    assert.match(modal, /requestId !== createSessionRequestRef\.current/);
    assert.match(modal, /completedRef\.current = true/);
    assert.match(modal, /if \(!completedRef\.current && currentSessionId\)/);
    assert.match(modal, /const handleAddressConfirmed = useCallback\(\s*\(address: ShippingAddress\) => \{\s*if \(creatingSessionRef\.current\) return;[\s\S]*?resetCheckoutState\(\{ rollback: true \}\);[\s\S]*?setShippingAddress\(address\);[\s\S]*?setStep\("shipping"\);/);
    assert.match(modal, /const handleReturnToAddress = useCallback\(\(\) => \{\s*if \(creatingSessionRef\.current\) return;[\s\S]*?resetCheckoutState\(\{ rollback: true \}\);[\s\S]*?setStep\("address"\);/);
    assert.match(modal, /const handleRateSelected = useCallback\(\s*\(rate: SelectedShippingRate \| null\) => \{\s*if \(creatingSessionRef\.current\) return;[\s\S]*?resetCheckoutState\(\{ rollback: true, keepError: true \}\);[\s\S]*?setSelectedRate\(rate\);/);
    assert.match(modal, /const handleGiftNoteChange = useCallback\(\s*\(note: string, wrapping: boolean\) => \{\s*if \(creatingSessionRef\.current\) return;[\s\S]*?createSessionRequestRef\.current \+= 1;[\s\S]*?setCreatingSession\(false\);/);
    assert.match(modal, /onConfirm=\{handleAddressConfirmed\}/);
    assert.match(modal, /onSelect=\{handleRateSelected\}/);
    assert.match(modal, /onChange=\{handleGiftNoteChange\}/);
    assert.match(modal, /window\.addEventListener\("pagehide", rollbackOpenCheckoutSession\)/);
    assert.match(modal, /return \(\) =>\s*window\.removeEventListener\("pagehide", rollbackOpenCheckoutSession\)/);
  });

  it("keeps cart checkout resume-compatible without persisting Stripe secrets", () => {
    const cartPage = source("src/app/cart/page.tsx");

    assert.match(cartPage, /keepalive: true/);
    assert.match(cartPage, /function newCheckoutGroupId\(\)/);
    assert.match(cartPage, /crypto\.randomUUID\(\)/);
    assert.match(cartPage, /const clientSecretsRef = React\.useRef<ClientSecretEntry\[\]>\(\[\]\)/);
    assert.match(cartPage, /const \[completedSessionIds, setCompletedSessionIds\] = React\.useState<\s*Set<string>\s*>\(\(\) => new Set\(\)\)/);
    assert.doesNotMatch(cartPage, /window\.addEventListener\("pagehide", rollbackOpenCheckoutSessions\)/);
    assert.doesNotMatch(cartPage, /const pendingCheckoutSessionIds = React\.useCallback/);
    assert.doesNotMatch(cartPage, /const checkoutCompletedRef = React\.useRef\(false\)/);
    assert.match(cartPage, /flushSync\(\(\) => \{\s*markCheckoutSessionCompleted\(\s*clientSecrets\[currentPaymentIndex\]\?\.sessionId,?\s*\)/);
    assert.match(cartPage, /const checkoutGroupId = newCheckoutGroupId\(\)/);
    assert.match(cartPage, /checkoutGroupId,/);
    assert.match(cartPage, /async function handleReturnToShippingFromPayment\(\)/);
    assert.match(cartPage, /\.filter\(\(sessionId\) => !completedSessionIds\.has\(sessionId\)\)/);
    assert.match(cartPage, /completedSessionIds\.size === 0 \? \(/);
    assert.doesNotMatch(cartPage, /writeCartSessionJson\(CART_CHECKOUTS_KEY/);
  });

  it("resumes open cart checkout sessions from the server without persisted secrets", () => {
    const cartPage = source("src/app/cart/page.tsx");
    const resumeRoute = source("src/app/api/cart/checkout/resume/route.ts");
    const authority = source("docs/rls-drafts/checkout-stock-reservation-authority.sql")
      .replace(/\s+/g, " ");

    assert.match(cartPage, /fetch\(\s*"\/api\/cart\/checkout\/resume",\s*\{\s*cache: "no-store",\s*headers: checkoutViewerHeaders\(viewerId\),\s*signal,?\s*\},?\s*\)/);
    assert.match(cartPage, /fetch\(\s*"\/api\/cart\/checkout\/resume\?open=1",\s*\{\s*cache: "no-store",\s*headers: checkoutViewerHeaders\(viewerId\),\s*signal,?\s*\},?\s*\)/);
    assert.match(cartPage, /urlStep === "payment"[\s\S]*?resumeOpenCartCheckout\(controller\.signal\)/);
    assert.match(cartPage, /setShippingAddress\(data\.shippingAddress\)/);
    assert.match(cartPage, /setClientSecrets\(resumedSecrets\)/);
    assert.match(cartPage, /setCompletedSessionIds\(new Set\(resumedCompletedIds\)\)/);
    assert.match(cartPage, /setStep\("payment"\)/);
    assert.match(cartPage, /\.\.\.Array\.from\(completedSessionIds\),\s*\.\.\.clientSecrets\.map\(\(entry\) => entry\.sessionId\)/);
    assert.match(cartPage, /if \(\s*step === "payment" &&\s*!resumingCheckout &&\s*\(!shippingAddress \|\| clientSecrets\.length === 0\)\s*\)/);
    assert.doesNotMatch(cartPage, /writeCartSessionJson\(CART_CHECKOUTS_KEY/);

    assert.match(resumeRoute, /await auth\(\)/);
    assert.match(resumeRoute, /ensureUserByClerkId\(userId\)/);
    assert.match(resumeRoute, /ownerCartForCheckoutResume\(me\.id\)/);
    assert.match(resumeRoute, /const cartId = cart\?\.id \?\? null/);
    assert.match(resumeRoute, /cartCheckoutLockKey\(cartId, sellerId\)/);
    assert.match(resumeRoute, /stripe\.checkout\.sessions\.retrieve\(\s*lock\.sessionId,\s*\{\},\s*\{/);
    assert.match(resumeRoute, /let activeCheckoutGroupId: string \| null = null/);
    assert.match(resumeRoute, /metadata\.buyerId !== me\.id/);
    assert.match(resumeRoute, /metadata\.cartId !== cartId/);
    assert.match(resumeRoute, /metadata\.sellerId !== sellerId/);
    assert.match(resumeRoute, /if \(session\.payment_status === "paid"\)/);
    assert.match(resumeRoute, /if \(session\.status === "complete"\)/);
    assert.match(resumeRoute, /completedSessionIds\.push\(session\.id\)/);
    assert.match(resumeRoute, /processingSessions\.push\(\{ sellerId, sessionId: session\.id \}\)/);
    assert.match(resumeRoute, /resumeCheckoutStockReservations\(\{/);
    assert.match(resumeRoute, /buyerId: me\.id/);
    assert.match(resumeRoute, /checkoutGroupId: activeCheckoutGroupId/);
    assert.doesNotMatch(resumeRoute, /prisma\.checkoutStockReservation\./);
    assert.match(resumeRoute, /const completedCheckoutGroupId =/);
    assert.match(authority, /reservation\."buyerId" = p_buyer_id AND reservation\.status = 'COMPLETED'/);
    assert.match(authority, /reservation\."checkoutGroupId" = source_group_id/);
    assert.match(authority, /source_cutoff[\s\S]*interval '2 hours'/);
    assert.match(authority, /LIMIT 20/);
    assert.match(resumeRoute, /metadata\.buyerId !== me\.id/);
    assert.match(resumeRoute, /cartId && metadata\.cartId !== cartId/);
    assert.match(resumeRoute, /metadata\.checkoutGroupId !== completedCheckoutGroupId/);
    assert.match(resumeRoute, /session\.status !== "open" \|\| session\.payment_status !== "unpaid"/);
    assert.match(resumeRoute, /shippingAddressFromMetadata\(metadata\)/);
  });

  it("scopes action-form success events to the message composer form", () => {
    const actionForm = source("src/components/ActionForm.tsx");
    const page = source("src/app/messages/[id]/page.tsx");
    const composer = source("src/components/MessageComposer.tsx");
    const threadMessages = source("src/components/ThreadMessages.tsx");

    assert.match(actionForm, /detail: \{ formId \}/);
    assert.match(page, /const messageComposerFormId = `message-composer-\$\{convo\.id\}`/);
    assert.match(page, /<ActionForm[\s\S]{0,180}id=\{messageComposerFormId\}[\s\S]{0,120}action=\{sendMessage\}/);
    assert.match(page, /<MessageComposer[\s\S]{0,180}successEventFormId=\{messageComposerFormId\}/);
    assert.match(page, /refreshEventFormId=\{messageComposerFormId\}/);

    assert.match(composer, /successEventFormId/);
    assert.match(composer, /if \(formId !== successEventFormId\) return/);
    assert.match(threadMessages, /refreshEventFormId/);
    assert.match(threadMessages, /if \(formId !== refreshEventFormId\) return/);
  });

  it("keeps the admin PIN input accessible, format-compatible, and single-submit", () => {
    const pinGate = source("src/components/AdminPinGate.tsx");

    assert.match(pinGate, /if \(loading \|\| locked \|\| pin\.length === 0\) return/);
    assert.match(pinGate, /autoComplete="off"/);
    assert.match(pinGate, /<label htmlFor=\{pinInputId\}/);
    assert.match(pinGate, /setPin\(e\.target\.value\)/);
    assert.doesNotMatch(pinGate, /replace\(\/\\D\/g/);
    assert.match(pinGate, /e\.key === "Enter" && !loading && !locked && pin\.length > 0/);
    assert.match(pinGate, /void handleVerify\(\)/);
    assert.match(pinGate, /role="alert"/);
  });

  it("waits for Clerk loading and bounds notification dropdown payloads", () => {
    const bell = source("src/components/NotificationBell.tsx");
    const route = source("src/app/api/notifications/route.ts");
    const ownerAccess = source("src/lib/notificationOwnerAccess.ts");
    const unread = source("src/components/UnreadBadge.tsx");

    assert.match(bell, /const \{ isLoaded, isSignedIn, user \} = useUser\(\)/);
    assert.match(bell, /MAX_NOTIFICATION_ITEMS = 20/);
    assert.match(bell, /function normalizeNotificationsResponse/);
    assert.match(bell, /\.filter\(isNotificationItem\)\.slice\(0, MAX_NOTIFICATION_ITEMS\)/);
    assert.match(bell, /if \(!isLoaded \|\| !activeUserId\) return/);
    assert.match(bell, /if \(!open\) return/);
    assert.match(bell, /closing \? "animate-menu-out pointer-events-none" : "animate-menu-in"/);
    assert.match(bell, /function createNotificationSyncSourceId\(\)/);
    assert.match(bell, /globalThis\.crypto\?\.randomUUID\?\.\(\)/);
    assert.match(bell, /const \[syncSourceId\] = React\.useState\(createNotificationSyncSourceId\)/);
    assert.doesNotMatch(bell, /syncSourceId\s*=\s*React\.useId\(\)/);
    assert.match(bell, /message\.sourceId === syncSourceId/);
    assert.match(bell, /type: "read", id: n\.id, sourceId: syncSourceId/);
    assert.match(route, /ownerNotificationBellData\(me\.id\)/);
    assert.match(ownerAccess, /const NOTIFICATION_BELL_SELECT = \{/);
    assert.match(ownerAccess, /public\.grainline_notification_bell\(\$\{userId\}::text, 20\)/);
    assert.doesNotMatch(ownerAccess.slice(ownerAccess.indexOf("NOTIFICATION_BELL_SELECT"), ownerAccess.indexOf("NOTIFICATION_EXPORT_SELECT")), /sourceType:\s*true/);
    assert.doesNotMatch(ownerAccess.slice(ownerAccess.indexOf("NOTIFICATION_BELL_SELECT"), ownerAccess.indexOf("NOTIFICATION_EXPORT_SELECT")), /sourceId:\s*true/);
    assert.doesNotMatch(ownerAccess.slice(ownerAccess.indexOf("NOTIFICATION_BELL_SELECT"), ownerAccess.indexOf("NOTIFICATION_EXPORT_SELECT")), /dedupKey:\s*true/);
    assert.match(unread, /const \{ isLoaded, isSignedIn, user \} = useUser\(\)/);
    assert.match(unread, /if \(!isLoaded \|\| !activeUserId\) return/);
  });

  it("resets private header state when Clerk switches directly between accounts", () => {
    const header = source("src/components/Header.tsx");
    const bell = source("src/components/NotificationBell.tsx");
    const unread = source("src/components/UnreadBadge.tsx");
    const accountMenu = source("src/components/UserAvatarMenu.tsx");

    assert.match(header, /const activeUserId = isSignedIn \? user\?\.id \?\? null : null/);
    assert.match(header, /loadedAccountId === activeUserId/);
    assert.match(header, /const visibleCartCount = accountStateIsCurrent \? cartCount : null/);
    assert.match(header, /cartCountAbortRef\.current\?\.abort\(\)[\s\S]*notifCountAbortRef\.current\?\.abort\(\)/);
    assert.match(header, /setLoadedAccountId\(activeUserId\)/);
    assert.match(header, /key=\{activeUserId \?\? "signed-out"\}/);

    assert.match(bell, /const activeUserId = isSignedIn \? user\?\.id \?\? null : null/);
    assert.match(bell, /abortRef\.current\?\.abort\(\)/);
    assert.match(bell, /setNotifications\(\[\]\)/);
    // The server-rendered count is used only for the first account; a switched
    // account starts at 0, and late failures don't restore the old account.
    assert.match(bell, /if \(activeUserId && initialCountAccountRef\.current === undefined\)/);
    assert.match(bell, /setUnreadCount\(resetCount\)/);
    assert.match(bell, /if \(activeUserIdRef\.current !== requestAccountId\) return;\s*setNotifications\(previousNotifications\)/);
    assert.match(bell, /dropdownRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    assert.match(bell, /triggerRef\.current\?\.focus\(\{ preventScroll: true \}\)/);

    assert.match(unread, /const activeUserId = isSignedIn \? user\?\.id \?\? null : null/);
    assert.match(unread, /setCount\(0\)/);
    assert.match(unread, /requestId !== requestRef\.current/);

    assert.match(accountMenu, /popoverRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    assert.match(accountMenu, /triggerRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  });

  it("does not trap notification navigation when marking read fails", () => {
    const bell = source("src/components/NotificationBell.tsx");
    const markRead = bell.slice(
      bell.indexOf("const markRead = "),
      bell.indexOf("const notificationSurfaceClass"),
    );
    const failure = markRead.slice(markRead.indexOf(".catch(() => {"), markRead.indexOf("if (path)"));

    // The read receipt is saved in the background: navigation never waits
    // for it, and a failure turns only that one notification unread again.
    assert.match(markRead, /void fetch\(`\/api\/notifications\/\$\{n\.id\}\/read`/);
    assert.match(failure, /x\.id === n\.id \? \{ \.\.\.x, read: false \}/);
    assert.match(failure, /setUnreadCount\(\(c\) => c \+ 1\)/);
    assert.doesNotMatch(failure, /setNotifications\(previousNotifications\)/);
    assert.match(markRead, /if \(path\) \{[\s\S]*?closeDropdown\(\);[\s\S]*?router\.push\(path\)/);
  });

  it("keeps public case recovery available and makes ambiguous review writes fail closed", () => {
    const openCase = source("src/components/OpenCaseForm.tsx");
    const reviews = source("src/components/ReviewItemClient.tsx");

    assert.match(openCase, /try \{[\s\S]*?await fetch\("\/api\/cases"/);
    assert.match(openCase, /catch \{[\s\S]*?setPhase\("check"\)/);
    assert.match(openCase, /Return to draft/);
    assert.match(reviews, /catch \{[\s\S]*?setUncertain\(true\);[\s\S]*?Refresh before voting again/);
    assert.match(reviews, /catch \{[\s\S]*?setUncertain\(true\);[\s\S]*?Check the review before posting again/);
    assert.match(reviews, /if \(busyRef\.current \|\| loading \|\| uncertain\) return/);
    assert.match(reviews, /disabled=\{loading \|\| uncertain \|\| !text\.trim\(\) \|\| replyTooLong\}/);
  });

  it("keeps review and staff actions recoverable after network failures", () => {
    const guardedActions = [
      "src/components/admin/DeleteReviewButton.tsx",
      "src/components/ReviewListingButtons.tsx",
      "src/components/BanUserButton.tsx",
      "src/components/UndoActionButton.tsx",
    ];

    for (const path of guardedActions) {
      const action = source(path);
      assert.match(action, /catch \{\s*toast\("Network error\. Please try again\.", "error"\);\s*\} finally \{/);
    }

    const ownReviewDelete = source("src/components/DeleteOwnReviewButton.tsx");
    assert.match(ownReviewDelete, /catch \{\s*setError\("Could not confirm deletion\. Reload to check your reviews\."\);\s*\} finally \{/);
    assert.match(ownReviewDelete, /if \(busyRef\.current \|\| confirmedRef\.current\) return/);
    assert.match(ownReviewDelete, /if \(deleted\) \{[\s\S]*?role="status"[\s\S]*?Deleted/);

    const email = source("src/components/admin/AdminEmailForm.tsx");
    assert.match(email, /try \{[\s\S]*?await fetch\("\/api\/admin\/email"/);
    assert.match(email, /catch \{[\s\S]*?setStatus\("error"\);\s*\}/);
  });

  it("validates dismissible-banner storage before using parsed ids", () => {
    const banner = source("src/components/DismissibleBanner.tsx");

    assert.match(banner, /MAX_DISMISSED_REJECTED_IDS = 500/);
    assert.match(banner, /function normalizeDismissedIds\(ids: string\[\]\): string\[\]/);
    assert.match(banner, /\.slice\(-MAX_DISMISSED_REJECTED_IDS\)/);
    assert.match(banner, /function parseDismissedIds\(stored: string \| null\): string\[\]/);
    assert.match(banner, /const parsed: unknown = JSON\.parse\(stored\)/);
    assert.match(banner, /Array\.isArray\(parsed\)/);
    assert.match(banner, /filter\(\(id\): id is string => typeof id === "string"\)/);
    assert.doesNotMatch(banner, /JSON\.parse\(stored\) as string\[\]/);
  });

  it("aborts account feed loads on unmount and ignores stale responses", () => {
    const feed = source("src/app/account/feed/FeedClient.tsx");

    assert.match(feed, /mountedRef/);
    assert.match(feed, /feedAbortRef/);
    assert.match(feed, /feedRequestRef/);
    assert.match(feed, /const controller = new AbortController\(\)/);
    assert.match(feed, /fetch\(url, \{ cache: "no-store", signal: controller\.signal \}\)/);
    assert.match(feed, /requestId !== feedRequestRef\.current/);
    assert.match(feed, /controller\.signal\.aborted/);
    assert.match(feed, /catch \{[\s\S]*!mountedRef\.current \|\| requestId !== feedRequestRef\.current/);
    assert.match(feed, /feedAbortRef\.current\?\.abort\(\)/);
  });

  it("validates markdown image upload responses before inserting editor images", () => {
    const markdown = source("src/components/MarkdownToolbar.tsx");

    assert.match(markdown, /isFirstPartyMediaUrl/);
    assert.match(markdown, /function markdownUploadImageUrl\(raw: unknown\): string \| null/);
    assert.match(markdown, /typeof raw !== "string"/);
    assert.match(markdown, /!isFirstPartyMediaUrl\(value\)/);
    assert.match(markdown, /throw new Error\("Image upload returned an invalid URL\."\)/);
    assert.doesNotMatch(markdown, /const \{ publicUrl \} = await uploadRes\.json\(\) as \{ publicUrl: string \}/);
  });

  it("keeps toast context value stable between toast list updates", () => {
    const toast = source("src/components/Toast.tsx");

    assert.match(toast, /useMemo/);
    assert.match(toast, /const value = useMemo\(\(\) => \(\{ toast, dismiss \}\), \[toast, dismiss\]\)/);
    // Both context functions are stable callbacks.
    assert.match(toast, /const toast = useCallback\(/);
    assert.match(toast, /const dismiss = useCallback\(/);
    assert.match(toast, /<ToastContext\.Provider value=\{value\}>/);
    assert.doesNotMatch(toast, /<ToastContext\.Provider value=\{\{ toast \}\}>/);
  });

  it("surfaces definite commission refusals without inviting an ambiguous retry", () => {
    const markStatusButtons = source("src/app/commission/[param]/MarkStatusButtons.tsx");

    assert.match(markStatusButtons, /useToast/);
    assert.match(markStatusButtons, /await res\.json\(\)\.catch\(\(\) => null\)/);
    assert.match(markStatusButtons, /res\.status >= 400[\s\S]*?res\.status !== 408[\s\S]*?res\.status !== 409/);
    assert.match(markStatusButtons, /typeof data\?\.error === "string"/);
    assert.match(markStatusButtons, /catch \{[\s\S]*?setOutcome\(unconfirmed\)/);
    assert.match(markStatusButtons, /Keep both actions disabled until the buyer gets a fresh server view/);
  });

  it("dismisses the custom-order success dialog before opening its conversation", () => {
    const customOrder = source("src/components/CustomOrderRequestForm.tsx");

    assert.match(customOrder, /function handleViewConversation\(\) \{[\s\S]*?handleClose\(\);[\s\S]*?messageInboxReturnPath\(inboxReturnPath\)[\s\S]*?router\.push\(/);
    assert.match(customOrder, /onClick=\{handleViewConversation\}/);
    assert.doesNotMatch(customOrder, /onClick=\{\(\) => router\.push\(`\/messages\/\$\{conversationId\}`\)\}/);
  });
});
