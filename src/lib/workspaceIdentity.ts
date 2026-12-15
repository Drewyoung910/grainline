// Who the sidebar belongs to, plus its badge counts. A failure here must never
// take the page with it, so each part fails on its own and the sidebar shows
// what it has. Read-only: visiting a buyer page must not create a seller.
import { cache } from "react";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { countActorUnreadMessages } from "@/lib/conversationMessageAuthority";
import { countUnreadOwnerNotifications } from "@/lib/notificationOwnerAccess";
import { sellerOwnerGuildApplicationState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerAccountSummary, sellerOwnerCore, sellerOwnerDashboardState } from "@/lib/sellerProfileOwnerAccess";
import { logServerError } from "@/lib/serverErrorLogger";
import { userAccountByClerkId } from "@/lib/userIdentityAccess";
import { readWorkshopOrderQueue } from "@/lib/workshopData";
import { guildNavLabel, type WorkspaceCounts, type WorkspaceKind } from "@/lib/workspaceNav";

export type WorkspaceIdentity = Readonly<{
  personName: string;
  shopName: string | null;
  avatarUrl: string | null;
  hasSeller: boolean;
  guildLabel: string | null;
  counts: WorkspaceCounts;
}>;

async function soft<T>(source: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    logServerError(error, { source: `workspace_sidebar_${source}` });
    return null;
  }
}

// Some layouts render both sidebars. Share only the common reads for
// this request. Account-only pages never need a maker's order history.
const readViewer = cache(async () => {
  const { userId } = await auth();
  if (!userId) return null;
  const me = await soft("user", () => userAccountByClerkId(prisma, userId));
  if (!me || me.banned || me.deletedAt) return null;

  const [summary, messages] = await Promise.all([
    soft("summary", () => sellerOwnerAccountSummary(me.id)),
    soft("messages", () => countActorUnreadMessages(me.id)),
  ]);
  return { me, summary, messages };
});

export const readWorkspaceIdentity = cache(async (kind: WorkspaceKind): Promise<WorkspaceIdentity | null> => {
  const viewer = await readViewer();
  if (!viewer) return null;
  const { me, summary, messages } = viewer;
  const notifications = kind === "account"
    ? await soft("notifications", () => countUnreadOwnerNotifications(me.id))
    : null;
  let shopName: string | null = null;
  let guildLabel: string | null = null;
  let ordersToShip: number | null = null;
  let ordersToShipCapped = false;
  if (kind === "workshop" && summary) {
    const [core, dashboard, guild, queue] = await Promise.all([
      soft("core", () => sellerOwnerCore(me.id)),
      soft("dashboard", () => sellerOwnerDashboardState(me.id)),
      soft("guild", () => sellerOwnerGuildApplicationState(summary.sellerProfileId, me.id)),
      soft("orders", () => readWorkshopOrderQueue(me.id)),
    ]);
    shopName = core?.displayName ?? null;
    guildLabel = dashboard
      ? guildNavLabel({
          guildLevel: dashboard.guildLevel,
          verificationStatus: guild?.makerVerification?.status ?? null,
        })
      : null;
    ordersToShip = queue?.awaiting.length ?? null;
    ordersToShipCapped = queue?.capped ?? false;
  }

  return {
    personName: me.name ?? "Your account",
    shopName,
    avatarUrl: summary?.avatarImageUrl ?? me.imageUrl ?? null,
    hasSeller: Boolean(summary),
    guildLabel,
    counts: {
      ordersToShip,
      ordersToShipCapped,
      messages,
      notifications,
    },
  };
});
