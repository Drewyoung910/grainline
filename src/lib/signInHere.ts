import { signInPathForRedirect } from "@/lib/internalReturnUrl";

// Sign-in link that returns to exactly where the person is now, including
// filters, page number and section anchor. Browser only.
export function signInPathForCurrentPage(): string {
  if (typeof window === "undefined") return signInPathForRedirect("/");
  const { pathname, search, hash } = window.location;
  return signInPathForRedirect(`${pathname}${search}${hash}`);
}

// A 401 from our own API means the session ended after the page loaded.
export function isSessionExpiredResponse(res: Response): boolean {
  return res.status === 401;
}
