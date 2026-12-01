// src/app/commission/new/page.tsx
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { userClerkCommissionContext } from "@/lib/userIdentityAccess";
import CommissionRequestPageForm from "./CommissionRequestPageForm";

// Direct links and signed-out visitors land here. Signed-in visitors usually
// post from the dialog on the Commission Room or homepage.
export default async function NewCommissionPage() {
  const { userId } = await auth();
  const me = userId ? await userClerkCommissionContext(prisma, userId) : null;
  const canPostLocal = Boolean(
    me
    && !me.banned
    && me.deletedAt === null
    && me.sellerProfile?.lat != null
    && me.sellerProfile.lng != null,
  );

  return (
    <main className="max-w-2xl mx-auto px-4 sm:px-6 pb-16 pt-8">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-semibold text-neutral-900">Post a Commission Request</h1>
        <p className="text-sm text-neutral-500 mt-1">
          Describe the custom piece you&apos;re looking for. Interested makers will reach out to discuss.
        </p>
      </div>

      <CommissionRequestPageForm canPostLocal={canPostLocal} />
    </main>
  );
}
