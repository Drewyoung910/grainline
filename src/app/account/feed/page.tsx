// src/app/account/feed/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Suspense } from "react";
import FeedClient from "./FeedClient";
import { FeedSkeleton } from "@/components/RouteSkeletons";

export const metadata: Metadata = {
  title: "Your Feed",
  robots: { index: false, follow: false },
};

export default async function FeedPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/account/feed");

  return (
    <main>
      <Suspense fallback={<FeedSkeleton />}>
        <FeedClient />
      </Suspense>
    </main>
  );
}
