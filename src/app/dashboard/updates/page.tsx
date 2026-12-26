import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { ensureSeller } from "@/lib/ensureSeller";
import { accountAccessPageRedirectPath } from "@/lib/ensureUser";
import { sellerOwnerShopSettingsState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerFollowerCount } from "@/lib/sellerFollowAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import BroadcastComposer from "@/components/BroadcastComposer";

export const metadata: Metadata = { title: "Shop updates", robots: { index: false, follow: false } };

export default async function ShopUpdatesPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/updates");
  let identity: Awaited<ReturnType<typeof ensureSeller>>;
  try { identity = await ensureSeller(); }
  catch (error) {
    const target = accountAccessPageRedirectPath(error);
    if (target) redirect(target);
    throw error;
  }
  const { me, seller } = identity;
  const [state, followers] = await Promise.all([
    sellerOwnerShopSettingsState(seller.id, seller.userId),
    sellerOwnerFollowerCount(me.id),
  ]);
  return (
    <main className="max-w-3xl space-y-6 py-8">
      <WorkspacePageHeader title="Shop updates" description="Share new projects, restocks and news with your followers." />
      <BroadcastComposer key={userId} viewerId={userId} followerCount={followers} disabledReason={
        !state?.chargesEnabled
          ? "Connect Stripe payouts in Shop settings to send shop updates."
          : state.vacationMode
            ? "Shop updates are paused while vacation mode is on. Turn it off in Shop settings to send one."
            : null
      } />
    </main>
  );
}
