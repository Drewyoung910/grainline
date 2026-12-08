"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { ChevronRight } from "@/components/icons";

interface Props {
  sellerProfileId: string;
  isFeatured: boolean;
  featureAction: (id: string) => Promise<{ applied: boolean }>;
  unfeatureAction: (id: string) => Promise<{ applied: boolean }>;
}

export function FeatureMakerButton({ sellerProfileId, isFeatured, featureAction, unfeatureAction }: Props) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const { toast } = useToast();

  async function handleFeature(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const { applied } = await featureAction(sellerProfileId);
      if (!applied) {
        // The database refuses a shop on vacation, one that can't take
        // payments, your own shop, or a row that already changed.
        toast("This maker can't be featured right now: their shop must be open and able to take payments, and it can't be your own. The list has been refreshed.", "error");
      }
      router.refresh();
    } catch {
      toast("Could not feature this maker. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  async function handleUnfeature(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const { applied } = await unfeatureAction(sellerProfileId);
      if (!applied) toast("This maker's feature had already changed. The list has been refreshed.", "error");
      router.refresh();
    } catch {
      toast("Could not unfeature this maker. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  }

  if (isFeatured) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-xs text-green-700 font-medium">Featured ✓</span>
        <form onSubmit={handleUnfeature}>
          <button
            type="submit"
            disabled={loading}
            className="btn btn-secondary btn-sm"
          >
            {loading ? "…" : "Unfeature"}
          </button>
        </form>
      </span>
    );
  }

  return (
    <form onSubmit={handleFeature}>
      <button
        type="submit"
        disabled={loading}
        className="group btn btn-warning btn-sm inline-flex items-center gap-1"
      >
        {loading ? "…" : <><span>Feature</span><ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" /></>}
      </button>
    </form>
  );
}
