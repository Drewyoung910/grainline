import { signInPathForRedirect } from "@/lib/internalReturnUrl";
import { redirect } from "next/navigation";
import { accountAccessPageRedirectPath, ensureUser } from "@/lib/ensureUser";

export async function ensureUserForPage(redirectUrl: string) {
  try {
    const me = await ensureUser();
    if (!me) redirect(signInPathForRedirect(redirectUrl));
    return me;
  } catch (error) {
    const accountRedirect = accountAccessPageRedirectPath(error);
    if (accountRedirect) redirect(accountRedirect);
    throw error;
  }
}
