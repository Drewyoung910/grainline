import PublicPageHeader from "@/components/PublicPageHeader";
import type { Metadata } from "next";
import Link from "next/link";
import SupportRequestForm from "@/components/SupportRequestForm";

export const metadata: Metadata = {
  title: "Data Request",
  description: "Submit a Grainline privacy, account access, deletion, correction, portability, opt-out, or appeal request.",
  robots: { index: false, follow: true },
};

const DATA_REQUEST_TOPICS = [
  { value: "access", label: "Access my data" },
  { value: "delete", label: "Delete my data" },
  { value: "correct", label: "Correct my data" },
  { value: "portability", label: "Export or portability" },
  { value: "opt_out", label: "Opt out" },
  { value: "appeal", label: "Appeal a decision" },
  { value: "other", label: "Other privacy request" },
];

export default function DataRequestPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="space-y-8 [&>*:not(header)]:max-w-3xl">
        <PublicPageHeader
          eyebrow="Legal"
          title="Privacy and account data request"
          description="Use this form when you cannot access your account, need a privacy-rights request recorded, or need to appeal an account decision."
        />

        <SupportRequestForm
          endpoint="/api/legal/data-request"
          topics={DATA_REQUEST_TOPICS}
          submitLabel="Submit data request"
          successTitle="Data request recorded"
          successMessage="Legal has a durable record of your request and the response deadline."
          includeOrderField={false}
          showDeadline
        />

        <section className="card-section p-6 text-base leading-relaxed text-neutral-700">
          <h2 className="mb-2 font-display text-2xl font-medium text-neutral-900">Direct legal contact</h2>
          <p>
            The form creates a trackable request. You can also contact{" "}
            <a href="mailto:legal@thegrainline.com" className="underline hover:text-neutral-950">
              legal@thegrainline.com
            </a>
            . See the{" "}
            <Link href="/privacy" className="underline hover:text-neutral-950">
              Privacy Policy
            </Link>
            {" "}for more detail on data rights and retention.
          </p>
        </section>
      </div>
    </main>
  );
}
