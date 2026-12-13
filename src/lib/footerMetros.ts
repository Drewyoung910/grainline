import { revalidateTag, unstable_cache } from "next/cache";
import { citiesWithPieces } from "@/lib/cityCatalog";
import {
  sellerPublicFooterMetros,
  type SellerPublicFooterMetro,
} from "@/lib/sellerProfilePublicAccess";

export const FOOTER_METROS_CACHE_TAG = "footer-metros";

export type FooterMetro = SellerPublicFooterMetro;

async function queryFooterMetros(): Promise<FooterMetro[]> {
  // The database list also includes cities whose only shop has nothing listed.
  const [metros, withPieces] = await Promise.all([sellerPublicFooterMetros(), citiesWithPieces()]);
  const slugs = new Set(withPieces.map((city) => city.slug));
  return metros.filter((metro) => slugs.has(metro.slug));
}

export const getFooterMetros = unstable_cache(
  queryFooterMetros,
  ["footer-metros"],
  { revalidate: 300, tags: [FOOTER_METROS_CACHE_TAG] },
);

export function revalidateFooterMetrosCache() {
  revalidateTag(FOOTER_METROS_CACHE_TAG, "max");
}
