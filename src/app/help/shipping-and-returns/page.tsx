import Link from "next/link";
import type { Metadata } from "next";
import PublicPageHeader from "@/components/PublicPageHeader";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = staticPublicPageMetadata({
  title: "Shipping & Returns",
  description:
    "How shipping, delivery timelines, refunds, and returns work for buyers on Grainline.",
  alternates: { canonical: "https://thegrainline.com/help/shipping-and-returns" },
});

export default function ShippingAndReturnsHelpPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <PublicPageHeader
        eyebrow="Help"
        title="Shipping and returns"
        description="When your order ships, what it costs, and what happens if it shows up broken, late or wrong."
      />

      <div className="prose prose-neutral mt-10 max-w-3xl prose-headings:font-display prose-headings:font-medium prose-h2:text-2xl prose-h2:mt-10 prose-h2:mb-3 prose-p:leading-relaxed prose-a:font-medium prose-a:text-[#2C1F1A] prose-a:underline prose-a:decoration-[#2C1F1A]/30 prose-a:underline-offset-4 prose-a:hover:decoration-[#2C1F1A]">
        <h2>When will my order ship?</h2>
        <p>
          <strong>Processing time</strong> is how long the shop takes to prepare or build the
          piece. When the maker provides an estimate, it appears on the listing. At checkout,
          some shipping options also show <strong>transit time</strong>, which starts when
          the carrier takes the package.
        </p>
        <ul>
          <li>
            <strong>In stock</strong> pieces ship within the time the shop sets, usually 1 to 3
            business days.
          </li>
          <li>
            <strong>Made to order</strong> pieces may show a range such as &ldquo;Ready in 14–21 days&rdquo;
            or an upper limit such as &ldquo;Ready within 21 days&rdquo;.
          </li>
        </ul>
        <p>
          When it ships, you&apos;ll get an email with tracking. Status updates also show on the{" "}
          <Link href="/account/orders">Orders page in My Account</Link>.
        </p>

        <h2>Local pickup</h2>
        <p>
          Some shops offer free local pickup. If one does, you&apos;ll see it at checkout. When your
          piece is ready, you&apos;ll get an email, and you can arrange a time in Messages.
        </p>

        <h2>Shipping costs</h2>
        <p>
          Each shop either sets a flat shipping price or uses live carrier rates for your address,
          calculated at checkout. Either way, you see the price before you pay.
        </p>

        <h2>If something arrives damaged, late, or wrong</h2>
        <p>
          Open a case from your order page. Go to <Link href="/account/orders">Orders in My Account</Link>,
          open the order, and choose &ldquo;Open a Case.&rdquo; This usually becomes available
          after the estimated delivery date.
        </p>
        <p>
          The usual deadline is 30 days after the recorded delivery or pickup. If neither is
          recorded, count 30 days from the estimated delivery date, even if the order never shipped.
          If your piece arrived early, a date is missing, or the button is unavailable,{" "}
          <Link href="/support">contact support now</Link>. Contacting support does not open a
          case or extend the deadline.
        </p>
        <p>
          The seller has 48 hours to respond. If there is no reply, the case goes to staff.
          If you start a discussion and cannot agree, either of you can ask staff to step in
          after 48 hours of discussion. Staff can decide on a full refund, a partial refund, or no refund.
        </p>

        <h2>Refunds</h2>
        <p>
          Refunds go back to the original payment method, typically within 5–10 business days depending
          on your bank. You&apos;ll receive an email confirmation as soon as the refund is issued.
        </p>
        <p>
          Tax is refunded automatically in proportion to the amount refunded.
        </p>

        <h2>Returns</h2>
        <p>
          Each shop sets its own return policy. Look for it under Shop policies on the listing
          or Policies &amp; FAQ on the shop page. If you don’t see a return policy, ask the maker
          before buying, especially for handmade or made-to-order pieces.
        </p>
        <p>
          If the piece arrived damaged or isn&apos;t as described, the return policy doesn&apos;t
          apply. Open a case instead.
        </p>

        <h2>Lost or stolen packages</h2>
        <p>
          If tracking says delivered but you have no package, open a case. If &ldquo;Item not
          received&rdquo; is missing, select &ldquo;Other&rdquo; and explain what happened.
          If you cannot open a case, <Link href="/support">contact support now</Link>.
        </p>

        <h2>Still need help?</h2>
        <p>
          Email <a href="mailto:support@thegrainline.com">support@thegrainline.com</a> or use our{" "}
          <Link href="/support">support form</Link>. We typically respond within a few business days.
        </p>
      </div>

      <div className="mt-12 pt-8 border-t border-stone-200">
        <Link href="/" className="text-sm font-medium text-[#2C1F1A] underline decoration-[#2C1F1A]/30 underline-offset-4 hover:decoration-[#2C1F1A]">
          ← Back to Grainline
        </Link>
      </div>
    </main>
  );
}
