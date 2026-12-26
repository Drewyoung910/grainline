import { normalizeBlogVideoUrlString } from "@/lib/blogVideo";
import { sanitizeText } from "@/lib/sanitize";
import { codePointLength } from "@/lib/textLength";
import { verifyFirstPartyMediaUrlForPersistence } from "@/lib/uploadPersistenceVerification";
import { IMAGE_UPLOAD_TYPES } from "@/lib/uploadRules";

function trimmed(raw: FormDataEntryValue | string | null | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value ? value : null;
}

export function normalizeBlogOptionalText(formData: FormData) {
  // A fraction such as ½ can expand during sanitization even when the input fit.
  const materialDisclosure = sanitizeText(String(formData.get("materialDisclosure") ?? "").trim());
  const excerpt = sanitizeText(String(formData.get("excerpt") ?? "").trim());
  const metaDescription = sanitizeText(String(formData.get("metaDescription") ?? "").trim());
  for (const [label, value, limit] of [
    ["material connection disclosure", materialDisclosure, 500],
    ["excerpt", excerpt, 200],
    ["meta description", metaDescription, 160],
  ] as const) {
    const length = codePointLength(value);
    if (length > limit) {
      return {
        ok: false as const,
        error: `Some symbols expand when saved. Your ${label} would be ${length} characters. Shorten it to ${limit} or fewer.`,
      };
    }
  }
  return {
    ok: true as const,
    materialDisclosure: materialDisclosure || null,
    excerpt: excerpt || null,
    metaDescription: metaDescription || null,
  };
}

export async function normalizeBlogCoverImageUrl(
  raw: FormDataEntryValue | string | null | undefined,
  clerkUserId: string,
  existingUrl: string | null | undefined,
  accountUserId: string,
): Promise<string | null> {
  const value = trimmed(raw);
  if (!value) return null;
  if (value === existingUrl) {
    return value;
  }
  const verification = await verifyFirstPartyMediaUrlForPersistence({
    url: value,
    allowedEndpoints: ["galleryImage", "blogImage"],
    clerkUserId,
    accountUserId,
    allowedContentTypes: IMAGE_UPLOAD_TYPES,
  });
  if (!verification.ok) {
    throw new Error("Cover image must be an uploaded Grainline image.");
  }
  return value;
}

export function normalizeBlogVideoUrl(raw: FormDataEntryValue | string | null | undefined): string | null {
  const value = trimmed(raw);
  if (!value) return null;
  return normalizeBlogVideoUrlString(value);
}
