// src/app/seller-handbook/page.tsx
//
// Public seller handbook. Google-indexable, doubles as the canonical
// reference for makers evaluating Grainline vs Etsy / their own website
// before signing up. Sections are anchored (id="fees", id="guild", etc.)
// so footer + dashboard links can deep-link straight to the section.
import Link from "next/link";
import { PACKAGE_QUOTES_PAUSED, PER_UNIT_SHIPPING } from "@/lib/shipping-token";
import type { Metadata } from "next";
import { defaultOpenGraphImages } from "@/lib/siteMetadata";
import PublicPageHeader from "@/components/PublicPageHeader";
import { ChevronRight } from "@/components/icons";

export const metadata: Metadata = {
  title: "Seller Handbook",
  description:
    "Everything you need to sell handmade woodworking on Grainline. Fees, photos, pricing, shipping, custom orders, Guild verification, and how disputes are handled.",
  alternates: { canonical: "https://thegrainline.com/seller-handbook" },
  openGraph: {
    title: "Seller Handbook | Grainline",
    description:
      "How to sell handmade woodworking on Grainline. Fees, photos, shipping, Guild verification, and trust & safety.",
    url: "https://thegrainline.com/seller-handbook",
    type: "article",
    images: defaultOpenGraphImages(),
  },
};

