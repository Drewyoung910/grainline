import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import MakerBalance from "@/components/MakerBalance";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import { prisma } from "@/lib/db";
import { makerBalance } from "@/lib/makerBalanceAuthority";
import { parseMakerBalanceCursor } from "@/lib/makerBalanceState";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { userIdByClerkId } from "@/lib/userIdentityAccess";

export const metadata: Metadata = { title: "What you owe", robots: { index: false, follow: false } };

const PAGE_SIZE = 25;

export default async function MakerBalancePage({ searchParams }: {
  searchParams: Promise<{ before?: string | string[]; paid?: string | string[] }>;
}) {
  const { userId } = await auth();
  const me = userId ? await userIdByClerkId(prisma, userId) : null;
  if (!me) redirect("/sign-in?redirect_url=/dashboard/balance");
  if (!await sellerOwnerCore(me.id)) redirect("/dashboard/seller");

  const params = await searchParams;
  const cursor = parseMakerBalanceCursor(params.before);
  const balance = await makerBalance(me.id, cursor, PAGE_SIZE);
  return (
    <main className="mx-auto max-w-3xl">
      <WorkspacePageHeader title="What you owe"
        description="Stripe costs from refunds and chargebacks that an order couldn’t cover." />
      <MakerBalance balance={balance} older={cursor !== null} returned={params.paid === "1"} />
    </main>
  );
}
