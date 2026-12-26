import type { Metadata } from "next";
import Link from "next/link";
import SupportRequestForm from "@/components/SupportRequestForm";
import PublicPageHeader from "@/components/PublicPageHeader";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = staticPublicPageMetadata({
  title: "Support",
  description: "Contact Grainline support about orders, accounts, seller issues, payments, or site problems.",
  alternates: { canonical: "https://thegrainline.com/support" },
});

const SUPPORT_TOPICS = [
  { value: "order", label: "Order" },
  { value: "account", label: "Account" },
  { value: "seller", label: "Seller or maker" },
  { value: "payment", label: "Payment" },
  { value: "bug", label: "Site problem" },
  { value: "other", label: "Other" },
];

export default function SupportPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="space-y-8 [&>*:not(header)]:max-w-3xl">
        <PublicPageHeader
          eyebrow="Support"
          title="Tell us what went sideways."
          description="Send an order, account, payment, seller, or site issue to the support queue. You’ll get a reference ID so the conversation stays attached to the problem."
        />

        <p className="text-base leading-relaxed text-neutral-700">
          For an order problem, go to{" "}
          <Link href="/account/orders" className="underline hover:text-neutral-950">Orders</Link>
          {" "}and choose Open a Case if available. A support request does not open a Case or extend its deadline.
          If you can’t open one, tell us here.
        </p>

        <SupportRequestForm
          endpoint="/api/support"
          topics={SUPPORT_TOPICS}
          submitLabel="Send request"
          successTitle="Support request received"
          successMessage="The support queue has your request. Keep the request ID for follow-up."
        />

        <section className="card-section p-6 text-base leading-relaxed text-neutral-700">
          <h2 className="mb-2 font-display text-2xl font-medium text-neutral-900">Other contacts</h2>
          <p>
            For privacy rights or account access requests, use the{" "}
            <Link href="/legal/data-request" className="underline hover:text-neutral-950">
              legal data request form
            </Link>
            . For urgent email follow-up, contact{" "}
            <a href="mailto:support@thegrainline.com" className="underline hover:text-neutral-950">
              support@thegrainline.com
            </a>
            .
          </p>
        </section>
      </div>
    </main>
  );
}
