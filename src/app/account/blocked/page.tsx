import Link from "next/link";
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
        <h1 className="font-display page-title text-neutral-900">Blocked Users</h1>
        <p className="text-sm text-neutral-500 mt-1">{blocks.length} blocked user{blocks.length !== 1 ? "s" : ""}</p>
      </div>

      {blocks.length === 0 ? (
        <div className="card-section mx-auto max-w-xl px-6 py-10 text-center sm:px-10">
          <span className="mx-auto inline-flex size-12 items-center justify-center rounded-full bg-[#EFEAE0] text-neutral-600">
            <EyeOff size={21} />
          </span>
          <h2 className="mt-4 font-display text-xl font-semibold text-neutral-900">No blocked accounts</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
            Accounts you block will appear here, where you can review or unblock them at any time.
          </p>
          <Link href="/browse" className="btn btn-secondary btn-sm mt-5">
            Browse Grainline
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {blocks.map((b) => {
            const avatar = b.sellerAvatarImageUrl ?? b.imageUrl;
            const name = b.sellerDisplayName ?? b.name ?? "User";
            const initials = avatarInitials(name, "U");

            return (
              <div key={b.blockId} className="card-section p-4 flex gap-4 items-center">
                <div className="h-10 w-10 shrink-0 rounded-full bg-neutral-200 overflow-hidden flex items-center justify-center">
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
