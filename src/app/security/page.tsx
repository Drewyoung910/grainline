import PublicPageHeader from "@/components/PublicPageHeader";
import type { Metadata } from "next";
import Link from "next/link";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = staticPublicPageMetadata({
  title: "Security",
  description: "How to report a security vulnerability to Grainline.",
  alternates: { canonical: "https://thegrainline.com/security" },
});

export default function SecurityPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="space-y-8 [&>*:not(header)]:max-w-3xl">
        <PublicPageHeader
          eyebrow="Security"
          title="Report a security issue"
          description="If you believe you have found a vulnerability in Grainline, please send enough detail for us to reproduce and understand the impact. We review security reports separately from normal support."
        />

        <section className="card-section space-y-4 p-6 text-base leading-relaxed text-neutral-700">
          <h2 className="font-display text-2xl font-medium text-neutral-900">Contact</h2>
          <p>
            Email{" "}
            <a href="mailto:security@thegrainline.com" className="font-medium underline hover:text-neutral-950">
              security@thegrainline.com
            </a>{" "}
            with a concise description, affected URL or endpoint, reproduction steps, expected impact, and any
            safe proof of concept.
          </p>
          <p>
            For normal account, order, or seller issues, use{" "}
            <Link href="/support" className="underline hover:text-neutral-950">
              Grainline support
            </Link>{" "}
            instead so the right queue receives it.
          </p>
        </section>

        <section className="card-section space-y-4 p-6 text-base leading-relaxed text-neutral-700">
          <h2 className="font-display text-2xl font-medium text-neutral-900">Safe testing guidelines</h2>
          <ul className="list-disc space-y-2 pl-5">
            <li>Use your own account and test data whenever possible.</li>
            <li>Do not access, modify, delete, or disclose another person&apos;s data.</li>
            <li>Do not run destructive, denial-of-service, spam, social-engineering, or physical attacks.</li>
            <li>Do not attempt payment fraud, seller payout manipulation, or shipment-label abuse.</li>
            <li>Stop testing and report promptly if you encounter private data or a live money movement risk.</li>
          </ul>
        </section>

        <section className="rounded-lg border border-neutral-200 bg-[#EFEAE0] p-6 text-base leading-relaxed text-neutral-700">
          <h2 className="font-display text-2xl font-medium text-neutral-900">Coordinated disclosure</h2>
          <p>
            We ask reporters to give Grainline a reasonable opportunity to investigate and fix verified issues
            before public disclosure. We do not currently operate a paid bug bounty program.
          </p>
          <p className="mt-3">
            Machine-readable disclosure details are also available at{" "}
            <a href="/.well-known/security.txt" className="underline hover:text-neutral-950">
              /.well-known/security.txt
            </a>
            .
          </p>
        </section>
      </div>
    </main>
  );
}
