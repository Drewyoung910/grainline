import type { Metadata } from "next";
import { unblockUser } from "./actions";
import InlineActionButton from "@/components/InlineActionButton";
import { ensureUserForPage } from "@/lib/pageAuth";
import { avatarInitials } from "@/lib/avatarInitials";
import { getBlockedAccountsFor } from "@/lib/blocks";
import { EyeOff } from "@/components/icons";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = { title: "Blocked Users", robots: { index: false, follow: false } };

export default async function BlockedUsersPage() {
  const me = await ensureUserForPage("/account/blocked");

  const blocks = await getBlockedAccountsFor(me.id);

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
      <WorkspacePageHeader
        title="Blocked users"
        // The list holds the 50 most recent blocks; at the cap the count
        // isn't the total, so say so.
        description={blocks.length >= 50
          ? "Your 50 most recent blocks"
          : `${blocks.length} blocked user${blocks.length !== 1 ? "s" : ""}`}
      />

      {blocks.length === 0 ? (
        <div className="card-section flex flex-col items-center px-6 py-14 text-center">
          <span className="inline-flex size-12 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A]">
            <EyeOff size={21} />
          </span>
          <h2 className="mt-4 font-display text-2xl text-neutral-900">You haven&apos;t blocked anyone</h2>
          <p className="mt-2 max-w-md text-sm leading-6 text-neutral-600">
            If you block someone from their shop, a listing or a conversation, they show up here and you can unblock them any time.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {blocks.map((b) => {
            const avatar = b.sellerAvatarImageUrl ?? b.imageUrl;
            const name = b.sellerDisplayName ?? b.name ?? "User";
            const initials = avatarInitials(name, "U");

            return (
              <div key={b.blockId} className="card-section p-4 flex gap-4 items-center">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0]">
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={avatar} alt={name} className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-xs font-medium text-neutral-700">{initials}</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm text-neutral-900">{name}</p>
                </div>
                <InlineActionButton
                  action={unblockUser.bind(null, b.blockedId, me.id)}
                  className="btn btn-secondary btn-sm"
                  pendingLabel="Unblocking…"
                >
                  Unblock
                </InlineActionButton>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}
