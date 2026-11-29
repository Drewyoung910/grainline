import type { Prisma } from "@prisma/client";
import { userClerkGate } from "@/lib/userIdentityAccess";

type AccountDeletionAdminGuardClient = Pick<Prisma.TransactionClient, "$queryRaw">;

export function getAccountDeletionAdminRoleBlocker(role: string) {
  if (role !== "ADMIN") return null;
  return {
    code: "admin_role" as const,
    count: 1,
    message: "Admin accounts can't be deleted here. Ask the site owner to remove your admin role first.",
  };
}

export async function assertAccountDeletionUserNotAdmin(
  client: AccountDeletionAdminGuardClient,
  input: { userId: string; clerkId: string },
) {
  const gate = await userClerkGate(client, input.clerkId);
  if (!gate || gate.id !== input.userId) {
    throw new Error("Account deletion account gate does not match the requested user");
  }
  const blocker = getAccountDeletionAdminRoleBlocker(gate.role);
  if (blocker) throw new Error(blocker.message);
  return gate;
}
