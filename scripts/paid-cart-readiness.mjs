// The release may inspect the predecessor before applying the repair. A build
// must always see the repaired writer, even when package quotes are disabled.
export async function verifyPaidCartReadiness(client, owner, installed = true) {
  const result = await client.query(`
    SELECT encode(sha256(convert_to(p.prosrc,'UTF8')), 'hex') AS digest
      FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.grainline_stripe_checkout_order_create(text,bigint,text,text,timestamp without time zone,jsonb)'::regprocedure
       AND p.prosecdef AND p.proowner=$1::regrole AND p.proconfig=ARRAY['search_path=pg_catalog']
       AND has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
       AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
       AND (SELECT count(*)=2 FROM pg_catalog.pg_class
             WHERE oid IN ('public."Cart"'::regclass,'public."CartItem"'::regclass)
               AND relrowsecurity AND relforcerowsecurity AND relowner=$1::regrole)`, [owner]);
  const expected = installed
    ? "fd8fad4e52a996b9aa8e02436f8d85910c38b31f60dcc9d0cae5a83520b84183"
    : "10593d084718b4a5d33c12ce17c5d49bab65602d9ed547747c5a6c47e27add69";
  if (result.rows.length !== 1 || result.rows[0].digest !== expected) {
    throw new Error("Paid cart writer or RLS differs from the recorded release");
  }
}
