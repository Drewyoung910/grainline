import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Account Deleted",
  robots: { index: false, follow: false },
};

export default async function AccountDeletedPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const supportNeeded = (await searchParams).status === "support";

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <section className="card-section p-8">
        <h1 className="font-display text-3xl font-semibold text-neutral-950">
          {supportNeeded ? "Your account deletion needs support." : "Your account has been deleted."}
        </h1>
        <p className="mt-4 text-sm leading-6 text-neutral-600">
          {supportNeeded
            ? "Your sign-in account was deleted, but we couldn't finish anonymizing your Grainline data. Please contact "
            : "We've signed you out. If you didn't intend to do this, contact "}
          <a href="mailto:support@thegrainline.com" className="underline hover:text-neutral-900">
            support@thegrainline.com
          </a>
          {supportNeeded ? " so we can finish the request." : "."}
        </p>
        <div className="mt-6">
          <Link
            href="/"
            className="btn btn-primary btn-sm"
          >
            Return home
          </Link>
        </div>
      </section>
    </main>
  );
}