export default function SellerHandbookPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
      <PublicPageHeader
        eyebrow="For makers"
        title="The seller handbook, without the corporate fog."
        description="The practical details for setting up shop, presenting your work, shipping it safely, and getting paid on Grainline."
      />

      {/* Table of contents */}
      <nav aria-label="Handbook sections" className="mb-12 mt-8 rounded-2xl border border-stone-200/60 bg-white/70 p-5">
        <p className="text-xs font-semibold uppercase tracking-wider text-neutral-700 mb-3">On this page</p>
        <ul className="space-y-1 text-sm">
          <li><a href="#getting-started" className="text-neutral-800 hover:underline">1. Getting started</a></li>
          <li><a href="#listings" className="text-neutral-800 hover:underline">2. Creating a great listing</a></li>
          <li><a href="#photos" className="text-neutral-800 hover:underline">3. Photos that sell</a></li>
          <li><a href="#pricing" className="text-neutral-800 hover:underline">4. Pricing your work</a></li>
          <li><a href="#fees" className="text-neutral-800 hover:underline">5. Fees &amp; payouts</a></li>
          <li><a href="#shipping" className="text-neutral-800 hover:underline">6. Shipping &amp; packaging</a></li>
          <li><a href="#custom-orders" className="text-neutral-800 hover:underline">7. Custom orders</a></li>
          <li><a href="#guild" className="text-neutral-800 hover:underline">8. Guild verification</a></li>
          <li><a href="#disputes" className="text-neutral-800 hover:underline">9. Trust, disputes &amp; refunds</a></li>
          <li><a href="#taxes" className="text-neutral-800 hover:underline">10. Taxes</a></li>
          <li><a href="#growth" className="text-neutral-800 hover:underline">11. Growing your shop</a></li>
        </ul>
      </nav>

      <div className="prose prose-neutral max-w-none prose-headings:font-medium prose-h2:font-display prose-h2:text-2xl prose-h2:mt-12 prose-h2:mb-4 prose-h3:text-lg prose-h3:font-semibold prose-h3:mt-8 prose-h3:mb-3 prose-p:leading-relaxed prose-code:before:content-none prose-code:after:content-none prose-a:font-medium prose-a:text-[#2C1F1A] prose-a:underline prose-a:decoration-[#2C1F1A]/30 prose-a:underline-offset-4 prose-a:hover:decoration-[#2C1F1A]">

        <section id="getting-started">
          <h2>1. Getting started</h2>
          <p>
            Grainline is a Texas-based marketplace for makers selling handmade woodworking: furniture, kitchenware,
            home goods, custom commissions, and everything between. Before you can publish your first listing
            you need three things:
          </p>
          <ol>
            <li>A Grainline account. Sign up at <Link href="/sign-up">/sign-up</Link>.</li>
            <li>A connected Stripe account. We use Stripe Connect for all payouts. Connect it from{" "}
              <Link href="/dashboard/seller">Shop Settings</Link>. Verification typically clears in 2 to 3 business days.</li>
            <li>A shop profile. Add a display name, tagline, a banner photo (3:1, 15MB max), and an avatar.
              A complete profile gives buyers more context and makes your shop easier to trust.</li>
          </ol>
          <p>
            Once Stripe is connected and your profile is filled in, you can publish your first listing.
          </p>
        </section>

        <section id="listings">
          <h2>2. Creating a great listing</h2>
          <p>
            Every listing on Grainline goes through AI moderation before going live (it&apos;s usually instant; flagged
            listings wait for a person, usually within a few business days). The AI is checking for: clear product photos, an honest
            description, materials and dimensions, and that the piece is actually handmade woodworking.
          </p>

          <h3>Title</h3>
          <p>
            Lead with what the piece <em>is</em>, not adjectives. <strong>&quot;Walnut live-edge dining table, 84″ × 36″&quot;</strong>{" "}
            outranks &quot;Beautiful handcrafted dining furniture.&quot; Use up to 100 characters; include the wood species,
            style, and approximate dimensions.
          </p>

          <h3>Description</h3>
          <p>
            Cover the four things buyers actually want to know:
          </p>
          <ul>
            <li><strong>Materials</strong>: wood species, finish, hardware.</li>
            <li><strong>Dimensions</strong>: length × width × height in inches.</li>
            <li><strong>Process</strong>: 1–2 sentences on how it&apos;s made (hand-cut joinery, mineral oil finish, etc).</li>
            <li><strong>Care</strong>: how to maintain it (re-oil cutting boards every 3 months, dust with damp cloth, etc).</li>
          </ul>
          <p>
            Aim for a few short paragraphs. The description holds up to 2,000 characters. Very short descriptions
            rank lower in search and can be held for review.
          </p>

          <h3>Tags</h3>
          <p>
            Up to 10 tags. Mix specific (<code>walnut</code>, <code>live-edge</code>, <code>dining-table</code>) and
            broad (<code>furniture</code>, <code>handmade</code>). Tags drive internal search relevance and the
            &quot;You might also like&quot; engine that pulls buyers between listings.
          </p>

          <h3>Meta description</h3>
          <p>
            Optional but worth it. This is the snippet Google shows under your listing in search results. 160
            characters max. If you leave it blank, we use the first 160 characters of your description. A custom one
            usually earns more clicks.
          </p>
        </section>

        <section id="photos">
          <h2>3. Photos that sell</h2>
          <p>
            Photos do more sales work than every other field combined. We allow up to 10 per listing, 12MB each.
            The first photo is your cover and shows up on browse pages cropped to 4:5 portrait.
          </p>

          <h3>What to shoot</h3>
          <ul>
            <li><strong>Hero shot</strong>: the whole piece, well-lit, neutral background.</li>
            <li><strong>Detail shots</strong>: joinery, grain, hardware close-ups.</li>
            <li><strong>In-context shot</strong>: the piece in a real space (living room, kitchen, workshop) so buyers can
              visualize scale.</li>
            <li><strong>Process shots</strong>: a glimpse of you working. Milling, sanding, finishing. Adds enormous trust.</li>
          </ul>

          <h3>Technical tips</h3>
          <ul>
            <li>Shoot in daylight if you can. A north-facing window is ideal. Overhead workshop fluorescents make wood look orange.</li>
            <li>Aim for 2400px+ on the long edge. Higher resolution helps when buyers zoom on the listing page.</li>
            <li>Don&apos;t use stock photos, illustrations, or logos as listing photos. AI review rejects them.</li>
          </ul>

          <h3>Alt text</h3>
          <p>
            If you leave alt text blank when uploading, our AI auto-generates SEO-friendly descriptions for each
            photo. You can always override on the edit page if the AI gets it wrong. Alt text helps Google Image
            Search find your work.
          </p>
        </section>

        <section id="pricing">
          <h2>4. Pricing your work</h2>
          <p>
            New makers underprice. Don&apos;t be a new maker. The two pricing models that work on Grainline:
          </p>

          <h3>Cost-plus (most common)</h3>
          <p>
            Materials + tools amortized + shop overhead + (hours × your target hourly rate) + 30–50% margin.
            Your hourly rate should reflect skilled labor, not minimum wage. For experienced makers, $60–$120/hr is
            normal. The 30–50% margin covers your time selling, packaging, customer service, and the inevitable
            redo when a piece doesn&apos;t come out right.
          </p>

          <h3>Value-based (for one-of-a-kind)</h3>
          <p>
            What is a similar custom piece going for from a designer or boutique? Match it. If your live-edge walnut
            console would retail for $2,800 at West Elm or a designer studio, charge $2,400 on Grainline. You&apos;re not
            competing with Wayfair. You&apos;re competing with handmade alternatives.
          </p>

          <h3>Variants</h3>
          <p>
            Use variants to surface upsells: wood species, finish options, hardware, size. Each option can carry its
            own price adjustment. Buyers see the live total update as they pick.
          </p>
        </section>

        <section id="fees">
          <h2>5. Fees &amp; payouts</h2>
          <p>Grainline keeps fees simple. Three things to know:</p>
          <ul>
            <li><strong>5% platform fee</strong> on each sale&apos;s subtotal (item price + variant adjustments). Shipping
              and taxes aren&apos;t included in the fee base.</li>
            <li><strong>Stripe processing</strong>: ~2.9% + $0.30 per transaction. Same as every other major marketplace,
              and currently absorbed by Grainline under our payout model rather than separately deducted from your payout.</li>
            <li><strong>$0 listing fees</strong>. List as many pieces as you want. You only pay when you sell.</li>
          </ul>
          <p>
            <strong>How this compares to Etsy.</strong> A typical Etsy sale stacks up like this:
          </p>
          <ul>
            <li>$0.20 listing fee (paid every 4 months whether it sells or not)</li>
            <li>6.5% transaction fee, <em>applied to item price <strong>and</strong> shipping</em></li>
            <li>Payment processing: ~3% + $0.25, also charged on shipping</li>
            <li>
              <strong>Offsite Ads</strong>: a 12% fee (15% for shops under $10K/yr) on any sale Etsy
              attributes to one of their ad partners (Google, Facebook, Bing, Pinterest, Instagram, etc.). It is{" "}
              <em>mandatory for shops over $10K/yr</em>, meaning you cannot opt out. Etsy charges this on the full order
              total <strong>including shipping</strong>.
            </li>
            <li>
              <strong>Etsy Ads</strong> (optional, on top of Offsite Ads): a daily budget Etsy spends to promote your
              listings. That paid promotion budget is separate from marketplace and payment-processing fees.
            </li>
          </ul>
          <p>
            For shops with Offsite Ads attribution or separate paid ad spend, the effective take-rate can rise
            materially above the headline marketplace fee. Some of those costs can apply to the shipping you collect
            from the buyer, not just your item price. Grainline&apos;s 5% applies only to the item subtotal. No mandatory
            ads, no shipping markup, no recurring listing fees.
          </p>
          <p>
            Faire, a wholesale marketplace, takes 15% on marketplace orders. Amazon Handmade is 15% plus
            their own ad ecosystem. Grainline&apos;s 5% is a fraction of any of these, by design.
          </p>

          <h3>Payouts</h3>
          <p>
            Stripe deposits your earnings (sale price minus the 5% Grainline fee) into your
            connected bank account on a rolling schedule, typically 2 to 7 business days after the order is paid. You can
            view your balance and payout history in your Stripe dashboard, linked from{" "}
            <Link href="/dashboard/seller">Shop Settings</Link>.
          </p>

          <h3>Refunds</h3>
          <p>
            If you issue a refund (or a buyer wins a case), Stripe automatically reverses the corresponding portion of
            the payout. Refunds don&apos;t cost you Grainline&apos;s 5%. We waive our fee on refunded amounts. Stripe&apos;s
            processing fees are not separately passed to you through the normal Grainline refund tools.
          </p>
        </section>

        <section id="shipping">
          <h2>6. Shipping &amp; packaging</h2>

          <h3>Calculated rates (recommended)</h3>
          <p>
            Measure one packed item in inches and pounds, including the box and padding. Each blank measurement
            uses its matching default from Shop Settings.{" "}
            {PACKAGE_QUOTES_PAUSED ? <>New multi-item shipping quotes are temporarily paused.
            For existing orders, follow the package instructions in Sales. Local pickup remains available if enabled.</>
            : PER_UNIT_SHIPPING ? <>Pack each item separately, including multiple copies of the same item.
            Checkout adds up the carrier prices for all boxes. In Sales, buy one label or enter outside
            tracking for each box. The order is marked shipped when the last package is ready.</>
            : <>For several items from your shop, checkout estimates one
            parcel using the combined weight and the largest length, width and height. A heavier parcel may qualify
            for different services. Check that your items can ship together in a box that size.</>}
          </p>
          <p>
            Checkout requests carrier rates using the buyer&apos;s city, state and ZIP code. The label quote uses
            the full address and can differ from the amount the buyer paid. Review the service and price in Sales
            before you buy a label. The label cost is deducted from your payout.
          </p>

          <h3>Flat-rate shipping</h3>
          <p>
            If you ship a lot of similar-size items, flat-rate is simpler. Set one rate per shop in Shop Settings.
            A free shipping threshold applies to that flat rate when the subtotal for your shop reaches the
            threshold. If you choose calculated shipping, your flat rate can serve as a backup when carrier
            quotes are unavailable.
          </p>

          <h3>Local pickup</h3>
          <p>
            For heavy or oversized pieces, enable local pickup. Buyers see a $0 pickup option at checkout wherever
            they live, so say where pickup happens in your shipping policy. You coordinate the handoff via Messages
            once payment clears.
          </p>

          <h3>Packaging</h3>
          <p>
            Handmade pieces get returned for &quot;arrived damaged&quot; more than any other reason. A few rules:
          </p>
          <ul>
            <li>Double-wall corrugated boxes for anything heavier than 5lb.</li>
            <li>Foam corners or air pillows on every edge. Don&apos;t cheap out on void fill.</li>
            <li>Wrap each piece in glassine or kraft paper before bubble wrap. It protects finished surfaces from sticking.</li>
            <li>For furniture: blanket-wrap + cardboard corners + freight (not USPS).</li>
            <li>Include a hand-written thank-you card. Drives repeat customers and reviews.</li>
          </ul>

          <h3>Returns</h3>
          <p>
            Set your return policy on your shop profile. Most makers do <strong>14-day returns on stock items, no
            returns on custom orders</strong>. Buyers see the policy on every listing page. Custom-order returns are
            negotiated through Messages and our Cases system.
          </p>
        </section>

        <section id="custom-orders">
          <h2>7. Custom orders</h2>
          <p>
            Custom commissions are usually your highest-margin work. Grainline has two ways to capture them:
          </p>

          <h3>Commission Room</h3>
          <p>
            Buyers post requests at <Link href="/commission">/commission</Link> with budget, timeline, and reference
            photos. As a maker, browse the room, express interest, and message the buyer directly. You can post a
            custom listing reserved just for them. They buy it through normal checkout once you agree on the spec.
          </p>

          <h3>Custom Order Requests on your listings</h3>
          <p>
            Toggle &quot;Accepts custom orders&quot; in your shop profile. A &quot;Request a custom piece&quot; button appears on
            your shop page and every listing. Buyers fill out a short form (what they want, dimensions, timeline,
            budget) that lands in your Messages. You reply, agree on terms, and create a private listing for them.
          </p>

          <h3>Gift wrapping</h3>
          <p>
            Enable gift wrapping in your <Link href="/dashboard/profile">Shop Profile</Link> to offer it as an upsell at
            checkout. Set your price (suggestion: $5–$15 for a thoughtful wrap including a card). Buyers can add a gift
            note, which shows on your order page.
          </p>

          <h3>Processing time</h3>
          <p>
            Be honest. For made-to-order pieces, set min and max days on each listing. Buyers see &quot;Ships in 14–21
            days&quot; on that listing. Estimated delivery dates on order pages are calculated from this + shipping
            transit time.
          </p>
        </section>

        <section id="guild">
          <h2>8. Guild verification</h2>
          <p>
            The Guild is a two-tier badge program. A Guild Member badge shows a complete profile and good standing
            on Grainline; a Guild Master badge reflects a record of strong ratings, on-time shipping and quick
            replies. Neither badge is a guarantee of product quality. Buyers see the badge on listings, your shop
            page, and in search results. Guild Members get
            priority placement in browse relevance ranking and in Featured Maker rotations.
          </p>

          <h3>Guild Member (entry tier)</h3>
          <p>Eligibility, all required:</p>
          <ul>
            <li>5+ active listings.</li>
            <li>$250+ in completed sales (lifetime).</li>
            <li>30+ day account age.</li>
            <li>No open cases over 60 days old.</li>
            <li>Complete shop profile (avatar, banner, bio, return + shipping policies).</li>
          </ul>
          <p>
            Apply from <Link href="/dashboard/verification">/dashboard/verification</Link>. Staff reviews each
            application; approvals typically take 2–5 business days.
          </p>

          <h3>Guild Master (top tier)</h3>
          <p>
            Available to Guild Members who meet stricter ongoing metrics:
            average rating ≥ 4.5, 25+ reviews, 95%+ on-time shipping, 90%+ message response rate, $1,000+ lifetime
            sales, a 180+ day account age, and no active cases. Re-evaluated monthly. If metrics slip, you get a 30-day warning before
            demotion.
          </p>
          <p>
            Guild Master listings get an additional ranking boost in browse. Guild Members and Guild Masters
            share the same Maker of the Week rotation, described below.
          </p>

          <h3>How the homepage spotlight is chosen</h3>
          <p>
            The &quot;In the Workshop&quot; homepage feature shows a Maker of the Week plus an
            &quot;Also featured&quot; maker. Selection order: a maker manually featured by Grainline staff
            always takes the spotlight; otherwise the slots rotate weekly (Monday to Sunday) through all
            Guild Members and Guild Masters in a fixed cycle, so every Guild maker gets spotlight weeks over
            time. If no Guild makers exist yet, the feature rotates weekly among the most-reviewed shops.
            Spots cannot be bought, and the rotation is automatic.
          </p>
        </section>

        <section id="disputes">
          <h2>9. Trust, disputes &amp; refunds</h2>
          <p>
            Buyers usually need to open a case within the 30-day case window after
            the recorded delivery or pickup. If neither is recorded, the deadline runs from
            the estimated delivery date, even when the order has no tracking number.
          </p>

          <h3>The case lifecycle</h3>
          <ol>
            <li><strong>Buyer opens a case.</strong> You get 48 hours to respond via the case message thread.</li>
            <li><strong>You and the buyer talk it out.</strong> Discuss a solution in the case thread. Partial refunds require staff review.</li>
            <li><strong>Either party can escalate</strong> to Grainline staff after 48 hours of discussion if you can&apos;t agree.</li>
            <li><strong>Staff resolution.</strong> We review the order, messages, photos, and decide: full refund, partial refund, or dismiss.</li>
          </ol>

          <h3>What you control</h3>
          <p>
            If your sales dashboard offers a full refund on an eligible unshipped order,
            you can issue it there. If a case is open, reply in the case thread. For help with
            a partial refund or an order with a purchased label, contact support.
          </p>

          <h3>Chargebacks</h3>
          <p>
            If a buyer disputes the charge directly with their bank, we&apos;ll work with you
            to respond. The payment processor may assess a chargeback fee; the amount and responsibility depend on the
            provider terms and Grainline seller terms in effect for the transaction.
          </p>
        </section>

        <section id="taxes">
          <h2>10. Taxes</h2>
          <p>
            Where Grainline is legally required and registered to act as a <strong>marketplace facilitator</strong>,
            we calculate, collect, report, and remit applicable sales tax on marketplace orders. This does not replace
            any registration, filing, collection, or payment obligations you may have for sales outside Grainline.
          </p>
          <p>
            For income tax: Grainline will file and furnish Form 1099-K or other required information returns when
            Grainline is the responsible filer under applicable law and its Stripe Connect configuration. Federal and
            state thresholds differ and may change. Save your sales records. You&apos;re responsible for income tax on your
            earnings. Consult a tax professional for anything complicated; we don&apos;t give tax advice.
          </p>
        </section>

        <section id="growth">
          <h2>11. Growing your shop</h2>

          <h3>The basics that compound</h3>
          <ul>
            <li><strong>Reply fast.</strong> Buyers often decide quickly, and your response rate counts toward Guild
              Master. Turn on message emails in <Link href="/account/settings">account settings</Link>.</li>
            <li><strong>Ask for reviews.</strong> Send a polite follow-up message about a week after delivery. Your
              rating is one of the signals in our search ranking.</li>
            <li><strong>Write blog posts.</strong> Your maker page links to your blog. Each post is a Google-indexed
              page that drives organic discovery. Even short build journals help.</li>
            <li><strong>Maintain your shop.</strong> Add new pieces when you have them. New listings get a temporary
              ranking boost in browse. Editing a live listing sends it back through review, so edit when something
              has changed.</li>
          </ul>

          <h3>Cross-promotion</h3>
          <ul>
            <li><strong>Instagram + Pinterest</strong>: post your hero shots with the listing link. Your followers
              become Grainline traffic.</li>
            <li><strong>Shop updates</strong>: send a broadcast to your followers when you list a new piece. Open{" "}
              <Link href="/dashboard/seller?section=updates">Shop Updates in Shop Settings</Link>.</li>
            <li><strong>Local craft fairs</strong>: bring 1-page handouts with your shop QR code.</li>
          </ul>

          <h3>Categories that move</h3>
          <p>
            What tends to move in handmade woodworking: cutting boards and small kitchen items convert fastest
            (entry-price, giftable); custom furniture carries the highest order value (low volume, high margin); and
            commissioned pieces tend to earn the strongest reviews, because the buyer specified exactly what they
            wanted.
          </p>
        </section>

      </div>

      {/* CTA at bottom of handbook */}
      <section className="mt-16 rounded-lg border border-stone-200/60 bg-[#EFEAE0] p-8 text-center">
        <h2 className="font-display text-2xl font-semibold text-neutral-900 mb-3">Ready to start selling?</h2>
        <p className="text-neutral-700 mb-5 max-w-md mx-auto">
          5% fees, no listing fees, and the tools to run a shop. Set up yours today.
        </p>
        <Link
          href="/become-a-maker"
          className="group inline-flex items-center gap-1 rounded-md bg-[#2C1F1A] text-white px-6 py-3 text-sm font-medium hover:bg-[#3A2A24] transition-colors"
        >
          Become a maker
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </Link>
      </section>

      <p className="mt-10 text-xs text-neutral-500">
        Questions this handbook didn&apos;t answer? Email{" "}
        <a href="mailto:support@thegrainline.com" className="underline">support@thegrainline.com</a> or open a
        ticket at <Link href="/support" className="underline">/support</Link>.
      </p>
    </main>
  );
}
