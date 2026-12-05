import type { Metadata } from "next";
import { unblockUser } from "./actions";
import { ensureUserForPage } from "@/lib/pageAuth";
import { avatarInitials } from "@/lib/avatarInitials";
import { getBlockedAccountsFor } from "@/lib/blocks";
import { EyeOff } from "@/components/icons";

export const metadata: Metadata = { title: "Blocked Users", robots: { index: false, follow: false } };

export default async function BlockedUsersPage() {
  const me = await ensureUserForPage("/account/blocked");

  const blocks = await getBlockedAccountsFor(me.id);

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
      <div className="mb-6">
        <h1 className="font-display page-title text-neutral-900">Blocked users</h1>
        <p className="text-sm text-neutral-500 mt-1">{blocks.length} blocked user{blocks.length !== 1 ? "s" : ""}</p>
      </div>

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
                <form action={unblockUser.bind(null, b.blockedId)}>
                  <button
                    type="submit"
                    className="btn btn-secondary btn-sm"
                  >
                    Unblock
                  </button>
                </form>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}
