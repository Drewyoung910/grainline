import type { OwnerBlockExportRow } from "./blockAccess";
import type { UserReportReceivedExportRow } from "./userReportAccess";

type ExportUser = {
  id: string;
  email: string | null;
  name: string | null;
  imageUrl: string | null;
  role: unknown;
  createdAt: Date;
  updatedAt: Date;
  termsAcceptedAt: Date | null;
  termsVersion: string | null;
  ageAttestedAt: Date | null;
  shippingName: string | null;
  shippingLine1: string | null;
  shippingLine2: string | null;
  shippingCity: string | null;
  shippingState: string | null;
  shippingPostalCode: string | null;
  shippingPhone: string | null;
  notificationPreferences: unknown;
};

type AccountExportCollections = {
  accountEmailAddresses: unknown[];
  sellerProfile: unknown;
  listings: unknown[];
  buyerOrders: unknown[];
  sellerOrders: unknown[];
  messagesSent: unknown[];
  messagesReceived: unknown[];
  caseRows: unknown[];
  reviews: unknown[];
  blogPosts: unknown[];
  blogComments: unknown[];
  cart: unknown;
  favorites: unknown[];
  savedSearches: unknown[];
  follows: unknown[];
  savedBlogPosts: unknown[];
  commissionRequests: readonly unknown[];
  commissionInterests: readonly unknown[];
  notifications: unknown[];
  blocks: readonly OwnerBlockExportRow[];
  userReportsSubmitted: unknown[];
  userReportsReceived: readonly UserReportReceivedExportRow[];
  supportRequests: unknown[];
  emailSuppressions: unknown[];
  emailOutboxRows: unknown[];
  emailFailureCounts: unknown[];
  stockNotifications: unknown[];
  checkoutStockReservations: unknown[];
  makerVerification: unknown;
  sellerFaqs: unknown[];
  newsletterSubscriptions: unknown[];
  sellerBroadcasts: unknown[];
  sellerPayoutEvents: unknown[];
  directUploads: unknown[];
  reviewVotes: unknown[];
};

// PostgreSQL stores these instants in UTC. Both shop profile reads return
// JSON, so they lose the zone marker that Prisma normally supplies for dates.
function sellerProfileForExport(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const profile: Record<string, unknown> = { ...value };
  for (const key of [
    "createdAt", "updatedAt", "verifiedAt", "foundingMakerAt", "vacationReturnDate",
    "guildMemberApprovedAt", "guildMasterAppliedAt", "guildMasterApprovedAt",
    "lastMetricCheckAt", "metricWarningSentAt", "listingsBelowThresholdSince",
    "publicMapExactConsentAt",
  ]) {
    const time = profile[key];
    if (typeof time === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(time)) {
      profile[key] = `${time}Z`;
    }
  }
  return profile;
}

// A received report can refer to a private conversation. Keep the public
// resolution, but include a reference only for a known public target type.
const publicReportTargets = new Set(["LISTING", "REVIEW", "BLOG_COMMENT", "SELLER_PROFILE", "SELLER"]);

function receivedReportForExport(row: UserReportReceivedExportRow) {
  return {
    id: row.id,
    reason: row.reason,
    targetType: row.targetType,
    targetId: row.targetType && publicReportTargets.has(row.targetType) ? row.targetId : null,
    resolved: row.resolved,
    resolvedAt: row.resolvedAt,
    resolutionNote: row.resolutionNote,
    createdAt: row.createdAt,
  };
}

export function buildAccountExportPayload(
  user: ExportUser,
  data: AccountExportCollections,
  generatedAt = new Date(),
) {
  return {
    generatedAt: generatedAt.toISOString(),
    account: {
      id: user.id,
      email: user.email,
      name: user.name,
      imageUrl: user.imageUrl,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      termsAcceptedAt: user.termsAcceptedAt,
      termsVersion: user.termsVersion,
      ageAttestedAt: user.ageAttestedAt,
      shippingName: user.shippingName,
      shippingLine1: user.shippingLine1,
      shippingLine2: user.shippingLine2,
      shippingCity: user.shippingCity,
      shippingState: user.shippingState,
      shippingPostalCode: user.shippingPostalCode,
      shippingPhone: user.shippingPhone,
      notificationPreferences: user.notificationPreferences,
    },
    accountEmailAddresses: data.accountEmailAddresses,
    sellerProfile: sellerProfileForExport(data.sellerProfile),
    listings: data.listings,
    buyerOrders: data.buyerOrders,
    sellerOrders: data.sellerOrders,
    messagesSent: data.messagesSent,
    messagesReceived: data.messagesReceived,
    cases: data.caseRows,
    reviews: data.reviews,
    blogPosts: data.blogPosts,
    blogComments: data.blogComments,
    cart: data.cart,
    favorites: data.favorites,
    savedSearches: data.savedSearches,
    follows: data.follows,
    savedBlogPosts: data.savedBlogPosts,
    commissionRequests: data.commissionRequests,
    commissionInterests: data.commissionInterests,
    notifications: data.notifications,
    blocks: data.blocks
      .filter(row => row.blockerId === user.id)
      .map(({ blockerId, blockedId, createdAt }) => ({ blockerId, blockedId, createdAt })),
    userReportsSubmitted: data.userReportsSubmitted,
    userReportsReceived: data.userReportsReceived.map(receivedReportForExport),
    supportRequests: data.supportRequests,
    emailSuppressions: data.emailSuppressions,
    emailOutboxRows: data.emailOutboxRows,
    emailFailureCounts: data.emailFailureCounts,
    stockNotifications: data.stockNotifications,
    checkoutStockReservations: data.checkoutStockReservations,
    makerVerification: data.makerVerification,
    sellerFaqs: data.sellerFaqs,
    newsletterSubscriptions: data.newsletterSubscriptions,
    sellerBroadcasts: data.sellerBroadcasts,
    sellerPayoutEvents: data.sellerPayoutEvents,
    directUploads: data.directUploads,
    reviewVotes: data.reviewVotes,
  };
}
