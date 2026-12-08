"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

const COMMENT_HASH = /^#comment-([A-Za-z0-9_-]{1,64})$/;

// Notification links point at #comment-<id>. Comments load in pages and
// replies are capped per thread, so the linked comment may not be on the page
// yet. When its anchor is missing, ask the page for it with ?comment=<id>;
// the server then loads far enough (or adds the reply) for the link to land.
export default function BlogCommentTarget() {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    const locate = () => {
      const match = COMMENT_HASH.exec(window.location.hash);
      if (!match) return;
      const id = match[1];
      if (document.getElementById(`comment-${id}`)) return;
      const params = new URLSearchParams(window.location.search);
      // Already asked: the comment is gone, hidden, or past the page limit.
      if (params.get("comment") === id) return;
      params.set("comment", id);
      router.replace(`${pathname}?${params.toString()}#comment-${id}`);
    };
    locate();
    window.addEventListener("hashchange", locate);
    return () => window.removeEventListener("hashchange", locate);
  }, [pathname, router]);
  return null;
}
