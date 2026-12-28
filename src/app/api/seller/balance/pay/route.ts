import { auth } from "@clerk/nextjs/server";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { APP_BASE_URL } from "@/lib/appBaseUrl";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { makerBalancePaymentStore } from "@/lib/makerBalanceAuthority";
import { startMakerBalancePayment, type MakerBalancePaymentStripeClient } from "@/lib/makerBalancePayment";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { checkoutRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { logServerError } from "@/lib/serverErrorLogger";
import { stripe } from "@/lib/stripe";

export const maxDuration = 60;

export async function POST(req: Request) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  const { success, reset } = await safeRateLimit(checkoutRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many tries."));

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (error) {
    const accountResponse = accountAccessErrorResponse(error);
    if (accountResponse) return accountResponse;
    throw error;
  }

  try {
    const url = await startMakerBalancePayment(
      me.id, APP_BASE_URL, stripe as unknown as MakerBalancePaymentStripeClient, makerBalancePaymentStore,
    );
    if (!url) {
      return privateJson({ error: "There is nothing to pay right now. Reload to see your balance." }, { status: HTTP_STATUS.CONFLICT });
    }
    return privateJson({ url });
  } catch (error) {
    logServerError(error, { source: "maker_balance_payment", extra: { userId: me.id } });
    return privateJson({ error: "Couldn’t open the payment page. If you already paid, it will show here soon. If not, try again in a few minutes." },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE });
  }
}
