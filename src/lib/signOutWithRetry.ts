import { confirmDraftNavigation } from "@/hooks/useUnsavedChangesGuard";
import { emitToast } from "@/components/Toast";
import { clearSignedOutLocalAccountState } from "@/lib/localAccountState";

type SignOut = (options: { redirectUrl: string }) => Promise<unknown>;

/**
 * Signs out from a menu that has already closed. If Clerk refuses or the
 * network drops, the account is still signed in: say so and offer a retry,
 * instead of leaving the person with no menu and no explanation.
 */
export async function signOutWithRetry(signOut: SignOut, source: string): Promise<void> {
  if (!confirmDraftNavigation()) return;
  try {
    await signOut({ redirectUrl: "/" });
    clearSignedOutLocalAccountState();
  } catch (error) {
    console.warn(`[${source}] sign out failed`, error);
    emitToast("Sign out didn't finish. You're still signed in.", "error", {
      action: { label: "Try again", onClick: () => { void signOutWithRetry(signOut, source); } },
    });
  }
}
