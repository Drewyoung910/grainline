export const IMAGE_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const DIRECT_UPLOAD_TYPES = ["video/mp4", "video/quicktime", "application/pdf"] as const;

export const UPLOAD_ENDPOINTS = [
  "listingImage",
  "messageImage",
  "messageFile",
  "messageAny",
  "caseEvidenceImage",
  "reviewPhoto",
  "listingVideo",
  "bannerImage",
  "galleryImage",
  "blogImage",
] as const;

export type UploadEndpoint = (typeof UPLOAD_ENDPOINTS)[number];

export const PUBLIC_ORDINARY_MESSAGE_ATTACHMENTS_DISABLED_MESSAGE =
  "Private message attachments are temporarily unavailable.";

export function publicUploadEndpointIsDisabled(endpoint: UploadEndpoint) {
  return endpoint === "messageAny" || endpoint === "messageFile";
}

export const IMAGE_UPLOAD_ENDPOINTS = [
  "listingImage",
  "messageImage",
  "messageAny",
  "caseEvidenceImage",
  "reviewPhoto",
  "bannerImage",
  "galleryImage",
  "blogImage",
] as const satisfies readonly UploadEndpoint[];

export const DIRECT_UPLOAD_ENDPOINTS = [
  "listingVideo",
  "messageFile",
  "messageAny",
] as const satisfies readonly UploadEndpoint[];

export const UPLOAD_MAX_SIZES: Record<UploadEndpoint, number> = {
  listingImage: 12 * 1024 * 1024,
  messageImage: 8 * 1024 * 1024,
  messageFile: 8 * 1024 * 1024,
  messageAny: 8 * 1024 * 1024,
  caseEvidenceImage: 8 * 1024 * 1024,
  reviewPhoto: 8 * 1024 * 1024,
  listingVideo: 128 * 1024 * 1024,
  bannerImage: 15 * 1024 * 1024,
  galleryImage: 8 * 1024 * 1024,
  blogImage: 8 * 1024 * 1024,
};

export const UPLOAD_MAX_COUNTS: Record<UploadEndpoint, number> = {
  listingImage: 10,
  messageImage: 6,
  messageFile: 4,
  messageAny: 6,
  caseEvidenceImage: 4,
  reviewPhoto: 6,
  listingVideo: 1,
  bannerImage: 1,
  galleryImage: 10,
  blogImage: 10,
};

export const UPLOAD_ENDPOINT_LABELS: Record<UploadEndpoint, string> = {
  listingImage: "listing photo",
  messageImage: "message image",
  messageFile: "message file",
  messageAny: "message attachment",
  caseEvidenceImage: "case evidence image",
  reviewPhoto: "review photo",
  listingVideo: "listing video",
  bannerImage: "shop banner",
  galleryImage: "gallery photo",
  blogImage: "blog image",
};

export const DIRECT_ENDPOINT_ALLOWED_TYPES: Record<UploadEndpoint, readonly string[]> = {
  listingImage: [],
  messageImage: [],
  messageFile: ["application/pdf"],
  messageAny: ["application/pdf"],
  caseEvidenceImage: [],
  reviewPhoto: [],
  listingVideo: ["video/mp4", "video/quicktime"],
  bannerImage: [],
  galleryImage: [],
  blogImage: [],
};

export function formatUploadMegabytes(bytes: number) {
  return (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "");
}

export function uploadMaxSizeMb(endpoint: UploadEndpoint) {
  return formatUploadMegabytes(UPLOAD_MAX_SIZES[endpoint]);
}

export function allowedTypesLabel(endpoint: UploadEndpoint) {
  if (IMAGE_UPLOAD_ENDPOINTS.includes(endpoint as (typeof IMAGE_UPLOAD_ENDPOINTS)[number])) {
    if (endpoint === "messageAny") return "JPEG, PNG, WebP, and PDF";
    return "JPEG, PNG, and WebP images";
  }
  if (endpoint === "listingVideo") return "MP4 and MOV videos";
  if (endpoint === "messageFile") return "PDF files";
  return "supported files";
}

export function uploadTooLargeMessage(endpoint: UploadEndpoint, actualSize: number) {
  const label = UPLOAD_ENDPOINT_LABELS[endpoint];
  return `${capitalize(label)} must be under ${uploadMaxSizeMb(endpoint)} MB. Your file is ${formatUploadMegabytes(actualSize)} MB. Try resizing or use a different file.`;
}

