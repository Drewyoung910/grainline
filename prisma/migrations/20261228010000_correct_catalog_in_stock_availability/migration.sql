BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('grainline.listing.catalog.stock', 0)
);

DO $catalog_stock_preflight$
BEGIN
  IF current_user IS DISTINCT FROM session_user OR NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure(
       'public.grainline_listing_public_catalog_page(jsonb,integer,integer)'
     )
       AND pg_catalog.pg_get_userbyid(p.proowner) = current_user
       AND p.prosecdef AND p.provolatile = 's' AND p.proparallel = 'u'
       AND p.proconfig = ARRAY['search_path=pg_catalog']::text[]
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
             = 'bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b'
       AND pg_catalog.has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
       AND NOT pg_catalog.has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE')
       AND NOT EXISTS (
         SELECT 1
           FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
          WHERE acl.grantee NOT IN (p.proowner, 'grainline_app_runtime'::pg_catalog.regrole)
             OR (acl.grantee <> p.proowner AND acl.is_grantable)
       )
  ) OR 4 <> (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_class AS rel
     WHERE rel.relnamespace = 'public'::pg_catalog.regnamespace
       AND rel.relname IN ('Listing', 'ListingVariantGroup', 'ListingVariantOption', 'Photo')
       AND rel.relrowsecurity AND rel.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Catalog stock preflight check failed';
  END IF;
END
$catalog_stock_preflight$;

CREATE OR REPLACE FUNCTION public.grainline_listing_public_catalog_page(
  p_filter jsonb,
  p_offset integer,
  p_limit integer
)
RETURNS TABLE (
  "totalCount" bigint,
  listings jsonb,
  "categoryCounts" jsonb
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_listing_public_catalog_page$
DECLARE
  source_filter jsonb := COALESCE(p_filter, '{}'::jsonb);
  request_user_id text := NULLIF(
    pg_catalog.current_setting('app.user_id', true),
    ''
  );
  tag_filter text;
  category_filter text;
  metro_filter text;
  city_metro_filter text;
  seller_filter text;
  listing_ids text[] := '{}'::text[];
  exclude_listing_id text;
  query_filter text;
  query_pattern text;
  normalized_seller_filter text;
  normalized_seller_pattern text;
  search_terms text[] := '{}'::text[];
  partial_tag_matches text[] := '{}'::text[];
  selected_tags text[] := '{}'::text[];
  min_price_cents integer;
  max_price_cents integer;
  listing_type_filter text;
  ships_within_days_filter integer;
  minimum_seller_rating double precision;
  location_lat double precision;
  location_lng double precision;
  location_radius_miles double precision;
  sort_filter text := 'newest';
  include_category_counts boolean := false;
  bounded_offset integer;
  bounded_limit integer;
BEGIN
  IF pg_catalog.jsonb_typeof(source_filter) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(source_filter) AS filter_key(value)
        WHERE filter_key.value NOT IN (
          'tag', 'category', 'metroId', 'cityMetroId', 'sellerId',
          'listingIds', 'excludeListingId', 'query',
          'normalizedSellerQuery', 'partialTagMatches', 'selectedTags',
          'minPriceCents', 'maxPriceCents', 'listingType', 'shipsWithinDays',
          'minimumSellerRating', 'locationLat', 'locationLng',
          'locationRadiusMiles', 'sort', 'includeCategoryCounts'
        )
     ) THEN
    RAISE EXCEPTION 'Public catalog filter is invalid'
      USING ERRCODE = '22023';
  END IF;

  IF request_user_id IS NOT NULL
     AND request_user_id !~ '^[A-Za-z0-9._:-]{1,191}$' THEN
    RAISE EXCEPTION 'Public catalog actor context is invalid'
      USING ERRCODE = '42501';
  END IF;

  IF (source_filter ? 'tag'
      AND pg_catalog.jsonb_typeof(source_filter -> 'tag') <> 'string')
     OR (source_filter ? 'category'
      AND pg_catalog.jsonb_typeof(source_filter -> 'category') <> 'string')
     OR (source_filter ? 'metroId'
      AND pg_catalog.jsonb_typeof(source_filter -> 'metroId') <> 'string')
     OR (source_filter ? 'cityMetroId'
      AND pg_catalog.jsonb_typeof(source_filter -> 'cityMetroId') <> 'string')
     OR (source_filter ? 'sellerId'
      AND pg_catalog.jsonb_typeof(source_filter -> 'sellerId') <> 'string')
     OR (source_filter ? 'listingIds'
      AND pg_catalog.jsonb_typeof(source_filter -> 'listingIds') <> 'array')
     OR (source_filter ? 'excludeListingId'
      AND pg_catalog.jsonb_typeof(source_filter -> 'excludeListingId') <> 'string')
     OR (source_filter ? 'query'
      AND pg_catalog.jsonb_typeof(source_filter -> 'query') <> 'string')
     OR (source_filter ? 'normalizedSellerQuery'
      AND pg_catalog.jsonb_typeof(source_filter -> 'normalizedSellerQuery') <> 'string')
     OR (source_filter ? 'partialTagMatches'
      AND pg_catalog.jsonb_typeof(source_filter -> 'partialTagMatches') <> 'array')
     OR (source_filter ? 'selectedTags'
      AND pg_catalog.jsonb_typeof(source_filter -> 'selectedTags') <> 'array')
     OR (source_filter ? 'minPriceCents'
      AND pg_catalog.jsonb_typeof(source_filter -> 'minPriceCents') <> 'number')
     OR (source_filter ? 'maxPriceCents'
      AND pg_catalog.jsonb_typeof(source_filter -> 'maxPriceCents') <> 'number')
     OR (source_filter ? 'listingType'
      AND pg_catalog.jsonb_typeof(source_filter -> 'listingType') <> 'string')
     OR (source_filter ? 'shipsWithinDays'
      AND pg_catalog.jsonb_typeof(source_filter -> 'shipsWithinDays') <> 'number')
     OR (source_filter ? 'minimumSellerRating'
      AND pg_catalog.jsonb_typeof(source_filter -> 'minimumSellerRating') <> 'number')
     OR (source_filter ? 'locationLat'
      AND pg_catalog.jsonb_typeof(source_filter -> 'locationLat') <> 'number')
     OR (source_filter ? 'locationLng'
      AND pg_catalog.jsonb_typeof(source_filter -> 'locationLng') <> 'number')
     OR (source_filter ? 'locationRadiusMiles'
      AND pg_catalog.jsonb_typeof(source_filter -> 'locationRadiusMiles') <> 'number')
     OR (source_filter ? 'sort'
      AND pg_catalog.jsonb_typeof(source_filter -> 'sort') <> 'string')
     OR (source_filter ? 'includeCategoryCounts'
      AND pg_catalog.jsonb_typeof(
        source_filter -> 'includeCategoryCounts'
      ) <> 'boolean') THEN
    RAISE EXCEPTION 'Public catalog filter value is invalid'
      USING ERRCODE = '22023';
  END IF;

  tag_filter := NULLIF(source_filter ->> 'tag', '');
  category_filter := NULLIF(source_filter ->> 'category', '');
  metro_filter := NULLIF(source_filter ->> 'metroId', '');
  city_metro_filter := NULLIF(source_filter ->> 'cityMetroId', '');
  seller_filter := NULLIF(source_filter ->> 'sellerId', '');
  IF source_filter ? 'listingIds' THEN
    SELECT COALESCE(
             pg_catalog.array_agg(listing_id.value ORDER BY listing_id.ordinality),
             '{}'::text[]
           )
      INTO listing_ids
      FROM pg_catalog.jsonb_array_elements_text(
             source_filter -> 'listingIds'
           ) WITH ORDINALITY AS listing_id(value, ordinality);
  END IF;
  exclude_listing_id := NULLIF(source_filter ->> 'excludeListingId', '');
  query_filter := NULLIF(pg_catalog.btrim(source_filter ->> 'query'), '');
  normalized_seller_filter := NULLIF(
    pg_catalog.btrim(source_filter ->> 'normalizedSellerQuery'),
    ''
  );
  IF source_filter ? 'partialTagMatches' THEN
    SELECT COALESCE(pg_catalog.array_agg(tag.value ORDER BY tag.ordinality), '{}'::text[])
      INTO partial_tag_matches
      FROM pg_catalog.jsonb_array_elements_text(
             source_filter -> 'partialTagMatches'
           ) WITH ORDINALITY AS tag(value, ordinality);
  END IF;
  IF source_filter ? 'selectedTags' THEN
    SELECT COALESCE(pg_catalog.array_agg(tag.value ORDER BY tag.ordinality), '{}'::text[])
      INTO selected_tags
      FROM pg_catalog.jsonb_array_elements_text(
             source_filter -> 'selectedTags'
           ) WITH ORDINALITY AS tag(value, ordinality);
  END IF;
  min_price_cents := NULLIF(source_filter ->> 'minPriceCents', '')::integer;
  max_price_cents := NULLIF(source_filter ->> 'maxPriceCents', '')::integer;
  listing_type_filter := NULLIF(source_filter ->> 'listingType', '');
  ships_within_days_filter := NULLIF(
    source_filter ->> 'shipsWithinDays',
    ''
  )::integer;
  minimum_seller_rating := NULLIF(
    source_filter ->> 'minimumSellerRating',
    ''
  )::double precision;
  location_lat := NULLIF(source_filter ->> 'locationLat', '')::double precision;
  location_lng := NULLIF(source_filter ->> 'locationLng', '')::double precision;
  location_radius_miles := NULLIF(
    source_filter ->> 'locationRadiusMiles',
    ''
  )::double precision;
  sort_filter := COALESCE(NULLIF(source_filter ->> 'sort', ''), 'newest');
  include_category_counts := COALESCE(
    (source_filter ->> 'includeCategoryCounts')::boolean,
    false
  );

  IF query_filter IS NOT NULL THEN
    query_pattern := '%'
      || pg_catalog.replace(
           pg_catalog.replace(
             pg_catalog.replace(query_filter, E'\\', E'\\\\'),
             '%',
             E'\\%'
           ),
           '_',
           E'\\_'
         )
      || '%';
    SELECT COALESCE(
             pg_catalog.array_agg(term.value ORDER BY term.ordinality),
             '{}'::text[]
           )
      INTO search_terms
      FROM (
        SELECT pg_catalog.lower(source_term.value) AS value,
               source_term.ordinality
          FROM pg_catalog.unnest(
                 pg_catalog.regexp_split_to_array(
                   pg_catalog.btrim(query_filter),
                   '[[:space:]]+'
                 )
               ) WITH ORDINALITY AS source_term(value, ordinality)
         WHERE source_term.value <> ''
         ORDER BY source_term.ordinality
         LIMIT 6
      ) AS term;
  END IF;
  IF normalized_seller_filter IS NOT NULL THEN
    normalized_seller_pattern := '%'
      || pg_catalog.replace(
           pg_catalog.replace(
             pg_catalog.replace(normalized_seller_filter, E'\\', E'\\\\'),
             '%',
             E'\\%'
           ),
           '_',
           E'\\_'
         )
      || '%';
  END IF;

  IF (tag_filter IS NOT NULL AND (
        pg_catalog.char_length(tag_filter) > 24
        OR tag_filter !~ '^[[:alnum:]-]+$'
      ))
     OR (category_filter IS NOT NULL AND category_filter NOT IN (
       'FURNITURE', 'KITCHEN', 'DECOR', 'TOOLS', 'TOYS', 'JEWELRY',
       'ART', 'OUTDOOR', 'STORAGE', 'OTHER'
     ))
     OR (metro_filter IS NOT NULL
       AND metro_filter !~ '^[A-Za-z0-9._:-]{1,191}$')
     OR (city_metro_filter IS NOT NULL
       AND city_metro_filter !~ '^[A-Za-z0-9._:-]{1,191}$')
     OR (seller_filter IS NOT NULL
       AND seller_filter !~ '^[A-Za-z0-9._:-]{1,191}$')
     OR (source_filter ? 'listingIds' AND (
       pg_catalog.cardinality(listing_ids) NOT BETWEEN 1 AND 20
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(listing_ids) AS listing_id(value)
          WHERE listing_id.value !~ '^[A-Za-z0-9._:-]{1,191}$'
       )
       OR pg_catalog.cardinality(listing_ids) <> (
         SELECT pg_catalog.count(DISTINCT listing_id.value)::integer
           FROM pg_catalog.unnest(listing_ids) AS listing_id(value)
       )
     ))
     OR (exclude_listing_id IS NOT NULL
       AND exclude_listing_id !~ '^[A-Za-z0-9._:-]{1,191}$')
     OR (query_filter IS NOT NULL
       AND pg_catalog.char_length(query_filter) > 200)
     OR (normalized_seller_filter IS NOT NULL
       AND pg_catalog.char_length(normalized_seller_filter) > 100)
     OR pg_catalog.cardinality(partial_tag_matches) > 20
     OR pg_catalog.cardinality(selected_tags) > 10
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(
                partial_tag_matches || selected_tags
              ) AS catalog_tag(value)
        WHERE pg_catalog.char_length(catalog_tag.value) NOT BETWEEN 1 AND 24
           OR catalog_tag.value !~ '^[[:alnum:]-]+$'
     )
     OR min_price_cents < 0
     OR min_price_cents > 50000000
     OR max_price_cents < 0
     OR max_price_cents > 50000000
     OR (min_price_cents IS NOT NULL AND max_price_cents IS NOT NULL
       AND min_price_cents > max_price_cents)
     OR (listing_type_filter IS NOT NULL AND listing_type_filter NOT IN (
       'IN_STOCK', 'MADE_TO_ORDER'
     ))
     OR ships_within_days_filter < 1
     OR ships_within_days_filter > 365
     OR minimum_seller_rating < 1
     OR minimum_seller_rating > 5
     OR pg_catalog.num_nonnulls(
          location_lat,
          location_lng,
          location_radius_miles
        ) NOT IN (0, 3)
     OR location_lat < -90
     OR location_lat > 90
     OR location_lng < -180
     OR location_lng > 180
     OR location_radius_miles < 1
     OR location_radius_miles > 500
     OR (metro_filter IS NOT NULL AND city_metro_filter IS NOT NULL)
     OR sort_filter NOT IN (
       'newest', 'quality', 'relevant', 'popular', 'price_asc', 'price_desc'
     )
     OR (sort_filter = 'relevant' AND query_filter IS NULL) THEN
    RAISE EXCEPTION 'Public catalog filter is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 12000
     OR p_limit IS NULL OR p_limit < 0 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Public catalog page bounds are invalid'
      USING ERRCODE = '22023';
  END IF;
  bounded_offset := p_offset;
  bounded_limit := p_limit;

  RETURN QUERY
  WITH eligible AS MATERIALIZED (
    SELECT listing.id,
           listing.title,
           listing.description,
           listing."priceCents",
           listing.currency,
           listing.status,
           listing."listingType",
           listing."stockQuantity",
           listing."shipsWithinDays",
           listing."processingTimeMinDays",
           listing."processingTimeMaxDays",
           listing.category,
           listing.tags,
           listing."createdAt",
           listing."sellerId",
           listing."qualityScore",
           listing."favoriteCount"
      FROM public."Listing" AS listing
      JOIN public."SellerProfile" AS seller
        ON seller.id = listing."sellerId"
     WHERE listing.status = 'ACTIVE'::public."ListingStatus"
       AND listing."isPrivate" = false
       AND listing."archivedAt" IS NULL
       AND listing."sellerPubliclyOrderable" = true
       AND (tag_filter IS NULL OR listing.tags @> ARRAY[tag_filter]::text[])
       AND (category_filter IS NULL OR listing.category::text = category_filter)
       AND (metro_filter IS NULL OR listing."metroId" = metro_filter)
       AND (city_metro_filter IS NULL OR listing."cityMetroId" = city_metro_filter)
       AND (seller_filter IS NULL OR listing."sellerId" = seller_filter)
       AND (
         pg_catalog.cardinality(listing_ids) = 0
         OR listing.id = ANY(listing_ids)
       )
       AND (exclude_listing_id IS NULL OR listing.id <> exclude_listing_id)
       AND (min_price_cents IS NULL OR listing."priceCents" >= min_price_cents)
       AND (max_price_cents IS NULL OR listing."priceCents" <= max_price_cents)
       AND (
         pg_catalog.cardinality(selected_tags) = 0
         OR listing.tags && selected_tags
       )
       AND (
         listing_type_filter IS NULL
         OR listing."listingType"::text = listing_type_filter
       )
       -- Keep unfiltered browsing available while a last unit is reserved.
       -- A ready-made piece needs stock and a choice in every required group.
       AND (
         (listing_type_filter IS DISTINCT FROM 'IN_STOCK' AND ships_within_days_filter IS NULL)
         OR (
           listing."stockQuantity" > 0
           AND NOT EXISTS (
             SELECT 1
               FROM public."ListingVariantGroup" AS variant_group
              WHERE variant_group."listingId" = listing.id
                AND NOT EXISTS (
                  SELECT 1
                    FROM public."ListingVariantOption" AS variant_option
                   WHERE variant_option."groupId" = variant_group.id
                     AND variant_option."inStock"
                )
           )
         )
       )
       AND (
         ships_within_days_filter IS NULL
         OR (
           listing."listingType" = 'IN_STOCK'::public."ListingType"
           AND listing."shipsWithinDays" <= ships_within_days_filter
         )
       )
       AND (
         minimum_seller_rating IS NULL
         OR (
           listing."sellerAverageRating" >= minimum_seller_rating
           AND listing."sellerReviewCount" > 0
         )
       )
       AND (
         location_lat IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.grainline_seller_public_browse_nearby(
                    location_lat,
                    location_lng,
                    location_radius_miles
                  ) AS nearby
            WHERE nearby."sellerProfileId" = listing."sellerId"
         )
       )
       AND (
         query_filter IS NULL
         OR listing.title ILIKE query_pattern ESCAPE E'\\'
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.unnest(search_terms) AS search_term(value)
            WHERE listing.title ILIKE (
                    '%'
                    || pg_catalog.replace(
                         pg_catalog.replace(
                           pg_catalog.replace(search_term.value, E'\\', E'\\\\'),
                           '%',
                           E'\\%'
                         ),
                         '_',
                         E'\\_'
                       )
                    || '%'
                  ) ESCAPE E'\\'
               OR listing.description ILIKE (
                    '%'
                    || pg_catalog.replace(
                         pg_catalog.replace(
                           pg_catalog.replace(search_term.value, E'\\', E'\\\\'),
                           '%',
                           E'\\%'
                         ),
                         '_',
                         E'\\_'
                       )
                    || '%'
                  ) ESCAPE E'\\'
         )
         OR listing.tags && search_terms
         OR (
           pg_catalog.cardinality(partial_tag_matches) > 0
           AND listing.tags && partial_tag_matches
         )
         OR listing."sellerDisplayName" ILIKE query_pattern ESCAPE E'\\'
         OR (
           normalized_seller_pattern IS NOT NULL
           AND listing."sellerDisplayNameNormalized"
             ILIKE normalized_seller_pattern ESCAPE E'\\'
         )
       )
       AND (
         request_user_id IS NULL
         OR NOT EXISTS (
           SELECT 1
             FROM public."Block" AS blocked_pair
            WHERE (
              blocked_pair."blockerId" = request_user_id
              AND blocked_pair."blockedId" = seller."userId"
            ) OR (
              blocked_pair."blockerId" = seller."userId"
              AND blocked_pair."blockedId" = request_user_id
            )
         )
       )
  ), ranked_rows AS (
    SELECT eligible.*,
           pg_catalog.row_number() OVER (
             ORDER BY eligible."qualityScore" DESC,
                      eligible."createdAt" DESC,
                      eligible.id DESC
           ) AS relevant_candidate_rank,
           CASE
             WHEN sort_filter = 'relevant' THEN (
               (
                 CASE
                   WHEN pg_catalog.lower(eligible.title) = pg_catalog.lower(query_filter)
                     THEN 0.5::double precision
                   WHEN pg_catalog.strpos(
                          pg_catalog.lower(eligible.title),
                          pg_catalog.lower(query_filter)
                        ) > 0
                     THEN 0.25::double precision
                   ELSE 0::double precision
                 END
                 + COALESCE(
                     (
                       SELECT pg_catalog.sum(
                                (CASE
                                   WHEN pg_catalog.strpos(
                                          pg_catalog.lower(eligible.title),
                                          search_term.value
                                        ) > 0
                                     THEN 0.2::double precision
                                   ELSE 0::double precision
                                 END)
                                + (CASE
                                     WHEN search_term.value = ANY(eligible.tags)
                                       THEN 0.25::double precision
                                     WHEN EXISTS (
                                       SELECT 1
                                         FROM pg_catalog.unnest(eligible.tags) AS listing_tag(value)
                                        WHERE pg_catalog.strpos(
                                                pg_catalog.lower(listing_tag.value),
                                                search_term.value
                                              ) > 0
                                     )
                                       THEN 0.1::double precision
                                     ELSE 0::double precision
                                   END)
                                + (CASE
                                     WHEN pg_catalog.strpos(
                                            pg_catalog.lower(eligible.description),
                                            search_term.value
                                          ) > 0
                                       THEN 0.05::double precision
                                     ELSE 0::double precision
                                   END)
                              )
                         FROM pg_catalog.unnest(search_terms) AS search_term(value)
                     ),
                     0::double precision
                   )
               ) / GREATEST(pg_catalog.cardinality(search_terms), 1)::double precision
               * 0.6::double precision
               + COALESCE(eligible."qualityScore", 0)::double precision
                 * 0.4::double precision
             )
             ELSE 0::double precision
           END AS relevance_score
      FROM eligible
  ), candidate_rows AS MATERIALIZED (
    SELECT ranked.*
      FROM ranked_rows AS ranked
     WHERE sort_filter <> 'relevant'
        OR ranked.relevant_candidate_rank <= 200
  ), page_rows AS (
    SELECT candidate.*,
           COALESCE(
             (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'id', photo.id,
                          'url', photo.url,
                          'altText', photo."altText"
                        )
                        ORDER BY photo."sortOrder", photo.id
                      )
                 FROM (
                   SELECT source_photo.id,
                          source_photo.url,
                          source_photo."altText",
                          source_photo."sortOrder"
                     FROM public."Photo" AS source_photo
                    WHERE source_photo."listingId" = candidate.id
                    ORDER BY source_photo."sortOrder", source_photo.id
                    LIMIT 2
                 ) AS photo
             ),
             '[]'::jsonb
           ) AS photos
      FROM candidate_rows AS candidate
     ORDER BY
       CASE WHEN sort_filter = 'relevant' THEN candidate.relevance_score END DESC NULLS LAST,
       CASE WHEN sort_filter = 'quality' THEN candidate."qualityScore" END DESC NULLS LAST,
       CASE WHEN sort_filter = 'popular' THEN candidate."favoriteCount" END DESC NULLS LAST,
       CASE WHEN sort_filter = 'price_asc' THEN candidate."priceCents" END ASC NULLS LAST,
       CASE WHEN sort_filter = 'price_desc' THEN candidate."priceCents" END DESC NULLS LAST,
       candidate."createdAt" DESC,
       candidate.id DESC
     OFFSET bounded_offset
     LIMIT bounded_limit
  )
  SELECT (SELECT pg_catalog.count(*) FROM candidate_rows),
         COALESCE(
           (
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', page.id,
                        'title', page.title,
                        'priceCents', page."priceCents",
                        'currency', page.currency,
                        'status', page.status::text,
                        'listingType', page."listingType"::text,
                        -- Report units a shopper can choose on this page. Filtered
                        -- results already passed the option check before counting.
                        'stockQuantity', CASE
                          WHEN page."listingType" = 'IN_STOCK'::public."ListingType"
                           AND page."stockQuantity" > 0
                           AND listing_type_filter IS NULL AND ships_within_days_filter IS NULL
                           AND EXISTS (
                             SELECT 1
                               FROM public."ListingVariantGroup" AS variant_group
                              WHERE variant_group."listingId" = page.id
                                AND NOT EXISTS (
                                  SELECT 1
                                    FROM public."ListingVariantOption" AS variant_option
                                   WHERE variant_option."groupId" = variant_group.id
                                     AND variant_option."inStock"
                                )
                           ) THEN 0
                          ELSE page."stockQuantity"
                        END,
                        'shipsWithinDays', page."shipsWithinDays",
                        'processingTimeMinDays', page."processingTimeMinDays",
                        'processingTimeMaxDays', page."processingTimeMaxDays",
                        'sellerId', page."sellerId",
                        'photos', page.photos
                      )
                      ORDER BY
                        CASE WHEN sort_filter = 'relevant' THEN page.relevance_score END DESC NULLS LAST,
                        CASE WHEN sort_filter = 'quality' THEN page."qualityScore" END DESC NULLS LAST,
                        CASE WHEN sort_filter = 'popular' THEN page."favoriteCount" END DESC NULLS LAST,
                        CASE WHEN sort_filter = 'price_asc' THEN page."priceCents" END ASC NULLS LAST,
                        CASE WHEN sort_filter = 'price_desc' THEN page."priceCents" END DESC NULLS LAST,
                        page."createdAt" DESC,
                        page.id DESC
                    )
               FROM page_rows AS page
           ),
           '[]'::jsonb
         ),
         CASE
           WHEN include_category_counts THEN COALESCE(
             (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'category', category_count.category::text,
                          'count', category_count.value
                        )
                        ORDER BY category_count.value DESC,
                                 category_count.category::text ASC
                      )
                 FROM (
                   SELECT eligible.category,
                          pg_catalog.count(*) AS value
                     FROM eligible
                    WHERE eligible.category IS NOT NULL
                    GROUP BY eligible.category
                 ) AS category_count
             ),
             '[]'::jsonb
           )
           ELSE '[]'::jsonb
         END;
