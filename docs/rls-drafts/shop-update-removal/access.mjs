// Metadata only. Use inside the socket-only disposable PG17 runner.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const roles=['grainline_app_runtime','grainline_staff_read_runtime'];
const sql = {
  roles: `SELECT oid,rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls
    FROM pg_catalog.pg_roles ORDER BY oid`,
  memberships: 'SELECT * FROM pg_catalog.pg_auth_members ORDER BY oid',
  schemas: `SELECT oid,nspname,nspowner,nspacl::text FROM pg_catalog.pg_namespace WHERE nspname='public'`,
  defaults: 'SELECT * FROM pg_catalog.pg_default_acl ORDER BY oid',
  relations: `SELECT oid,relname,relowner,relacl::text,relkind,relrowsecurity,relforcerowsecurity,reloptions
    FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace
      AND relkind IN ('r','p','v','m','S','f') ORDER BY oid`,
  columns: `SELECT attrelid,attnum,attname,attacl::text,attisdropped,atttypid,attnotnull,attgenerated
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON a.attrelid=c.oid
    WHERE attnum>0 AND relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','S','f')
    ORDER BY attrelid,attnum`,
  columnAccess: `SELECT a.attrelid,a.attnum,r.oid,
    ARRAY(SELECT has_column_privilege(r.oid,a.attrelid,a.attnum,priv)
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS priv) AS privileges
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
    CROSS JOIN pg_catalog.pg_roles r
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
      AND a.attnum>0 AND NOT a.attisdropped
      AND r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
    ORDER BY a.attrelid,a.attnum,r.oid`,
  policies: `SELECT p.oid,to_jsonb(p) AS details FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid=p.polrelid
    WHERE c.relnamespace='public'::regnamespace ORDER BY p.oid`,
  triggers: `SELECT t.oid,to_jsonb(t) AS details FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace ORDER BY t.oid`,
  routines: `SELECT p.oid,p.proname,
    (SELECT sig FROM pg_catalog.unnest($1::text[]) AS expected(sig)
      WHERE p.oid=pg_catalog.to_regprocedure(sig)) AS target,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS arguments,
    p.proowner,p.proacl::text,p.prosecdef,p.proconfig,p.provolatile,p.proleakproof,p.proparallel,p.prokind,
    p.prorettype,p.proretset,p.proisstrict,p.prolang,p.proargtypes::text,p.proallargtypes::text,p.proargmodes::text,p.proargnames,
    encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS hash,
    has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE') AS app,
    has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE') AS staff
    FROM pg_catalog.pg_proc p WHERE p.pronamespace='public'::regnamespace ORDER BY p.oid`,
  effective: `SELECT c.oid,r.rolname,
    ARRAY(SELECT has_table_privilege(r.oid,c.oid,priv)
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS priv) AS tab,
    ARRAY(SELECT has_any_column_privilege(r.oid,c.oid,priv)
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS priv) AS cols
    FROM pg_catalog.pg_class c CROSS JOIN pg_catalog.pg_roles r
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
     AND r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime') ORDER BY c.oid,r.oid`,
};
async function capture(db, bodies) {
  const meta=(await db.query(`SELECT current_user,session_user,inet_server_addr() IS NULL AS local,
       current_setting('server_version_num')::int/10000 AS major,current_setting('listen_addresses') AS network`)).rows;
  assert.deepEqual(meta,[{current_user:'ci',session_user:'ci',local:true,major:17,network:''}]);
  const map={};
  const signatures=Object.keys(bodies);
  assert.equal(signatures.length,2);
  for(const [key,q] of Object.entries(sql)) {
    map[key]=(await db.query(q,key==='routines' ? [signatures] : [])).rows;
  }
  for(const role of roles){
    const r=map.roles.find(r=>r.rolname===role);
    assert.ok(r?.rolcanlogin&&!r.rolsuper&&!r.rolbypassrls,role);
  }

  const tables=map.relations.filter(t=>['r','p'].includes(t.relkind));
  assert.ok(tables.length>=60 && map.policies.length>0 && map.routines.length>100);
  const forced=['Listing','ListingVariantGroup','ListingVariantOption','Photo','Order','AdminAuditLog'];
  for(const name of [...forced,'SellerBroadcast','Notification','User','EmailOutbox',
                     'SellerProfile','Review','BlogComment','BlogPost']) {
    const table=tables.find(t=>t.relname===name);
    assert.ok(table,name);
    if(forced.includes(name)) assert.ok(table.relrowsecurity&&table.relforcerowsecurity,name);
    assert.equal(map.effective.filter(row=>row.oid===table.oid).length,roles.length,name);
    const count=map.columns.filter(c=>c.attrelid===table.oid&&!c.attisdropped).length;
    assert.ok(count>0,name);
    assert.equal(map.columnAccess.filter(c=>c.attrelid===table.oid).length,count*roles.length,name);
  }
  // Normalize only the two exact regprocedure bodies after checking their
  // stage-specific pins. Keep OIDs, ownership, signatures and grants intact.
  for(const signature of signatures) {
    const matches=map.routines.filter(r=>r.target===signature);
    assert.equal(matches.length,1,signature);
    assert.equal(matches[0].hash,bodies[signature],signature);
    delete matches[0].hash;
  }
  return Object.fromEntries(Object.entries(map).map(([name,rows])=>[name,digest(rows)]));
}

export async function watchShopAccess(client,prior,applied) {
  const before=await capture(client,prior);
  const steps=['applied','rolled-back','applied'];
  return async stage=>{
    assert.ok(steps.length && stage===steps[0], 'unexpected shop access checkpoint');
    const after=await capture(client,stage==='applied'?applied:prior);
    assert.deepEqual(after,before,'shop update access changed at '+stage);
    steps.shift();
  };
}
