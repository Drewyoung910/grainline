import type { Metadata } from "next";
import Link from "next/link";
import AdminPinGate from "@/components/AdminPinGate";
import StaffMakerBalances from "@/components/admin/StaffMakerBalances";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { staffMakerBalances } from "@/lib/makerBalanceAuthority";
import { makerBalanceCursorParam, parseMakerBalanceCursor } from "@/lib/makerBalanceState";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

export const metadata: Metadata = { title: "Makers who owe — Admin" };

const PAGE_SIZE = 25;

export default async function AdminBalancesPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const cursor = parseMakerBalanceCursor((await searchParams).after);
  const { makers, next } = await staffMakerBalances(getOrderStaffReadClient(), {
    actorUserId: staff.id, cursor, limit: PAGE_SIZE,
  });
  return (
    <main className="mx-auto max-w-4xl">
      <h1 className="mb-2 font-display text-2xl font-semibold">Makers who owe</h1>
      <p className="mb-6 text-sm text-neutral-600">Longest owing first. Each maker’s next sale pays this automatically.</p>
      <StaffMakerBalances makers={makers} canCancel={staff.role === "ADMIN"} />
      {(cursor || next) && (
        <nav aria-label="Makers who owe" className="mt-6 flex gap-3">
          {cursor && <Link href="/admin/balances" prefetch={false} className="btn btn-secondary btn-sm">First page</Link>}
          {next && <Link href={`/admin/balances?after=${encodeURIComponent(makerBalanceCursorParam(next))}`}
            prefetch={false} className="btn btn-secondary btn-sm">Next</Link>}
        </nav>
      )}
    </main>
  );
}
