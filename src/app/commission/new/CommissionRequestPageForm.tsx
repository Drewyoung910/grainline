"use client";

import { useRouter } from "next/navigation";
import CommissionRequestForm from "@/components/CommissionRequestForm";

export default function CommissionRequestPageForm({
  canPostLocal,
}: {
  canPostLocal: boolean;
}) {
  const router = useRouter();
  return (
    <CommissionRequestForm
      canPostLocal={canPostLocal}
      onPosted={() => router.push("/commission")}
      onCancel={() => {
        // A tab opened straight onto this page has nowhere to go back to.
        if (window.history.length > 1) router.back();
        else router.push("/commission");
      }}
    />
  );
}
