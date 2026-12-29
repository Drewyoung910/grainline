type EditorialCollection = Readonly<{
  slug: string;
  title: string;
  description: string;
  listingIds: readonly string[];
}>;

// Only published collections belong here. Keep up to 20 distinct public listing
// IDs in reading order, including temporarily unavailable pieces. Card details
// and visibility come from Browse on each visit. Remove the entry to unpublish.
export const editorialCollections: readonly EditorialCollection[] = [];

export function collectionPath(slug: string) {
  return `/blog/collections/${slug}`;
}
