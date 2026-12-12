import Link from "next/link";
import type { Metadata } from "next";
import PublicPageHeader from "@/components/PublicPageHeader";

export const metadata: Metadata = {
  title: "Shipping & Returns",
  description:
    "How shipping, delivery timelines, refunds, and returns work for buyers on Grainline.",
  alternates: { canonical: "https://thegrainline.com/help/shipping-and-returns" },
};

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
          Two clocks run: <strong>processing time</strong> (how long the shop takes to prepare or build
          the piece) and <strong>shipping time</strong> (the carrier&apos;s part). The listing shows
          processing time; checkout shows the shipping options and their estimated transit.
        </p>
        <ul>
          <li>
            <strong>In stock</strong> pieces ship within the time the shop sets, usually 1 to 3
            business days.
          </li>
          <li>
            <strong>Made to order</strong> pieces show a window (for example, &ldquo;ships in
            2–4 weeks&rdquo;). Your piece gets built during that window, then shipped.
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
          open the order, and look for the &ldquo;Open a case&rdquo; button. It appears once the piece
          should have arrived.
        </p>
        <p>
          The seller has 48 hours to respond. Plenty of cases end right there, and the seller can
          refund you in full. If you can&apos;t agree, escalate the case to Grainline staff, who can
          decide on a full refund, a partial refund, or no refund.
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
          Each shop sets its own return policy. You&apos;ll find it on the shop page under
          &ldquo;Policies &amp; FAQ.&rdquo; Handmade and made-to-order pieces often can&apos;t be
          returned, so check first if that matters to you.
        </p>
        <p>
          If the piece arrived damaged or isn&apos;t as described, the return policy doesn&apos;t
          apply. Open a case instead.
        </p>

        <h2>Lost or stolen packages</h2>
        <p>
          If tracking says delivered and you have no package, open a case. Staff look at each one
          individually.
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
