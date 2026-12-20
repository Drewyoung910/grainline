import type { Metadata } from "next";
import PublicPageHeader from "@/components/PublicPageHeader";
import { staticPublicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = staticPublicPageMetadata({
  title: "Accessibility",
  description: "Grainline's commitment to digital accessibility and WCAG 2.1 AA conformance.",
  alternates: { canonical: "https://thegrainline.com/accessibility" },
});

export const revalidate = 86400;

export default function AccessibilityPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-4 py-12 sm:px-6 sm:py-16">
      <PublicPageHeader
        eyebrow="Accessibility"
        title="A workshop everyone can enter."
        description="We want Grainline to work for people with different bodies, senses, devices, and ways of navigating the web."
      />

      <section className="max-w-3xl space-y-3 text-base leading-relaxed text-neutral-700">
        <h2 className="pt-6 font-display text-2xl font-medium text-neutral-900">Conformance Status</h2>
        <p>
          We aim to conform to the Web Content Accessibility Guidelines (WCAG) 2.1 at Level AA.
          These guidelines explain how to make web content more accessible to people with a wide
          range of disabilities.
        </p>

        <h2 className="pt-6 font-display text-2xl font-medium text-neutral-900">Measures Taken</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>Semantic HTML with proper heading hierarchy and landmark regions</li>
          <li>Skip-to-content keyboard navigation link</li>
          <li>Reduced-motion support for users with vestibular disorders</li>
          <li>ARIA labels on interactive elements (buttons, links, form controls)</li>
          <li>Sufficient color contrast ratios for text content</li>
          <li>Keyboard-accessible navigation and interactive components</li>
          <li>Alt text on product images (AI-assisted with manual override)</li>
        </ul>

        <h2 className="pt-6 font-display text-2xl font-medium text-neutral-900">Known Limitations</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>Map features require WebGL support and may not be accessible via screen readers</li>
          <li>Some drag-and-drop features (photo reorder) require mouse interaction; arrow button alternatives are provided</li>
          <li>Third-party embeds (Stripe checkout, Clerk authentication) follow their own accessibility standards</li>
        </ul>

        <h2 className="pt-6 font-display text-2xl font-medium text-neutral-900">Feedback</h2>
        <p>
          We welcome your feedback on the accessibility of Grainline. If you encounter accessibility
          barriers on any part of the site, please contact us:
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Email: <a href="mailto:support@thegrainline.com" className="underline hover:text-neutral-900">support@thegrainline.com</a></li>
        </ul>
        <p>We aim to respond to accessibility feedback within 5 business days.</p>

        <p className="text-xs text-neutral-500 pt-6">Last updated: April 2026</p>
      </section>
    </main>
  );
}