export function uploadTypeMessage(endpoint: UploadEndpoint, contentType: string) {
  const actual = contentType || "an unknown file type";
  return `Only ${allowedTypesLabel(endpoint)} are allowed. You uploaded ${actual}.`;
}

export function uploadExtensionMessage(contentType: string, allowedExtensions: readonly string[]) {
  const extensions = allowedExtensions.map((extension) => `.${extension}`).join(", ");
  return `File extension does not match ${contentType}. Use ${extensions}.`;
}

export function uploadTooManyFilesMessage(endpoint: UploadEndpoint) {
  const label = UPLOAD_ENDPOINT_LABELS[endpoint];
  return `Up to ${UPLOAD_MAX_COUNTS[endpoint]} ${UPLOAD_MAX_COUNTS[endpoint] === 1 ? "file" : "files"} can be uploaded for this ${label}.`;
}

export function validateUploadSelectionCount(
  endpoint: UploadEndpoint,
  selectedCount: number,
  maxFiles = UPLOAD_MAX_COUNTS[endpoint],
) {
  const limit = Math.max(0, Math.min(Math.floor(maxFiles), UPLOAD_MAX_COUNTS[endpoint]));
  if (selectedCount <= limit) return;

  if (limit === UPLOAD_MAX_COUNTS[endpoint]) {
    throw new Error(uploadTooManyFilesMessage(endpoint));
  }

  const label = UPLOAD_ENDPOINT_LABELS[endpoint];
  if (limit === 0) {
    throw new Error(`No more ${label}s can be uploaded.`);
  }
  throw new Error(`You can upload only ${limit} more ${limit === 1 ? label : `${label}s`}.`);
}

export function validateUploadFile(
  endpoint: UploadEndpoint,
  file: { size: number; type: string },
  fileIndex = 0,
) {
  if (fileIndex >= UPLOAD_MAX_COUNTS[endpoint]) {
    throw new Error(uploadTooManyFilesMessage(endpoint));
  }
  if (file.size > UPLOAD_MAX_SIZES[endpoint]) {
    throw new Error(uploadTooLargeMessage(endpoint, file.size));
  }

  const imageEndpoint = IMAGE_UPLOAD_ENDPOINTS.includes(endpoint as (typeof IMAGE_UPLOAD_ENDPOINTS)[number]);
  const imageType = IMAGE_UPLOAD_TYPES.includes(file.type as (typeof IMAGE_UPLOAD_TYPES)[number]);
  const directAllowed = DIRECT_ENDPOINT_ALLOWED_TYPES[endpoint]?.includes(file.type) ?? false;

  if (imageEndpoint && imageType) return;
  if (directAllowed) return;

  throw new Error(uploadTypeMessage(endpoint, file.type));
}

// A large photo is shrunk in the browser before it is sent, so an endpoint's cap
// applies to the shrunk file. This only bounds what a browser is asked to decode.
export const IMAGE_ORIGINAL_MAX_BYTES = 50 * 1024 * 1024;

// For a file the person just picked, before any shrinking.
export function validateUploadSelection(
  endpoint: UploadEndpoint,
  file: { size: number; type: string },
  fileIndex = 0,
) {
  const shrinksInBrowser =
    IMAGE_UPLOAD_ENDPOINTS.includes(endpoint as (typeof IMAGE_UPLOAD_ENDPOINTS)[number])
    && IMAGE_UPLOAD_TYPES.includes(file.type as (typeof IMAGE_UPLOAD_TYPES)[number]);
  if (!shrinksInBrowser) {
    validateUploadFile(endpoint, file, fileIndex);
    return;
  }
  if (file.size > IMAGE_ORIGINAL_MAX_BYTES) {
    throw new Error(
      `${capitalize(UPLOAD_ENDPOINT_LABELS[endpoint])} must be under ${formatUploadMegabytes(IMAGE_ORIGINAL_MAX_BYTES)} MB. Your file is ${formatUploadMegabytes(file.size)} MB. Try resizing or use a different file.`,
    );
  }
  validateUploadFile(endpoint, { size: 0, type: file.type }, fileIndex);
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
