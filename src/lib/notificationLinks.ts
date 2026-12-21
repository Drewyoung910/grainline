const NOTIFICATION_LINK_ORIGIN = "https://grainline.local";

export function safeNotificationPath(link: string | null | undefined): string | null {
  if (!link || !link.startsWith("/") || link.startsWith("//") || link.includes("\\")) {
    return null;
  }

  try {
    const url = new URL(link, NOTIFICATION_LINK_ORIGIN);
    // Dot-segment normalization can turn an apparently rooted input such as
    // `/account/..//example.com/account` into a protocol-relative path. Do
    // not hand that result to Next's client router.
    if (url.origin !== NOTIFICATION_LINK_ORIGIN || url.pathname.startsWith("//")) return null;
    // Next's same-article pushState navigation does not fire hashchange.
    // Include the existing bounded lookup before navigating, including for
    // already-stored notifications whose authoritative link is fragment-only.
    const comment = /^#comment-([A-Za-z0-9_-]{1,64})$/.exec(url.hash);
    if (/^\/blog\/[^/]+\/?$/.test(url.pathname) && comment) {
      url.searchParams.set("comment", comment[1]);
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
