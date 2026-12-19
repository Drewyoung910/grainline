import Link from "next/link";

export default function CaseUnderReview({ orderId }: { orderId: string }) {
  return (
    <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-sm text-neutral-700">
      <p>Grainline staff are reviewing this case. Replies and uploads are paused.</p>
      <p className="mt-1">
        If staff asked for information or you need an update,{" "}
        <Link href="/support" className="underline underline-offset-4">
          contact support
        </Link>{" "}
        and include order ID{" "}
        <span className="select-all break-all font-mono">{orderId}</span>.
      </p>
    </div>
  );
}
