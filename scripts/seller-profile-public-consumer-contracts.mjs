import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditModelIndirectAccess } from "./audit-user-indirect-access.mjs";

export const SELLER_PROFILE_PUBLIC_CONTRACTS = Object.freeze({
  PUBLIC_PROFILE: "Public-safe seller presentation under the caller's existing visibility predicate.",
  PUBLIC_ELIGIBILITY: "Boolean, count, or filter-only seller availability without returning a seller row.",
  PUBLIC_MAP: "Approximate public point only for an active, opted-in seller with no positive privacy radius.",
  OWNER: "Authenticated active owner access to that owner's profile and settings.",
  PARTICIPANT: "Authenticated relationship-bound access for follows, saves, reports, reviews, or messages.",
  STAFF: "Named staff operation retaining role, PIN, target, state-transition, and audit requirements.",
  SERVICE: "Named webhook, cron, deletion, notification, metrics, repair, or telemetry operation.",
  TRANSACTION: "Checkout, shipping, listing, or custom-order operation bound to its actor and resource.",
});

// This is the exact current source-consumer disposition, not the future SQL API.
// A file can need several contracts when it combines public presentation with
// contextual eligibility, approximate-map, participant, or transaction behavior.
export const SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS = Object.freeze({});

const WRITE_METHODS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
]);

const REVIEWED_TARGET_PREDICATE_CALLS = new Set([
  "activeSellerProfileWhere",
  "baseWhere",
  "visibleSellerProfileWhere",
]);

const REVIEWED_NON_TARGET_QUERY_FACTORIES = new Set([
  "accountDeletionBlogPostMediaOwnerWhere",
  "accountEmailOutboxWhere",
  "claimableAccountDeletionSideEffectWhere",
  "openCommissionMutationWhere",
  "openCommissionWhere",
  "ownerCartItemWhere",
  "ownerCartWhere",
  "ownerSavedBlogPostWhere",
  "ownerSavedSearchWhere",
  "publicBlogPostWhere",
  "publicListingDetailWhere",
  "publicListingWhere",
  "sellerBroadcastOutboxCancellationWhere",
  "timestampCursorWhere",
  "viewerBlogPostWhere",
  "visibleBlogCommentWhere",
]);

const REVIEWED_FACTORY_FUNCTIONS = new Set([
  "openCommissionMutationWhere",
  "openCommissionWhere",
  "ownerCartItemWhere",
  "ownerCartWhere",
  "ownerSavedBlogPostWhere",
  "publicBlogPostWhere",
  "publicListingDetailWhere",
  "publicListingWhere",
]);

function expressionHead(expression) {
  return /^([\w$.]+)/u.exec(expression.replace(/\s+/gu, " ").trim())?.[1] ?? "";
}

function sorted(values) {
  return [...values].sort();
}

