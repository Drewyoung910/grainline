-- DRAFT ONLY. No migration or workflow. Apply before CITY_CATALOG_UNION_ENABLED.
-- Only the new filter admits stored metro OR approved nearby matches. Existing
-- callers passing metroId and a radius continue to request their intersection.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $city_catalog$
DECLARE
  routine CONSTANT regprocedure := 'public.grainline_listing_public_catalog_page(jsonb,integer,integer)'::regprocedure;
  prior pg_proc%ROWTYPE;
  definition text;
BEGIN
  SELECT * INTO STRICT prior FROM pg_proc WHERE oid = routine;
  IF prior.proowner <> current_user::regrole OR NOT prior.prosecdef
     OR prior.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
     OR prior.prokind <> 'f' OR prior.provolatile <> 's' OR prior.proparallel <> 'u'
     OR prior.proleakproof OR prior.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
     OR encode(sha256(convert_to(prior.prosrc,'UTF8')),'hex') <> 'bae736a139612caab90ea864c1928a5c26deacbc0663795cace1b4fdcc3c146b'
     OR NOT has_function_privilege('grainline_app_runtime', routine, 'EXECUTE')
     OR EXISTS (
       SELECT FROM aclexplode(coalesce(prior.proacl, acldefault('f',prior.proowner))) a
        WHERE a.grantee NOT IN (prior.proowner, 'grainline_app_runtime'::regrole)
           OR (a.grantee <> prior.proowner AND a.is_grantable)
     ) THEN
    RAISE EXCEPTION 'Unexpected city catalog predecessor or permissions';
  END IF;

  -- Keep the projection, reciprocal blocks, visibility, ranking and facets intact.
  definition := pg_get_functiondef(routine);
  definition := replace(definition, $old$  city_metro_filter text;$old$, $new$  city_metro_filter text;
  included_metro text;$new$);
  definition := replace(definition, $old$'locationRadiusMiles', 'sort', 'includeCategoryCounts'$old$, $new$'locationRadiusMiles', 'sort', 'includeCategoryCounts', 'includeMetroId'$new$);
  definition := replace(definition, $old$     OR (source_filter ? 'cityMetroId'$old$, $new$     OR (source_filter ? 'includeMetroId'
      AND pg_catalog.jsonb_typeof(source_filter -> 'includeMetroId') <> 'string')
     OR (source_filter ? 'cityMetroId'$new$);
  definition := replace(definition, $old$  metro_filter := NULLIF(source_filter ->> 'metroId', '');$old$, $new$  included_metro := source_filter ->> 'includeMetroId';
  metro_filter := NULLIF(source_filter ->> 'metroId', '');$new$);
  definition := replace(definition, $old$     OR (metro_filter IS NOT NULL AND city_metro_filter IS NOT NULL)$old$, $new$     OR (included_metro IS NOT NULL AND (
       included_metro !~ '^[A-Za-z0-9._:-]{1,191}$'
       OR location_lat IS NULL OR source_filter ? 'metroId' OR source_filter ? 'cityMetroId'
     ))
     OR (metro_filter IS NOT NULL AND city_metro_filter IS NOT NULL)$new$);
  definition := replace(definition, $old$         location_lat IS NULL$old$, $new$         location_lat IS NULL
         OR (included_metro IS NOT NULL AND listing."metroId" = included_metro)$new$);

  EXECUTE definition;
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine
      AND p.proowner = prior.proowner AND p.proacl IS NOT DISTINCT FROM prior.proacl
      AND p.prosecdef AND p.proconfig = prior.proconfig
      AND p.provolatile = prior.provolatile AND p.proparallel = prior.proparallel
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') = '816ec089475e5842eb90610dcfcf631846a47dfcec519c56eb31baba5f8b8054'
  ) THEN
    RAISE EXCEPTION 'Unexpected city catalog successor or permissions';
  END IF;
END
$city_catalog$;
COMMIT;
