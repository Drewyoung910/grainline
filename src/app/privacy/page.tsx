// src/app/privacy/page.tsx
import AnalyticsPreference from "@/components/AnalyticsPreference";
import PublicPageHeader from "@/components/PublicPageHeader";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "Grainline Privacy Policy — how we collect, use, and protect your personal information on the Grainline handmade woodworking marketplace.",
  robots: { index: true, follow: true },
  alternates: { canonical: "https://thegrainline.com/privacy" },
};

export const revalidate = 86400;

const TOC = [
  { id: "introduction",  label: "1. Introduction" },
  { id: "information",   label: "2. Information We Collect" },
  { id: "use",           label: "3. How We Use Your Information" },
  { id: "sharing",       label: "4. Information We Share" },
  { id: "cookies",       label: "5. Cookies and Tracking" },
  { id: "retention",     label: "6. Data Retention" },
  { id: "rights",        label: "7. Your Rights" },
  { id: "children",      label: "8. Children's Privacy" },
  { id: "security",      label: "9. Security" },
  { id: "transfers",     label: "10. International Data Transfers" },
  { id: "third-party",   label: "11. Third-Party Links" },
  { id: "changes",       label: "12. Changes to This Policy" },
  { id: "contact",       label: "13. Contact Us" },
];

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16 print:py-4">

      {/* Header */}
      <div className="mb-10">
        <PublicPageHeader eyebrow="Legal" title="Privacy Policy" description="Last Updated: December 15, 2026" />

        <div className="mt-8 max-w-3xl rounded-lg border border-red-300 bg-red-50 px-5 py-4 text-sm text-red-900">
          <strong>DRAFT — Under Attorney Review.</strong> Last reviewed March 30, 2026. This document
          is a draft and has not been finalized by legal counsel. Do not rely on this document as
          final legal advice. Consult a qualified attorney for legal advice specific to your situation.
        </div>
      </div>

      {/* Table of Contents */}
      <nav className="card-section mb-12 max-w-3xl px-6 py-5 print:hidden">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500 mb-3">Table of Contents</h2>
        <ol className="space-y-1.5">
          {TOC.map((item) => (
            <li key={item.id}>
              <a href={`#${item.id}`} className="text-sm text-neutral-700 hover:text-neutral-900 hover:underline">
                {item.label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {/* Body */}
      <div className="max-w-3xl space-y-12 text-base leading-relaxed text-neutral-700">

        {/* 1 */}
        <section id="introduction">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">1. Introduction</h2>
          <p>
            Grainline (&quot;we,&quot; &quot;us,&quot; or &quot;our&quot;) operates the Grainline
            marketplace platform at thegrainline.com (the &quot;Platform&quot;). We are committed to
            protecting your privacy and handling your personal information with care and transparency.
          </p>
          <p className="mt-4">
            This Privacy Policy explains what information we collect about you, how we use it, with
            whom we share it, and the choices you have regarding your information. It applies to all
            users of the Platform, including Makers (sellers) and Buyers.
          </p>
          <p className="mt-4">
            This Privacy Policy describes Grainline&apos;s data practices. Your use of the Platform is
            also governed by our Terms of Service. If you do not want Grainline to process information
            as described here, please do not use the Platform.
          </p>
          <p className="mt-4">
            This policy should be read together with our{" "}
            <Link href="/terms" className="underline hover:text-neutral-600">Terms of Service</Link>.
          </p>
        </section>

        {/* 2 */}
        <section id="information">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">2. Information We Collect</h2>
          <p>
            We collect information you provide to us directly, information generated through your use
            of the Platform, and information from third-party services.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.1 Account Information</h3>
          <p>
            When you create an account, we collect your name and email address. Our authentication
            provider, Clerk, collects and manages your authentication credentials; Grainline does not
            receive or store your password. We may also collect a profile photo if you upload one.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.2 Profile Information</h3>
          <p>
            Makers may provide additional profile information including a shop display name, biography,
            story, profile and banner photos, workshop photos, social media links, website URL, years
            in business, shop policies, and location (city and state for public display; precise
            latitude/longitude for map features, only if you choose to set it).
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.3 Transaction Information</h3>
          <p>
            When you start checkout, we may temporarily reserve items and record the buyer, shop,
            items, checkout session and reservation status, even if you don’t complete the purchase.
            When you make or receive a purchase, we collect information about the transaction including
            item details, amounts, shipping address, optional shipping phone number, gift note, and order status. Payment card data is processed
            directly by Stripe and is not stored by Grainline. We do store Stripe transaction
            identifiers, payout information, and sales tax records as required by law.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.4 Communications</h3>
          <p>
            We store messages sent between users through the Platform&apos;s messaging system,
            including buyer-seller conversations, custom order requests, and case messages. We also
            store reviews, blog posts, and comments you submit.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.5 Usage Data</h3>
          <p>
            We collect information about how you use the Platform, including pages visited, listings
            viewed and clicked, searches performed, filters applied, features used, and the times and
            dates of your activities.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.6 Device Information</h3>
          <p>
            We automatically collect certain technical information when you use the Platform, including
            your IP address, browser type and version, operating system, device type, and referring
            URL. This information is used for security, fraud prevention, and platform analytics.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.7 Location Data</h3>
          <p>
            Our hosting provider can estimate a location from your IP address. We use the
            country provided with a request, when available, to check whether the Platform
            is available in your region.
          </p>
          <p className="mt-3">
            If you choose to find nearby shops or listings, your browser may ask for permission to
            share device coordinates. We round the point for your search or map link. The link can
            reveal your area to anyone you share it with and can appear in browser history and
            request logs. Older links and saved searches may contain more precise coordinates.
            You can browse without using your device location.
          </p>
          <p className="mt-3">
            For map features, Makers
            may optionally provide precise workshop location coordinates. Your precise GPS coordinates
            are stored securely. Grainline displays an approximate point by default. A Maker may
            separately choose to publish the exact saved pin after reviewing an explicit warning that
            the point will be visible on public maps, shop and listing pages, and structured search
            data. Changing the saved point or privacy settings withdraws that exact-pin consent. You
            may return to an approximate point or remove map visibility through dashboard settings.
            We do not track your precise device GPS location without your explicit permission.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.8 Photo Metadata</h3>
          <p>
            Photos you upload may contain embedded EXIF metadata, which can include location
            coordinates, device information, and timestamps. Grainline processes JPEG, PNG, and WebP
            image uploads through a server-side image pipeline that rotates images according to their
            orientation data and strips embedded metadata before storing the processed image in
            Cloudflare R2. Animated GIFs, videos, PDFs, and other non-photo files may retain metadata;
            avoid uploading files that contain sensitive embedded information.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.9 Newsletter and Marketing</h3>
          <p>
            If you subscribe to our newsletter, we collect your email address and optional name. You
            may unsubscribe at any time via the unsubscribe link in any email or by contacting{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            Unsubscribing from marketing emails does not affect transactional emails related to your
            orders or account activity.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.10 Cookies and Tracking Technologies</h3>
          <p>
            We use cookies and similar technologies to operate the Platform. See Section 5 for details.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.11 Information from Third Parties</h3>
          <p>
            We may receive information about you from third-party services integrated with the
            Platform, including authentication events from Clerk, payment events from Stripe, and
            shipping events from Shippo.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.12 Commission Room Data</h3>
          <p>
            Buyers who post Commission Requests provide a description, budget range, timeline,
            category, and optional reference images. This information is displayed publicly on the
            Commission Room board. Location data may be used for locally-scoped requests as described
            in Section 2.7.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.13 Following and Feed Data</h3>
          <p>
            We store records of which Makers you follow. Your following activity is used to generate
            your personalized feed and to enable seller broadcasts. Follower counts are displayed
            publicly on Maker profiles.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.14 Back-in-Stock Subscriptions</h3>
          <p>
            When you subscribe to receive a notification when an out-of-stock item becomes available,
            we store a record linking your account to that listing. You may unsubscribe at any time
            from the listing page.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.15 Seller Performance Metrics</h3>
          <p>
            For Makers participating in the Guild Verification Program, we calculate performance
            metrics including average rating, on-time shipping rate, response rate, total sales, and
            open case count. These metrics are calculated automatically from Platform activity data and
            are used to determine Guild badge eligibility and maintenance.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.16 Listing Snapshots</h3>
          <p>
            When a purchase is completed, we capture and store a snapshot of the listing details at
            the time of the transaction, including the title, description, price, images, category,
            tags, and seller name. This snapshot is retained as part of the order record for dispute
            resolution, order history display, and archival purposes.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">2.17 Saved Searches</h3>
          <p>
            If you save a search, we store your search filters including search query, category,
            listing type, price range, shipping speed, rating, location radius, sort, and tags.
            A saved distance filter includes the center coordinates as well as the radius.
            You can delete a saved search from your account. This does not clear links from browser
            history or copies you have shared.
          </p>
        </section>

        {/* 3 */}
        <section id="use">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">3. How We Use Your Information</h2>
          <p>We use the information we collect for the following purposes:</p>
          <ul className="list-disc pl-6 mt-4 space-y-2">
            <li>
              <strong>Provide the Platform.</strong> To operate, maintain, and improve the Platform,
              including processing transactions, facilitating communications between users, and
              displaying listings.
            </li>
            <li>
              <strong>Process transactions.</strong> To process payments, issue payouts, calculate
              shipping rates, generate shipping labels, collect and remit sales tax, and fulfill orders.
            </li>
            <li>
              <strong>Tax compliance.</strong> To calculate, collect, report, and remit applicable
              sales tax as required by marketplace facilitator laws; to file and furnish tax
              information returns when Grainline is the responsible filer; and to maintain
              transaction records for tax and legal compliance.
            </li>
            <li>
              <strong>Transactional communications.</strong> To send order confirmations, shipping
              notifications, case updates, review requests, and other communications necessary to
              fulfill your transactions or platform activities.
            </li>
            <li>
              <strong>Marketing communications.</strong> With your consent, to send newsletters,
              promotional emails, and updates about new features. You may opt out at any time by
              clicking &quot;unsubscribe&quot; in any marketing email or contacting{" "}
              <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            </li>
            <li>
              <strong>Fraud prevention and security.</strong> To detect, investigate, and prevent
              fraudulent transactions, abuse, and other harmful activities, and to protect the
              security of the Platform and our users.
            </li>
            <li>
              <strong>Platform reliability.</strong> We use counts of delayed or failed tasks to
              monitor order processing, account services, email delivery and scheduled checks.
              For example, we count checks that find a payment without a matching order so
              we can investigate checkout problems. When enabled, our refund workload report
              counts paid orders with open refund requests or blocked checkouts that still
              need a refund recorded. Administrators see counts by type and how many orders
              are outside the review queue. The report does not show individual payments.
              We count scheduled email attempts, including retries, delays, failures and
              recorded acceptance by our email provider. Administrators can review these
              counts without seeing customer details in the report.
            </li>
            <li>
              <strong>Legal compliance.</strong> To comply with applicable laws, regulations, legal
              processes, and governmental requests, including marketplace facilitator tax obligations.
            </li>
            <li>
              <strong>Analytics and improvement.</strong> To analyze usage patterns, understand how
              users interact with the Platform, and improve our features, content, and user experience.
            </li>
            <li>
              <strong>Customer support.</strong> To respond to your inquiries, resolve disputes, and
              provide technical support. When shop support reporting is enabled, authorized administrators
              can look up a Maker’s shop start date and the most recent dates of listing creation,
              paid orders, shipments marked sent and orders marked ready for pickup. These dates
              come from existing shop records and do not measure time spent online.
              We count open support and privacy requests and
              check how many are overdue to help staff prioritize follow-up. We also count
              cases automatically resolved or sent to staff for review after a missed
              response deadline or an inactive discussion.
            </li>
            <li>
              <strong>Marketplace reporting.</strong> Our administrators can review totals
              from account, shop, listing, checkout and order records. We can also compare
              counts of public listings and open public commission requests by category.
              We use public shop state labels to count how many shops and states appear on
              our maps. This comparison does not use visitor locations.
              When weekly reporting is enabled, we count new Grainline accounts by week,
              excluding staff and deleted accounts. We compare commission posting and maker
              interest times to count requests that draw interest in the first 48 hours.
              We use existing daily listing counts to see how many new shops have a listing
              opened in the first 7 and 30 full days after the shop profile was created.
              We look at how shops get started, how many record their first sale in the first 30 days or
              the following 30 days, and what buyers pay for shipping. We compare paid orders
              across three four-week periods to count shops that keep selling and shops that
              sell again after a period without a recorded sale. We check payment and delivery setup, item
              availability and whether a reservation led to a recorded order, stayed
              open or was released. We group releases by reason, such as an expired
              checkout session or a failed delayed payment. We compare account creation and
              payment dates to count how many new accounts pay within 30 days and how many
              of those buyers pay again at least 24 hours and less than 30 days after the first
              payment. We compare order deadlines with the times orders were marked shipped or
              ready for pickup to see how often the marketplace meets those deadlines.
              We compare payment, delivery and case opening dates to count delivered orders
              where a buyer opened a case from payment through 30 days after delivery.
              This count does not use case messages. We use account and
              shop identifiers to limit reporting on small groups. The weekly reports
              show counts without names, addresses, account identifiers or payment
              references. These reports work independently of optional page counts.
            </li>
            <li>
              <strong>Search result counts.</strong> When enabled, we count how often a first
              page of search results has no matches, one to three matches or four or more.
              We distinguish requests with filters from those without to help improve search.
              These counters contain no search words, filter values, location or account or
              device identifier. We skip this count when we receive a Global Privacy Control
              header. This is separate from optional page counts.
            </li>
            <li>
              <strong>Delivery option checks.</strong> When enabled, we count how often a
              checkout request returns shipping rates, pickup alone or no delivery option.
              We group rates by source (carrier, maker or platform backup) and count broad
              reasons an option was unavailable, such as incomplete shipping setup,
              package limits or no common shipping service for all boxes.
              These daily counters include retries. They contain no buyer or shop identifier,
              address or price. We skip this count when we receive a Global Privacy Control
              header on the request. This check is separate from optional page counts.
            </li>
            <li>
              <strong>Personalization.</strong> To personalize your experience, including showing
              relevant listings, search results, and recommendations.
            </li>
            <li>
              <strong>Automated content review.</strong> We use automated tools, including artificial
              intelligence provided by third-party services, to review listing content for potential
              violations of our Terms of Service. This review may occur before a listing is made
              publicly visible. Automated review does not replace human judgment — flagged listings
              are reviewed by Grainline staff before final decisions are made.
            </li>
            <li>
              <strong>Seller performance evaluation.</strong> We automatically calculate seller
              performance metrics to determine eligibility for the Guild Verification Program.
              Automated checks can remove badges based on shop activity or performance without
              prior staff review. You can contact <a href="/support" className="underline">support</a>
              {" "}if you think we used incorrect information.
            </li>
            <li>
              <strong>Algorithmic recommendations.</strong> We use Platform activity data (views,
              favorites, sales, search behavior) to generate personalized recommendations including
              &quot;Similar Items,&quot; &quot;Buyer Favorites,&quot; and search relevance ranking.
              We do not use external data sources or build advertising profiles for these features.
            </li>
          </ul>
        </section>

        {/* 4 */}
        <section id="sharing">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">4. Information We Share</h2>

          <h3 className="text-base font-semibold mt-6 mb-2">4.1 Service Providers</h3>
          <p>
            We share your information with the following third-party service providers who process
            data on our behalf:
          </p>
          <ul className="list-disc pl-6 mt-3 space-y-3">
            <li>
              <strong>Stripe</strong> — Payment processing and Stripe Connect payouts. Stripe receives
              payment card data, billing information, transaction details, and checkout metadata that
              may include the shipping name, address, phone number, and gift note needed to recover and
              fulfill an order. Stripe is PCI DSS
              compliant.{" "}
              <a href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">stripe.com/privacy</a>
            </li>
            <li>
              <strong>Clerk</strong> — User authentication and account management. Clerk receives
              your name, email address, and authentication events.{" "}
              <a href="https://clerk.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">clerk.com/privacy</a>
            </li>
            <li>
              <strong>Shippo</strong> — Shipping label generation and carrier rate quotes. Shippo
              receives sender and recipient name, address, and shipping contact phone information for
              orders. Shippo in turn
              shares this information with shipping carriers (such as USPS, UPS, and FedEx) to fulfill
              shipping label requests and facilitate delivery. Carriers&apos; use of this information
              is governed by their respective privacy policies.{" "}
              <a href="https://goshippo.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">goshippo.com/privacy</a>
            </li>
            <li>
              <strong>Resend</strong> — Transactional and marketing email delivery. Resend receives
              your email address and name for sending emails on our behalf. Resend may use tracking
              technologies including tracking pixels to measure email deliverability and engagement
              (such as whether an email was opened or a link was clicked). This data is used to monitor
              the health of our email delivery system. You may disable image loading in your email
              client to prevent tracking pixel functionality. Resend&apos;s data practices are governed
              by their privacy policy.
            </li>
            <li>
              <strong>Cloudflare R2</strong> — Object storage for images and files you upload to the
              Platform, including listing photos, profile images, review photos, message attachments,
              and videos. Public image URLs are served from Grainline&apos;s Cloudflare-backed storage
              domain.
            </li>
            <li>
              <strong>UploadThing / UTFS</strong> — Legacy object storage for older uploaded media that
              may still be visible in existing listings, messages, reviews, or profile content. New
              uploads use Grainline&apos;s Cloudflare-backed storage, but privacy requests involving
              legacy media may require UploadThing/UTFS provider-side handling.
            </li>
            <li>
              <strong>Sentry</strong> — Error tracking and performance monitoring. Sentry may receive
              technical and pseudonymous information about errors and performance issues, including
              IP addresses, browser information, and an internal user identifier. We configure error
              reporting to avoid intentionally sending payment data, message content, or other
              unnecessary personal information.
            </li>
            <li>
              <strong>OpenAI</strong> — Automated content review and accessibility text assistance.
              Listing content (titles, descriptions, and listing images) may be processed by
              OpenAI&apos;s systems to detect potential Terms of Service violations and to generate
              draft image alt text. We do not intentionally send seller names, emails, buyer data, or
              payment information to OpenAI.{" "}
              <a href="https://openai.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">openai.com/privacy</a>
            </li>
            <li>
              <strong>Upstash</strong> — Rate limiting and security infrastructure. Upstash receives
              pseudonymous request identifiers (hashed IP addresses and user IDs) to enforce rate
              limits and prevent abuse. Grainline does not intentionally send profile, message,
              payment, or order content for rate limiting. When search result counts or delivery option checks are
              enabled, Upstash also stores daily totals by outcome.{" "}
              <a href="https://upstash.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">upstash.com/privacy</a>
            </li>
            <li>
              <strong>OpenStreetMap (Nominatim)</strong> — Broad workshop location search. Grainline
              accepts and sends only a city and state or ZIP code for that search. Shipping,
              ship-from, and other private street addresses use manual entry and are not sent to
              Nominatim. The workshop search also does not send a dragged pin, precise coordinates,
              or a workshop street address, and is proxied by Grainline rather than sent directly
              from your browser to Nominatim.{" "}
              <a href="https://nominatim.org" target="_blank" rel="noopener noreferrer" className="underline">nominatim.org</a>
            </li>
            <li>
              <strong>OpenFreeMap</strong> — Map tile delivery for OpenStreetMap data. When you view
              the Makers Map, your browser loads map images from OpenFreeMap. OpenFreeMap receives
              your IP address and standard browser information in connection with serving map tiles.{" "}
              <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer" className="underline">openfreemap.org</a>
            </li>
            <li>
              <strong>Cloudflare Email Routing</strong> — Email routing for Grainline contact
              addresses such as legal, support, abuse, and hello inboxes. Cloudflare may process
              message headers and contents when routing email sent to those addresses.{" "}
              <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer" className="underline">cloudflare.com/privacypolicy</a>
            </li>
            <li>
              <strong>UptimeRobot</strong> — Platform availability monitoring. UptimeRobot makes
              periodic requests to our servers to detect downtime. No user data is shared with
              UptimeRobot.{" "}
              <a href="https://uptimerobot.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">uptimerobot.com/privacy</a>
            </li>
            <li>
              <strong>Vercel</strong> — Cloud hosting and infrastructure. The Platform is hosted on
              Vercel&apos;s servers. Vercel processes web requests and may access request data
              including IP addresses in the course of providing hosting services. With your permission, we may use
              Vercel Web Analytics to count visitors and page views on selected public pages.
              This can include the page path, referring site, browser, device type and approximate
              location inferred from network information. We exclude pages with query strings or
              fragments, individual listings, checkout, sign-in, account, messaging, support and staff
              pages. This permission covers page counts only. See the{" "}
              <a className="underline" href="#analytics-choice">page count setting</a> below.{" "}
              <a href="https://vercel.com/legal/privacy-policy" target="_blank" rel="noopener noreferrer" className="underline">vercel.com/legal/privacy-policy</a>
            </li>
            <li>
              <strong>Cloudflare</strong> — DNS, content delivery network, and security. Cloudflare
              processes web traffic to the Platform and provides DDoS protection and bot management.
              Cloudflare may set security cookies (__cf_bm) and process IP addresses.{" "}
              <a href="https://www.cloudflare.com/privacypolicy" target="_blank" rel="noopener noreferrer" className="underline">cloudflare.com/privacypolicy</a>
            </li>
            <li>
              <strong>Neon</strong> — Database hosting. Our PostgreSQL database is hosted on
              Neon&apos;s cloud infrastructure. Neon stores and processes Platform data on our behalf
              as a data processor.{" "}
              <a href="https://neon.tech/privacy" target="_blank" rel="noopener noreferrer" className="underline">neon.tech/privacy</a>
            </li>
            <li>
              <strong>Video Providers</strong> — Blog post embeds. Blog posts may contain embedded
              videos from YouTube (Google) or Vimeo. When you view a page containing an embedded
              video, the video provider receives your IP address and may set cookies according to
              their own privacy policies.{" "}
              <a href="https://www.youtube.com/about/policies" target="_blank" rel="noopener noreferrer" className="underline">youtube.com/about/policies</a>{" "}
              |{" "}
              <a href="https://vimeo.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">vimeo.com/privacy</a>
            </li>
          </ul>

          <h3 className="text-base font-semibold mt-6 mb-2">4.2 Between Users</h3>
          <p>
            For order fulfillment, we share necessary information between Buyers and Makers. This
            includes sharing the Buyer&apos;s name and shipping address with the Maker, and displaying
            the Maker&apos;s shop information and policies to Buyers.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.3 Legal Requirements</h3>
          <p>
            We may disclose your information to law enforcement, government authorities (including
            tax authorities), or other third parties when we believe in good faith that disclosure
            is required by law, to protect our rights or the rights of others, to prevent fraud or
            illegal activity, or to respond to an emergency that threatens safety.
          </p>
          <p className="mt-3">
            When we receive a valid legal request for user data (such as a subpoena, court order, or
            search warrant), we will comply as required by law. We may notify the affected user of the
            request unless prohibited by law or court order from doing so, or unless we believe
            notification would create a risk of harm. We retain the right to challenge legal requests
            we believe are overly broad, vague, or otherwise improper.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.4 Business Transfers</h3>
          <p>
            If Grainline is involved in a merger, acquisition, financing, reorganization, bankruptcy,
            or sale of all or a portion of its assets, your information may be transferred as part of
            that transaction. We will notify you via email and/or prominent notice on the Platform at
            least 30 days before your information becomes subject to a different privacy policy. You
            may request deletion of your account and personal data before the transfer takes effect by
            contacting privacy@thegrainline.com during the notice period.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.5 Tax Authorities</h3>
          <p>
            Grainline may share transaction information with state and local tax authorities to
            fulfill applicable marketplace-facilitator collection, reporting, and remittance
            obligations. Grainline may also share Maker payment information with the IRS and state
            tax authorities when required for information-return reporting.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.6 Buyer-Maker Transaction Data</h3>
          <p>
            When a Buyer completes a purchase, their name and shipping address are shared with the
            Maker solely for order fulfillment purposes. Makers are prohibited from using this
            information for any purpose other than fulfilling the specific order. Makers may not
            contact Buyers outside the Platform without the Buyer&apos;s consent. If a Buyer includes
            a gift note or selects gift wrapping, the gift note text is shared with the Maker along
            with the order details for fulfillment purposes.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.7 Stripe Connected Account Agreement</h3>
          <p>
            Makers who use Stripe Connect to receive payments are subject to the Stripe Connected
            Account Agreement. Stripe&apos;s data practices for connected accounts are governed by
            Stripe&apos;s Privacy Policy. By connecting a Stripe account, Makers consent to Stripe&apos;s
            collection and processing of their information as described in Stripe&apos;s policies.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">4.8 What We Do NOT Do</h3>
          <ul className="list-disc pl-6 mt-3 space-y-2">
            <li>We do <strong>not</strong> sell, rent, or trade personal information to third parties for their marketing purposes.</li>
            <li>We do <strong>not</strong> share your data for third-party advertising.</li>
            <li>We do <strong>not</strong> use your data to build advertising profiles for external use.</li>
          </ul>

          <h3 className="text-base font-semibold mt-6 mb-2">4.9 Data Visible Between Sellers</h3>
          <p>
            Certain Maker information is visible to other Makers through normal Platform use. This
            includes: your display name, profile information, and Guild badge status (visible when you
            express interest in a Commission Request); your follower count (publicly visible on your
            profile); and your shop&apos;s reviews, ratings, and active listings (publicly visible).
            Additionally, if you purchase from another Maker, your name and review will be visible to
            that Maker. Your detailed analytics dashboard shows your own shop&apos;s views, clicks and sales.
            Other Makers cannot see your dashboard.
          </p>
        </section>

        {/* 5 */}
        <section id="cookies">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">5. Cookies and Tracking</h2>
          <p>
            We use cookies and similar tracking technologies to operate and improve the Platform.
          </p>

          <AnalyticsPreference />

          <h3 className="text-base font-semibold mt-6 mb-2">5.1 Cookies and Browser Storage</h3>
          <ul className="list-disc pl-6 mt-3 space-y-2">
            <li>
              <strong>Sign-in and security.</strong> Our providers use cookies to maintain your session
              and help prevent abuse. Blocking these can prevent sign-in or checkout.
              We also keep your signed-in account ID in local storage so we can detect sign-out
              or a change of account and clear local shopping and search history on that browser.
            </li>
            <li>
              <strong>Shopping and checkout.</strong> We use local storage for the guest cart.
              It can persist between visits and items may transfer to your account when you sign in.
              In this tab’s session storage we keep cart gift notes and wrapping choices with your
              signed-in account ID or a guest marker. Guest drafts can transfer when you sign in.
              The cart clears these drafts when it detects sign-out and removes them for shops
              whose payment it confirms.
              The cart does not save your shipping address, selected rates or payment credentials
              in session storage. On shared devices, sign out and clear site data.
            </li>
            <li>
              <strong>Optional analytics.</strong> Vercel Web Analytics does not use cookies.
              It is off by default. If you opt in, we save that permission in this browser’s local
              storage until you withdraw it or clear site data. It contains no account ID.
              Clearing permission stops future optional page counts and does not erase earlier reports.
            </li>
            <li>
              <strong>Listing and shop activity.</strong> We count listing opens, card clicks and
              shop visits to help Makers understand activity and help us rank listings. Weekly
              reporting can also use these listing counts to measure activity at new shops. Cookies
              and request limits filter repeat activity. A shared connection or a different browser
              can affect these counts. They do not tell us how many unique people visited.
              Scheduled cleanup targets daily listing and shop counts older than 730 days.
              Separate cumulative counters can remain longer.
            </li>
            <li>
              <strong>Payment processing cookies.</strong> Stripe.js can set cookies and collect
              device information for payment processing and fraud prevention when it loads, even
              if you do not complete a purchase.
            </li>
          </ul>
          <p className="mt-4">
            For transparency, the following is a non-exhaustive list of specific cookies and similar
            technologies currently used on the Platform:
          </p>
          <ul className="list-disc pl-6 mt-3 space-y-2">
            <li><strong>Clerk authentication cookies:</strong> Session cookies set by our authentication provider to maintain your logged-in state. These are essential cookies that expire when your session ends or after the period configured by Clerk.</li>
            <li><strong>Cloudflare security cookies (__cf_bm):</strong> Set by Cloudflare to distinguish humans from bots and protect against DDoS attacks. Expires after 30 minutes of inactivity.</li>
            <li><strong>Stripe cookies:</strong> Set when Stripe&apos;s client-side library (Stripe.js) loads for fraud prevention and payment processing. Governed by Stripe&apos;s Cookie Policy.</li>
            <li><strong>Grainline rate-limiting cookies:</strong> Each HttpOnly cookie can hold up to 50 recent listing or shop identifiers to reduce duplicate counts. Each update resets a 24-hour expiration.</li>
            <li><strong>Grainline recent-search history:</strong> Up to 5 of your recent searches, kept in your browser&apos;s local storage so the search box can offer them again. The history list stays on your device. Running a search sends the search terms and filters to Grainline. You can clear the list from the search box or sign out.</li>
            <li><strong>Grainline recently-viewed cookie:</strong> Client-side cookie containing listing IDs (up to 10) for your browsing history display. Each update resets a 30-day expiration. Anyone using that browser may see these items.</li>
          </ul>
          <p className="mt-3">
            This list may change as we add or remove features. We will update this policy to reflect
            material changes to our cookie usage.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">5.2 How to Disable Cookies</h3>
          <p>
            Most browsers allow you to refuse cookies or to alert you when cookies are being sent.
            You can typically find these settings in your browser&apos;s &quot;Settings,&quot;
            &quot;Preferences,&quot; or &quot;Privacy&quot; menu. Disabling essential cookies will
            prevent you from logging in and using most Platform features.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">5.3 Do Not Track and Global Privacy Control</h3>
          <p>
            Some browsers offer a &quot;Do Not Track&quot; (DNT) signal. There is no
            industry-standard technology for recognizing or honoring DNT signals, and we do not
            currently respond to DNT signals.
          </p>
          <p className="mt-3">
            When your browser signals Global Privacy Control (GPC) to our page, optional
            Vercel page counts stay off even if you previously allowed them. GPC does not delete
            an earlier permission. You can clear it in the privacy choices above.
            GPC does not currently switch off other first-party activity counting or browser storage.
          </p>
          <p className="mt-3">
            Regardless of DNT or GPC settings, we do not engage in cross-site tracking, third-party
            behavioral advertising, or sale of personal information.
          </p>
        </section>

        {/* 6 */}
        <section id="retention">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">6. Data Retention</h2>
          <ul className="list-disc pl-6 space-y-3">
            <li>
              <strong>Account data.</strong> Retained while your account is active. Upon account
              deletion, active application personal data is anonymized immediately where the automated
              deletion workflow can process it, except where retention is legally required or manual
              support follow-up is needed to complete an interrupted deletion.
            </li>
            <li>
              <strong>Checkout reservations.</strong> Completed and released reservations
              become eligible for cleanup 30 days after their last update. Open reservations
              may be kept longer while we confirm payment or restore inventory. Weekly
              reporting uses the existing records without keeping a separate checkout history.
            </li>
            <li>
              <strong>Transaction records.</strong> Order and payment records are retained for a
              minimum of <strong>7 years</strong> to comply with tax, accounting, and legal
              requirements.
              Buyer address components, buyer contact details, gift notes, seller fulfillment notes,
              and shipping-rate quote snapshots for fulfilled orders are removed from active
              application views after <strong>90 days</strong>, unless a dispute, legal hold, fraud
              investigation, or tax obligation requires longer retention. Non-address tracking
              fields, Shippo shipment/rate/label identifiers, label URLs, and label tracking details
              are retained for up to <strong>180 days</strong> after the latest applicable payment,
              delivery, or estimated-delivery date so Grainline can respond to payment disputes and
              reconcile shipping-label transactions. An open dispute, active case, review hold, or
              unresolved manual label reconciliation may require longer retention. Shipping providers
              and carriers may retain label, tracking, and delivery records under their own legal and
              operational retention policies. Stripe may retain shipping contact information and gift
              notes copied into Checkout Session metadata under its own legal and operational retention
              policies after Grainline removes those fields from active application views.
            </li>
            <li>
              <strong>Sales tax records.</strong> Sales tax records, including transaction details
              relevant to tax remittance, are retained for a minimum of <strong>4 years</strong> per
              Texas Comptroller requirements and applicable state laws.
            </li>
            <li>
              <strong>Tax information-return records.</strong> Records used for Form 1099-K or other
              tax information returns are retained for the period required by applicable tax and
              recordkeeping laws and any legal hold.
            </li>
            <li>
              <strong>Messages.</strong> Messages between users are retained while the related
              accounts, conversations, cases, legal holds, or fraud-prevention needs remain active.
              After account deletion, messages may be retained in anonymized form for safety, dispute,
              and fraud-prevention purposes.
            </li>
            <li>
              <strong>Support and privacy requests.</strong> Closed support and privacy data-request
              records are retained for up to <strong>2 years</strong> so we can document request
              handling, provider follow-up, and legal exceptions, then removed from active application
              storage unless a legal hold or unresolved follow-up requires longer retention.
            </li>
            <li>
              <strong>Notification data.</strong> Read notifications are automatically deleted after
              <strong> 90 days</strong>. Unread notifications are automatically deleted after
              <strong> 365 days</strong> or upon account deletion, whichever happens first.
            </li>
            <li>
              <strong>Legal holds.</strong> If your information is subject to a legal hold, dispute,
              investigation, or law enforcement request, we may retain it beyond the standard
              retention periods.
            </li>
            <li>
              <strong>Administrative action logs.</strong> Records of administrative actions including
              account suspensions, content removal decisions, listing review decisions, and Guild badge
              actions are retained permanently for legal compliance and audit purposes. If an
              administrator account is later deleted, we may retain the internal administrator
              identifier on those logs so moderation, trust and safety, legal, and undo records remain
              auditable; associated account profile and contact metadata is anonymized or redacted
              where appropriate.
            </li>
            <li>
              <strong>Moderation and trust-and-safety records.</strong> User reports, block records,
              report-resolution notes, and related moderation records may be retained after resolution
              for safety, fraud-prevention, legal, and marketplace-integrity purposes. Account deletion
              removes or anonymizes personal data from these records where legally permitted while
              preserving records needed to understand abuse patterns, disputes, and safety decisions.
            </li>
            <li>
              <strong>Search result counts and delivery option checks.</strong> We set the daily counters to expire
              14 days after the start of each UTC day. These counters are separate from
              delivery records for an order.
            </li>
            <li>
              <strong>Seller performance metrics.</strong> Calculated seller metrics are refreshed
              monthly and retained for the duration of the seller&apos;s account. Historical daily
              view and click data is retained for 2 years.
            </li>
            <li>
              <strong>Commission Requests.</strong> Commission Request data (descriptions, reference
              images, interest records) is retained while the request exists and as needed for safety,
              dispute handling, legal compliance, and marketplace integrity. Account deletion removes
              or anonymizes the requester&apos;s personal data where legally permitted.
            </li>
            <li>
              <strong>Following data.</strong> Records of which Makers you follow are retained while
              your account is active and deleted upon account deletion.
            </li>
          </ul>
        </section>

        {/* 7 */}
        <section id="rights">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">7. Your Rights</h2>
          <p>
            Depending on your location, you may have certain rights regarding your personal
            information. We honor the following rights for all users regardless of location:
          </p>
          <ul className="list-disc pl-6 mt-4 space-y-2">
            <li>
              <strong>Access.</strong> Request a copy of the personal information we hold about you.
            </li>
            <li>
              <strong>Correction.</strong> Correct inaccurate or incomplete personal information. You
              can update most account information directly in your account settings.
            </li>
            <li>
              <strong>Deletion.</strong> Request deletion of your account and associated personal
              data, subject to our legal retention obligations (e.g., transaction records required
              for tax compliance cannot be deleted before the required retention period).
            </li>
            <li>
              <strong>Data portability.</strong> Request an export of your personal data in a
              commonly used, machine-readable format. Signed-in users can download an automated
              account export from Account settings. The automated export includes account
              information, transaction history, messages, cases, reviews, listings, saved items,
              follows, notifications, and other account-linked records in JSON format. Maker exports
              include shop profile data, listing data, seller-side order fulfillment history, and
              commission-interest records. Additional verified privacy-rights requests are reviewed
              through Grainline&apos;s privacy request process and fulfilled within the timeframe
              required by applicable law. Customer personal data (buyer names, addresses) is not
              included in seller data exports except as required by applicable law.
            </li>
            <li>
              <strong>Opt out of marketing.</strong> Opt out of marketing emails at any time by
              clicking &quot;unsubscribe&quot; in any marketing email or contacting{" "}
              <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
              Opting out does not affect transactional emails related to your orders or account.
            </li>
          </ul>

          <h3 className="text-base font-semibold mt-6 mb-2">7.1 How to Exercise Your Rights</h3>
          <p>
            Use our <a href="/legal/data-request" className="underline">data request form</a>
            {" "}for access, correction, deletion, a copy of your data, an opt-out or an appeal.
            You can also email{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            We will respond within the timeframe required by applicable law. We may need to verify
            your identity before processing your request.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">7.2 California Residents (CCPA)</h3>
          <p>
            Where the California Consumer Privacy Act (CCPA) and California Privacy Rights Act (CPRA)
            apply to Grainline, California residents may have the following rights:
          </p>
          <ul className="list-disc pl-6 mt-3 space-y-2">
            <li><strong>Right to know</strong> — ask about categories and specific pieces of personal information we collect, how we use them and who receives them</li>
            <li><strong>Right to delete</strong> — personal information we have collected, subject to certain exceptions</li>
            <li><strong>Right to correct</strong> — inaccurate personal information we maintain about you</li>
            <li><strong>Right to opt out of sale or sharing</strong> — request that your information not be sold or shared for cross-context behavioral advertising</li>
            <li><strong>Right to limit use of sensitive personal information</strong> — request limits on certain uses and disclosures of your sensitive information</li>
            <li><strong>Right to non-discrimination</strong> — we will not discriminate against you for exercising your CCPA/CPRA rights</li>
          </ul>
          <p className="mt-3">
            To exercise California rights, contact us at{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">7.3 Texas Residents (TDPSA)</h3>
          <p>
            Where the Texas Data Privacy and Security Act (TDPSA) applies to Grainline, Texas
            residents may have rights to:
          </p>
          <ul className="list-disc pl-6 mt-3 space-y-1">
            <li>Access your personal data</li>
            <li>Correct inaccuracies in your personal data</li>
            <li>Delete personal data you have provided to us</li>
            <li>Obtain a copy of your personal data in a portable format</li>
            <li>Opt out of the processing of personal data for targeted advertising (we do not engage in targeted advertising)</li>
            <li>Opt out of the sale of personal data (we do not sell personal data)</li>
            <li>Appeal a decision regarding a rights request</li>
          </ul>
          <p className="mt-3">
            To exercise Texas TDPSA rights or to appeal a rights decision, contact us at{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            When the TDPSA applies, we will respond within its applicable deadline and may use an
            extension when the law permits.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">7.4 Users Outside the United States</h3>
          <p>
            The Platform is intended for and offered to users in the United States. Grainline does not
            intentionally offer accounts, marketplace transactions, or shipping to users in the
            European Union, European Economic Area, United Kingdom, or other non-US jurisdictions.
          </p>
          <p className="mt-3">
            If you believe a non-US privacy law applies to Grainline&apos;s processing of your personal
            information, contact{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            We will evaluate and respond to the request as required by applicable law.
          </p>

          <h3 className="text-base font-semibold mt-6 mb-2">7.5 Additional US State Privacy Rights</h3>
          <p>
            In addition to the California and Texas rights described above, residents of other US
            states — including Virginia, Colorado, Connecticut, Utah, Iowa, Tennessee, Montana,
            Oregon, Delaware, Maryland, Minnesota, Nebraska, New Hampshire, New Jersey, Indiana,
            Kentucky, and Rhode Island — may have similar rights under their respective state privacy
            laws, including rights to access, correct, delete, and port personal data, and to opt out
            of targeted advertising and data sales. We do not sell personal data or engage in targeted
            advertising. To exercise any privacy right regardless of your state of residence, contact
            us at <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>.
            We will respond within the timeframe required by applicable law. If you disagree
            with our decision, choose “Appeal a decision” on the{" "}
            <a href="/legal/data-request" className="underline">data request form</a> and
            identify the original request. Please do not include passwords or payment details.
          </p>
        </section>

        {/* 8 */}
        <section id="children">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">8. Children&apos;s Privacy</h2>
          <p>
            The Platform is not intended for anyone under 18 years of age, and Grainline does not
            offer accounts for minors. We do not knowingly collect personal information from anyone
            under 18. If we learn that we have collected personal information from a minor, we will
            delete it as promptly as reasonably possible, subject to legal retention obligations.
          </p>
          <p className="mt-4">
            If you are a parent or guardian and believe that your child has provided personal
            information to us, please contact us at{" "}
            <a href="mailto:privacy@thegrainline.com" className="underline">privacy@thegrainline.com</a>{" "}
            and we will take appropriate action.
          </p>
        </section>

        {/* 9 */}
        <section id="security">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">9. Security</h2>
          <p>
            We implement industry-standard security measures designed to protect your personal
            information against unauthorized access, disclosure, alteration, and destruction:
          </p>
          <ul className="list-disc pl-6 mt-4 space-y-2">
            <li>
              <strong>Encryption in transit.</strong> All data transmitted between your browser and
              our servers is encrypted using HTTPS/TLS.
            </li>
            <li>
              <strong>Access controls.</strong> Access to personal data is limited to Grainline
              personnel who need it to perform their job functions.
            </li>
            <li>
              <strong>Payment security.</strong> Payment card data is handled exclusively by Stripe,
              which maintains PCI DSS Level 1 compliance. Grainline never stores full card numbers.
            </li>
            <li>
              <strong>Authentication security.</strong> Account authentication is managed by Clerk,
              which provides secure password hashing, multi-factor authentication options, and
              session management.
            </li>
            <li>
              <strong>Error monitoring.</strong> We use Sentry for error tracking to detect and
              respond to security incidents promptly.
            </li>
          </ul>
          <p className="mt-4">
            <strong>No guarantee.</strong> Despite our efforts, no security system is completely
            impenetrable. We cannot guarantee that unauthorized parties will never circumvent our
            security measures or misuse your information.
          </p>
          <p className="mt-4">
            <strong>Data breach notification.</strong> In the event of a data breach that affects
            your personal information, we will notify affected people and applicable regulatory
            authorities as required by the laws that apply to the incident and within the applicable
            statutory deadlines.
          </p>
        </section>

        {/* 10 */}
        <section id="transfers">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">10. International Data Transfers</h2>
          <p>
            Grainline is based in the United States. The Platform is intended for use within the
            United States. If you access the Platform from outside the United States, your information
            will be transferred to, stored, and processed in the United States, where data protection
            laws may differ from those in your country.
          </p>
          <p className="mt-4">
            The Platform is not offered for non-US marketplace use. If Grainline is required to
            process information subject to a non-US transfer rule, Grainline will use the transfer
            mechanism and safeguards required by applicable law before offering that processing.
          </p>
        </section>

        {/* 11 */}
        <section id="third-party">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">11. Third-Party Links</h2>
          <p>
            The Platform may contain links to third-party websites, social media platforms, and
            services. These third parties have their own privacy policies, and Grainline is not
            responsible for their privacy practices or content. We encourage you to review the
            privacy policies of any third-party sites you visit.
          </p>
          <p className="mt-4">
            Maker shop profiles may link to external websites, social media accounts, and portfolios.
            These links are provided by Makers and Grainline has no control over the privacy
            practices of these external sites.
          </p>
        </section>

        {/* 12 */}
        <section id="changes">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">12. Changes to This Policy</h2>
          <p>
            We may update this Privacy Policy from time to time. For material changes, we will
            provide at least <strong>30 days&apos; advance notice</strong> by sending an email to
            the address associated with your account and posting a prominent notice on the Platform.
          </p>
          <p className="mt-4">
            Your continued use of the Platform after the effective date of any revised Privacy Policy
            constitutes your acceptance of the updated policy. If you do not agree with the revised
            policy, you must stop using the Platform and may request deletion of your account.
          </p>
          <p className="mt-4">
            The &quot;Last Updated&quot; date at the top of this page will always reflect the date
            of the most recent revision.
          </p>
        </section>

        {/* 13 */}
        <section id="contact">
          <h2 className="mb-4 font-display text-2xl font-medium text-neutral-900">13. Contact Us</h2>
          <p>
            If you have any questions, concerns, or requests regarding this Privacy Policy or our
            data practices, please contact us:
          </p>
          <address className="not-italic mt-4 space-y-1 text-neutral-700">
            <p><strong>Grainline — Privacy Team</strong></p>
            <p>Email: <a href="mailto:privacy@thegrainline.com" className="underline hover:text-neutral-600">privacy@thegrainline.com</a></p>
            <p>Grainline LLC</p>
            <p>c/o Registered Agents Inc.</p>
            <p>5900 Balcones Drive STE 100</p>
            <p>Austin, TX 78731</p>
          </address>
          <p className="mt-4 text-sm text-neutral-500">
            For general legal inquiries:{" "}
            <a href="mailto:legal@thegrainline.com" className="underline">legal@thegrainline.com</a>
          </p>
        </section>

      </div>

      {/* Footer attorney note */}
      <div className="mt-16 pt-6 border-t border-neutral-200 text-xs text-neutral-500 text-center">
        These documents were prepared as a draft for attorney review. Grainline recommends consulting
        qualified legal counsel before relying on these documents.
      </div>

      <div className="mt-6 flex flex-wrap justify-center gap-4 text-sm text-neutral-500">
        <Link href="/terms" className="underline hover:text-neutral-700">Terms of Service</Link>
        <Link href="/" className="underline hover:text-neutral-700">Back to Grainline</Link>
      </div>
    </main>
  );
}