export function verifySellerProfilePublicConsumerContracts(root) {
  const audit = auditModelIndirectAccess(root, "SellerProfile");
  const currentFiles = new Set([
    ...audit.direct.map(({ file }) => file),
    ...audit.relations.map(({ query }) => query.file),
    ...audit.rawSql.map(({ file }) => file),
  ]);
  const manifestFiles = new Set(Object.keys(SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS));
  const missing = sorted([...currentFiles].filter((file) => !manifestFiles.has(file)));
  const stale = sorted([...manifestFiles].filter((file) => !currentFiles.has(file)));
  if (missing.length || stale.length) {
    throw new Error(`SellerProfile consumer manifest drifted: missing=${missing.join(",") || "none"}; stale=${stale.join(",") || "none"}`);
  }

  const knownContracts = new Set(Object.keys(SELLER_PROFILE_PUBLIC_CONTRACTS));
  for (const [file, contracts] of Object.entries(SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS)) {
    if (!Array.isArray(contracts) || contracts.length === 0) {
      throw new Error(`${file} has no SellerProfile authority contract`);
    }
    if (new Set(contracts).size !== contracts.length) {
      throw new Error(`${file} repeats a SellerProfile authority contract`);
    }
    for (const contract of contracts) {
      if (!knownContracts.has(contract)) throw new Error(`${file} has unknown contract ${contract}`);
    }
  }

  const directWrites = audit.direct.filter(({ method }) => WRITE_METHODS.has(method));
  for (const write of directWrites) {
    const contracts = SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS[write.file];
    if (!contracts.some((contract) => ["OWNER", "STAFF", "SERVICE"].includes(contract))) {
      throw new Error(`${write.file}:${write.line} direct ${write.method} lacks an owner, staff, or service contract`);
    }
  }

  const coordinateFiles = new Set([
    ...audit.direct
      .filter(({ fields }) => fields.includes("lat") || fields.includes("lng"))
      .map(({ file }) => file),
    ...audit.relations
      .filter(({ fields }) => fields.includes("lat") || fields.includes("lng"))
      .map(({ query }) => query.file),
  ]);
  for (const file of coordinateFiles) {
    const contracts = SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS[file];
    if (!contracts.includes("OWNER") && !contracts.includes("PUBLIC_MAP")) {
      throw new Error(`${file} reads SellerProfile coordinates without OWNER or PUBLIC_MAP`);
    }
  }

  const contractCounts = Object.fromEntries(
    Object.keys(SELLER_PROFILE_PUBLIC_CONTRACTS).map((contract) => [
      contract,
      Object.values(SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS)
        .filter((contracts) => contracts.includes(contract)).length,
    ]),
  );

  const targetOpaqueShapes = audit.opaqueShapes.filter(({ model }) => model === "SellerProfile");
  const unknownTargetOpaqueShapes = targetOpaqueShapes.filter(
    ({ expression }) => !REVIEWED_TARGET_PREDICATE_CALLS.has(expressionHead(expression)),
  );
  if (unknownTargetOpaqueShapes.length) {
    throw new Error(`Unreviewed SellerProfile query shapes: ${JSON.stringify(unknownTargetOpaqueShapes)}`);
  }
  const nonTargetOpaqueShapes = audit.opaqueShapes.filter(({ model }) => model !== "SellerProfile");
  const reviewedNonTargetFactoryCalls = nonTargetOpaqueShapes.filter(
    ({ expression }) => REVIEWED_NON_TARGET_QUERY_FACTORIES.has(expressionHead(expression)),
  );
  const reviewedNonTargetResiduals = nonTargetOpaqueShapes.filter(
    ({ expression }) => !REVIEWED_NON_TARGET_QUERY_FACTORIES.has(expressionHead(expression)),
  );
  if (reviewedNonTargetResiduals.some(({ model }) => model === "SellerProfile")) {
    throw new Error("A residual opaque shape unexpectedly targets SellerProfile");
  }
  if (targetOpaqueShapes.length !== 0
      // Listing preparation moves the public, owner, staff, and transaction
      // Listing reads behind fixed SQL authorities. The remaining non-target
      // calls are the reviewed Blog, Commission, Cart, and service factories.
      // UserReport preparation moves three target-validation calls behind its
      // actor-bound SQL authority without adding SellerProfile access.
      // Email-service least privilege moves four additional reviewed factory
      // calls behind fixed SQL authorities without adding SellerProfile access.
      // Linked blog comments add three non-target visibleBlogCommentWhere
      // reads (the linked comment, its position, its ancestors' visibility).
      // Author pagination now shares one request-cached publicBlogPostWhere
      // object between count and slice. The analyzer sees that returned `where`
      // as one residual instead of a second factory call. The executed author
      // pagination proof requires the SAME predicate object/cutoff for both.
      // User-query digests pin the exact changed file/expressions; no target
      // access, relation, factory body or authority is added.
      // Listing-wide cart stock adds one reviewed ownerCartItemWhere call for
      // the aggregate over every option line of the same listing. It is still
      // actor- and cart-bound, and the cart mutation tests execute the check.
      // The sitemap now shares the city catalog and omits blog filter URLs.
      // This removes two publicListingWhere calls and one publicBlogPostWhere.
      || reviewedNonTargetFactoryCalls.length !== 70
      // Commission preparation replaces fifteen reviewed app-side factory
      // calls with fixed CommissionRequest/CommissionInterest authorities.
      // Their visibility, actor, and bound contracts are executed separately.
      // C-715 adds three typed EmailSuppression client adapters. They are
      // non-target calls whose exact source frontier is also pinned by the
      // User opaque-query digest test.
      // SavedBlogPost export adds one reviewed publicBlogPostWhere call so it
      // never reads private BlogPost target fields through a relation query.
      // The structured outbox lifecycle helper contributes two typed `where`
      // arguments and one typed replacement-data argument. Its executed
      // lifecycle tests pin those shapes and their behavior.
      // The provider/eligibility fence replaces the three direct Prisma
      // EmailSuppression write arguments with one fixed SQL authority. That
      // deliberately removes three duplicate non-target residual shapes.
      // StockNotification subscription now validates listing availability in
      // its fixed SQL authority, removing one publicListingDetailWhere call.
      // Listing preparation also removes the residual Listing writes and
      // projections. Their behavior is pinned by the executed Listing
      // authority proofs instead of app-side Prisma shapes.
      // AdminAuditLog preparation moves its deletion selector and retry
      // payload construction behind fixed authorities, removing two more
      // app-side residual shapes without adding SellerProfile access.
      // The cart count replaces the former item lookup as an owner-filtered
      // factory call. Increment and single-unit writes now use explicit fields.
      // Versioned review edits replace one bulk ReviewPhoto createMany input
      // with exact per-photo writes inside the guarded transaction.
      || reviewedNonTargetResiduals.length !== 7) {
    throw new Error(
      `SellerProfile opaque-shape review drifted: target=${targetOpaqueShapes.length}; `
      + `factoryCalls=${reviewedNonTargetFactoryCalls.length}; residuals=${reviewedNonTargetResiduals.length}`,
    );
  }
  const unknownOpaqueFactories = audit.opaqueFactoryShapes.filter(
    ({ function: functionName }) => !REVIEWED_FACTORY_FUNCTIONS.has(functionName),
  );
  if (unknownOpaqueFactories.length || audit.opaqueFactoryShapes.length !== 11) {
    throw new Error(`SellerProfile typed factory review drifted: ${JSON.stringify(unknownOpaqueFactories)}`);
  }
  return {
    consumerFiles: currentFiles.size,
    directWrites: directWrites.length,
    coordinateFiles: coordinateFiles.size,
    reviewedOpaqueShapes: audit.opaqueShapes.length,
    reviewedOpaqueFactoryShapes: audit.opaqueFactoryShapes.length,
    opaqueTargetPredicates: targetOpaqueShapes.length,
    opaqueNonTargetFactoryCalls: reviewedNonTargetFactoryCalls.length,
    opaqueNonTargetResiduals: reviewedNonTargetResiduals.length,
    contractCounts,
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  process.stdout.write(`${JSON.stringify(verifySellerProfilePublicConsumerContracts(root), null, 2)}\n`);
}
