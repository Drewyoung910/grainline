// src/app/account/settings/page.tsx
import Link from "next/link";
import { ensureUserForPage } from "@/lib/pageAuth";
import { NotificationToggle } from "@/components/NotificationToggle";
import { AccountDeletionButton } from "@/components/AccountDeletionButton";
import { AccountExportButton } from "@/components/AccountExportButton";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import SegmentedControl from "@/components/SegmentedControl";
import SignInSecurityButton from "@/components/SignInSecurityButton";
import { logServerError } from "@/lib/serverErrorLogger";
import { isEmailDeliverySuppressed } from "@/lib/emailSuppression";
import { isAlwaysOnInAppPreferenceKey, normalizeNotificationPreferences, type NotificationPreferenceKey } from "@/lib/notificationPreferenceKeys";
import type { Metadata } from "next";
import { sellerOwnerAccountSummary } from "@/lib/sellerProfileOwnerAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

export const metadata: Metadata = {
  title: "Account Settings",
  robots: { index: false, follow: false },
};

const DEFAULT_OFF_EMAIL: NotificationPreferenceKey[] = ["EMAIL_SELLER_BROADCAST"];
type SettingsSection = "notifications" | "security" | "data";

export default async function AccountSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawSection = Array.isArray(params.section) ? params.section[0] : params.section;
  const section: SettingsSection = rawSection === "security" || rawSection === "data"
    ? rawSection
    : "notifications";
  const me = await ensureUserForPage("/account/settings");

  const sellerProfile = await sellerOwnerAccountSummary(me.id);

  const prefs = normalizeNotificationPreferences(me.notificationPreferences);
  const hasSeller = !!sellerProfile;
  const emailBlocked = section === "notifications"
    ? await isEmailDeliverySuppressed(me.email).catch(error => {
        logServerError(error, { source: "account_email_delivery_status", level: "warning" });
        return null;
      })
    : null;

  // Matches delivery: an in-app notice is sent unless it was explicitly turned off.
  function isEnabled(type: NotificationPreferenceKey) {
    return prefs[type] !== false;
  }

  function getEmailPrefInitial(key: NotificationPreferenceKey): boolean {
    if (key in prefs) return prefs[key] as boolean;
    return !DEFAULT_OFF_EMAIL.includes(key);
  }

  function Row({ type, label, description }: { type: NotificationPreferenceKey; label: string; description: string }) {
    return (
      <div className="flex items-center justify-between py-3 border-b border-neutral-100 last:border-0">
        <div>
          <p className="text-sm font-medium text-neutral-800">{label}</p>
          <p className="text-xs text-neutral-500 mt-0.5">{description}</p>
        </div>
        {isAlwaysOnInAppPreferenceKey(type) && isEnabled(type) ? (
          <span className="shrink-0 text-xs text-neutral-500">Always on</span>
        ) : (
          <NotificationToggle key={me.clerkId} viewerId={me.clerkId} type={type} enabled={isEnabled(type)} label={label} />
        )}
      </div>
    );
  }

  function EmailRow({ type, label, description }: { type: NotificationPreferenceKey; label: string; description: string }) {
    return (
      <div className="flex items-center justify-between py-3 border-b border-neutral-100 last:border-0">
        <div>
          <p className="text-sm font-medium text-neutral-800">{label}</p>
          <p className="text-xs text-neutral-500 mt-0.5">{description}</p>
        </div>
        <NotificationToggle key={me.clerkId} viewerId={me.clerkId} type={type} enabled={getEmailPrefInitial(type)} label={label} />
      </div>
    );
  }

  return (
    <main className="mx-auto max-w-3xl space-y-8 p-6 md:p-8">
      <WorkspacePageHeader
        title="Account settings"
        description="Notifications, sign-in security and your account data."
      >
        <ScrollFadeRow directChildren className="flex overflow-x-auto pb-1">
          <SegmentedControl
            label="Account settings section"
            size="sm"
            value={section}
            options={[
              { value: "notifications", label: "Notifications", href: "/account/settings?section=notifications" },
              { value: "security", label: "Sign-in & security", href: "/account/settings?section=security" },
              { value: "data", label: "Data & privacy", href: "/account/settings?section=data" },
            ]}
          />
        </ScrollFadeRow>
      </WorkspacePageHeader>

      {section === "notifications" && (
        <>
          {emailBlocked === null && (
            <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              We couldn’t check email delivery. Check your orders and cases here for updates, then try again later.
            </p>
          )}
          {emailBlocked && (
            <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Email delivery to {me.email} is paused, including order, case and refund notices.
              You can change your email under{" "}
              <Link className="underline" href="/account/settings?section=security">Sign-in &amp; security</Link>{" "}
              or contact <a className="underline" href="mailto:support@thegrainline.com">support@thegrainline.com</a> for help.
            </p>
          )}

          {/* ── Your notifications (all users) ───────────────────── */}
          <div>
            <h2 className="text-lg font-semibold font-display">Your notifications</h2>
            <p className="text-sm text-neutral-500 mt-1 mb-4">Choose what appears in your notification bell and email.</p>

        {/* In-App: From Makers You Follow */}
        <section className="card-section p-5 mb-4">
          <h3 className="text-base font-semibold mb-0.5">From Makers You Follow</h3>
          <p className="text-xs text-neutral-500 mb-3">In-app</p>
          <Row
            type="FOLLOWED_MAKER_NEW_LISTING"
            label="New listings"
            description="When a maker you follow adds a new piece"
          />
          <Row
            type="FOLLOWED_MAKER_NEW_BLOG"
            label="New blog posts"
            description="When a maker you follow publishes a new story"
          />
          <Row
            type="SELLER_BROADCAST"
            label="Shop updates"
            description="Broadcasts and announcements from makers you follow"
          />
        </section>

        {/* In-App: Messages & comments. These are about the person, not
            the shop, so they live here for buyers and makers alike. */}
        <section className="card-section p-5 mb-4">
          <h3 className="text-base font-semibold mb-0.5">Messages &amp; Comments</h3>
          <p className="text-xs text-neutral-500 mb-3">In-app</p>
          <Row
            type="NEW_MESSAGE"
            label="New messages"
            description="When someone sends you a message"
          />
          <Row
            type="BLOG_COMMENT_REPLY"
            label="Replies to your comments"
            description="When someone replies to a comment you left on a story"
          />
          <Row
            type="REVIEW_REPLY"
            label="Replies to your reviews"
            description="When a maker replies to a review you wrote"
          />
        </section>

        {/* In-App: Orders & Cases */}
        <section className="card-section p-5 mb-4">
          <h3 className="text-base font-semibold mb-0.5">Orders &amp; Cases</h3>
          <p className="text-xs text-neutral-500 mb-3">In-app</p>
          <Row
            type="NEW_ORDER"
            label="Order confirmed"
            description="Confirmation when you place an order"
          />
          <Row
            type="ORDER_SHIPPED"
            label="Shipping updates"
            description="When your order has shipped"
          />
          <Row
            type="ORDER_DELIVERED"
            label="Delivery notices"
            description="When your order has been delivered"
          />
          <Row
            type="CASE_MESSAGE"
            label="Case messages"
            description="New messages in an open case"
          />
          <Row
            type="CASE_RESOLVED"
            label="Case resolutions"
            description="When a case you are involved in is resolved"
          />
          <Row
            type="REFUND_ISSUED"
            label="Refunds"
            description="When a refund is issued for one of your orders"
          />
          <Row
            type="CUSTOM_ORDER_LINK"
            label="Custom piece ready"
            description="When a maker sends you a custom listing to purchase"
          />
          <Row
            type="COMMISSION_INTEREST"
            label="Commission activity"
            description="When a maker shows interest in your request, and when a request you joined or posted is fulfilled, closed or expires"
          />
          <Row
            type="BACK_IN_STOCK"
            label="Back in stock"
            description="When a piece you asked about is available again"
          />
        </section>

        {/* Email: buyer-facing */}
        <section className="card-section p-5 mb-4">
          <h3 className="text-base font-semibold mb-0.5">Messages &amp; Orders</h3>
          <p className="text-xs text-neutral-500 mb-3">Email</p>
          <EmailRow
            type="EMAIL_NEW_MESSAGE"
            label="New messages"
            description="Email when someone sends you a message (5-minute active-conversation throttle)"
          />
          <EmailRow
            type="EMAIL_CUSTOM_ORDER"
            label="Custom order updates"
            description="Email when a custom order request or custom listing is ready"
          />
          <EmailRow
            type="EMAIL_BACK_IN_STOCK"
            label="Back in stock"
            description="Email when a piece you asked about is available again"
          />
          <p className="pt-3 text-xs text-neutral-500">
            We always try to send order confirmations, shipping updates, case activity, and refund notices. You can&apos;t turn them off.
          </p>
        </section>

        {/* Email: From Makers You Follow */}
        <section className="card-section p-5 mb-4">
          <h3 className="text-base font-semibold mb-0.5">From Makers You Follow</h3>
          <p className="text-xs text-neutral-500 mb-3">Email</p>
          <EmailRow
            type="EMAIL_FOLLOWED_MAKER_NEW_LISTING"
            label="New listings from followed makers"
            description="Email when a maker you follow posts a new piece"
          />
          <EmailRow
            type="EMAIL_SELLER_BROADCAST"
            label="Shop updates from followed makers"
            description="Email broadcasts and announcements (off by default)"
          />
        </section>
          </div>

          {hasSeller && (
            <p className="text-xs text-neutral-500">
              Seller-specific notifications are managed in{" "}
              <Link href="/dashboard/seller?section=notifications" className="underline hover:text-neutral-600">Shop Settings</Link>.
            </p>
          )}
        </>
      )}

      {section === "security" && (
        <section className="card-section p-6">
          <h2 className="font-display text-xl font-semibold">Sign-in &amp; security</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-neutral-600">
            Update your email address, password, connected sign-in methods, and active sessions. These controls are protected by our sign-in provider.
          </p>
          <SignInSecurityButton />
        </section>
      )}

      {section === "data" && (
        <>
          <section className="card-section p-5">
            <h2 className="text-lg font-semibold font-display">Download your data</h2>
            <p className="mt-1 text-sm text-neutral-600">
              Download a JSON copy of your Grainline account, orders, messages, listings, reviews, and saved activity.
            </p>
            <AccountExportButton key={me.clerkId} viewerId={me.clerkId} />
          </section>

          <section className="card-section border-red-200 bg-red-50/40 p-5">
            <h2 className="text-lg font-semibold font-display text-red-950">Delete account</h2>
            <p className="mt-1 text-sm text-red-900/80">
              This anonymizes your Grainline account, hides your shop if you have one, removes saved
              preferences, and then deletes your Clerk login. Order, tax, refund, and dispute records are
              retained where legally required.
            </p>
            <div className="mt-4">
              <AccountDeletionButton key={me.clerkId} viewerId={me.clerkId} />
            </div>
          </section>
        </>
      )}

      {section === "notifications" && (
        <p className="text-xs text-neutral-500">
          Changes take effect immediately. Security and account notices cannot be disabled.
        </p>
      )}
    </main>
  );
}
