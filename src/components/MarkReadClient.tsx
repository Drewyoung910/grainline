"use client";

import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { useEffect } from "react";

export default function MarkReadClient({ id, viewerId }: { id: string; viewerId: string }) {
  useEffect(() => {
    fetch(`/api/messages/${id}/read`, {
      method: "POST", redirect: "error", headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
    }).catch(() => {});
  }, [id, viewerId]);

  return null;
}
