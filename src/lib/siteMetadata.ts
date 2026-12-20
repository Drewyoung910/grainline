import type { Metadata } from "next";

const DEFAULT_SOCIAL_IMAGE_PATH = "/og-image.jpg";

export function defaultOpenGraphImages(): NonNullable<Metadata["openGraph"]>["images"] {
  return [
    {
      url: DEFAULT_SOCIAL_IMAGE_PATH,
      width: 1200,
      height: 630,
      alt: "Grainline",
    },
  ];
}

type StaticPublicPageMetadata = {
  title: string | { absolute: string };
  description: string;
  alternates: { canonical: string };
  robots?: Metadata["robots"];
};

// Static public pages have no per-request image or viewer-specific copy. Keep
// their canonical title and description aligned across document and share
// metadata instead of silently inheriting the homepage card.
export function staticPublicPageMetadata(page: StaticPublicPageMetadata): Metadata {
  const shareTitle = typeof page.title === "string"
    ? `${page.title} | Grainline`
    : page.title.absolute;

  return {
    ...page,
    openGraph: {
      type: "website",
      siteName: "Grainline",
      title: shareTitle,
      description: page.description,
      url: page.alternates.canonical,
      images: defaultOpenGraphImages(),
    },
    twitter: {
      card: "summary_large_image",
      title: shareTitle,
      description: page.description,
      images: [DEFAULT_SOCIAL_IMAGE_PATH],
    },
  };
}