END
$grainline_listing_public_catalog_page$;

DO $catalog_stock_postflight$
BEGIN
  IF current_user IS DISTINCT FROM session_user OR NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure(
       'public.grainline_listing_public_catalog_page(jsonb,integer,integer)'
     )
       AND pg_catalog.pg_get_userbyid(p.proowner) = current_user
       AND p.prosecdef AND p.provolatile = 's' AND p.proparallel = 'u'
       AND p.proconfig = ARRAY['search_path=pg_catalog']::text[]
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
             = '7004118e6df26f5a2844440171f60920c951bb666e41a3e867474140387685ea'
       AND pg_catalog.has_function_privilege('grainline_app_runtime', p.oid, 'EXECUTE')
       AND NOT pg_catalog.has_function_privilege('grainline_staff_read_runtime', p.oid, 'EXECUTE')
       AND NOT EXISTS (
         SELECT 1
           FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
          WHERE acl.grantee NOT IN (p.proowner, 'grainline_app_runtime'::pg_catalog.regrole)
             OR (acl.grantee <> p.proowner AND acl.is_grantable)
       )
  ) OR 4 <> (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_class AS rel
     WHERE rel.relnamespace = 'public'::pg_catalog.regnamespace
       AND rel.relname IN ('Listing', 'ListingVariantGroup', 'ListingVariantOption', 'Photo')
       AND rel.relrowsecurity AND rel.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Catalog stock postflight check failed';
  END IF;
END
$catalog_stock_postflight$;

COMMIT;
